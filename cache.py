import json
import secrets
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any


class Cache:
    def __init__(self, db_path: Path):
        self._db_path = db_path
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init()

    def _connect(self) -> sqlite3.Connection:
        con = sqlite3.connect(str(self._db_path))
        con.row_factory = sqlite3.Row
        con.execute("pragma foreign_keys = on")
        return con

    @staticmethod
    def _normalize_repo(repo_full_name: str) -> str:
        return (repo_full_name or "").strip().lower()

    @staticmethod
    def _normalize_folder_name(name: str) -> str:
        return " ".join((name or "").strip().lower().split())

    @staticmethod
    def _now() -> int:
        return int(time.time())

    def _init(self) -> None:
        with self._connect() as con:
            con.execute(
                """
                create table if not exists reports (
                  repo_full_name text not null,
                  commit_sha text not null,
                  generated_at integer not null,
                  report_json text not null,
                  primary key (repo_full_name, commit_sha)
                )
                """
            )
            con.execute(
                """
                create table if not exists saved (
                  repo_full_name text primary key,
                  saved_at integer not null
                )
                """
            )
            con.execute(
                """
                create table if not exists guests (
                  guest_id text primary key,
                  created_at integer not null,
                  last_seen_at integer not null,
                  favorites_version integer not null default 0,
                  legacy_imported integer not null default 0,
                  github_user_id integer unique,
                  github_login text
                )
                """
            )
            con.execute(
                """
                create table if not exists folders (
                  folder_id text primary key,
                  guest_id text not null,
                  name text not null,
                  normalized_name text not null,
                  is_default integer not null default 0,
                  created_at integer not null,
                  updated_at integer not null,
                  foreign key (guest_id) references guests(guest_id) on delete cascade
                )
                """
            )
            con.execute(
                "create unique index if not exists idx_folders_guest_name on folders(guest_id, normalized_name)"
            )
            con.execute(
                "create unique index if not exists idx_folders_default on folders(guest_id) where is_default = 1"
            )
            con.execute(
                """
                create table if not exists folder_repos (
                  folder_id text not null,
                  repo_full_name text not null,
                  repo_key text not null,
                  added_at integer not null,
                  primary key (folder_id, repo_key),
                  foreign key (folder_id) references folders(folder_id) on delete cascade
                )
                """
            )
            con.execute(
                """
                create table if not exists guest_sync_codes (
                  code text primary key,
                  guest_id text not null,
                  created_at integer not null,
                  expires_at integer not null,
                  consumed_at integer,
                  foreign key (guest_id) references guests(guest_id) on delete cascade
                )
                """
            )
            con.execute(
                """
                create table if not exists report_locks (
                  repo_full_name text not null,
                  commit_sha text not null,
                  owner_request_id text not null,
                  status text not null,
                  started_at integer not null,
                  expires_at integer not null,
                  primary key (repo_full_name, commit_sha)
                )
                """
            )

    def get_reported_repo_keys(self, repo_full_names: list[str]) -> set[str]:
        """
        判断哪些仓库“曾经生成过报告”（按仓库粒度，而不是按 commit）。
        返回 lower(repo_full_name) 的集合，便于与前端 repo key 逻辑对齐。
        """
        keys = [self._normalize_repo(x) for x in (repo_full_names or [])]
        keys = [k for k in dict.fromkeys(keys) if k]
        if not keys:
            return set()
        placeholders = ",".join(["?"] * len(keys))
        sql = f"select distinct lower(repo_full_name) as k from reports where lower(repo_full_name) in ({placeholders})"
        with self._connect() as con:
            rows = con.execute(sql, tuple(keys)).fetchall()
            return {str(r["k"]) for r in rows if r and r["k"]}

    def get_latest_report(self, repo_full_name: str) -> dict[str, Any] | None:
        """
        读取某仓库最近一次生成的报告（不触发 GitHub/LLM 请求）。
        """
        key = self._normalize_repo(repo_full_name)
        if not key:
            return None
        with self._connect() as con:
            row = con.execute(
                """
                select repo_full_name, commit_sha, report_json, generated_at
                from reports
                where lower(repo_full_name)=?
                order by generated_at desc
                limit 1
                """,
                (key,),
            ).fetchone()
            if not row:
                return None
            try:
                report = json.loads(row["report_json"])
            except Exception:
                report = None
            return {
                "repo_full_name": row["repo_full_name"],
                "commit_sha": row["commit_sha"],
                "generated_at": row["generated_at"],
                "report": report,
            }

    def _row_to_folder(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "folder_id": row["folder_id"],
            "guest_id": row["guest_id"],
            "name": row["name"],
            "normalized_name": row["normalized_name"],
            "is_default": bool(row["is_default"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def create_guest_if_missing(self, guest_id: str | None = None) -> tuple[str, bool]:
        guest = (guest_id or "").strip() or uuid.uuid4().hex
        now = self._now()
        created = False
        with self._connect() as con:
            row = con.execute("select guest_id from guests where guest_id=?", (guest,)).fetchone()
            if row:
                con.execute("update guests set last_seen_at=? where guest_id=?", (now, guest))
            else:
                con.execute(
                    """
                    insert into guests(guest_id, created_at, last_seen_at, favorites_version, legacy_imported)
                    values(?,?,?,?,0)
                    """,
                    (guest, now, now, 0),
                )
                created = True
            self._ensure_default_folder_in_tx(con, guest)
        return guest, created

    def touch_guest(self, guest_id: str) -> None:
        with self._connect() as con:
            con.execute("update guests set last_seen_at=? where guest_id=?", (self._now(), guest_id))

    def get_guest(self, guest_id: str) -> dict[str, Any] | None:
        with self._connect() as con:
            row = con.execute("select * from guests where guest_id=?", (guest_id,)).fetchone()
            if not row:
                return None
            return {
                "guest_id": row["guest_id"],
                "created_at": row["created_at"],
                "last_seen_at": row["last_seen_at"],
                "favorites_version": row["favorites_version"],
                "legacy_imported": bool(row["legacy_imported"]),
                "github_user_id": row["github_user_id"],
                "github_login": row["github_login"],
            }

    def _ensure_default_folder_in_tx(self, con: sqlite3.Connection, guest_id: str) -> dict[str, Any]:
        now = self._now()
        row = con.execute(
            "select * from folders where guest_id=? and is_default=1 limit 1",
            (guest_id,),
        ).fetchone()
        if row:
            return self._row_to_folder(row)
        folder_id = uuid.uuid4().hex
        name = "默认收藏"
        con.execute(
            """
            insert into folders(folder_id, guest_id, name, normalized_name, is_default, created_at, updated_at)
            values(?,?,?,?,1,?,?)
            """,
            (folder_id, guest_id, name, self._normalize_folder_name(name), now, now),
        )
        row = con.execute("select * from folders where folder_id=?", (folder_id,)).fetchone()
        return self._row_to_folder(row)

    def ensure_default_folder(self, guest_id: str) -> dict[str, Any]:
        with self._connect() as con:
            return self._ensure_default_folder_in_tx(con, guest_id)

    def list_folders_for_guest(self, guest_id: str) -> list[dict[str, Any]]:
        with self._connect() as con:
            rows = con.execute(
                "select * from folders where guest_id=? order by is_default desc, updated_at desc, name asc",
                (guest_id,),
            ).fetchall()
            return [self._row_to_folder(r) for r in rows]

    def create_folder(self, guest_id: str, name: str) -> dict[str, Any]:
        normalized = self._normalize_folder_name(name)
        if not normalized:
            raise ValueError("文件夹名称不能为空")
        now = self._now()
        folder_id = uuid.uuid4().hex
        with self._connect() as con:
            con.execute(
                """
                insert into folders(folder_id, guest_id, name, normalized_name, is_default, created_at, updated_at)
                values(?,?,?,?,0,?,?)
                on conflict(guest_id, normalized_name) do update set
                  updated_at=excluded.updated_at
                """,
                (folder_id, guest_id, name.strip(), normalized, now, now),
            )
            con.execute(
                "update guests set favorites_version=favorites_version+1, last_seen_at=? where guest_id=?",
                (now, guest_id),
            )
            row = con.execute(
                "select * from folders where guest_id=? and normalized_name=?",
                (guest_id, normalized),
            ).fetchone()
            return self._row_to_folder(row)

    def rename_folder(self, guest_id: str, folder_id: str, name: str) -> dict[str, Any]:
        normalized = self._normalize_folder_name(name)
        if not normalized:
            raise ValueError("文件夹名称不能为空")
        now = self._now()
        with self._connect() as con:
            row = con.execute("select * from folders where folder_id=? and guest_id=?", (folder_id, guest_id)).fetchone()
            if not row:
                raise ValueError("文件夹不存在")
            if row["is_default"]:
                raise ValueError("默认收藏夹不支持重命名")
            conflict = con.execute(
                "select folder_id from folders where guest_id=? and normalized_name=? and folder_id<>?",
                (guest_id, normalized, folder_id),
            ).fetchone()
            if conflict:
                raise ValueError("已存在同名文件夹")
            con.execute(
                "update folders set name=?, normalized_name=?, updated_at=? where folder_id=? and guest_id=?",
                (name.strip(), normalized, now, folder_id, guest_id),
            )
            con.execute(
                "update guests set favorites_version=favorites_version+1, last_seen_at=? where guest_id=?",
                (now, guest_id),
            )
            row = con.execute("select * from folders where folder_id=?", (folder_id,)).fetchone()
            return self._row_to_folder(row)

    def delete_folder(self, guest_id: str, folder_id: str) -> None:
        with self._connect() as con:
            row = con.execute("select * from folders where folder_id=? and guest_id=?", (folder_id, guest_id)).fetchone()
            if not row:
                raise ValueError("文件夹不存在")
            if row["is_default"]:
                raise ValueError("默认收藏夹不可删除")
            con.execute("delete from folders where folder_id=? and guest_id=?", (folder_id, guest_id))
            con.execute(
                "update guests set favorites_version=favorites_version+1, last_seen_at=? where guest_id=?",
                (self._now(), guest_id),
            )

    def add_repo_to_folder(self, guest_id: str, folder_id: str, repo_full_name: str) -> None:
        repo = (repo_full_name or "").strip()
        if not repo:
            raise ValueError("仓库不能为空")
        repo_key = self._normalize_repo(repo)
        now = self._now()
        with self._connect() as con:
            folder = con.execute("select * from folders where folder_id=? and guest_id=?", (folder_id, guest_id)).fetchone()
            if not folder:
                raise ValueError("文件夹不存在")
            con.execute(
                """
                insert into folder_repos(folder_id, repo_full_name, repo_key, added_at)
                values(?,?,?,?)
                on conflict(folder_id, repo_key) do update set
                  repo_full_name=excluded.repo_full_name
                """,
                (folder_id, repo, repo_key, now),
            )
            con.execute("update folders set updated_at=? where folder_id=?", (now, folder_id))
            con.execute(
                "update guests set favorites_version=favorites_version+1, last_seen_at=? where guest_id=?",
                (now, guest_id),
            )

    def remove_repo_from_folder(self, guest_id: str, folder_id: str, repo_full_name: str) -> None:
        repo_key = self._normalize_repo(repo_full_name)
        now = self._now()
        with self._connect() as con:
            folder = con.execute("select * from folders where folder_id=? and guest_id=?", (folder_id, guest_id)).fetchone()
            if not folder:
                raise ValueError("文件夹不存在")
            con.execute("delete from folder_repos where folder_id=? and repo_key=?", (folder_id, repo_key))
            con.execute("update folders set updated_at=? where folder_id=?", (now, folder_id))
            con.execute(
                "update guests set favorites_version=favorites_version+1, last_seen_at=? where guest_id=?",
                (now, guest_id),
            )

    def add_repo_to_default_folder(self, guest_id: str, repo_full_name: str) -> None:
        folder = self.ensure_default_folder(guest_id)
        self.add_repo_to_folder(guest_id, folder["folder_id"], repo_full_name)

    def remove_repo_from_default_folder(self, guest_id: str, repo_full_name: str) -> None:
        folder = self.ensure_default_folder(guest_id)
        self.remove_repo_from_folder(guest_id, folder["folder_id"], repo_full_name)

    def is_saved_for_guest(self, guest_id: str, repo_full_name: str) -> bool:
        repo_key = self._normalize_repo(repo_full_name)
        with self._connect() as con:
            row = con.execute(
                """
                select 1
                from folder_repos fr
                join folders f on f.folder_id = fr.folder_id
                where f.guest_id=? and fr.repo_key=?
                limit 1
                """,
                (guest_id, repo_key),
            ).fetchone()
            return row is not None

    def get_favorites_snapshot(self, guest_id: str) -> dict[str, Any]:
        with self._connect() as con:
            guest = con.execute("select * from guests where guest_id=?", (guest_id,)).fetchone()
            if not guest:
                raise ValueError("游客不存在")
            folders = con.execute(
                "select * from folders where guest_id=? order by is_default desc, updated_at desc, name asc",
                (guest_id,),
            ).fetchall()
            folder_ids = [r["folder_id"] for r in folders]
            folder_repo_rows = []
            if folder_ids:
                placeholders = ",".join("?" for _ in folder_ids)
                folder_repo_rows = con.execute(
                    f"""
                    select fr.folder_id, fr.repo_full_name, fr.repo_key, fr.added_at
                    from folder_repos fr
                    where fr.folder_id in ({placeholders})
                    order by fr.added_at desc, fr.repo_full_name asc
                    """,
                    tuple(folder_ids),
                ).fetchall()

            repo_states: dict[str, dict[str, Any]] = {}
            folders_out: list[dict[str, Any]] = []
            by_folder: dict[str, list[dict[str, Any]]] = {r["folder_id"]: [] for r in folders}
            for row in folder_repo_rows:
                item = {
                    "repo_full_name": row["repo_full_name"],
                    "repo_key": row["repo_key"],
                    "added_at": row["added_at"],
                }
                by_folder[row["folder_id"]].append(item)
                state = repo_states.setdefault(
                    row["repo_full_name"],
                    {"saved": True, "folder_ids": [], "repo_key": row["repo_key"]},
                )
                if row["folder_id"] not in state["folder_ids"]:
                    state["folder_ids"].append(row["folder_id"])

            for row in folders:
                repos = by_folder.get(row["folder_id"], [])
                folder = self._row_to_folder(row)
                folder["repo_count"] = len(repos)
                folder["repos"] = repos
                folders_out.append(folder)

            legacy_count = con.execute("select count(*) as c from saved").fetchone()["c"]
            return {
                "guest_id": guest["guest_id"],
                "guest_id_masked": f"g_{guest['guest_id'][:8]}",
                "favorites_version": guest["favorites_version"],
                "folders": folders_out,
                "repo_states": repo_states,
                "saved_count": len(repo_states),
                "legacy_saved_count": legacy_count,
                "needs_legacy_import": bool(legacy_count and not guest["legacy_imported"]),
            }

    def list_legacy_saved(self) -> list[str]:
        with self._connect() as con:
            rows = con.execute("select repo_full_name from saved order by saved_at desc").fetchall()
            return [r["repo_full_name"] for r in rows]

    def import_legacy_saved_to_default(self, guest_id: str) -> int:
        rows = self.list_legacy_saved()
        if not rows:
            with self._connect() as con:
                con.execute("update guests set legacy_imported=1 where guest_id=?", (guest_id,))
            return 0
        folder = self.ensure_default_folder(guest_id)
        count = 0
        with self._connect() as con:
            now = self._now()
            for repo in rows:
                repo_key = self._normalize_repo(repo)
                con.execute(
                    """
                    insert into folder_repos(folder_id, repo_full_name, repo_key, added_at)
                    values(?,?,?,?)
                    on conflict(folder_id, repo_key) do update set
                      repo_full_name=excluded.repo_full_name
                    """,
                    (folder["folder_id"], repo, repo_key, now),
                )
                count += 1
            con.execute("update guests set legacy_imported=1, favorites_version=favorites_version+1 where guest_id=?", (guest_id,))
            con.execute("update folders set updated_at=? where folder_id=?", (now, folder["folder_id"]))
        return count

    def create_sync_code(self, guest_id: str, ttl_seconds: int = 600) -> dict[str, Any]:
        now = self._now()
        code = secrets.token_urlsafe(6).replace("-", "").replace("_", "")[:8].upper()
        expires_at = now + max(60, ttl_seconds)
        with self._connect() as con:
            con.execute(
                "insert into guest_sync_codes(code, guest_id, created_at, expires_at, consumed_at) values(?,?,?,?,null)",
                (code, guest_id, now, expires_at),
            )
        return {"code": code, "expires_in": expires_at - now, "expires_at": expires_at}

    def consume_sync_code(self, code: str) -> str:
        token = (code or "").strip().upper()
        if not token:
            raise ValueError("同步码不能为空")
        now = self._now()
        with self._connect() as con:
            row = con.execute("select * from guest_sync_codes where code=?", (token,)).fetchone()
            if not row:
                raise ValueError("同步码不存在")
            if row["consumed_at"]:
                raise ValueError("同步码已使用")
            if row["expires_at"] < now:
                raise ValueError("同步码已过期")
            con.execute("update guest_sync_codes set consumed_at=? where code=?", (now, token))
            return row["guest_id"]

    def clear_expired_report_locks(self) -> None:
        with self._connect() as con:
            con.execute("delete from report_locks where expires_at<?", (self._now(),))

    def acquire_report_lock(
        self,
        repo_full_name: str,
        commit_sha: str,
        owner_request_id: str,
        ttl_seconds: int = 180,
    ) -> bool:
        self.clear_expired_report_locks()
        now = self._now()
        with self._connect() as con:
            con.execute(
                """
                insert into report_locks(repo_full_name, commit_sha, owner_request_id, status, started_at, expires_at)
                values(?,?,?,?,?,?)
                on conflict(repo_full_name, commit_sha) do nothing
                """,
                (repo_full_name, commit_sha, owner_request_id, "running", now, now + max(30, ttl_seconds)),
            )
            row = con.execute(
                "select owner_request_id from report_locks where repo_full_name=? and commit_sha=?",
                (repo_full_name, commit_sha),
            ).fetchone()
            return bool(row and row["owner_request_id"] == owner_request_id)

    def release_report_lock(self, repo_full_name: str, commit_sha: str, owner_request_id: str) -> None:
        with self._connect() as con:
            con.execute(
                "delete from report_locks where repo_full_name=? and commit_sha=? and owner_request_id=?",
                (repo_full_name, commit_sha, owner_request_id),
            )

    def get_report(self, repo_full_name: str, commit_sha: str) -> dict[str, Any] | None:
        with self._connect() as con:
            row = con.execute(
                "select report_json from reports where repo_full_name=? and commit_sha=?",
                (repo_full_name, commit_sha),
            ).fetchone()
            if not row:
                return None
            try:
                return json.loads(row["report_json"])
            except Exception:
                return None

    def put_report(self, repo_full_name: str, commit_sha: str, report: dict[str, Any]) -> None:
        with self._connect() as con:
            con.execute(
                """
                insert into reports(repo_full_name, commit_sha, generated_at, report_json)
                values(?,?,?,?)
                on conflict(repo_full_name, commit_sha) do update set
                  generated_at=excluded.generated_at,
                  report_json=excluded.report_json
                """,
                (repo_full_name, commit_sha, self._now(), json.dumps(report, ensure_ascii=False)),
            )

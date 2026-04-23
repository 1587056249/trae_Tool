import json
import sqlite3
import time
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
        return con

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
                "insert or replace into reports(repo_full_name, commit_sha, generated_at, report_json) values(?,?,?,?)",
                (repo_full_name, commit_sha, int(time.time()), json.dumps(report, ensure_ascii=False)),
            )

    def is_saved(self, repo_full_name: str) -> bool:
        with self._connect() as con:
            row = con.execute("select 1 from saved where repo_full_name=?", (repo_full_name,)).fetchone()
            return row is not None

    def save_repo(self, repo_full_name: str) -> None:
        with self._connect() as con:
            con.execute(
                "insert or replace into saved(repo_full_name, saved_at) values(?,?)",
                (repo_full_name, int(time.time())),
            )

    def unsave_repo(self, repo_full_name: str) -> None:
        with self._connect() as con:
            con.execute("delete from saved where repo_full_name=?", (repo_full_name,))

    def list_saved(self) -> list[str]:
        with self._connect() as con:
            rows = con.execute("select repo_full_name from saved order by saved_at desc").fetchall()
            return [r["repo_full_name"] for r in rows]


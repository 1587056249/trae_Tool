from __future__ import annotations

import datetime as dt
import json
import os
import time
import uuid
from pathlib import Path
from typing import Any

import requests
from fastapi import BackgroundTasks, FastAPI, Form, Request, Response
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.templating import Jinja2Templates

from awesome_parser import extract_github_repos
from cache import Cache
from config import load_config, normalize_base_url, write_local_config
from github_client import GitHubClient
from llm_client import LLMClient
from utils import clamp_text, parse_repo


BASE_DIR = Path(__file__).parent
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))

app = FastAPI()

DATA_DIR_ENV = "GITHUB_EXPLAINER_DATA_DIR"
DATA_DIR = Path((os.environ.get(DATA_DIR_ENV) or "").strip() or str(BASE_DIR / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)

cache = Cache(DATA_DIR / "cache.db")
_JOBS: dict[str, dict[str, Any]] = {}

COOKIE_GUEST_ID = "guest_id"


def _extract_openai_error_text(payload: Any) -> str:
    """
    兼容 OpenAI/兼容网关常见错误结构：
    - {"error": "xxx"}
    - {"error": {"message": "xxx", ...}}
    """
    if isinstance(payload, dict):
        err = payload.get("error")
        if isinstance(err, str):
            return err
        if isinstance(err, dict):
            msg = err.get("message") or err.get("msg") or ""
            if isinstance(msg, str) and msg.strip():
                return msg.strip()
            return json.dumps(err, ensure_ascii=False)[:300]
    if isinstance(payload, str):
        return payload
    return ""


def _repo_card(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "full_name": item.get("full_name") or "",
        "html_url": item.get("html_url") or "",
        "description": item.get("description") or "",
        "stargazers_count": item.get("stargazers_count") or 0,
        "forks_count": item.get("forks_count") or 0,
        "open_issues_count": item.get("open_issues_count") or 0,
        "language": item.get("language") or "",
        "pushed_at": item.get("pushed_at") or "",
        "updated_at": item.get("updated_at") or "",
        "owner": (item.get("owner") or {}).get("login") or "",
        "name": item.get("name") or "",
    }

def _is_valid_report(report: dict[str, Any]) -> bool:
    if not isinstance(report, dict):
        return False
    if report.get("raw"):
        return False
    if report.get("verdict") not in {"recommend", "caution", "avoid"}:
        return False
    one_liner = report.get("one_liner")
    if not isinstance(one_liner, str) or not one_liner.strip():
        return False
    return True


def _ensure_guest_id(request: Request, response: Response | None = None) -> str:
    cookie = (request.cookies.get(COOKIE_GUEST_ID) or "").strip()
    guest_id, created = cache.create_guest_if_missing(cookie or None)
    if response is not None and (created or cookie != guest_id):
        response.set_cookie(
            key=COOKIE_GUEST_ID,
            value=guest_id,
            httponly=True,
            samesite="lax",
            max_age=31536000,
        )
    return guest_id


def _get_or_create_report(repo_full_name: str, *, wait_seconds: float = 8.0) -> dict[str, Any]:
    parsed = parse_repo(repo_full_name)
    if not parsed:
        raise RuntimeError("请输入 repo 链接或 owner/repo")

    owner, repo = parsed
    cfg = load_config()
    gh = GitHubClient(cfg.github_token)
    repo_info = gh.get_repo(owner, repo)
    default_branch = repo_info.get("default_branch") or "main"
    commit_sha = gh.get_default_branch_sha(owner, repo, default_branch)
    full_name = repo_info.get("full_name") or f"{owner}/{repo}"

    cached = cache.get_report(full_name, commit_sha) if commit_sha else None
    if cached and _is_valid_report(cached):
        return {"repo_full_name": full_name, "commit_sha": commit_sha, "cached": True, "report": cached}

    if not cfg.openai_api_key:
        raise RuntimeError("未配置 OPENAI_API_KEY，无法生成报告")

    owner_request_id = uuid.uuid4().hex
    got_lock = cache.acquire_report_lock(full_name, commit_sha, owner_request_id, ttl_seconds=max(60, int(wait_seconds) + 60))

    if not got_lock:
        # Wait briefly for the other request to finish and write cache
        deadline = time.time() + max(1.0, float(wait_seconds))
        while time.time() < deadline:
            time.sleep(0.6)
            cached2 = cache.get_report(full_name, commit_sha)
            if cached2 and _is_valid_report(cached2):
                return {"repo_full_name": full_name, "commit_sha": commit_sha, "cached": True, "report": cached2}
        raise RuntimeError("报告生成中，请稍后再试")

    try:
        # Double-check cache after lock acquired (avoid duplicated LLM call)
        cached3 = cache.get_report(full_name, commit_sha)
        if cached3 and _is_valid_report(cached3):
            return {"repo_full_name": full_name, "commit_sha": commit_sha, "cached": True, "report": cached3}

        readme = gh.get_readme_text(owner, repo)
        languages = gh.get_languages(owner, repo)
        latest_release = gh.get_latest_release(owner, repo)

        payload = {
            "now_utc": dt.datetime.utcnow().isoformat() + "Z",
            "repo": {
                "full_name": repo_info.get("full_name"),
                "html_url": repo_info.get("html_url"),
                "description": repo_info.get("description"),
                "topics": repo_info.get("topics") or [],
                "homepage": repo_info.get("homepage"),
                "license": (repo_info.get("license") or {}).get("spdx_id"),
                "language": repo_info.get("language"),
                "created_at": repo_info.get("created_at"),
                "updated_at": repo_info.get("updated_at"),
                "pushed_at": repo_info.get("pushed_at"),
                "default_branch": repo_info.get("default_branch"),
                "archived": repo_info.get("archived"),
                "disabled": repo_info.get("disabled"),
                "stargazers_count": repo_info.get("stargazers_count"),
                "forks_count": repo_info.get("forks_count"),
                "open_issues_count": repo_info.get("open_issues_count"),
            },
            "latest_release": None
            if not latest_release
            else {
                "tag_name": latest_release.get("tag_name"),
                "name": latest_release.get("name"),
                "published_at": latest_release.get("published_at"),
                "prerelease": latest_release.get("prerelease"),
            },
            "languages": languages,
            "readme_excerpt": clamp_text(readme, 6000),
        }

        llm = LLMClient(api_key=cfg.openai_api_key, base_url=cfg.openai_base_url, model=cfg.openai_model)
        report = llm.create_report(payload)

        if commit_sha and _is_valid_report(report):
            cache.put_report(full_name, commit_sha, report)

        return {"repo_full_name": full_name, "commit_sha": commit_sha, "cached": False, "report": report}
    finally:
        cache.release_report_lock(full_name, commit_sha, owner_request_id)


@app.get("/", response_class=HTMLResponse)
def index(
    request: Request,
    response: Response,
    q: str | None = None,
    language: str | None = None,
    view: str | None = None,
    topic: str | None = None,
):
    guest_id = _ensure_guest_id(request, response)
    cfg = load_config()
    gh = GitHubClient(cfg.github_token)
    items: list[dict[str, Any]] = []
    mode = "hot"
    error: str | None = None
    view = (view or "hot").strip()
    fav = cache.get_favorites_snapshot(guest_id)

    try:
        if view == "favorites":
            mode = "favorites"
            # Flatten favorites across folders, keep latest added_at per repo.
            repo_added: dict[str, int] = {}
            for folder in (fav.get("folders") or []):
                for rr in (folder.get("repos") or []):
                    name = (rr.get("repo_full_name") or "").strip()
                    if not name:
                        continue
                    try:
                        ts = int(rr.get("added_at") or 0)
                    except Exception:
                        ts = 0
                    repo_added[name] = max(repo_added.get(name, 0), ts)

            # Sort by latest favorite time desc
            repos = [k for k, _ in sorted(repo_added.items(), key=lambda x: x[1], reverse=True)]
            repos = repos[:100]

            out: list[dict[str, Any]] = []
            for full in repos:
                try:
                    owner, repo = parse_repo(full)
                    data = gh.get_repo(owner, repo)
                    card = _repo_card(data)
                    ts = repo_added.get(full, 0)
                    if ts:
                        card["saved_at"] = dt.datetime.fromtimestamp(ts).strftime("%Y-%m-%d")
                    out.append(card)
                except Exception:
                    # 忽略单个仓库失败，不影响整体列表
                    continue

            # Local filtering (收藏视图内过滤)
            if language:
                out = [x for x in out if (x.get("language") or "") == language]
            if q:
                qq = (q or "").strip().lower()
                if qq:
                    out = [
                        x
                        for x in out
                        if qq
                        in (
                            (x.get("full_name") or "") + " " + (x.get("description") or "")
                        ).lower()
                    ]
            items = out
        elif q:
            mode = "search"
            items = [_repo_card(x) for x in gh.search_repositories(q, per_page=20)]
        else:
            if view == "monthly_new":
                mode = "monthly_new"
                items = [
                    _repo_card(x)
                    for x in gh.hot_new_repositories(language=language, days=30, per_page=20, topic=topic)
                ]
            elif view == "monthly_hot":
                mode = "monthly_hot"
                items = [
                    _repo_card(x)
                    for x in gh.hot_updated_repositories(language=language, days=30, per_page=20, topic=topic)
                ]
            elif view == "hot_updates":
                mode = "hot_updates"
                items = [
                    _repo_card(x)
                    for x in gh.hot_updated_repositories(language=language, days=7, per_page=20, topic=topic)
                ]
            elif view == "top":
                mode = "top"
                items = [_repo_card(x) for x in gh.top_repositories(language=language, per_page=20, topic=topic)]
            else:
                mode = "hot"
                items = [
                    _repo_card(x)
                    for x in gh.hot_new_repositories(language=language, days=7, per_page=20, topic=topic)
                ]
    except Exception as e:
        error = str(e)

    saved_keys = {x.get("repo_key") for x in (fav.get("repo_states") or {}).values() if isinstance(x, dict)}
    # For backward compatibility with template blocks expecting a list.
    saved = list((fav.get("repo_states") or {}).keys())
    report_keys = cache.get_reported_repo_keys([x.get("full_name") or "" for x in items])

    return templates.TemplateResponse(
        request,
        "index.html",
        {
            "request": request,
            "mode": mode,
            "q": q or "",
            "language": language or "",
            "view": view,
            "topic": topic or "",
            "items": items,
            "saved": saved,
            "saved_keys": saved_keys,
            "report_keys": report_keys,
            "favorites": fav,
            "favorites_json": json.dumps(fav, ensure_ascii=False),
            "error": error,
            "has_llm": bool(cfg.openai_api_key),
            "openai_model": cfg.openai_model,
            "openai_base_url": cfg.openai_base_url,
            "has_github_token": bool(cfg.github_token),
        },
    )


@app.get("/api/health")
def api_health():
    return {"ok": True}


@app.post("/api/llm/models")
def api_llm_models(
    openai_api_key: str = Form(""),
    openai_base_url: str = Form(""),
):
    key = (openai_api_key or "").strip()
    base_url = normalize_base_url(openai_base_url or "")

    if not key:
        return JSONResponse({"error": "请先填写 LLM API Key"}, status_code=400)
    if not base_url:
        return JSONResponse({"error": "请先填写 LLM Base URL"}, status_code=400)

    url = base_url.rstrip("/") + "/models"
    try:
        r = requests.get(
            url,
            headers={"Authorization": f"Bearer {key}"},
            timeout=12,
        )
    except Exception as e:
        return JSONResponse({"error": f"请求失败：{e}"}, status_code=400)

    if r.status_code >= 400:
        msg = ""
        try:
            msg = _extract_openai_error_text(r.json() or {})
        except Exception:
            msg = r.text[:200]
        return JSONResponse({"error": f"接口返回 {r.status_code}：{msg or '请检查 Key/Base URL'}"}, status_code=400)

    try:
        data = r.json() or {}
    except Exception:
        return JSONResponse({"error": "响应不是 JSON，请检查 Base URL 是否为 OpenAI 兼容接口（应以 /v1 结尾）"}, status_code=400)

    items = data.get("data") or []
    model_ids: list[str] = []
    if isinstance(items, list):
        for it in items:
            if isinstance(it, dict) and it.get("id"):
                model_ids.append(str(it["id"]))

    model_ids = sorted(set(model_ids))
    if not model_ids:
        return JSONResponse({"error": "未获取到模型列表（接口格式不符合预期）"}, status_code=400)

    return {"ok": True, "base_url": base_url, "models": model_ids}


@app.post("/api/llm/test")
def api_llm_test(
    openai_api_key: str = Form(""),
    openai_base_url: str = Form(""),
):
    """
    测试 OpenAI 兼容接口连通性。
    说明：此处复用 /v1/models 作为最通用的“轻量探测”端点，不在前端展示模型列表。
    """
    key = (openai_api_key or "").strip()
    base_url = normalize_base_url(openai_base_url or "")

    if not key:
        return JSONResponse({"error": "请先填写 LLM API Key"}, status_code=400)
    if not base_url:
        return JSONResponse({"error": "请先填写 LLM Base URL"}, status_code=400)

    url = base_url.rstrip("/") + "/models"
    try:
        r = requests.get(
            url,
            headers={"Authorization": f"Bearer {key}"},
            timeout=12,
        )
    except Exception as e:
        return JSONResponse({"error": f"请求失败：{e}"}, status_code=400)

    if r.status_code >= 400:
        msg = ""
        try:
            msg = _extract_openai_error_text(r.json() or {})
        except Exception:
            msg = r.text[:200]
        return JSONResponse({"error": f"接口返回 {r.status_code}：{msg or '请检查 Key/Base URL'}"}, status_code=400)

    # 尽量解析一下，给出一个友好提示（不强依赖格式）
    model_count = None
    first_model = None
    try:
        data = r.json() or {}
        items = data.get("data") or []
        if isinstance(items, list):
            model_count = len(items)
            for it in items:
                if isinstance(it, dict) and it.get("id"):
                    first_model = str(it["id"])
                    break
    except Exception:
        pass

    return {
        "ok": True,
        "base_url": base_url,
        "model_count": model_count,
        "first_model": first_model,
    }
@app.get("/settings", response_class=HTMLResponse)
def settings(request: Request):
    cfg = load_config()
    return templates.TemplateResponse(
        request,
        "settings.html",
        {
            "request": request,
            "github_token": cfg.github_token or "",
            "openai_api_key": cfg.openai_api_key or "",
            "openai_base_url": cfg.openai_base_url or "",
            "openai_model": cfg.openai_model or "",
            "llm_status": "",
            "models": [],
        },
    )


def _render_settings_page(
    request: Request,
    *,
    github_token: str,
    openai_api_key: str,
    openai_base_url: str,
    openai_model: str,
    llm_status: str = "",
    models: list[str] | None = None,
):
    return templates.TemplateResponse(
        request,
        "settings.html",
        {
            "request": request,
            "github_token": github_token or "",
            "openai_api_key": openai_api_key or "",
            "openai_base_url": openai_base_url or "",
            "openai_model": openai_model or "",
            "llm_status": llm_status or "",
            "models": models or [],
        },
    )


@app.post("/settings/test_llm", response_class=HTMLResponse)
def settings_test_llm(
    request: Request,
    github_token: str = Form(""),
    openai_api_key: str = Form(""),
    openai_base_url: str = Form(""),
    openai_model: str = Form(""),
):
    key = (openai_api_key or "").strip()
    base = normalize_base_url(openai_base_url or "")
    if not key:
        return _render_settings_page(
            request,
            github_token=github_token,
            openai_api_key=openai_api_key,
            openai_base_url=base or openai_base_url,
            openai_model=openai_model,
            llm_status="请先填写 LLM API Key",
        )
    if not base:
        return _render_settings_page(
            request,
            github_token=github_token,
            openai_api_key=openai_api_key,
            openai_base_url=openai_base_url,
            openai_model=openai_model,
            llm_status="请先选择或填写 LLM Base URL",
        )

    url = base.rstrip("/") + "/models"
    try:
        r = requests.get(url, headers={"Authorization": f"Bearer {key}"}, timeout=12)
    except Exception as e:
        return _render_settings_page(
            request,
            github_token=github_token,
            openai_api_key=openai_api_key,
            openai_base_url=base,
            openai_model=openai_model,
            llm_status=f"请求失败：{e}",
        )

    if r.status_code >= 400:
        msg = ""
        try:
            msg = _extract_openai_error_text(r.json() or {})
        except Exception:
            msg = r.text[:200]
        return _render_settings_page(
            request,
            github_token=github_token,
            openai_api_key=openai_api_key,
            openai_base_url=base,
            openai_model=openai_model,
            llm_status=f"连接失败（HTTP {r.status_code}）：{msg or '请检查 Key/Base URL'}",
        )

    # Parse count best-effort
    model_count = None
    try:
        data = r.json() or {}
        items = data.get("data") or []
        if isinstance(items, list):
            model_count = len(items)
    except Exception:
        pass

    extra = f"（模型数：{model_count}）" if model_count is not None else ""
    return _render_settings_page(
        request,
        github_token=github_token,
        openai_api_key=openai_api_key,
        openai_base_url=base,
        openai_model=openai_model,
        llm_status=f"连接正常：{base} {extra}".strip(),
    )


@app.post("/settings/load_models", response_class=HTMLResponse)
def settings_load_models(
    request: Request,
    github_token: str = Form(""),
    openai_api_key: str = Form(""),
    openai_base_url: str = Form(""),
    openai_model: str = Form(""),
):
    key = (openai_api_key or "").strip()
    base = normalize_base_url(openai_base_url or "")
    if not key:
        return _render_settings_page(
            request,
            github_token=github_token,
            openai_api_key=openai_api_key,
            openai_base_url=base or openai_base_url,
            openai_model=openai_model,
            llm_status="请先填写 LLM API Key",
        )
    if not base:
        return _render_settings_page(
            request,
            github_token=github_token,
            openai_api_key=openai_api_key,
            openai_base_url=openai_base_url,
            openai_model=openai_model,
            llm_status="请先选择或填写 LLM Base URL",
        )

    url = base.rstrip("/") + "/models"
    try:
        r = requests.get(url, headers={"Authorization": f"Bearer {key}"}, timeout=12)
    except Exception as e:
        return _render_settings_page(
            request,
            github_token=github_token,
            openai_api_key=openai_api_key,
            openai_base_url=base,
            openai_model=openai_model,
            llm_status=f"请求失败：{e}",
        )

    if r.status_code >= 400:
        msg = ""
        try:
            msg = _extract_openai_error_text(r.json() or {})
        except Exception:
            msg = r.text[:200]
        return _render_settings_page(
            request,
            github_token=github_token,
            openai_api_key=openai_api_key,
            openai_base_url=base,
            openai_model=openai_model,
            llm_status=f"加载失败（HTTP {r.status_code}）：{msg or '请检查 Key/Base URL'}",
        )

    try:
        data = r.json() or {}
    except Exception:
        return _render_settings_page(
            request,
            github_token=github_token,
            openai_api_key=openai_api_key,
            openai_base_url=base,
            openai_model=openai_model,
            llm_status="响应不是 JSON，请检查 Base URL 是否为 OpenAI 兼容接口（应以 /v1 结尾）",
        )

    items = data.get("data") or []
    model_ids: list[str] = []
    if isinstance(items, list):
        for it in items:
            if isinstance(it, dict) and it.get("id"):
                model_ids.append(str(it["id"]))
    model_ids = sorted(set(model_ids))
    if not model_ids:
        return _render_settings_page(
            request,
            github_token=github_token,
            openai_api_key=openai_api_key,
            openai_base_url=base,
            openai_model=openai_model,
            llm_status="未获取到模型列表（接口格式不符合预期）",
        )

    # Default select first model if current not in list
    selected = openai_model if openai_model in model_ids else model_ids[0]
    return _render_settings_page(
        request,
        github_token=github_token,
        openai_api_key=openai_api_key,
        openai_base_url=base,
        openai_model=selected,
        llm_status=f"已加载模型：{len(model_ids)} 个",
        models=model_ids,
    )


@app.post("/settings")
def settings_save(
    github_token: str = Form(""),
    openai_api_key: str = Form(""),
    openai_base_url: str = Form(""),
    openai_model: str = Form(""),
):
    data: dict[str, str] = {}
    if github_token.strip():
        data["GITHUB_TOKEN"] = github_token.strip()
    if openai_api_key.strip():
        data["OPENAI_API_KEY"] = openai_api_key.strip()
    if openai_base_url.strip():
        data["OPENAI_BASE_URL"] = normalize_base_url(openai_base_url.strip())
    if openai_model.strip():
        data["OPENAI_MODEL"] = openai_model.strip()

    write_local_config(data)
    return RedirectResponse("/", status_code=303)


@app.post("/save")
def save(request: Request, response: Response, repo_full_name: str = Form(...), next_url: str = Form("/")):
    # Legacy endpoint: keep "toggle" behavior, but scope to current guest default folder.
    guest_id = _ensure_guest_id(request, response)
    if cache.is_saved_for_guest(guest_id, repo_full_name):
        cache.remove_repo_from_default_folder(guest_id, repo_full_name)
    else:
        cache.add_repo_to_default_folder(guest_id, repo_full_name)
    return RedirectResponse(next_url, status_code=303)

@app.post("/api/toggle_save")
def api_toggle_save(request: Request, response: Response, repo_full_name: str = Form(...)):
    # Backward-compatible toggle used by current frontend: toggle default folder membership.
    guest_id = _ensure_guest_id(request, response)
    if cache.is_saved_for_guest(guest_id, repo_full_name):
        cache.remove_repo_from_default_folder(guest_id, repo_full_name)
        return {"repo_full_name": repo_full_name, "saved": False}
    cache.add_repo_to_default_folder(guest_id, repo_full_name)
    return {"repo_full_name": repo_full_name, "saved": True}


@app.get("/api/me")
def api_me(request: Request, response: Response):
    guest_id = _ensure_guest_id(request, response)
    return cache.get_favorites_snapshot(guest_id)


@app.get("/api/favorites/snapshot")
def api_favorites_snapshot(request: Request, response: Response, since: int | None = None):
    guest_id = _ensure_guest_id(request, response)
    snap = cache.get_favorites_snapshot(guest_id)
    if since is not None:
        try:
            since_i = int(since)
        except Exception:
            since_i = None
        if since_i is not None and since_i >= int(snap.get("favorites_version") or 0):
            return Response(status_code=204)
    return snap


@app.post("/api/folders")
def api_create_folder(request: Request, response: Response, name: str = Form(...)):
    guest_id = _ensure_guest_id(request, response)
    folder = cache.create_folder(guest_id, name)
    snap = cache.get_favorites_snapshot(guest_id)
    return {"ok": True, "folder": folder, "snapshot": snap}


@app.post("/api/folders/{folder_id}/rename")
def api_rename_folder(request: Request, response: Response, folder_id: str, name: str = Form(...)):
    guest_id = _ensure_guest_id(request, response)
    folder = cache.rename_folder(guest_id, folder_id, name)
    snap = cache.get_favorites_snapshot(guest_id)
    return {"ok": True, "folder": folder, "snapshot": snap}


@app.post("/api/folders/{folder_id}/delete")
def api_delete_folder(request: Request, response: Response, folder_id: str):
    guest_id = _ensure_guest_id(request, response)
    cache.delete_folder(guest_id, folder_id)
    snap = cache.get_favorites_snapshot(guest_id)
    return {"ok": True, "snapshot": snap}


@app.post("/api/default_favorites/repos")
def api_default_add_repo(request: Request, response: Response, repo_full_name: str = Form(...)):
    guest_id = _ensure_guest_id(request, response)
    cache.add_repo_to_default_folder(guest_id, repo_full_name)
    snap = cache.get_favorites_snapshot(guest_id)
    return {"ok": True, "snapshot": snap}


@app.post("/api/default_favorites/repos/delete")
def api_default_remove_repo(request: Request, response: Response, repo_full_name: str = Form(...)):
    guest_id = _ensure_guest_id(request, response)
    cache.remove_repo_from_default_folder(guest_id, repo_full_name)
    snap = cache.get_favorites_snapshot(guest_id)
    return {"ok": True, "snapshot": snap}


@app.post("/api/folders/{folder_id}/repos")
def api_folder_add_repo(request: Request, response: Response, folder_id: str, repo_full_name: str = Form(...)):
    guest_id = _ensure_guest_id(request, response)
    cache.add_repo_to_folder(guest_id, folder_id, repo_full_name)
    snap = cache.get_favorites_snapshot(guest_id)
    return {"ok": True, "snapshot": snap}


@app.post("/api/folders/{folder_id}/repos/delete")
def api_folder_remove_repo(request: Request, response: Response, folder_id: str, repo_full_name: str = Form(...)):
    guest_id = _ensure_guest_id(request, response)
    cache.remove_repo_from_folder(guest_id, folder_id, repo_full_name)
    snap = cache.get_favorites_snapshot(guest_id)
    return {"ok": True, "snapshot": snap}


@app.post("/api/guest_sync_codes")
def api_create_sync_code(request: Request, response: Response):
    guest_id = _ensure_guest_id(request, response)
    return cache.create_sync_code(guest_id, ttl_seconds=600)


@app.post("/api/guest_bind_by_code")
def api_bind_by_code(request: Request, response: Response, code: str = Form(...)):
    _ = _ensure_guest_id(request, response)
    target_guest_id = cache.consume_sync_code(code)
    response.set_cookie(
        key=COOKIE_GUEST_ID,
        value=target_guest_id,
        httponly=True,
        samesite="lax",
        max_age=31536000,
    )
    return {"ok": True, "guest_id": target_guest_id, "snapshot": cache.get_favorites_snapshot(target_guest_id)}


@app.post("/api/legacy_import_saved")
def api_legacy_import_saved(request: Request, response: Response):
    guest_id = _ensure_guest_id(request, response)
    n = cache.import_legacy_saved_to_default(guest_id)
    return {"ok": True, "imported": n, "snapshot": cache.get_favorites_snapshot(guest_id)}


@app.post("/api/report")
def api_report(repo_input: str = Form(...)):
    try:
        return _get_or_create_report(repo_input, wait_seconds=10.0)
    except Exception as e:
        msg = str(e)
        if "生成中" in msg:
            return JSONResponse({"error": msg}, status_code=202)
        return JSONResponse({"error": msg}, status_code=500)


@app.post("/api/report_latest")
def api_report_latest(repo_full_name: str = Form(...)):
    """
    获取某仓库最近一次已生成报告（不触发新生成），用于 UI 的“已生成/查看报告”。
    """
    item = cache.get_latest_report(repo_full_name)
    if not item or not item.get("report"):
        return JSONResponse({"error": "暂无已生成报告"}, status_code=404)
    return {
        "repo_full_name": item.get("repo_full_name") or repo_full_name,
        "commit_sha": item.get("commit_sha") or "",
        "cached": True,
        "report": item.get("report") or {},
    }


@app.post("/api/awesome_import")
def api_awesome_import(
    awesome_repo: str = Form("sindresorhus/awesome"),
    keywords: str = Form(""),
    limit: int = Form(50),
):
    try:
        parsed = parse_repo(awesome_repo)
        if not parsed:
            return JSONResponse({"error": "请输入 awesome 仓库链接或 owner/repo"}, status_code=400)
        owner, repo = parsed
        cfg = load_config()
        gh = GitHubClient(cfg.github_token)
        try:
            readme = gh.get_readme_text(owner, repo)
        except Exception as e:
            msg = str(e)
            if "API rate limit exceeded" in msg:
                tip = "GitHub API 触发限流：不登录也能用，但公共额度很低。建议在 /settings 填 GITHUB_TOKEN，或稍后再试。"
                try:
                    rl = gh.get_rate_limit()
                except Exception:
                    rl = None
                return JSONResponse({"error": tip, "details": msg, "rate_limit": rl}, status_code=429)
            raise
        kws = [k.strip() for k in keywords.split() if k.strip()]
        items = extract_github_repos(readme, keywords=kws, limit=max(1, min(int(limit), 200)))
        return {"awesome_repo": f"{owner}/{repo}", "count": len(items), "items": items}
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=500)


@app.post("/api/awesome_expand")
def api_awesome_expand(
    repos_json: str = Form(...),
    keywords: str = Form(""),
    per_repo_limit: int = Form(40),
    total_limit: int = Form(120),
):
    try:
        repos = json.loads(repos_json)
        if not isinstance(repos, list):
            return JSONResponse({"error": "repos_json 必须是 JSON 数组"}, status_code=400)
        seed: list[str] = []
        seen: set[str] = set()
        for x in repos:
            if not isinstance(x, str):
                continue
            s = x.strip()
            if not s:
                continue
            if s in seen:
                continue
            seen.add(s)
            seed.append(s)
        seed = seed[:10]
        if not seed:
            return JSONResponse({"error": "未选择任何清单仓库"}, status_code=400)

        kws = [k.strip() for k in keywords.split() if k.strip()]
        cfg = load_config()
        gh = GitHubClient(cfg.github_token)

        out: list[dict[str, Any]] = []
        out_seen: set[str] = set()
        per_repo_limit = max(1, min(int(per_repo_limit), 200))
        total_limit = max(1, min(int(total_limit), 500))

        for repo_full in seed:
            parsed = parse_repo(repo_full)
            if not parsed:
                continue
            owner, repo = parsed
            readme = gh.get_readme_text(owner, repo)
            items = extract_github_repos(readme, keywords=kws, limit=per_repo_limit)
            for it in items:
                full = (it.get("full_name") or "").strip()
                if not full:
                    continue
                if full.lower() == repo_full.lower():
                    continue
                if full in out_seen:
                    continue
                out_seen.add(full)
                out.append({"full_name": full, "context": it.get("context") or "", "source": repo_full})
                if len(out) >= total_limit:
                    break
            if len(out) >= total_limit:
                break

        return {"count": len(out), "items": out, "sources": seed}
    except Exception as e:
        msg = str(e)
        if "API rate limit exceeded" in msg:
            tip = "GitHub API 触发限流：展开一层需要读取多个 README，建议配置 GITHUB_TOKEN，或稍后再试。"
            return JSONResponse({"error": tip, "details": msg}, status_code=429)
        return JSONResponse({"error": msg}, status_code=500)


def _batch_worker(job_id: str) -> None:
    job = _JOBS.get(job_id)
    if not job:
        return
    repos: list[str] = job.get("repos") or []
    total = len(repos)
    job["status"] = "running"
    job["started_at"] = int(time.time())

    results: list[dict[str, Any]] = []
    for i, repo in enumerate(repos, start=1):
        if job.get("cancelled"):
            job["status"] = "cancelled"
            break
        try:
            r = _get_or_create_report(repo, wait_seconds=30.0)
            report = r.get("report") or {}
            results.append(
                {
                    "repo_full_name": r.get("repo_full_name") or repo,
                    "verdict": report.get("verdict"),
                    "one_liner": report.get("one_liner"),
                    "cached": bool(r.get("cached")),
                }
            )
        except Exception as e:
            results.append({"repo_full_name": repo, "error": str(e)})
        job["done"] = i
        job["results"] = results
        job["updated_at"] = int(time.time())

    if job.get("status") == "running":
        job["status"] = "done"
    job["finished_at"] = int(time.time())
    job["total"] = total


@app.post("/api/batch_start")
def api_batch_start(background_tasks: BackgroundTasks, repos_json: str = Form(...)):
    try:
        repos = json.loads(repos_json)
        if not isinstance(repos, list):
            return JSONResponse({"error": "repos_json 必须是 JSON 数组"}, status_code=400)
        cleaned: list[str] = []
        seen: set[str] = set()
        for x in repos:
            if not isinstance(x, str):
                continue
            s = x.strip()
            if not s:
                continue
            if s in seen:
                continue
            seen.add(s)
            cleaned.append(s)
        cleaned = cleaned[:20]
        if not cleaned:
            return JSONResponse({"error": "未选择任何仓库"}, status_code=400)
        job_id = uuid.uuid4().hex
        _JOBS[job_id] = {"job_id": job_id, "status": "queued", "repos": cleaned, "done": 0, "total": len(cleaned), "results": []}
        background_tasks.add_task(_batch_worker, job_id)
        return {"job_id": job_id, "total": len(cleaned)}
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=500)


@app.get("/api/batch_status")
def api_batch_status(job_id: str):
    job = _JOBS.get(job_id)
    if not job:
        return JSONResponse({"error": "job_id 不存在"}, status_code=404)
    return job

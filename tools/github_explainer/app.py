from __future__ import annotations

import datetime as dt
import json
import time
import uuid
from pathlib import Path
from typing import Any

from fastapi import BackgroundTasks, FastAPI, Form, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.templating import Jinja2Templates

from awesome_parser import extract_github_repos
from cache import Cache
from config import load_config, write_local_config
from github_client import GitHubClient
from llm_client import LLMClient
from utils import clamp_text, parse_repo


BASE_DIR = Path(__file__).parent
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))

app = FastAPI()

cache = Cache(BASE_DIR / "data" / "cache.db")
_JOBS: dict[str, dict[str, Any]] = {}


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


def _generate_report(repo_full_name: str) -> dict[str, Any]:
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


@app.get("/", response_class=HTMLResponse)
def index(
    request: Request,
    q: str | None = None,
    language: str | None = None,
    view: str | None = None,
    topic: str | None = None,
):
    cfg = load_config()
    gh = GitHubClient(cfg.github_token)
    items: list[dict[str, Any]] = []
    mode = "hot"
    error: str | None = None
    view = (view or "hot").strip()

    try:
        if q:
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

    saved = cache.list_saved()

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
            "error": error,
            "has_llm": bool(cfg.openai_api_key),
            "openai_model": cfg.openai_model,
            "openai_base_url": cfg.openai_base_url,
            "has_github_token": bool(cfg.github_token),
        },
    )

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
        },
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
        data["OPENAI_BASE_URL"] = openai_base_url.strip()
    if openai_model.strip():
        data["OPENAI_MODEL"] = openai_model.strip()

    write_local_config(data)
    return RedirectResponse("/", status_code=303)


@app.post("/save")
def save(repo_full_name: str = Form(...), next_url: str = Form("/")):
    if cache.is_saved(repo_full_name):
        cache.unsave_repo(repo_full_name)
    else:
        cache.save_repo(repo_full_name)
    return RedirectResponse(next_url, status_code=303)

@app.post("/api/toggle_save")
def api_toggle_save(repo_full_name: str = Form(...)):
    if cache.is_saved(repo_full_name):
        cache.unsave_repo(repo_full_name)
        return {"repo_full_name": repo_full_name, "saved": False}
    cache.save_repo(repo_full_name)
    return {"repo_full_name": repo_full_name, "saved": True}


@app.post("/api/report")
def api_report(repo_input: str = Form(...)):
    try:
        return _generate_report(repo_input)
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=500)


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
            r = _generate_report(repo)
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

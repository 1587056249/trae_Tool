import base64
import datetime as dt
from typing import Any

import requests


class GitHubClient:
    def __init__(self, token: str | None):
        self._token = token

    def _headers(self, accept: str = "application/vnd.github+json") -> dict[str, str]:
        h = {
            "Accept": accept,
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "github-explainer-local",
        }
        if self._token:
            h["Authorization"] = f"Bearer {self._token}"
        return h

    def _get(self, url: str, *, accept: str = "application/vnd.github+json", params: dict[str, Any] | None = None) -> Any:
        r = requests.get(url, headers=self._headers(accept=accept), params=params, timeout=30)
        if r.status_code >= 400:
            raise RuntimeError(f"GitHub API error {r.status_code}: {r.text[:500]}")
        return r.json()

    def get_rate_limit(self) -> dict[str, Any]:
        return self._get("https://api.github.com/rate_limit")

    def search_repositories(self, q: str, *, per_page: int = 10) -> list[dict[str, Any]]:
        data = self._get(
            "https://api.github.com/search/repositories",
            params={"q": q, "per_page": per_page, "sort": "stars", "order": "desc"},
        )
        return data.get("items", [])

    def hot_new_repositories(self, *, language: str | None, days: int = 7, per_page: int = 20, topic: str | None = None) -> list[dict[str, Any]]:
        since = (dt.datetime.utcnow() - dt.timedelta(days=days)).date().isoformat()
        q = f"created:>={since}"
        if language:
            q += f" language:{language}"
        if topic:
            q += f" {topic}"
        return self.search_repositories(q, per_page=per_page)

    def hot_updated_repositories(self, *, language: str | None, days: int = 30, per_page: int = 20, topic: str | None = None) -> list[dict[str, Any]]:
        since = (dt.datetime.utcnow() - dt.timedelta(days=days)).date().isoformat()
        q = f"pushed:>={since}"
        if language:
            q += f" language:{language}"
        if topic:
            q += f" {topic}"
        return self.search_repositories(q, per_page=per_page)

    def top_repositories(self, *, language: str | None, per_page: int = 20, topic: str | None = None) -> list[dict[str, Any]]:
        q = "stars:>1000"
        if language:
            q += f" language:{language}"
        if topic:
            q += f" {topic}"
        return self.search_repositories(q, per_page=per_page)

    def get_repo(self, owner: str, repo: str) -> dict[str, Any]:
        return self._get(f"https://api.github.com/repos/{owner}/{repo}")

    def get_languages(self, owner: str, repo: str) -> dict[str, int]:
        return self._get(f"https://api.github.com/repos/{owner}/{repo}/languages")

    def get_default_branch_sha(self, owner: str, repo: str, branch: str) -> str:
        data = self._get(f"https://api.github.com/repos/{owner}/{repo}/commits/{branch}")
        return data.get("sha") or ""

    def get_latest_release(self, owner: str, repo: str) -> dict[str, Any] | None:
        try:
            return self._get(f"https://api.github.com/repos/{owner}/{repo}/releases/latest")
        except Exception:
            return None

    def get_readme_text(self, owner: str, repo: str) -> str:
        data = self._get(f"https://api.github.com/repos/{owner}/{repo}/readme")
        content = data.get("content")
        if not content:
            return ""
        try:
            b = base64.b64decode(content)
            return b.decode("utf-8", errors="replace")
        except Exception:
            return ""

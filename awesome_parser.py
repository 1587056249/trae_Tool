import re
from typing import Iterable


_URL_RE = re.compile(r"https?://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)")


def _norm_repo(owner: str, repo: str) -> str:
    return f"{owner}/{repo}"


def extract_github_repos(markdown: str, *, keywords: Iterable[str] | None = None, limit: int = 60) -> list[dict]:
    text = (markdown or "").replace("\r\n", "\n")
    kws = [k.strip().lower() for k in (keywords or []) if (k or "").strip()]

    lines = text.split("\n")
    picked: list[dict] = []
    seen: set[str] = set()

    def line_ok(line: str) -> bool:
        if not kws:
            return True
        s = line.lower()
        return any(k in s for k in kws)

    for line in lines:
        if not line_ok(line):
            continue
        for m in _URL_RE.finditer(line):
            full = _norm_repo(m.group(1), m.group(2))
            if full.lower() == "sindresorhus/awesome":
                continue
            if full in seen:
                continue
            seen.add(full)
            picked.append({"full_name": full, "context": line.strip()[:300]})
            if len(picked) >= limit:
                return picked

    if kws and len(picked) < min(20, limit):
        for m in _URL_RE.finditer(text):
            full = _norm_repo(m.group(1), m.group(2))
            if full.lower() == "sindresorhus/awesome":
                continue
            if full in seen:
                continue
            seen.add(full)
            picked.append({"full_name": full, "context": ""})
            if len(picked) >= limit:
                break

    return picked


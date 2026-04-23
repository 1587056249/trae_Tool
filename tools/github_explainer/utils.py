import re


def parse_repo(s: str) -> tuple[str, str] | None:
    s = (s or "").strip()
    if not s:
        return None

    m = re.search(r"github\.com/([^/\s]+)/([^/\s#?]+)", s, re.IGNORECASE)
    if m:
        return m.group(1), m.group(2)

    if "/" in s and " " not in s:
        owner, repo = s.split("/", 1)
        owner = owner.strip()
        repo = repo.strip()
        if owner and repo:
            return owner, repo

    return None


def clamp_text(s: str, max_len: int) -> str:
    if not s:
        return ""
    if len(s) <= max_len:
        return s
    return s[: max_len - 20] + "\n\n...[truncated]...\n"


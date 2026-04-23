import json
import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class AppConfig:
    github_token: str | None
    openai_api_key: str | None
    openai_base_url: str
    openai_model: str


def _read_local_config() -> dict:
    p = Path(__file__).parent / "config.local.json"
    if not p.exists():
        return {}
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return {}

def write_local_config(data: dict) -> None:
    p = Path(__file__).parent / "config.local.json"
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def load_config() -> AppConfig:
    local = _read_local_config()

    github_token = os.environ.get("GITHUB_TOKEN") or local.get("GITHUB_TOKEN")
    openai_api_key = os.environ.get("OPENAI_API_KEY") or local.get("OPENAI_API_KEY")
    openai_base_url = (
        os.environ.get("OPENAI_BASE_URL")
        or local.get("OPENAI_BASE_URL")
        or "https://api.openai.com/v1"
    )
    openai_model = os.environ.get("OPENAI_MODEL") or local.get("OPENAI_MODEL") or "gpt-4o-mini"

    return AppConfig(
        github_token=github_token,
        openai_api_key=openai_api_key,
        openai_base_url=openai_base_url.rstrip("/"),
        openai_model=openai_model,
    )

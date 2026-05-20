import json
import os
from dataclasses import dataclass
from pathlib import Path


DATA_DIR_ENV = "GITHUB_EXPLAINER_DATA_DIR"


@dataclass(frozen=True)
class AppConfig:
    github_token: str | None
    openai_api_key: str | None
    openai_base_url: str
    openai_model: str


def normalize_base_url(raw: str) -> str:
    """
    将 OpenAI 兼容 Base URL 规范化为：
    - 补全 https://
    - 去掉末尾 /
    - 确保以 /v1 结尾
    """
    u = (raw or "").strip()
    if not u:
        return ""
    if not (u.startswith("http://") or u.startswith("https://")):
        u = "https://" + u
    u = u.rstrip("/")
    if not u.endswith("/v1"):
        u = u + "/v1"
    return u


def _config_path() -> Path:
    """
    优先从环境变量指定的数据目录读取/写入 config.local.json。

    这样桌面版打包后，配置可以长期保存在用户目录（不会因覆盖安装而丢失）。
    """
    data_dir = (os.environ.get(DATA_DIR_ENV) or "").strip()
    if data_dir:
        p = Path(data_dir) / "config.local.json"
        p.parent.mkdir(parents=True, exist_ok=True)
        return p
    return Path(__file__).parent / "config.local.json"


def _read_local_config() -> dict:
    p = _config_path()
    if not p.exists():
        return {}
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return {}

def write_local_config(data: dict) -> None:
    p = _config_path()
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def load_config() -> AppConfig:
    local = _read_local_config()

    github_token = os.environ.get("GITHUB_TOKEN") or local.get("GITHUB_TOKEN")
    openai_api_key = os.environ.get("OPENAI_API_KEY") or local.get("OPENAI_API_KEY")
    openai_base_url = normalize_base_url(
        os.environ.get("OPENAI_BASE_URL")
        or local.get("OPENAI_BASE_URL")
        or "https://api.openai.com/v1"
    )
    openai_model = os.environ.get("OPENAI_MODEL") or local.get("OPENAI_MODEL") or "gpt-4o-mini"

    return AppConfig(
        github_token=github_token,
        openai_api_key=openai_api_key,
        openai_base_url=openai_base_url,
        openai_model=openai_model,
    )

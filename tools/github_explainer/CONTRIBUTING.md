# Contributing

## Development

建议使用 Python 3.10+。

```bash
cd github_explainer
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\python -m uvicorn app:app --reload --port 8787
```

打开：http://127.0.0.1:8787

## Configuration

配置方式二选一：
- 环境变量：`GITHUB_TOKEN` / `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `OPENAI_MODEL`
- 本地文件：`config.local.json`（可通过 `/settings` 页面写入）

注意：`config.local.json` 不应提交到仓库。

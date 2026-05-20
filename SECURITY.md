# Security Policy

## Reporting a Vulnerability

如果你发现了安全问题（例如：Token 泄露、任意文件读写、命令执行等），请不要公开提交 Issue。

请通过私下渠道联系维护者，并提供：
- 复现步骤
- 影响范围（能拿到什么数据 / 能做什么操作）
- 建议的修复方向（如果有）

## Sensitive Data

本项目不会把密钥写入代码仓库。

以下文件/目录包含或可能包含敏感信息或本地数据，默认应被忽略（不会提交）：
- `config.local.json`（包含 GitHub Token / LLM Key）
- `data/`（本地缓存数据库）
- `.venv/`（虚拟环境）

# GitHub 项目解释器（本机版）

目标：输入仓库链接或模糊关键词，输出中文“这项目能做什么 / 是否建议下载 / 为什么”的结论式报告，用来筛选开源项目，避免踩坑。

## 功能

- 热门榜单（近似 Trending）：按语言筛选“近 7 天新项目的高 star”列表
- 搜索：输入关键词返回候选仓库列表
- 报告：对指定仓库生成中文结论（推荐/谨慎/不建议）+ 能做什么 + 使用场景 + 风险点
- 缓存：同一个仓库同一个 commit 不重复生成报告
- 收藏：收藏仓库，方便后续回看与生成报告

## 启动（Windows / macOS / Linux）

1) 创建虚拟环境并安装依赖

```bash
cd github_explainer
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
```

2) 配置（两种方式二选一）

方式 A：环境变量（PowerShell）

```powershell
$env:GITHUB_TOKEN="你的 GitHub Token"
$env:OPENAI_API_KEY="你的 OpenAI 兼容 Key"
$env:OPENAI_BASE_URL="https://api.openai.com/v1"
$env:OPENAI_MODEL="gpt-4o-mini"
```

方式 B：本地配置文件

把 `config.local.json.example` 复制为 `config.local.json` 并填写（不要提交到 GitHub）：

```json
{
  "GITHUB_TOKEN": "xxxx",
  "OPENAI_API_KEY": "xxxx",
  "OPENAI_BASE_URL": "https://api.openai.com/v1",
  "OPENAI_MODEL": "gpt-4o-mini"
}
```

也可以在页面 `http://127.0.0.1:8787/settings` 里填写并保存到 `config.local.json`。

说明：环境变量（如果设置了）会覆盖 `config.local.json`。

3) 启动

```bash
.\.venv\Scripts\python -m uvicorn app:app --reload --port 8787
```

打开：http://127.0.0.1:8787

### 一键启动（Windows）

- 双击 `start_web.cmd`：自动启动本地服务并打开浏览器
- 双击 `stop_web.cmd`：停止本地服务（释放 8787 端口）

## 说明

- 该工具只做信息拉取与解释，不做仓库下载/克隆操作
- 不要把 Token 写进代码或提交到仓库
- `GitHub Token` 可选但强烈建议配置：不登录也能用，但公共 API 限流很低
- 本地数据存储在 `data/cache.db`（SQLite）
  - 报告缓存：同一仓库同一 commit 不会重复调用 LLM
  - 收藏列表：用于回看你收藏过的仓库
  - 想清空本地数据：删除 `data/` 目录即可（运行时会自动重建）

## 部署说明

该项目是 FastAPI Web 服务：
- GitHub Pages 只能托管静态页面，无法直接运行本项目
- 如需公网可访问，需要部署到 Render/Fly.io/Railway/自建服务器等

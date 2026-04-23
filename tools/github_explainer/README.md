# GitHub 项目解释器（本机版）

目标：输入仓库链接或模糊关键词，输出中文“这项目能做什么 / 是否建议下载 / 为什么”的结论式报告，用来筛选开源项目，避免踩坑。

## 功能

- 热门榜单（近似 Trending）：按语言筛选“近 7 天新项目的高 star”列表
- 搜索：输入关键词返回候选仓库列表
- 报告：对指定仓库生成中文结论（推荐/谨慎/不建议）+ 能做什么 + 使用场景 + 风险点
- 缓存：同一个仓库同一个 commit 不重复生成报告

## 启动（Windows / macOS / Linux）

1) 创建虚拟环境并安装依赖

```bash
cd github_explainer
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
```

2) 配置环境变量（PowerShell）

```powershell
$env:GITHUB_TOKEN="你的 GitHub Token"
$env:OPENAI_API_KEY="你的 OpenAI 兼容 Key"
$env:OPENAI_BASE_URL="https://api.openai.com/v1"
$env:OPENAI_MODEL="gpt-4o-mini"
```

也可以在本目录创建 `config.local.json`（不要提交到 GitHub），写法示例：

```json
{
  "GITHUB_TOKEN": "xxxx",
  "OPENAI_API_KEY": "xxxx",
  "OPENAI_BASE_URL": "https://api.openai.com/v1",
  "OPENAI_MODEL": "gpt-4o-mini"
}
```

3) 启动

```bash
.\.venv\Scripts\python -m uvicorn app:app --reload --port 8787
```

打开：http://127.0.0.1:8787

## 说明

- 该工具只做信息拉取与解释，不做仓库下载/克隆操作
- 不要把 Token 写进代码或提交到仓库

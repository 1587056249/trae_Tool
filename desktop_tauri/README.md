# GitHub 项目解释器（桌面版 - Tauri）

## 目录说明
- 本目录是桌面壳（Tauri + WebView）
- 后端仍然复用上级目录的 FastAPI 项目，通过 PyInstaller 打包成 `backend.exe` 后由桌面壳拉起

## 依赖
- Node.js + npm
- Rust 工具链（cargo/rustc）

> 若你是按我这里的流程装的 Rust，并且装在 `d:\Trae\.rust\...`，在命令行里需要把 `d:\Trae\.rust\cargo\bin` 加到 PATH 后再运行 tauri 命令。

## 开发运行（桌面窗口 + 自动启动后端）
在本目录执行：

```powershell
npm install
npm run dev:tauri
```

说明：
- `tauri dev` 会先执行 `beforeDevCommand`：`npm run build:backend && npm run dev`
  - `build:backend` 会用 PyInstaller 重新打包后端并复制到 `src-tauri/resources/backend/`
  - `npm run dev` 启动 Vite（只是一个“启动中”页面）
- 桌面壳会启动 `src-tauri/resources/backend/github_explainer_backend.exe`，读取 stdout 的 `PORT=xxxx`，然后跳转到后端页面

## 打包发布（生成可双击的 exe）
```powershell
npm run build:tauri
```

## 数据持久化位置
桌面版会把数据写到系统用户数据目录（AppData）下的 `github_explainer` 子目录：
- SQLite：`cache.db`
- 配置：`config.local.json`

后端通过环境变量 `GITHUB_EXPLAINER_DATA_DIR` 来确定目录（由桌面壳传入）。


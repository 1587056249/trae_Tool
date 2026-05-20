# GitHub 项目解释器：榜单 Tabs / 刷新逻辑 / 报告标记（实施计划）

日期：2026-05-08  
基于设计稿：`docs/superpowers/specs/2026-05-08-ui-tabs-refresh-report-marking-design.md`

> 本计划只改源码，不进行重新打包；桌面版如需生效，后续再单独触发 PyInstaller/Tauri 打包流程。

---

## 0. 目标回顾（本轮要交付）

1) 顶部“榜单类型”改为横向 Tabs（固定在菜单栏），包含：  
   - 近7天新项目 / 月度新项目 / 月度活跃榜 / 总榜单 / 热门项目更新榜单（新增）
2) 筛选区仅保留：搜索框 + 语言下拉（移除 topic 输入框）
3) 收藏/取消收藏不整页刷新：仅更新按钮状态 + 右侧收藏信息局部刷新
4) 报告生成成功后：列表卡片显示“已生成”并禁用重复生成（按 repo 粒度）

---

## 1. 代码改动清单

### 1.1 后端：新增 view=hot_updates（热门项目更新榜单）

文件：
- `app.py`
- （可选）`github_client.py`

步骤：
1) 在 `index()` 中增加 `elif view == "hot_updates"` 分支  
2) 调用 GitHub 搜索：
   - 基于 pushed 时间窗口（近 7 天）
   - 叠加 language（如果用户选择）
   - 排序仍按 stars（复用现有 `search_repositories`）
3) UI 文案在模板中加入该榜单说明

验收：
- `/` 上点击 Tabs 的“热门项目更新榜单”能够正确展示列表

---

### 1.2 前端：把 “榜单类型 select” 改成 Tabs

文件：
- `templates/index.html`

步骤：
1) 顶部菜单栏加入 tabs 容器，基于当前 `view` 高亮
2) tabs 使用 `<a href="/?view=...&language=...">` 驱动切换（不携带 `q`，避免与搜索混淆）
3) 移除 form 内的 view 下拉

验收：
- Tabs 横向点击可切换（整页刷新可接受）
- URL 的 `view=` 与高亮状态一致

---

### 1.3 前端：筛选区只保留搜索框 + 语言下拉

文件：
- `templates/index.html`

步骤：
1) 删除 topic 输入框
2) 表单仅提交 `q`（可选）与 `language`（可选）

验收：
- 页面不再出现 topic 输入框

---

### 1.4 后端/缓存：报告“已生成”状态（按 repo 粒度）

文件：
- `cache.py`
- `app.py`
- `templates/index.html`

步骤：
1) `cache.py` 新增方法：
   - `has_any_report(repo_full_name) -> bool`：`select 1 from reports where repo_full_name=? limit 1`
   - （可选）`has_any_reports(repos: list[str]) -> set[str]` 批量查询（IN）
2) `app.py` 的 `index()` 在渲染 items 时计算 `has_report_keys`（lowercase repo_full_name 集合），传给模板
3) 模板中：
   - 若某 repo 已生成：显示“已生成”徽章
   - “生成报告”按钮显示为禁用（或替换为已生成）
4) 当用户点击“生成报告”并成功返回时，前端立即把该 repo 标记为已生成（无需刷新）

验收：
- 生成报告成功后，该卡片显示“已生成”，按钮不可重复点击
- 刷新页面后该状态仍可正确显示

---

### 1.5 收藏不刷新：改为局部更新

文件：
- `templates/index.html`
- `app.py`（如需补充接口）

步骤：
1) 在前端绑定 `.toggleSave` 点击事件，调用 `POST /api/toggle_save`
2) 成功后：
   - 更新按钮文案与 data-saved
   - 更新顶部收藏数（`#savedCount` 与 `#savedCount2`）
   - 调用 `GET /api/favorites/snapshot` 局部刷新右侧面板（或复用页面已有的“渲染收藏面板”函数）
3) 确保不触发 `location.reload()` 或 `window.location = ...`

验收：
- 点击收藏/取消收藏不会整页刷新，列表不跳动
- 右侧收藏面板及计数正确更新

---

## 2. 本地验证步骤

1) 启动服务（示例）：
```powershell
.\.venv\Scripts\python -m uvicorn app:app --host 127.0.0.1 --port 8787
```

2) 打开：
- `http://127.0.0.1:8787/`

3) 手工验收：
- Tabs 切换 5 个榜单是否正常
- 搜索 + 语言筛选是否生效
- 收藏/取消收藏是否无刷新且计数正确
- 生成报告后是否出现“已生成”且不可重复点击

---

## 3. 回滚策略

- UI 层（`templates/index.html`）如出现问题，可先恢复为“下拉 + topic 输入框 + 刷新”版本。
- 后端新增的 view 与报告状态接口/函数均为增量，不影响已有接口；可按提交粒度回滚。


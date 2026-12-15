# `@rossy/desktop`

基于 **Tauri 2 + React 19 + Vite + Tailwind CSS v4 + React Flow** 的 Rossy 原生桌面端。

## 已实现功能
- **双轨 Workflow 画布**：研发节点（Git Worktree 状态、单测状态、冲突红黄灯）与非研发节点（L3 高自主标记、交付物引用）同画布协同；状态全自动推导，拖拽位置自动持久化。
- **右侧实时协作抽屉**：`Request` / `Comment` 发布、多 Agent 静默归属研判触发、**唯一统一澄清卡（一键拆分指派 + 离线成员兜底提示）**、以及双轨完工演示按钮。
- **个人待确认草稿（Owner-Private Pre-Flight）**：服务端严格按成员身份隔离；展示客观完工证据、Agent 发前私密提问、可编辑 `Reply` 与下游 `Request` 草稿，一键确认并发布。
- **Worktree 冲突雷达**：Tauri Rust 原生扫描本机 `git worktree list` 与 `git status`，实时上报并高亮跨成员热点文件冲突，支持一键发起协调 Request。
- **本机 Agent 桥接中心**：自动检测并一键写入 **Codex / Antigravity / WorkBuddy / OpenClaw / LangGraph** 的 MCP 配置与通用 `rossy-collab/SKILL.md`；支持 Webhook 绑定与 Tier-1 轻量初筛设置。
- **系统托盘与原生通知**：仅在统一澄清、待确认草稿、热点文件冲突这 3 类需要人类介入的节点触发原生 macOS 通知。

## 常用命令
```bash
# 前端开发预览
npm run dev

# 构建前端静态资源
npm run build

# 启动 Tauri 2 开发模式（确保 ~/.cargo/bin 在 PATH 中）
npm run tauri -- dev

# 打包原生 macOS Rossy.app
npm run tauri -- build --bundles app
```

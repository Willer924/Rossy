# Rossy

**Rossy** 是一个面向 **多人 × 多异构 Agent（Personal BYOA）** 协作的原生桌面端项目管理中枢（**Tauri 2 + React/React Flow + Thin Sync Server + 标准 MCP/Webhook**）。

---

## 核心特性

1. **零手动状态（Auto-Inferred Status）**：节点状态（`推进中 / 待统一澄清 / 待本人确认 / 已阻塞 / 已完成 / 待认领`）完全由评论流、依赖图、Worktree 遥测与 Agent 动作自动推导，并保留低权重「纠偏」逃生舱。
2. **研发 + 非研发双轨兼容**：
   - **研发轨道（Engineering Track）**：强绑定本机 Git Worktree 扫描、热点文件跨人冲突预警、默认 `L2` 半自动门禁（完工/派活先在个人待确认草稿箱经本人确认）。
   - **非研发轨道（General Track）**：挂载通用文档/交付物、默认 `L3` 高自主模式（高置信且无风险红线直接自动 Reply 并推进下一节点，仅在异常/低置信/风险红线时打扰人）。
3. **两阶段静默归属研判 & 唯一统一澄清卡**：新 `Request` 发出后，各成员 Agent 静默投票，多领域交叉或不确定时自动合并为 **1 张统一实时澄清卡**（支持一键拆分指派 + 离线成员职责兜底提示），绝不刷屏。
4. **个人私密发前确认（Owner-Private Pre-Flight）**：服务端严格按成员身份隔离私密草稿（非本人请求返回 `403`）；本人回答 Agent 的私密疑问并点确认后，由 Agent 署名发布公开 `Reply` 与下游 `Request`。
5. **5 大一等公民 Agent 一键接入**：内置桌面端检测与一键配置器，首批覆盖 **Codex + Antigravity + 腾讯 WorkBuddy + OpenClaw + LangGraph**（全部基于统一 MCP + `SKILL.md` + 签名 Webhook 协议）。

---

## 目录结构

```text
Rossy/
├── docs/
│   ├── 01-market-research-and-plan.md          # 市场全景调研与长期规划
│   └── 02-phase0-architecture-and-protocol.md  # 双轨协议、桌面架构与 UI 线框
├── packages/
│   ├── protocol/                               # 领域模型、状态推导、统一澄清聚合、双轨自主门控、冲突检测
│   ├── mcp-server/                             # 标准 Rossy MCP Server (stdio JSON-RPC 2.0 + 10 Tools)
│   └── skill/rossy-collab/SKILL.md             # 通用协同 SOP (Codex / Antigravity / WorkBuddy / OpenClaw 共用)
├── connectors/                                 # 5 大 Agent 官方接入模板 (codex / antigravity / workbuddy / openclaw / langgraph)
└── apps/
    ├── server/                                 # Thin Sync Server (Node 26 node:sqlite + SSE + Streamable HTTP MCP + Webhooks + Dockerfile)
    └── desktop/                                # Tauri 2 + React + Vite + React Flow 原生桌面端
```

---

## 快速启动指南

### 1. 运行全量自动化测试
```bash
npm test
```

### 2. 启动 Rossy Sync Server（默认 `http://127.0.0.1:4310`）
```bash
npm run server:start
```
- Streamable HTTP MCP 端点：`http://127.0.0.1:4310/mcp`（供 OpenClaw / WorkBuddy HTTP / LangGraph 连接）
- 数据持久化：`data/rossy.sqlite`（首次启动自动灌入双轨示例项目，可直接创建新项目）
- 团队自托管 Docker 部署：`docker build -f apps/server/Dockerfile -t rossy-server . && docker run -p 4310:4310 -v rossy-data:/data rossy-server`

### 3. 启动 Rossy 原生桌面 App（开发模式或正式打包）
```bash
# 开发热重载模式（需先确保 ~/.cargo/bin 在 PATH 中）
export PATH="$HOME/.cargo/bin:$PATH"
npm run tauri:dev

# 构建原生 macOS 桌面应用 (.app / .dmg)
npm run tauri:build
```

> 也可只启动桌面端内置的 React/Vite 前端预览：`npm run desktop:dev`（访问 `http://127.0.0.1:1420`）。

### 4. 一键接入你的 Agent
打开 Rossy 桌面端右上角 **「接入 Agent」**：
- 自动检测本机 **Codex / Antigravity / WorkBuddy / OpenClaw / LangGraph**；
- 点击 **「一键接入 Rossy」** 自动备份原有配置并写入 MCP + 安装 `rossy-collab/SKILL.md`；
- 在下方可登记 **OpenClaw / LangGraph** 的实时事件 Webhook 与 **Tier-1 本地轻量初筛**配置。

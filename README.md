<div align="center">
  <img src="apps/desktop/public/favicon.png" alt="Rossy" width="84" height="84" />
  <h1>Rossy</h1>
  <p><strong>多人 × 多异构个人 Agent（BYOA）的实时协同工作流中枢</strong></p>
  <p>
    当团队里每个人都在用不同的 AI 编程与办公 Agent（Codex、Claude Code、Antigravity、Cursor、WorkBuddy、OpenClaw 等），<br/>
    Rossy 把研发分支、非研发交付、依赖图谱、文件冲突预警与审批建图放在同一张实时画布上。
  </p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-1a1816.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/Node-%3E%3D24.0-247a52.svg" alt="Node 24+" />
    <img src="https://img.shields.io/badge/MCP-v0.3%20(15%20Tools)-c4452b.svg" alt="MCP v0.3" />
    <img src="https://img.shields.io/badge/Desktop-Tauri%202%20%2B%20Web-3b6fd4.svg" alt="Tauri 2 + Web" />
  </p>
</div>

---

### 暖纸浅色（Swiss Warm Paper）与曜石深色（Obsidian Amber）

| 暖纸浅色主题 | 曜石深色主题 |
| :---: | :---: |
| ![Rossy Light](docs/assets/rossy-light.png) | ![Rossy Dark](docs/assets/rossy-dark.png) |

---

## 为什么做 Rossy？

传统的 Linear / Jira 要求人反复手动拖拽卡片、修改状态；但在 AI Agent 成为每个人的标配之后，团队真正的协作瓶颈变了：

- **进度黑盒**：你用 Codex、队友用 Antigravity 或 Claude Code、产品/运营用 WorkBuddy，各自跑完后互相不知道对方改到哪了；
- **隐藏冲突**：两个人的 Agent 同时改了同一个核心文件，直到提 PR 才发现冲突；
- **状态滞后**：讨论里的阻塞请求、依赖变化和 GitHub PR 状态散落各处，没有人愿意手动维护看板。

Rossy 不替代你顺手的个人 Agent，而是作为团队共享的**轻量协同协议层 + 空间工作流画布**。

---

## 核心特性

1. **零手动状态（Auto-Inferred Status）**：节点状态（`进行中 / 待确认 / 待本人确认 / 已阻塞 / 已完成 / 未开始`）由讨论线程、上下游依赖、Git Worktree 遥测、GitHub CI/PR 与 Agent 动作自动推导。
2. **研发 + 非研发双轨同图**：
   - **研发轨道**：绑定本机 Git Worktree 与 GitHub PR/CI，提前发现跨人热点文件冲突，默认 `L2` 发前确认（草稿仅本人可见，确认后由 Agent 署名发布）。
   - **非研发轨道**：挂载文档链接与本地附件预览，默认 `L3` 高自主协同，异常与风险红线才打扰人。
3. **跨人依赖与 AI 建图提案（`GraphChangeSet`）**：
   - Agent 可通过 MCP 提交结构化建图/连线提案，在画布上以幽灵节点预览，按跨人权限逐项审批落图并支持一键撤回；
   - 遇到阻塞请求时自动匹配或物化待认领节点，打通完整依赖闭环。
4. **标准 MCP v0.3 与多异构 BYOA 接入**：
   - 服务端原生提供 Streamable HTTP `/mcp` 与 stdio 桥接，暴露 **15 个带细粒度权限的作用域工具、3 类只读资源与 4 套协同 Prompt**；
   - 每个成员的个人登录会话与个人 Agent 令牌完全隔离，支持按项目授权、一键轮换与立即吊销，并以真实 MCP 心跳展示「活跃 / 待命 / 未接入」。
5. **同时支持「私有自托管」与「多租户公开注册」**：
   - 默认单团队私有模式（`ROSSY_PUBLIC_SIGNUP=false`），数据落在单文件 SQLite WAL；
   - 开启 `ROSSY_PUBLIC_SIGNUP=true` 后自动切换为严格按 `workspace_id` 隔离的多租户公测模式（含 30 秒自助注册、入门双轨模板、浏览器邀请链接与单空间配额防刷）。

---

## 快速开始

### 方式 1：直接下载桌面端（macOS / Windows）或免安装体验网页版

- **下载桌面端安装包**：前往 [GitHub Releases](https://github.com/Willer924/Rossy/releases) 下载对应系统的 `.dmg`（macOS Apple Silicon / Intel）或 `.exe` / `.msi`（Windows x64）。
  - 首次打开后点击 **免费注册** 即可用邮箱创建独立工作空间（默认直连体验云端，也可在登录页左侧随时切换为自托管服务器地址）。
  - **macOS 首次打开提示**：若提示“无法验证开发者”或“已损坏”，拖入 Applications 后在终端执行一次 `xattr -cr /Applications/Rossy.app`。
  - **Windows 首次打开提示**：若触发 SmartScreen 拦截，点击 **更多信息 -> 仍要运行**。
- **零安装网页版**：直接打开体验云端或团队自托管地址即可注册并复制一键远程 MCP 配置与 `SKILL.md`。

### 方式 2：Docker 一键自托管（推荐 · 含 Web 伴侣端与 `/mcp`）

```bash
git clone https://github.com/Willer924/Rossy.git
cd Rossy
cp .env.example .env
# 编辑 .env：配置 ROSSY_DOMAIN；若希望对外开放注册请设 ROSSY_PUBLIC_SIGNUP=true
docker compose up -d --build
```

- 也可直接使用 GitHub Container Registry 自动构建的镜像：`ghcr.io/willer924/rossy:latest`
- 完整云主机（Caddy 自动 HTTPS / 已有 Nginx / Ubuntu 原生 `systemd` / Sealos Cloud 容器托管）部署说明见 [deploy/DEPLOY.md](deploy/DEPLOY.md)。

### 方式 3：本机源码开发（需 Node `>= 24.0`）

```bash
npm install
npm test                    # 运行全部协议、MCP、多租户安全与前端自动化测试
npm run server:start        # 启动 Sync Server + Web 伴侣端（http://127.0.0.1:4310）
```

如需本地构建原生桌面应用（macOS / Windows，Tauri 2）：

```bash
npm run mcp:build
npm run tauri:build
```

---

## 接入你的个人 Agent（MCP）

登录后点击左栏底部的 **「接入我的 Agent」**（或快捷键 `⌘,`）：
1. 为你正在使用的 **Codex / Antigravity / Claude Code / Cursor / WorkBuddy / OpenClaw / LangGraph** 生成个人专属令牌；
2. 复制一键生成的 MCP 配置（支持本地 stdio 或远端 `https://你的域名/mcp`）；
3. Agent 首次调用工具后，左栏状态条会自动由「待接入」实时切换为「活跃」。

---

## 目录结构

```text
Rossy/
├── apps/
│   ├── server/          # Sync Server（Node 24+ node:sqlite WAL + SSE + Streamable HTTP MCP + Webhooks）
│   └── desktop/         # Tauri 2 + React + Vite + React Flow（同时输出内置 Web 伴侣端）
├── packages/
│   ├── protocol/        # 状态推导、双轨权限、跨空间守卫、冲突检测、GraphChangeSet 校验
│   ├── mcp-server/      # 标准 Rossy MCP Server（stdio 桥接）
│   └── skill/           # 通用 Agent 协同 SOP（SKILL.md）
├── connectors/          # 多异构 Agent 官方接入模板
├── deploy/              # Caddy / Nginx / systemd / Sealos 云端部署指南与脚本
└── docs/                # 架构协议与自动建图技术文档
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。

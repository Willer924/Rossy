<div align="center">
  <img src="apps/desktop/public/favicon.png" alt="Rossy" width="84" height="84" />
  <h1>Rossy</h1>
  <p><strong>多人 × 多异构个人 Agent（BYOA）的实时协同工作流与零复制文档交接中枢</strong></p>
  <p>
    当团队里每个人都在用不同的 AI 编程与办公 Agent（Antigravity、Codex、WorkBuddy、Claude Code、Cursor、OpenClaw 等），<br/>
    Rossy 把 <strong>本人同意后零复制直读文档交接</strong>、<strong>AI 幽灵建图提案</strong>、<strong>双轨实时依赖画布</strong> 与 <strong>群机器人推送</strong> 收拢在同一个空间工作台里。
  </p>
  <p>
    <a href="https://getrossy.me"><img src="https://img.shields.io/badge/Live%20Cloud-https%3A%2F%2Fgetrossy.me-247a52.svg" alt="Live Cloud" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-1a1816.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/Node-%3E%3D24.0-247a52.svg" alt="Node 24+" />
    <img src="https://img.shields.io/badge/MCP-v0.5%20(17%20Tools)-c4452b.svg" alt="MCP v0.5" />
    <img src="https://img.shields.io/badge/Plugins-Antigravity%20%7C%20Codex%20%7C%20WorkBuddy%20%7C%20Claude-3b6fd4.svg" alt="Multi-Client Plugins" />
    <img src="https://img.shields.io/badge/Desktop-Tauri%202%20%2B%20Web-1a1816.svg" alt="Tauri 2 + Web" />
  </p>
</div>

---

### 45 秒核心闭环（点一次「同意」，个人 Agent 零复制直读交接文档）

> **闭环三幕**：① 上游队友（或其 Agent）在 Rossy 发布交接文档 → ② 下游成员点击 **同意并推给 Agent** → ③ 切回自己的 Antigravity / Codex / WorkBuddy / Claude Code 发任意一句消息，Hook 自动把完整规范正文注入上下文，Rossy 界面实时亮起 **绿色已读回执**（无需任何手动复制粘贴）。
>
> *(待录制并替换为 45 秒端到端 GIF / 视频：`docs/assets/rossy-handoff-demo.gif`)*

### 暖纸浅色（Swiss Warm Paper）与曜石深色（Obsidian Amber）

| 暖纸浅色主题 | 曜石深色主题 |
| :---: | :---: |
| ![Rossy Light](docs/assets/rossy-light.png) | ![Rossy Dark](docs/assets/rossy-dark.png) |

---

## 为什么做 Rossy？

传统的 Linear / Jira 要求人反复手动拖拽卡片、修改状态；而在个人 AI Agent 成为每个人的标配之后，小团队真正的协作摩擦已经变了：

- **交接靠复制粘贴**：产品用 WorkBuddy 写完规范文档、研发用 Codex 或 Antigravity 写代码，每次交接都要人手动复制 Prompt 和文档丢给各自 AI；
- **进度黑盒与隐藏冲突**：每个人的 Agent 各自在本地跑，互相不知道改到哪、是否同时动了同一个核心文件，直到提 PR 才发现冲突；
- **状态滞后与建图繁琐**：阻塞请求、依赖变化和 GitHub PR 状态散落在聊天记录里，没人愿意手动维护看板。

Rossy **不替代你顺手的个人 Agent**，也不把团队绑死在单一模型上，而是作为团队共享的 **轻量协同协议层 + 空间工作流画布**。

---

## 核心特性

1. **AI 文档交接 + 本人同意后零复制自动注入（Consent-First Hook Plugins）**
   - 上游成员或 Agent 通过 `rossy_publish_artifact` 发布带版本管理（`v1 / v2`）的 Markdown 交接文档后，系统按依赖边自动投递给下游负责人；
   - **严格的人类同意边界**：未获本人点击 **同意并推给 Agent** 前，Hook 与 MCP 绝不泄露正文内容；点击同意后，**Antigravity（`PreInvocation`）、Codex / WorkBuddy / Claude Code（`UserPromptSubmit`）** 插件会在下一次对话自动注入完整正文，并实时回写绿色已读回执（`已由 <Agent> 读取`）。
2. **一行命令装齐插件 + 单人「模拟队友」演练**
   - Web 与桌面端设置页直接生成专属一行安装命令（支持 macOS / Linux / Windows PowerShell），10 秒装齐 **MCP + Skill + 零复制 Hook**；
   - 新工作空间内置顶部 **3 步新手引导条** 与 **一键模拟队友交接演练**（以演示队友身份发来真实规范文档与幽灵建图提案，单人即可跑通全闭环，并支持一键清理全部演示数据）。
3. **跨人依赖与 AI 幽灵建图提案（`GraphChangeSet`）**
   - Agent 可通过 MCP 提交结构化建图/连线提案，在画布上以幽灵节点预览，按跨人权限逐项审批落图并支持一键撤回；
   - 遇到阻塞请求时自动匹配或物化待认领节点，打通完整依赖闭环。
4. **零手动状态 + 研发/非研发双轨同图 + 清爽三栏右侧栏**
   - 节点状态（`进行中 / 待确认 / 待本人确认 / 已阻塞 / 已完成 / 未开始`）由讨论线程、上下游依赖、Git Worktree 遥测、GitHub PR/CI 与 Agent 动作自动推导；
   - 右侧栏聚焦为 **讨论 / 文档 / 详情** 三页签与按需展开输入区，上游交接文档与版本演进一目了然。
5. **飞书 / 钉钉 / 企业微信 / Slack 群机器人实时推送**
   - 项目级配置多通道群机器人 Webhook，原生适配 **飞书交互卡片（支持加签）、钉钉 Markdown（支持加签）、企业微信 Markdown、Slack Block Kit**；
   - 针对 **新协作请求 / AI 交接文档 / 待确认建图提案** 自动推送带节点直达链接的提醒（内置 SSRF 校验，且仅限小组可见的私密节点绝不外泄至公共群）。
6. **私有自托管 & 多租户公测双模式 · 数据主权在你手里**
   - 默认单团队私有模式（`ROSSY_PUBLIC_SIGNUP=false`），全部数据落在单文件 SQLite WAL；
   - 开启 `ROSSY_PUBLIC_SIGNUP=true` 后自动切换为严格按 `workspace_id` 隔离的多租户公测模式；所有个人 Agent 令牌均按成员隔离，支持细粒度权限开关、一键轮换与立即吊销。

---

## 快速开始

### 方式 1：推荐路径 — 45 秒跑通 Web 体验 + 个人 Agent 插件

1. 直接打开公测体验云端 **[https://getrossy.me](https://getrossy.me)**（或下载 [GitHub Releases](https://github.com/Willer924/Rossy/releases) 中的 macOS / Windows 桌面端）30 秒完成邮箱注册；
2. 点击顶部引导条的 **1. 接入个人 Agent**，选择你正在使用的客户端，复制专属一行安装命令在终端执行：

| 客户端 | 支持能力 | 一行安装命令模板（推荐在设置页一键生成含令牌命令） |
| :--- | :--- | :--- |
| **Antigravity** | MCP + Skill + `PreInvocation` 自动注入 Hook | `curl -sS <SERVER>/api/v1/plugins/install-rossy-plugin.mjs -o /tmp/install-rossy-plugin.mjs && node /tmp/install-rossy-plugin.mjs --client antigravity` |
| **Codex Desktop / CLI** | MCP + Skill + `UserPromptSubmit` 自动注入 Hook | `... --client codex` |
| **WorkBuddy Desktop** | MCP + Skill + `UserPromptSubmit` 自动注入 Hook | Windows PowerShell：`curl.exe -sS <SERVER>/api/v1/plugins/install-rossy-plugin.mjs -o "$env:TEMP\install-rossy-plugin.mjs" ; node "$env:TEMP\install-rossy-plugin.mjs" --client workbuddy` |
| **Claude Code** | MCP + Skill + `UserPromptSubmit` 自动注入 Hook | `... --client claude` |

3. 点击引导条的 **2. 体验模拟队友交接**，在画布点击 **同意并推给 Agent**，切回你的 Agent 说一句「看看刚才交接的规范文档」，当场验收零复制直读与幽灵建图落图！

> **桌面端进阶增强**（[GitHub Releases](https://github.com/Willer924/Rossy/releases)）：在 Web 全部能力之上，额外提供 **本机 Git Worktree 实时冲突雷达**、**本机无头 CLI 执行闭环（`agy` / `codex` / `claude`）** 与系统托盘通知。
> - macOS 未签名安装包首次打开可执行：`xattr -cr /Applications/Rossy.app`
> - Windows SmartScreen 提示时点击 **更多信息 -> 仍要运行**

### 方式 2：Docker 一键自托管（推荐 · 数据完全落在你自己的服务器）

```bash
git clone https://github.com/Willer924/Rossy.git
cd Rossy
cp .env.example .env
# 编辑 .env：配置 ROSSY_DOMAIN 与 ROSSY_PUBLIC_URL；如需对外开放注册设 ROSSY_PUBLIC_SIGNUP=true
docker compose up -d --build
```

- 也可直接使用 GitHub Container Registry 自动构建镜像：`ghcr.io/willer924/rossy:latest`
- 完整云主机（Caddy 自动 HTTPS / 已有 Nginx / Ubuntu 原生 `systemd` / Sealos Cloud）部署说明见 [deploy/DEPLOY.md](deploy/DEPLOY.md)。

### 方式 3：本机源码开发（需 Node `>= 24.0`）

```bash
npm install
npm test                    # 运行协议、MCP、插件 Hook、群机器人与多租户安全全量测试
npm run mcp:build           # 构建 rossy-mcp.mjs 与 rossy-hook.mjs
npm run server:start        # 启动 Sync Server + Web 伴侣端（http://127.0.0.1:4310）
```

如需本地构建原生桌面应用（macOS / Windows，Tauri 2）：

```bash
npm run mcp:build
npm run tauri:build
```

---

## 目录结构

```text
Rossy/
├── apps/
│   ├── server/          # Sync Server（Node 24+ node:sqlite WAL + SSE + Streamable HTTP MCP + 群机器人推送）
│   └── desktop/         # Tauri 2 + React + Vite + React Flow（同时输出内置 Web 伴侣端）
├── packages/
│   ├── protocol/        # 状态推导、双轨权限、跨空间守卫、冲突检测、GraphChangeSet 校验
│   ├── mcp-server/      # 标准 Rossy MCP Server（17 Tools）与零复制 Hook Runner（rossy-hook.mjs）
│   ├── plugins/         # Antigravity / Codex / WorkBuddy / Claude Code 插件模板与跨平台安装器
│   └── skill/           # 通用 Agent 协同 SOP（SKILL.md v0.5）
├── connectors/          # 多异构 Agent 接入模板（OpenClaw / LangGraph 等）
├── deploy/              # Caddy / Nginx / systemd / Sealos 云端部署指南与脚本
└── docs/                # 架构协议与自动建图技术文档
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。

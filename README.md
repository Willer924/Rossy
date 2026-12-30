<p align="right"><a href="README_EN.md">English</a> | <strong>简体中文</strong></p>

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
    <a href="https://github.com/Willer924/Rossy/releases/tag/v0.1.0-beta.5"><img src="https://img.shields.io/badge/Release-v0.1.0--beta.5-3b6fd4.svg" alt="Release v0.1.0-beta.5" /></a>
    <img src="https://img.shields.io/badge/Node-%3E%3D24.0-247a52.svg" alt="Node 24+" />
    <img src="https://img.shields.io/badge/MCP-v0.7%20(27%20Tools)-c4452b.svg" alt="MCP v0.7 (27 Tools)" />
    <img src="https://img.shields.io/badge/IM%20Bridge-Feishu%20%7C%20DingTalk%20%7C%20WeCom-247a52.svg" alt="Bidirectional IM Bridge" />
    <img src="https://img.shields.io/badge/Plugins-Antigravity%20%7C%20Codex%20%7C%20WorkBuddy%20%7C%20Claude-3b6fd4.svg" alt="Multi-Client Plugins" />
    <img src="https://img.shields.io/badge/Desktop-macOS%20%2B%20Windows%20(Tauri%202)%20%2B%20Web-1a1816.svg" alt="Tauri 2 + Web" />
  </p>
</div>

---

### 31 秒双人异构 AI 实时接力实录（Alice · Antigravity × Bob · Codex）

<div align="center">
  <img src="docs/assets/rossy-handoff-demo.gif" alt="Rossy 多人多异构 Agent 同屏实时协作演示（Antigravity × Codex）" width="920" />
  <p><sub>全流程真实双账号分屏实录（<a href="docs/assets/rossy-handoff-demo.mp4">下载 1600×900 高清英文版 MP4 原片，31s · 3.0 MB</a>）：<strong>① 后端 Alice 的 Antigravity</strong> 调用 MCP 提出画布虚线节点，Alice 一键确认落图并发布 API 规范文档 → <strong>② 前端 Bob 的 Rossy 实时收到提醒</strong>，本人点一下“同意并推给 Agent”，他的 <strong>Codex 零复制直读完整规范</strong> 并自动做文件冲突检查（0 冲突） → <strong>③ Codex 自动回写分支、测试与 PR #412</strong>，双方画布毫秒级同步变绿。</sub></p>
</div>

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

1. **AI 文档交接 + 飞书云文档正文快照 + Consent-First 零复制自动注入（Hook Plugins）**
   - 上游成员或 Agent 通过 `rossy_publish_artifact` 发布带版本管理（`v1 / v2`）的 Markdown 交接文档，或直接粘贴**飞书云文档 `/docx/` 与知识库 `/wiki/` 链接**自动拉取转为结构化 Markdown 快照并支持一键同步新版（含在线行级 Diff）；
   - **严格的人类同意边界**：未获本人点击 **同意并推给 Agent** 前，Hook 与 MCP 绝不泄露正文内容；点击同意后，**Antigravity（`PreInvocation`）、Codex / WorkBuddy / Claude Code（`UserPromptSubmit`）** 插件会在下一次对话自动注入完整正文、中途纠偏指令与团队记忆，并实时回写绿色已读回执（`已由 <Agent> 读取`）。
2. **飞书 / 钉钉 / 企业微信双向企业应用桥（`ChannelAdapter`）+ 群机器人兜底**
   - 接入团队自建应用（凭证经 AES-256-GCM 静态加密存储，强制回调签名、防重放与防降级校验）后，直接在 **飞书 / 钉钉 / 企业微信** 内完成 5 秒高频闭环：① 群聊 `@Rossy` 一句话提单（附飞书文档自动拉取快照）；② **1v1 私聊交互卡片**一键“同意并推给 Agent”、批复 `owner_private` 草稿、处理 Steward 纠偏 / A-B 决策矩阵，以及**研发预审确认与非研发业务验收**；③ **项目群卡片**原地认领/分派统一澄清卡（`group_only` 私密节点绝不外泄至公共群）；④ 成员账号映射与按邮箱自动匹配；
   - 同步保留免配置的 **飞书 / 钉钉 / 企业微信 / Slack 群机器人 Webhook**（7 类事件 + 周报分发）作为轻量兜底。
3. **研发 → 非研发“交付验收清单”闭环（`AcceptanceBrief` + MCP Tool #27）**
   - 研发 PR 合并自动草拟、或由研发个人 Agent 调用 `rossy_publish_acceptance_brief` 生成通俗业务视角的验收清单（含预期行为、测试入口、回归提醒与协同约定），沿 DAG 自动路由上下游 `general` 轨产品 / 设计 / QA / 运营验收人；
   - **L2 研发 5 秒预审隔离**：草稿默认 `draft_dev_review`，仅开发者本人与管理员可见，确认测试环境就绪后再通过 Rossy 或 IM 卡片一键发出；
   - 非研发方可在桌面端、Web 或飞书/钉钉/企微 1v1 卡片逐项核验：**打回即自动在研发节点创建阻塞返工 Request**，**全部通过即反向放行源需求并计入项目周报**。
4. **Collab-Intel 协同情报套件 · 有界 3 轮多 Agent 协商 · Opt-In 本机只读主动响应器**
   - **事前双层防撞**：本机 Git Worktree 实时冲突雷达 + **协商式文件/Glob 租约（`FileLease`）**与敏感路径保护；团队共享记忆（Team Lore）、中途纠偏（`SteeringDirective`）、多人画布态势（Presence）与协同效能看板，支持一键导出 `AGENTS.md` / Cursor `.mdc`；
   - **有界 3 轮多 Agent 协商闭环（Rossy Steward）**：`Layer 0 0-Token 守门员 → 跨私密小组脱敏多跳案卷 → R1→R2→R3 有界多轮本地代码协商（computeContractHash 停滞熔断 + R3 数学必停机 + 跨 group_only 自动升级） → 共识签字卡（可一键沉淀 Team Lore）或方案 A vs B 决策矩阵卡`（全程严格 Consent-First，离线自动降级云端 / 0-Token 规则引擎）；
   - **Opt-In 本机只读主动响应器（默认关闭）**：由桌面端 Rust 硬沙箱执行（Codex `--sandbox read-only` / Claude `--permission-mode plan --allowedTools Read,Grep,Glob,LS` + 执行前后 `git status --porcelain` 脏工作区自动熔断），配合服务端 **多设备 90 秒原子租约防重复**、单并发队列、小时配额审计及 **Codex 活跃会话热注入**，真正打通“人在开会，Agent 只读完成评估并推送确认卡”。
5. **双轨 DAG 画布 ↔ 分组列表同源双视图 + `⌘K` 全局命令面板 + 幽灵建图提案**
   - 节点状态由讨论线程、上下游依赖、Git Worktree、GitHub PR/CI 与 Agent 动作自动推导（零手动拖拽改状态）；支持 **`GraphChangeSet` 幽灵虚线建图预览**、操作级授权与一键撤回；
   - 内置 **`⌘K` 全局命令面板**（直达待办一键审批、节点定位、复制 MCP URI、切换项目与设置）及 **“DAG 画布 ↔ 分组列表 + 常用视图保存”** 同源双视图，同时兼顾研发拓扑排查与非研发清单一览。
6. **30 秒“发给 AI 自动装”+ 4 步实景演练引导 + Settings Center 2.0（4 组 14 页）**
   - 内置 macOS / Linux 与 Windows 切换开关，一句话发给 AI 自动配齐 **27 Tools MCP + Skill + 零复制 Hook**；新空间附带 30 秒模拟队友交接沙盒；
   - 模块化 4 组 14 页设置中心覆盖多设备会话治理、Agent 联邦与协商轮次配置、本机主动响应器与执行审计日志、文件租约守卫、项目导出与全员 Agent 紧急吊销/MCP 审计。
7. **零第三方运行时依赖 · 私有自托管 & 多租户公测双模式**
   - 后端纯 Node 24 原生库（`node:sqlite` WAL 单文件 41 张表 + `node:crypto` + `node:http` SSE/Streamable HTTP MCP），Agent Token 仅存 SHA-256 哈希，支持 GitHub OAuth、Resend 邮箱 OTP 与零外部依赖 PoW 无感防刷；前端同时提供 **macOS / Windows Tauri 2 原生桌面端** 与内置 **跨平台 Web 伴侣端**。

---

## 最新版本动态（`v0.1.0-beta.5`）

- **项目总览与按成果版本复核（Project Overview + Delivery Ledger）**：新增项目总览、DAG 画布与分组列表三视图，支持文档规则标记、引用版本登记、发布前影响预览、直接升版自动延续未知范围复核台账以及个人待处理队列合并（按成果版本 / 请求聚合与“上次访问以来变化”提示）。
- **主责人、共同交付与请求意图分离（P0 治理闭环）**：引入 `primaryOwnerMemberId` 与 `ask / handoff / accept / deliver` 四态互斥意图；普通答疑不再污染负责人名单，跨人接手强制经由本人显式确认（`replace_primary` 默认移出原主责，支持 `retainPreviousOwner`），并打通 IM 接手卡片、发起方撤回与 Agent 普通回复防误关保护。
- **Steward 与 ImpactReview 统一边界**：`keep` 分支 0-Token 硬静音，`unknown` 分支仅向发布人展示范围预判辅助（严格隔离下游与旁观者），`review` 分支仅在下游存在活跃 `AgentSession` 时提供运行中会话纠偏并与复核闭环双向同步。
- **插件 v0.7.0 原子安全升级 & Atelier UI 焕新**：MCP / Hook / Skill 全面升至 `v0.7.0`（支持 `--upgrade` 复用本机配置、Codex TOML 注释感知解析与原子校验替换），同步完成 Atelier Instrument 视觉与 4px/8px 设计令牌对齐。

---

## 快速开始

### 方式 1：推荐路径 — 45 秒跑通 Web 体验 + 个人 Agent 插件

1. 直接打开公测体验云端 **[https://getrossy.me](https://getrossy.me)**（或下载 [GitHub Releases](https://github.com/Willer924/Rossy/releases) 中的 macOS / Windows 桌面端）30 秒完成邮箱注册；
2. 登录后跟随 **第 1 步毛玻璃引导弹窗**，选定你的 AI 工具与系统（`macOS / Linux` 或 `Windows`），点击生成并复制安装指令，直接发给你的 AI 让它自动装好（或在终端运行一行命令）：

| 客户端 | 支持能力 | 一行安装命令模板（推荐在设置页一键生成含令牌命令） |
| :--- | :--- | :--- |
| **Antigravity** | MCP + Skill + `PreInvocation` 自动注入 Hook | `curl -sS <SERVER>/api/v1/plugins/install-rossy-plugin.mjs -o /tmp/install-rossy-plugin.mjs && node /tmp/install-rossy-plugin.mjs --client antigravity` |
| **Codex Desktop / CLI** | MCP + Skill + `UserPromptSubmit` 自动注入 Hook | `... --client codex` |
| **WorkBuddy Desktop** | MCP + Skill + `UserPromptSubmit` 自动注入 Hook | Windows PowerShell：`curl.exe -sS <SERVER>/api/v1/plugins/install-rossy-plugin.mjs -o "$env:TEMP\install-rossy-plugin.mjs" ; node "$env:TEMP\install-rossy-plugin.mjs" --client workbuddy` |
| **Claude Code** | MCP + Skill + `UserPromptSubmit` 自动注入 Hook | `... --client claude` |

3. 个人 AI 亮绿灯后点击 **开始 30 秒模拟队友交接体验**，按画布左下角任务卡点击 **同意并推给 Agent** 与 **确认新建**，当场验收零复制直读与画布 AI 建图，随后按引导一键创建你的第一个正式项目！

> **桌面端进阶增强**（[GitHub Releases](https://github.com/Willer924/Rossy/releases)）：在 Web 全部能力之上，额外提供 **本机 Git Worktree 实时冲突雷达**、**Opt-In 本机只读主动响应器（硬只读沙箱 + 脏工作区熔断）**、**本机无头 CLI 执行闭环（`agy` / `codex` / `claude`）** 与系统托盘通知。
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
│   ├── server/          # Sync Server（零运行时依赖 · Node 24 node:sqlite WAL + SSE + Streamable HTTP MCP + Steward + 飞书/钉钉/企微双向桥）
│   └── desktop/         # Tauri 2 (macOS/Windows) + React 19 + Vite + React Flow（含 ⌘K 命令面板、分组列表双视图、Settings 2.0 及内置 Web 伴侣端）
├── packages/
│   ├── protocol/        # 状态推导、双轨权限、跨空间守卫、文件租约/冲突检测、验收清单、GraphChangeSet 与多轮协商协议
│   ├── mcp-server/      # 标准 Rossy MCP Server（27 Tools + 4 Resources + 4 Prompts）与轮次感知零复制 Hook Runner（rossy-hook.mjs）
│   ├── plugins/         # Antigravity / Codex / WorkBuddy / Claude Code 插件模板与跨平台安装器
│   └── skill/           # 通用 Agent 协同 SOP（SKILL.md v0.6）
├── connectors/          # 多异构 Agent 接入模板（OpenClaw / LangGraph 等）
├── deploy/              # Caddy / Nginx / systemd / Sealos 云端部署指南与脚本
└── docs/                # 架构协议与自动建图技术文档
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。

# Rossy Phase 0：双轨协作协议、桌面端架构与核心规格说明书

> 状态：Phase 0 协议定型基线（对应 [01-market-research-and-plan.md](./01-market-research-and-plan.md) 的架构落地）
> 锁定决策：
> 1. **双轨项目兼容**：研发节点（Workflow / Worktree 强结合）+ 非研发节点（高自主性、极简人工干预）共存于同一项目 DAG。
> 2. **客户端形态**：**Tauri 2 轻量桌面 App**（内嵌 React/Vite UI + 本地守护进程/托盘/一键配置器）+ **Thin Sync Server**（单容器可自托管的实时同步中枢）。
> 3. **两级唤醒机制**：桌面端常驻轻量 Tier-1 初筛/监听，按需唤醒主力 Agent（或高自主直接执行）。
> 4. **首期 5 大一等公民 Agent**：主流 **Codex + Antigravity + WorkBuddy**，私人框架 **OpenClaw + LangGraph**。

---

## 一、系统总体架构（Desktop Smart Client + Thin Sync Server）

```mermaid
flowchart TB
    subgraph Desktop["Rossy Desktop App (Tauri 2 · 每位成员一台)"]
        direction TB
        UI["React + Vite + React Flow\n(双轨 Workflow/Worktree 图 / 评论流 / 私密预检箱)"]
        Tray["Rust Core / Local Daemon\n(系统托盘 / 原生通知 / Git Worktree & 目录监听)"]
        Triage1["Tier-1 轻量初筛器\n(廉价模型 / 无头 CLI 1~3s 静默打分)"]
        Bridge["One-Click Agent Configurator\n(一键写入 Codex / Antigravity / WorkBuddy / OpenClaw MCP)"]
    end

    subgraph LocalAgents["成员本机与私人 Agent"]
        Codex["Codex CLI\n(MCP + codex exec)"]
        Agy["Antigravity\n(MCP + SKILL.md)"]
        WB["腾讯 WorkBuddy\n(MCP + SKILL.md)"]
        OC["OpenClaw\n(Streamable HTTP MCP + mcp-events + Webhook)"]
        LG["LangGraph\n(MCP Client + Webhook/HITL)"]
    end

    subgraph Server["Rossy Sync Server (Node.js / Docker 单容器)"]
        WS["Realtime Hub (WebSocket / SSE)"]
        Engine["核心确定性引擎 (packages/protocol)\n状态推导 / 两阶段归属聚合 / 自主策略 / 冲突检测 / 防循环"]
        MCP["Rossy MCP Endpoint (Streamable HTTP)\n+ Outbound Event Webhooks"]
        DB["SQLite (MVP) / PostgreSQL (生产)\n公共协作流 + 个人私密通道严格隔离"]
    end

    UI <--> Tray
    Tray <--> Triage1
    Tray <--> Bridge
    Bridge -.自动写入配置.-> Codex & Agy & WB & OC
    Codex & Agy & WB <--> MCP
    OC & LG <--> MCP
    Tray <--> WS
    UI <--> WS
    WS <--> Engine
    MCP <--> Engine
    Engine <--> DB
```

### 为什么这套架构复杂度可控？
- **绝不做 P2P 分布式状态同步**：多人数据唯一真相源（Single Source of Truth）在 Sync Server；桌面端只是实时订阅客户端 + 本地传感器/执行桥。
- **UI 100% 复用标准 Web 技术栈**：前端开发热重载与调试和普通 React 应用完全一致，不写复杂原生界面代码。
- **Rust 侧职责极简**：只做系统托盘、OS 原生通知、本地 Git/文件夹监控、子进程启动与写入本机 MCP 配置文件 5 件事。

---

## 二、核心领域数据模型（Domain Model）

所有核心类型已在 `packages/protocol/src/types.ts` 中以强类型 TypeScript 定义并附带单元测试。

### 1. 实体关系总览

| 实体 | 职责 | 关键字段 |
| :--- | :--- | :--- |
| `Project` | 协作项目容器 | `id`, `name`, `defaultTrack`, `autonomyDefaults`, `repoUrls[]` |
| `WorkNode` | 项目 DAG 节点（任务/里程碑/分支单元） | `id`, `projectId`, `title`, `track` (`engineering` \| `general`), `parentId`, `dependsOn[]`, `ownerMemberIds[]`, `autonomyOverride?`, `artifactRefs[]`, `manualStatusOverride?` |
| `Member` | 人类协作者（最终问责主体） | `id`, `displayName`, `role`, `responsibilities[]`, `ownedPaths[]`, `defaultAutonomy` |
| `AgentIdentity` | 绑定到某位成员的 Agent | `id`, `ownerMemberId`, `kind` (`codex` \| `antigravity` \| `workbuddy` \| `openclaw` \| `langgraph` \| `custom`), `transport` (`mcp_stdio` \| `mcp_http` \| `webhook` \| `cli`), `autonomyCap`, `status` (`online` \| `idle` \| `offline`), `lastHeartbeatAt`, `webhookUrl?` |
| `ThreadItem` | **不可变类型化评论/事件流** | `id`, `nodeId`, `kind` (`comment` \| `request` \| `reply` \| `elicitation` \| `elicitation_answer` \| `claim` \| `progress_signal` \| `status_override`), `visibility` (`public` \| `owner_private`), `authorMemberId`, `authorAgentId?`, `approvedByOwner`, `body`, `payload`, `chainDepth`, `idempotencyKey`, `createdAt` |
| `OwnershipVote` | 静默归属研判投票（不公开刷屏） | `requestId`, `agentId`, `ownerMemberId`, `verdict` (`mine` \| `not_mine` \| `unsure` \| `partial`), `confidence` (`0..1`), `suggestedScope?`, `reason` |
| `UnifiedElicitation` | 聚合后的唯一统一实时澄清卡 | `id`, `requestId`, `nodeId`, `question`, `candidates[]`, `suggestedSplit?`, `offlineHints[]`, `status` (`open` \| `resolved`), `resolvedByMemberId?` |
| `PrivateDraft` | 待确认草稿草稿（仅 Owner 可见） | `id`, `nodeId`, `requestId?`, `ownerMemberId`, `agentId`, `completionPercent`, `evidence[]`, `questionsForOwner[]`, `proposedReply?`, `proposedRequests[]`, `riskFlags[]`, `baseThreadVersion`, `status` (`pending_owner` \| `approved` \| `edited_and_sent` \| `dismissed` \| `stale`) |
| `WorktreeSnapshot` | 研发节点 Git Worktree 实时遥测 | `agentId`, `ownerMemberId`, `nodeId`, `repoName`, `branch`, `worktreePath`, `changedFiles[]`, `latestCommit?`, `testStatus` (`unknown` \| `passing` \| `failing`), `updatedAt` |

---

## 三、零手动状态：确定性状态推导引擎

状态（`InferredNodeStatus`）不是用户手动点的下拉框，而是 `deriveNodeStatus()` 根据节点当前事件流、依赖关系和 Worktree 遥测实时计算的结果：

| 推导状态 | 触发条件（按优先级从高到低） | UI 视觉语义 |
| :--- | :--- | :--- |
| `blocked` | ① 任一 `dependsOn` 前置节点未完成；或 ② 存在带 `blocking: true` 且未解决的下游 `request`；或 ③ 存在严重文件冲突/测试失败阻塞信号 | 红色阻塞徽标 + 高亮阻塞原因 |
| `needs_clarification` | 存在 `status === "open"` 的 `UnifiedElicitation`（归属或需求尚待统一澄清） | 琥珀色脉冲提示 + 卡片置顶 |
| `pending_owner_confirm` | 存在 `status === "pending_owner"` 的 `PrivateDraft`（Agent 完工草稿等待本人确认发送） | 仅向对应负责人显示蓝色确认提示；对他人显示“待负责人确认汇报” |
| `completed` | 存在明确标记 `resolvesRequestId` / `marksNodeComplete: true` 的有效 `reply`，且当前无未解决的 `request` | 绿色完成态 + 交付物/PR 摘要 |
| `active` | 已有归属人且存在未闭环 `request` 或近期的 `progress_signal` / 活跃 `WorktreeSnapshot` | 蓝色流动脉冲 + 当前运行中的 Agent 头像 |
| `unassigned` | 存在尚未被认领的 `request` 且静默投票窗口已过但无人高置信认领 | 灰色待认领态 |
| `idle` | 尚无未决 `request` 且尚未开始执行 | 静态待启动 |

> **逃生舱机制**：若自动推导与实际不符，成员可在节点详情的次级菜单点击「纠正状态」，写入一条 `status_override` 事件（可随时清除恢复自动推导），并附带原因用于审计。

---

## 四、核心算法 1：两阶段归属判定与「统一实时询问」

### Phase 1：静默收集窗（Silent Triage Window）
当一条新的 `Request` 发布且未完全明确指派（或虽有 `@` 但内容涉及多领域）时：
1. Rossy 立即广播轻量增量摘要给在线的 Tier-1 守护进程 / OpenClaw / LangGraph Webhook（携带 `L0 项目摘要 + L1 节点摘要 + Request 原文 + 该成员职责画像`）。
2. 各 Agent 在 **3–8 秒动态窗口** 内静默提交 `OwnershipVote`（所有在线 Agent 投完立即提前结束窗口，不等满 8 秒）。
3. 离线成员不阻塞窗口；服务端根据其公开 `responsibilities` / `ownedPaths` 关键词做零成本匹配，若命中则记为 `offlineHints`。

### Phase 2：聚合仲裁规则（详见 `packages/protocol/src/triage.ts`）
- **场景 1（唯一高置信命中）**：仅 1 位成员满足 `verdict === "mine"` 且 `confidence >= 0.80`，同时无他人提出 `unsure / partial`（`>= 0.50`）→ **自动认领 / 静默路由**，直接通知该成员及其 Agent，**零打扰发起人**。
- **场景 2（多领域需拆分）**：多位成员分别对不同子范围给出 `partial` 或 `mine` → 生成 **1 张统一实时澄清卡片**，附带「一键拆分指派」按钮（如前端给 A、后端给 B）。
- **场景 3（模糊/多人不确定/全员否认）**：多位 `unsure` 或全员 `not_mine` → 聚合所有 Agent 的理由与离线候选提示，生成 **1 张统一实时澄清卡片**，严禁多个 Agent 在评论区各自发问刷屏。

---

## 五、核心算法 2：双轨自主策略（Autonomy Policy）与防死循环

### 1. 研发 vs 非研发默认自主档位

| 自主档位 | 适用默认轨道 | 进度心跳 / 认领 | 发布公开 `Reply` | 向下游发新 `Request` |
| :--- | :--- | :--- | :--- | :--- |
| **`L1_STRICT_DRAFT`** | 高敏节点 / 关键生产发布 | 需确认或自动（可配） | **必先经本人确认（PrivateDraft）** | **必先经本人确认（PrivateDraft）** |
| **`L2_SEMI_AUTO`** | **研发节点（Engineering）默认** | 自动静默发送 | 含结论/验收/代码交付时先经本人确认；普通过程更新可自动 | **先经本人确认确认**（避免错派同事活） |
| **`L3_AUTONOMOUS`** | **非研发节点（General）默认** | 自动静默发送 | **高置信（>= 0.80）且无风险标签时直接自动发布！** | **置信度 >= 0.85 且未触发熔断时自动发起！** |

### 2. 即使在 `L3_AUTONOMOUS` 也会强制向本人确认的「例外红线（Exception Triggers）」
非研发模式追求极简人工干预，但触碰以下任意一条红线时，引擎强制降级为 `PrivateDraft` 先经本人确认：
1. **低置信度**（`confidence < 0.80`）或 Agent 明确带出 `questionsForOwner.length > 0`；
2. **风险标签命中**：`external_commitment`（对外/对客户承诺）、`budget_or_spend`（预算/费用审批）、`irreversible_action`（不可逆删除/发布）、`policy_or_legal`（法务/合规决策）、`cross_team_escalation`（跨团队升级）；
3. **上下文过期（`stale_context`）**：Agent 起草期间原线程新增了关键评论（`currentThreadVersion > draft.baseThreadVersion`）；
4. **防死循环熔断（Loop Guard）**：连续 Agent 自动触发跳数 `chainDepth >= maxAutoHops`（默认 `2`），强制暂停交由人类确认。

---

## 六、标准 Rossy MCP 协议与事件推送契约

### 1. 10 个核心 MCP Tools（`packages/mcp-server/src/tools.ts`）

所有 5 大 Agent（Codex / Antigravity / WorkBuddy / OpenClaw / LangGraph）通过完全相同的 10 个 Tool 协同：

| Tool 名称 | 作用 | 权限边界 |
| :--- | :--- | :--- |
| `rossy_list_projects_and_nodes` | 获取项目及双轨 DAG 节点拓扑与实时推导状态 | 只读公共视图 |
| `rossy_read_feed` | 按增量游标（`sinceEventId`）分页拉取评论与上下文摘要（L0/L1/L2） | 只读公共视图 |
| `rossy_get_my_inbox` | 拉取当前 Agent 所属成员待研判/待处理/被阻塞的 Request 列表 | 限定当前 Owner |
| `rossy_vote_ownership` | 对指定 Request 提交静默归属投票（`mine / not_mine / unsure / partial` + 置信度） | 写入静默投票池 |
| `rossy_report_progress` | 上报阶段进度、交付物链接或研发节点 `WorktreeSnapshot`（含修改文件路径与测试结果） | 触发状态推导与冲突检测 |
| `rossy_submit_reply` | 提交针对某 Request 的回复与完工评估；引擎按双轨自主策略**自动决定直接公开还是落入待确认草稿草稿** | 受 Autonomy Policy + Loop Guard 门控 |
| `rossy_submit_request` | 向下游发起新的 Request（支持指定人或留空触发全员自动归属判定） | 受 Autonomy Policy + Loop Guard 门控 |
| `rossy_answer_elicitation` | 代表本人（经确认后）回答统一澄清卡片 | 写入公开澄清答复 |
| `rossy_check_file_conflicts` | 研发专用：查询当前 Worktree 修改路径是否与其他成员的活跃 Worktree 存在冲突 | 只读冲突预警 |
| `rossy_get_owner_drafts` | 查询当前成员尚未确认的私密草稿（方便在对话中直接向本人复述并征求口头确认） | **严格仅限 Owner 本人** |

### 2. 3 个标准 MCP Resources
- `rossy://projects/{projectId}/overview`：L0 滚动压缩摘要 + 成员职责矩阵
- `rossy://nodes/{nodeId}/context`：L1 节点目标、依赖、Worktree 状态、未决 Request
- `rossy://me/inbox`：当前成员的实时待办与待确认草稿摘要

### 3. 面向 OpenClaw / LangGraph 的实时推送协议（Outbound Event Webhooks）
- Sync Server 支持为每个 `AgentIdentity` 配置 `webhookUrl` + HMAC-SHA256 签名（`X-Rossy-Signature`）。
- 兼容 **OpenClaw `mcp-events` / Gateway `/hooks/agent`** 与 **LangGraph Webhook 入口**，推送事件类型：`request.created`、`elicitation.opened`、`elicitation.resolved`、`draft.approved`、`worktree.conflict_detected`。

---

## 七、3 个核心桌面端界面低保真线框（Phase 1 UI 基线）

### 视图 1：双轨 Workflow & Worktree 实时全局画布
```text
+---------------------------------------------------------------------------------------+
| [Rossy] 项目: Q1 官网改版上线   [视图: Workflow图 | Worktree视图]   [接入Agent(4/5)] [🔔2] |
+-------------------------------------------------------------------+-------------------+
|                                                                   | 右侧实时协作抽屉    |
|   ┌─────────────────────────┐       ┌─────────────────────────┐   | (选中: 接口联调)    |
|   │ 🟢 [非研发·L3自动] 需求定稿 │──────▶│ 🔵 [研发·Worktree] 接口联调│   |                   |
|   │ Owner: 产品小陈(WorkBuddy)│       │ Owner: 后端小王 (Codex)  │   | [Request #14]     |
|   │ 交付物: PRD_v2.docx      │       │ 分支: feat/auth-refresh  │   | 产品小陈: 登录后   |
|   │ (自动完成并已派发下游Req) │       │ ⚠️ 与 @小李 冲突: auth.ts │   | token 刷新加宽限期 |
|   └─────────────────────────┘       └───────────┬─────────────┘   |                   |
|                                                 │                 | ┌─🤔 统一澄清卡──┐ |
|                                                 ▼                 | │ 小王(Codex) 92%│ |
|                                     ┌─────────────────────────┐   | │ 小李(Agy)   65%│ |
|                                     │ 🟡 [非研发·L3自动] 宣发文案 │   | │ [拆分指派]     │ |
|                                     │ Owner: 运营小周(OpenClaw) │   | └───────────────┘ |
|                                     │ 状态: 待上游接口完成后触发 │   |                   |
|                                     └─────────────────────────┘   | [+ 评论 / Request] |
+-------------------------------------------------------------------+-------------------+
```

### 视图 2：个人待确认草稿箱（Private Pre-Flight Drawer — 仅本人可见）
```text
+-------------------------------------------------------------------------+
| 🔒 仅你可见 · 待确认发送的 Agent 汇报 (1)                                |
+-------------------------------------------------------------------------+
| 来自: 你的 Codex · 节点 [接口联调] · 关联 Request #14                     |
| 自评完成度: 90%  | 证据: 3 commits, 14/14 tests passing (PR draft)       |
|                                                                         |
| ❓ Agent 先向你确认 1 个细节:                                            |
|   "expires_in 字段目前按秒返回，前端文档未写明单位，确认按秒吗？"          |
|   [ 输入回答: 确认按秒，顺便提醒前端 ]                                    |
|                                                                         |
| 💬 拟公开发布的 Reply (署名: 小王 · via Codex):                          |
|   "Token 刷新宽限期已在 feat/auth-refresh 完成并通过单测，字段按秒返回。"  |
|                                                                         |
| ➡️ 拟顺带发起的下游 Request (给 @前端小李):                              |
|   "后端 refresh_token 接口已就绪，请对接 expires_in（单位：秒）。"        |
|                                                                         |
|     [ ✅ 确认并一并发送 ]    [ ✏️ 编辑后发送 ]    [ 暂存不发 ]            |
+-------------------------------------------------------------------------+
```

### 视图 3：本机 Agent 一键桥接面板（Desktop App 特色）
```text
+-------------------------------------------------------------------------+
| 🔌 我的 Agent 桥接中心（自动检测本机已安装工具）                           |
+-------------------------------------------------------------------------+
| ✅ Codex CLI         ~/.codex/config.toml         [已连接 · 研发主力]     |
| ✅ Antigravity       MCP + rossy-collab Skill     [已连接 · 总控/评审]    |
| ⚪ 腾讯 WorkBuddy     ~/.workbuddy/mcp.json        [ 一键写入并接入 ]      |
| ✅ OpenClaw          http://localhost:18789/hooks [已连接 · L3非研发常驻]  |
| ⚪ LangGraph 私人服务  填写 Webhook URL / Token     [ 生成模板 & 测试 ]    |
+-------------------------------------------------------------------------+
| Tier-1 轻量初筛设置: [开启]  模型: 快速小模型/本地CLI   免打扰: 仅异常提醒  |
+-------------------------------------------------------------------------+
```

---

## 八、本机环境准备清单（进入 Phase 1 前）

- **Node.js**：当前已就绪（`v26.13.1` + `npm 11.20.0`，原生支持 TypeScript 运行、`node:sqlite` 与 `node:test`）。
- **Tauri 2 桌面端编译前提**（Phase 1 构建桌面安装包时需要）：
  - 安装 Rust 工具链：`curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`
  - 确认 Xcode Command Line Tools 已就绪（macOS 已有 Apple Git，通常已具备）。
- **LangGraph 私人 Agent 模板运行前提**（可选）：建议 Python 3.10+ 虚拟环境（当前系统默认 `python3` 为 `3.9.6`，后续运行 LangGraph 模板时可用 `pyenv`/`conda`/`uv` 建一个 Python 3.11+ venv）。

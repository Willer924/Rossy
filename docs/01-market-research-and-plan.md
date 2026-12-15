# Rossy：面向多人 × 多异构 Agent 协作的项目管理工具调研与开发规划

> 文档目的：系统调研 2025–2026 年市场上与 **Rossy** 定位相关的工具与协议，拆解其工作链路与可借鉴设计，并规划 Rossy 的核心架构、关键难点对策与分阶段开发流程。

---

## 一、需求本质提炼：Rossy 到底解决什么痛点？

对比现有工具（如 WorkBuddy 及传统项目管理系统），Rossy 的差异化直击四个真实痛点：

1. **去手动状态化（Zero-Friction Status）**：用户不再需要手动切换“待办 / 进行中 / 待验收 / 已完成”；项目进度、Workflow 与 Worktree 状态应由真实的评论往来、代码/交付物动作及 Agent 信号**自动推导并实时可视**。
2. **打破生态锁定（Personal BYOA — Bring Your Own Agent）**：团队成员各自偏好不同工具（Claude、ChatGPT/Codex、Antigravity、Cursor 或自研私人 Agent），Rossy 不强迫大家换掉自己的主力 Agent，而是充当**所有主流与私人 Agent 都能接入的统一协作中枢**。
3. **评论驱动的智能归属与统一澄清（Auto-Routing & Unified Elicitation）**：任何人随时可发起 `Request` 或 `Reply`；各方 Agent 可读取全量（或相关增量）评论并判断该 `Request` 是否属于自己——**确定则认领/提醒，不确定则由系统聚合后“统一实时询问”**，避免多个 Agent 各自刷屏。
4. **以本人确认为核心的双向闭环（Owner-First Completion Loop）**：当用户借助自己的 Agent 完成工作时，Agent 自动比对原 `Request` 评估完成度，**必要时先私下向本人确认细节或草稿**，经确认后再代表用户发布公开 `Reply` 或向下游发起新的 `Request`。

---

## 二、市场现有工具全景调研与工作链路拆解

目前市场上尚未出现把上述四点完整打通的产品，但已有五类高度相关的产品/协议分别探索了其中的关键片段：

### 1. 五类代表工具对比总览

| 类别 | 代表工具 | 核心工作链路 | 最值得 Rossy 借鉴的设计 | 相比 Rossy 的核心缺口 |
| :--- | :--- | :--- | :--- | :--- |
| **① 桌面全能单兵 Agent** | **腾讯 WorkBuddy** 等 | 一句话下达任务 → 平台内置规划器拆解 → 内置子 Agent 读写本地文件 → 输出交付物，任务状态依赖卡片/列表管理 | **操作画布（Operator Canvas）** 将意图、素材与执行步骤可视化；以“可验收交付物”而非纯聊天作为产出 | 本质偏个人助理，多人实时同步弱；封闭生态，无法与外部 Claude/Codex/Antigravity/私人 Agent 协作；仍需人维护状态 |
| **② Issue 控制面 + Agent 集成** | **Linear (Agent Sessions / Workbench)**、**GitHub Agent HQ**、**Cyrus** | 建 Issue/PR → 指派或 `@` Agent → Webhook 唤醒会话（Cyrus 自动建 Git Worktree）→ 流式同步进度；缺信息时发 `elicitation` 挂起为 `awaitingInput` → 完工提 PR 并回写评论 | **Linear AIG 规范**（10 秒内即刻确认响应、显式 `awaitingInput` 澄清态、结构化 Activity 与自然语言 Comment 分离、人类保留最终问责权）；**GitHub Agent HQ**（多厂商 Agent 共存 + Plan Mode + `AGENTS.md` 规范） | 仍以重型工单/PR 状态机为中心；偏“团队统一配置的 Bot”而非“每人携带私人 Agent”；缺少跨人归属判定与统一澄清机制 |
| **③ 本地多 Agent 看板与 Worktree 编排** | **Vibe Kanban**、**Canban**、**Claude Squad**、**Paperclip** | 拆解任务卡片 → 拖入列触发 `git worktree add` → 多 CLI Agent 并行执行 → 人类看 Diff 留行内评论打回 → FIFO 合并队列逐一 Merge | **Git Worktree 自动可视化**与行内评论直连 Agent；**Paperclip** 的 Token 预算硬熔断与完整审计溯源 | 几乎全是 **1 Human × N Agents（单人模式）**，不是 **M Humans × N Agents（多人协作）**；看板拖拽仍靠人手动改状态 |
| **④ Agent 原生多人协作空间（BYOA）** | **Ando (`ando.so`)**、**SignalsAI (`orgsignals.com`)**、**Slack + Claude Code** | 人类与外部 Agent 作为平等成员共存同一频道/共享上下文图谱（经 MCP/Webhook 接入）→ 线程 `@` 唤醒或 Agent 间接力 → 结果回贴线程 | **BYOA 架构解耦**（协作层与执行层分离）；**Agents as Workspace Members**（独立身份/归属人/Inbox）；**Ando 的 Loop Limits**（防 Agent 互 `@` 死循环）；**SignalsAI** 的上游共享上下文 + 下游本地异构开发 | 偏 IM 聊天流，缺乏结构化的 Workflow/Worktree 全局进度树；缺少自动状态推导及“完工先私密向本人确认再代发 Reply/Request”的精细人机边界 |
| **⑤ 底层跨 Agent 通信与任务图协议** | **MCP**、**A2A**、**MCP Agent Mail**、**Beads** | **MCP**（纵向接工具与数据）、**A2A**（横向通过 Agent Card 发现与委托）、**Agent Mail**（SQLite 收件箱 + 线程 + 建议性文件锁）、**Beads**（DAG 依赖任务图） | **MCP + A2A 双协议栈**是兼容主流与私人 Agent 的标准答案；**Advisory File Leases（建议性文件锁）**可做跨人代码冲突预警；**DAG 任务图**天然契合 Workflow 视图 | 属于底层协议或开发者组件，缺乏面向多人协作的交互层、统一澄清聚合器与人性化 HITL 审批体验 |

---

### 2. 核心设计提炼：可以直接“站在巨人肩膀上”的 7 条经验

1. **协作层与执行层彻底解耦（借自 BYOA / Ando / SignalsAI）**：Rossy 不做新的编码/执行大模型壳子，只做**共享状态源 + 实时协作协议 + 可视化中枢**。
2. **结构化信号与自然语言评论分离（借自 Linear Agent Activities）**：人类看到的是一条流畅评论流，底层每条记录携带不可篡改的结构化类型（`request` / `reply` / `elicitation` / `progress_signal` / `claim`），避免人编辑文字后导致 Agent 解析崩坏。
3. **10 秒内可见反馈与显式等待态（借自 Linear AIG）**：收到 `Request` 后立刻显示“各 Agent 正在研判归属…”，需要人介入时显式标出 `待澄清` / `待本人确认`，消除黑箱焦虑。
4. **创作者与校验者关注点分离（借自 Software Factory）**：完工进度评估时，尽量基于客观证据（Git Diff、测试输出、文件变更、验收条目清单）而非仅凭 LLM 自我感觉“我做完了”。
5. **建议性文件租约 / 热点冲突预警（借自 MCP Agent Mail）**：多人多 Agent 并行修改同一仓库时，实时比对各人 Worktree 正在改动的路径，提前发现潜在冲突。
6. **防死循环熔断与成本闸门（借自 Ando & Paperclip）**：限制 Agent 间自动触发的连续跳数（如 `max_auto_hops = 2`），超过即强制交由人类确认。
7. **人类永远是责任主体（借自 Linear & GitHub）**：每个 Agent 必须强绑定一位人类 Owner，对外发言永远标记清楚“由某人的某 Agent 起草，并经本人确认（或按自动规则发送）”。

---

## 三、Rossy 核心架构与关键工作链路设计

### 1. 整体架构图

```mermaid
flowchart TB
    subgraph Users["团队成员与各自异构 Agent (Personal BYOA)"]
        direction LR
        U1["成员 A + Claude Code"]
        U2["成员 B + ChatGPT / Codex"]
        U3["成员 C + Antigravity"]
        U4["成员 D + 私人 Agent (LangGraph/自研)"]
    end

    subgraph Bridges["三层统一接入层 (Zero Lock-in)"]
        MCP["Rossy MCP Server\n(主流 Agent 即插即用)"]
        Daemon["rossy-daemon + CLI\n(本地事件订阅 / Git Worktree 遥测 / 桌面弹窗)"]
        API["Open API / Webhook / A2A Card\n(云端与私人 Agent 接入)"]
    end

    subgraph Core["Rossy 协作中枢 (Collaboration Control Plane)"]
        Stream["类型化评论与事件流\n(Request / Reply / Elicitation / Signal)"]
        Router["两阶段归属路由 & 统一澄清聚合器\n(Triage & Coalesced Elicitation)"]
        Infer["自动状态推导引擎\n(Workflow / Worktree DAG 实时计算)"]
        PreFlight["私密预检草稿箱 (Owner-Only)\n(完工自评 -> 向本人确认 -> 确认发布)"]
        Guard["治理与安全层\n(权限 / 隐私隔离 / 防循环 / 冲突预警)"]
    end

    subgraph UI["Rossy 实时前端工作台"]
        GraphView["Workflow & Worktree 实时进度图"]
        ThreadView["Request / Reply 协作评论抽屉"]
        InboxView["统一澄清卡片 & 个人确认收件箱"]
    end

    U1 & U2 & U3 <--> MCP
    U1 & U2 & U3 <--> Daemon
    U4 <--> API
    MCP & Daemon & API <--> Core
    Core <--> UI
```

---

### 2. 两条核心黄金工作链路

#### 链路 A：新增 Request → 多 Agent 研判 → 统一实时询问（防刷屏）

```mermaid
sequenceDiagram
    participant Req as 发起人 (Human/Agent)
    participant Rossy as Rossy 协作中枢
    participant A1 as 成员A的 Claude
    participant A2 as 成员B的 Codex
    participant A3 as 成员C的 私人Agent

    Req->>Rossy: 发布 Request（可 @人，也可仅描述需求）
    Rossy->>Rossy: 开启静默评估窗口 (如 3~8s)
    par 广播增量上下文（含职责画像与摘要）
        Rossy-->>A1: 推送新 Request 摘要
        Rossy-->>A2: 推送新 Request 摘要
        Rossy-->>A3: 推送新 Request 摘要
    end
    A1-->>Rossy: 静默投票 {unsure, 0.65, "涉及前端弹窗"}
    A2-->>Rossy: 静默投票 {mine, 0.92, "涉及 Token 刷新接口"}
    A3-->>Rossy: 静默投票 {not_mine, 0.98}
    Rossy->>Rossy: 聚合仲裁（去重合并，不各自发言）
    Rossy->>Req: 生成【1张统一实时澄清卡片】：<br/>"建议拆分：弹窗→@A(待确认)，Token→@B(高置信)"
    Req->>Rossy: 点击确认（拆分指派给 A 和 B）
    Rossy-->>A1: 正式派发子任务 + 自动更新 Workflow 节点为进行中
    Rossy-->>A2: 正式派发子任务 + 自动更新 Workflow 节点为进行中
```

#### 链路 B：本地完工 → Agent 进度评估 → 先经本人确认 → 自动 Reply / 发起新 Request

```mermaid
sequenceDiagram
    participant Dev as 成员 B
    participant Agent as 成员 B 的 Agent (Codex/Claude/Antigravity)
    participant Daemon as rossy-daemon (本地)
    participant Rossy as Rossy 协作中枢
    participant Team as 其他团队成员

    Dev->>Agent: 在本地 Worktree 完成开发并跑完测试
    Daemon-->>Agent: 检测到 Git Commit / 测试通过 / 或用户触发“同步进度”
    Agent->>Rossy: 拉取原 Request 验收标准与最新评论上下文
    Agent->>Agent: 对比 Diff + 测试结果，评估完成度 (如 90%，发现前端联调缺字段)
    Agent->>Rossy: 提交 Private Draft（仅成员 B 可见的私密预检卡）
    Rossy-->>Dev: 弹窗/面板向本人确认：<br/>1) 确认字段单位为秒？<br/>2) 拟发 Reply: "后端已完成，PR #42"<br/>3) 拟发新 Request 给 @A: "请对接新 refresh_token 字段"
    Dev->>Rossy: 回答疑问并点击【确认并发送】（或微调文案）
    Rossy->>Team: 公开评论区发布 Reply + 创建关联的新 Request 节点
    Rossy->>Rossy: 自动推导原节点状态为【待验收/已完成】，DAG 图实时刷新
```

---

## 四、设计中必须周全考虑的 10 个关键维度

### 1. 数据模型与“无手动状态”推导机制
- **核心实体**：
  - `Project` → `WorkNode`（可表示里程碑、任务或 Worktree，支持父子/依赖 DAG 边）
  - `ThreadItem`（不可变事件流：`comment` / `request` / `reply` / `elicitation` / `claim` / `telemetry`）
  - `Member`（人类）与 `AgentIdentity`（明确 `owner_member_id`、接入方式、职责清单 `Responsibility Manifest`、在线心跳）
  - `WorktreeSnapshot`（分支名、仓库、最近 Commit、修改文件列表、测试状态、PR 链接）
- **状态自动推导原则**：
  - 状态是**计算视图（Computed View）**，不是手动下拉框：
    - `UNASSIGNED / NEEDS_CLARIFICATION`：存在未确认归属的 `request` 或未答复的 `elicitation`
    - `ACTIVE`：已有归属人且关联 Agent 有心跳或 Worktree 有活跃改动
    - `PENDING_OWNER_CONFIRM`：Agent 已提交私密完工草稿，等待本人确认发送
    - `BLOCKED`：依赖前置节点未完成，或发出了阻塞型下游 `request`
    - `COMPLETED`：针对该 `request` 发布了已确认的完结 `reply`（且可选满足验收/合并条件）
  - **逃生舱**：允许人类一键覆盖状态，并记录为一条人工覆写事件，防止自动推导失误时卡死。

### 2. 异构 Agent 接入与“被动唤醒”难题
- **痛点**：Claude Desktop / Antigravity / Cursor 等交互式 Agent 通常是**被动响应用户**的，不会自己 24 小时后台轮询；而命令行 Agent 或私人 Agent 则可以主动响应 Webhook。
- **分层解法**：
  1. **MCP Server（所有主流 Agent 必通底座）**：提供标准 Tools（`read_feed`, `get_inbox`, `vote_ownership`, `submit_draft_reply`, `submit_draft_request`, `report_worktree`）与 Resources（当前项目上下文与评论流）。
  2. **本地 `rossy-daemon`（解决实时性）**：常驻托盘/后台进程，WebSocket 长连服务端：
     - 负责实时监听本地 Git Worktree 与文件变动并上报；
     - 收到新 `Request` 时，支持两种模式：**自动轻量模式**（调用用户配置的小模型/CLI 无头模式静默打分）或 **提醒唤醒模式**（系统通知本人“有新 Request，点击让你的 Agent 评估”）。
  3. **Webhook + A2A Adapter（面向私人/云端 Agent）**：支持外部 Agent 注册 HTTP Callback 或 A2A Agent Card，真正实现“自己写的 Agent 一分钟接入”。

### 3. 上下文爆炸与 Token 成本控制
- 如果“每个 Agent 都要读所有评论”，100 条评论 × 8 个 Agent 会瞬间烧光额度且挤爆上下文窗口。
- **应对策略**：
  - **增量游标（Delta Cursor）**：每个 Agent 维护 `last_seen_event_id`，只消费新增事件。
  - **三级上下文结构**：`L0 项目总览摘要（定期滚动压缩）` + `L1 当前 Node 关键决策与未决 Request` + `L2 按需拉取的原始评论详情`。
  - **两阶段过滤**：先由极低成本的规则（`@mention`、文件路径匹配、职责标签）+ 轻量模型做初筛，只有相关度高于阈值时才唤醒主力大模型 Agent 深度阅读。

### 4. “统一实时询问”的聚合、防抖与超时策略
- **问题**：各 Agent 响应速度不同（云端 Webhook 0.5 秒，本地 Claude Code 可能 8 秒，有人电脑休眠直接离线）。
- **应对策略**：
  - 设定**动态收集窗**（例如：所有在线 Agent 投票完毕立即收敛，否则最长等待 6–10 秒）。
  - 离线成员的 Agent 不阻塞窗口，而是由服务端基于其公开的 `Responsibility Manifest` 给出温和提示（如“可能也涉及 @C，但其当前离线，已放入待确认收件箱”）。
  - 同一条 `Request` 永远只生成**一张可更新的聚合澄清卡片**，绝不允许多个 Agent 在评论区各发一条“请问这归我吗？”。

### 5. 隐私隔离与信任边界（极易踩坑！）
- **严格隔离两条通道**：
  - **公共协作通道（Public Thread）**：全项目可见，仅存放已发布的 `Request`、`Reply`、公开进度与统一澄清卡。
  - **个人私密通道（Private Owner Channel）**：仅人类本人与其绑定的 Agent 可见，用于存放“完工自评、不确定细节的私下提问、尚未发出的 Reply/Request 草稿、本地未提交的代码细节”。
- **绝不越权泄露**：Agent 在私密通道里帮用户审视本地未完成的代码或吐槽时，严禁被同步给其他成员的 Agent。
- **分级自治（Autonomy Levels）**：
  - `L1 严格草稿模式（默认）`：所有公开 `Reply` 与 `Request` 必须本人点击确认；
  - `L2 半自动模式`：进度心跳/认领自动发，结论性 `Reply` 与指派他人的 `Request` 需本人确认；
  - `L3 托管模式`：低风险且置信度 > 95% 时自动发，其余仍向本人确认。

### 6. 防 Agent 无限循环与并发幂等
- **Loop Guard**：每条事件携带 `chain_depth` 与 `origin_request_id`；若 Agent 自动触发 Agent 超过阈值（如连续 2 跳），强制暂停并交由人类接管。
- **同人多 Agent 协调**：一个人可能同时开着 Claude Code 和 Antigravity，必须支持 `idempotency_key`（防重复回复）以及“按任务/Worktree 绑定主执行 Agent”。
- **乐观锁 / 版本号**：当 Agent 正在起草 `Reply` 期间，原 `Request` 又新增了新评论，系统须提示草稿已过期（`stale_context`），避免基于旧上下文答非所问。

### 7. 跨人 Worktree 可视化与代码冲突预警
- **Worktree 实时视图展示内容**：成员 → 当前分支/Worktree → 关联 Request 节点 → 活跃状态 → 修改文件清单（仅路径与摘要，保护未推送代码隐私，可配置是否共享 Diff）→ 最近测试状态。
- **热点文件碰撞预警**：当 A 的 Worktree 和 B 的 Worktree 同时修改了同一核心文件（如 `schema.prisma`、`router.ts`），在 Workflow/Worktree 视图中自动高亮提示，并可一键发起协调 `Request`。
- **通用项目兼容**：将 Worktree 抽象为一种 `ArtifactSource` 插件——研发项目挂 Git Worktree，非研发项目可挂文档/设计稿/表格链接，避免把产品做死。

### 8. 身份归属、权限与审计溯源
- **清晰的发言署名**：UI 明确区分三类身份徽章：
  - `Alice`（本人手写）
  - `Alice · via Claude Code`（Agent 起草，经 Alice 确认发布）
  - `System Signal`（Worktree/CI 自动推导事件）
- **最小权限凭证**：每个接入的 Agent 签发独立的、限定项目范围的 Token（Scoped API Key / OAuth），随时可单个吊销，不影响其他 Agent。
- **部署灵活性**：架构设计为 **Self-hostable First（可单机/内网 Docker 一键部署）**，小团队直接用 SQLite 跑起来，中大型团队切 PostgreSQL，降低数据出境与企业合规顾虑。

### 9. 通知降噪与注意力保护
- 多人 × 多 Agent 协作如果设计不好，人类会被通知淹没。
- **打扰原则（Interrupt Budget）**：
  - **静默态**：后台归属投票、普通 Worktree 心跳、高置信度无关消息 → 绝不弹窗。
  - **强提醒态（仅 3 种情况）**：① 需要你确认归属的统一澄清卡；② 你的 Agent 完工后等你批准发出的 `Reply/Request` 草稿；③ 你负责的节点出现阻塞或文件冲突。

### 10. 评估体系：如何验证 Rossy 真的比 WorkBuddy 好用？
在开发过程中建立 4 个核心体验指标：
1. **零手动状态操作率**：90%+ 的任务状态流转无需人工手动点选下拉框；
2. **归属误报/漏报率**：Agent 归属判定准确率 & 统一澄清响应耗时；
3. **草稿采纳率（Draft Acceptance Rate）**：Agent 预拟的 `Reply / Request` 本人一键直接发送或微调即发的比例；
4. **异构接入耗时**：一个新成员把自己的 Claude / Codex / Antigravity / 私人 Agent 接入项目，是否能在 **3 分钟内**完成。

---

## 五、推荐技术栈与分阶段开发流程（Roadmap）

### 1. 推荐技术栈（轻量、高实时、易自托管、Agent 友好）

采用 **TypeScript 全栈 Monorepo（`pnpm` + `Turborepo`）**，前后端与 MCP/CLI 共享同一套协议 Schema：

- `packages/protocol`：Zod 定义所有核心事件、Request/Reply/Elicitation、Agent Card、推导状态规则。
- `apps/server`：**Node.js + Fastify / Hono + WebSocket / SSE** + **Drizzle ORM**（MVP 用 **SQLite** 零配置启动，后续无缝切 **PostgreSQL**）。
- `apps/web`：**React + Vite + TailwindCSS** + **React Flow**（实时 Workflow & Worktree DAG 画布）+ 协作评论抽屉 + 个人待确认栏。
- `packages/mcp-server`：标准 **MCP Server**（支持 `stdio` 本地直连与 `Streamable HTTP` 远程连接），第一时间打通 Claude Code、Codex/ChatGPT、Antigravity、Cursor 及支持 MCP 的私人 Agent。
- `packages/cli`（`rossy` & `rossy-daemon`）：轻量本地 CLI 与后台守护进程，负责登录鉴权、监听本地 Git Worktree、WebSocket 实时同步与桌面通知。

---

### 2. 分阶段开发流程（从可用 MVP 到完整生态）

#### Phase 0：协议定型与原型验证（约 1 周）
- **目标**：把最核心的协作语言和数据结构敲实，避免后期推翻重来。
- **交付物**：
  - 确定 `WorkNode` / `ThreadItem` / `Principal` / `PrivateDraft` 数据表与状态推导规则表；
  - 编写 `packages/protocol` 与 MCP Tool 接口契约（约 8–10 个核心 Tool）；
  - 画出 3 个核心页面低保真线框（Workflow/Worktree 实时图、评论 Request/Reply 抽屉、个人待确认收件箱）。

#### Phase 1：最小闭环 MVP — “多人评论 + MCP 互通 + 先经本人确认再回复”（约 2–3 周）
- **目标**：先让 2–3 个人分别用不同的 Agent（如 Claude + Codex + Antigravity）在真实项目中跑通协作！
- **核心功能**：
  - 服务端：项目/节点 CRUD、类型化评论流（`Request` / `Reply`）、实时 WebSocket 广播、基于事件的自动状态推导引擎；
  - 前端：轻量 Workflow 树/DAG 视图 + 实时评论线程 + **个人待确认草稿面板**；
  - MCP Server：实现读评论、拉取未处理 Request、评估进度并提交私密草稿（`propose_reply` / `propose_request`）；
- **验收标准**：成员 A 在 Rossy 发一条 Request → 成员 B 的 Agent 通过 MCP 读到并帮 B 完成任务 → Agent 生成进度评估与回复草稿先问 B → B 点确认后自动发 Reply 并推进视图状态，全程无需手动改项目状态。

#### Phase 2：智能归属路由 + 统一实时询问 + Worktree 实时遥测（约 3–4 周）
- **目标**：补齐“不用显式 @ 也能自动找对人”和“Worktree 全局实时可见”两大杀手级体验。
- **核心功能**：
  - 成员职责画像（`Responsibility Manifest`）与 Agent 注册绑定；
  - **两阶段静默投票 + 聚合防抖的统一澄清卡片**；
  - `rossy-daemon` 本地守护进程：实时上报本地 Git Worktree 分支、活跃改动路径、测试信号，并在 UI 的 Worktree 视图中展示与做**跨人文件冲突预警**；
  - 上下文增量游标 + 滚动摘要（控制 Token 消耗）+ Loop Guard 防死循环。

#### Phase 3：私人 Agent 开放生态与团队治理（约 3–4 周及持续演进）
- **目标**：让任意自研/私人 Agent 零门槛接入，并满足真实团队的安全与扩展需求。
- **核心功能**：
  - **Webhook / REST SDK + A2A Agent Card 适配层**（兼容 LangGraph、OpenClaw、Dify、自写 Python/Node 私人 Agent）；
  - 离线成员收件箱与兜底值班策略；
  - 分级自治策略（L1/L2/L3）、Scoped Token 管理与完整操作审计日志；
  - 可选外部连接器（双向同步 GitHub PR / 飞书 / Slack 通知，但坚持以 Rossy 为协作主阵地）。

---

## 六、启动编码前建议先对齐的 4 个产品决策

在进入 Phase 0 详细设计与写代码之前，建议先明确以下 4 个边界，避免范围蔓延：

1. **首期场景聚焦**：Rossy MVP 是**优先聚焦软件研发团队**（强绑定 Git Worktree / 分支 / 代码评审），还是从第一天就做**研发 + 通用项目（文档/设计/策划）双兼容**？
2. **部署形态**：首期以 **团队共享 Web 服务（可单机 Docker 自托管）+ 本地轻量 `rossy-daemon` / MCP** 为主，还是做 **桌面端 App（Electron/Tauri）**？
3. **“Agent 自动读评论”的触发方式**：当成员的本地 Agent（如 Claude Code）处于未开启对话状态时，是否接受通过 `rossy-daemon` 调用一个廉价轻量模型（或无头 CLI）来做“归属初筛 + 桌面提醒”，再交由主力 Agent 干活？
4. **状态推导与人工干预的权重**：是完全隐藏“手动改状态”入口（仅留隐藏式纠正按钮），还是允许在节点详情里低权重保留手动覆写？

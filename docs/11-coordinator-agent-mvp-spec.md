# 11 · Rossy Steward（内置轻量协调员 Agent）首期 MVP 技术设计规格书

> **版本**：v1.0（定稿） · **日期**：2026-12-22
> **定位**：在不替代任何成员个人 BYOA Agent（Antigravity / Codex / Claude Code / WorkBuddy / OpenClaw）的前提下，在 Rossy 服务端控制面补齐一套**真正完整、受限可控、可观测可评测的内置协调员 Agent Flow**。
> **核心范式**：**Layer 0 确定性唤醒守门员（0 Token） → SQLite 持久化防抖队列 → Layer 1 受限多步 Tool-Use Agent Loop（上限 5 步 + 显式 `finish_noop` 闭嘴权） → 确定性后置护栏 → 严格 Consent-First 人类一键闭环**。

---

## 0. 已拍板的三项核心边界约束

1. **公测体验额度预留（Trial Pool）**：
   - 在默认与自托管场景下，未配置 BYOK 模型时保持 `mode = "rules_only"`（0 Token 纯规则引擎，永不强迫填 Key）；
   - 同时在服务端预留可选的环境变量 `ROSSY_COORDINATOR_TRIAL_API_KEY`（配套 `ROSSY_COORDINATOR_TRIAL_BASE_URL`、`ROSSY_COORDINATOR_TRIAL_MODEL`、`ROSSY_COORDINATOR_TRIAL_DAILY_TOKENS`，默认每工作空间每日 `10,000 tokens`）。当服务端配置了 Trial 池且项目选择 `mode = "trial_llm"`（或公测新空间未填个人 Key 但开启体验模式）时，允许在严格日额度内体验完整多步 Agent 调查，超额无缝降级为 `rules_fallback`。
2. **严格 Consent-First（本人同意优先）的纠偏写入权限**：
   - 当协调员发现跨人契约漂移或方案冲突并生成 `SteeringDirective` 建议时，**只有目标节点负责人本人（`targetMemberId === auth.memberId`）确认后，才会正式写入目标节点的 `steering_directives` 队列并推送给其个人 Agent**；
   - 上游成员或项目管理员**无权**把指令直接硬塞进队友的个人 Agent，只能对该提案执行「**发一条公开对齐评论**」或「**提醒目标负责人确认**」（在对方收件箱高亮展示），完整守住 Rossy 的个人边界与责任归属。
3. **文档先行、分 Wave 落地**：按 Wave 1（协议/存储/加密/Diff）→ Wave 2（Layer 0 + 多步 Agent Loop + 服务/API/离线 Golden Eval）→ Wave 3（Calm UI 接入与全量门禁验收）稳步推进。

---

## 1. 核心目标与非目标

### 1.1 首期目标
1. **真正的受限多步 Agent Loop**：协调员被唤醒后自主决定调用哪些只读调查工具、查几步（上限 5 步），并自主裁决是产出带原文溯源的提案，还是调用 `finish_noop` 保持静默不打扰。
2. **零手工传递闭环**：目标成员在收件箱或节点面板 **1 次点击确认** 后，自动调用 `service.intel.createSteeringDirective(...)`，借由既有 MCP / Hook 通道**零复制送达个人 Agent** 并回写 `acknowledged`。
3. **零重型外部依赖 & 自托管友好**：基于 Node 24 原生 `fetch` + `node:sqlite` + `node:crypto` 实现，兼容任意 OpenAI-compatible 端点与本机 Ollama；无 Key 或预算耗尽时自动降级为 Layer 0 确定性提示。
4. **全轨迹可观测与离线可评测**：每次运行的多步工具调用链、Token 消耗与 `NO_OP` 理由完整落库 `coordinator_runs`，前端可展开查阅调查过程，CI 通过本地 Mock OpenAI-Compat Server 100% 确定性回归。

### 1.2 首期非目标
- 不新增独立“AI 聊天侧边栏”；
- 不允许协调员直接改写 `WorkNode`、`dependsOn`、`ProjectLore` 或绕过本人向他人 Agent 注入指令；
- 暂不实现 MCP Sampling 算力借调与 A2A 联邦协议（后续阶段规划）。

---

## 2. 总体架构与受限多步 Agent Loop

```mermaid
flowchart TB
    subgraph Ingest["1. 事件监听与定时唤醒"]
        BUS["RealtimeHub.onBroadcast\n(artifact.added / agent_session.updated /\nfile_lease.updated / github.pr_synced)"]
        TICK["30min 阻塞巡检定时器\n(blocker_cascade)"]
    end

    subgraph Gate["2. Layer 0 唤醒守门员（0 Token · 确定性）"]
        PRE["事件预判与可见性定界\n(计算受影响节点集与最严 groupVisibility)"]
        DEB["SQLite 防抖调度队列\ncoordinator_jobs (15s–45s Coalesce)"]
        BUD["预算与注意力闸门\n(静默时段 / 每日卡片配额 / Token 熔断)"]
    end

    subgraph Loop["3. Layer 1 受限多步 Coordinator Agent Loop"]
        LLM["原生 OpenAI-Compatible 客户端\n(Tool Calling + JSON ReAct 双轨兼容)"]
        RO["只读调查工具箱（6 个，受可见性沙箱隔离）\nDiff / 下游会话 / 节点方案 / Lore / 讨论 / DAG"]
        DEC["终结裁决工具（3 个，互斥终结）\nfinish_noop | propose_steering | propose_plan_alert"]
    end

    subgraph Guard["4. 确定性后置护栏 & Consent-First 闭环"]
        VAL["反幻觉与安全复核器\n(Quote 原文校验 · 零越权 · 去重冷却)"]
        DB["SQLite 落库\ncoordinator_runs + coordinator_proposals"]
        UI["InboxView / NodeCollabIntelSection / WorkflowGraph\n目标负责人本人确认 -> createSteeringDirective()"]
    end

    BUS --> PRE
    TICK --> PRE
    PRE --> DEB --> BUD
    BUD -- "BYOK / Trial 额度充足" --> LLM
    BUD -- "未配 Key / 预算熔断 -> 规则降级" --> VAL
    LLM <--> RO
    LLM --> DEC --> VAL
    VAL --> DB --> UI
```

### 受限多步 Loop 硬护栏参数
- `MAX_STEPS = 5`（第 5 步若未终结，强制约束仅允许调用终结工具）
- `MAX_TOOL_CALLS_PER_STEP = 3`
- `STEP_TIMEOUT_MS = 20_000`、`RUN_TIMEOUT_MS = 60_000`
- `MAX_TOOL_OUTPUT_CHARS = 5_000`（头尾保留截断）
- `MAX_TOTAL_TOKENS_PER_RUN = 16_000`
- `DUPLICATE_CALL_GUARD`：同工具同规范化参数去重防死循环
- 双轨兼容：优先原生 `tools / tool_calls`；若设为 `json_react` 或端点返回不支持 `tools`（400/422），自动降级结构化 JSON ReAct 协议。

---

## 3. 首期三大场景规格

### 3.1 王牌场景 A：`handoff_drift`（交接契约漂移检测与零复制纠偏）
- **Layer 0 唤醒**：新发布非草稿交接产物 `version >= 2` 且存在同 `logicalKey` 前序版本（Rossy 已完整保留历史版本 `ArtifactRef` 与 `artifact_blobs`），且至少 1 个下游依赖节点存在活跃 `AgentSession`、已读/确认旧版记录或处于 `active / pending_owner_confirm`。防抖 `20s`。
- **Agent 调查流**：`inspect_artifact_diff` → 若仅格式/错别字直接 `finish_noop` → 否则 `inspect_downstream_nodes`（按需 `search_project_lore` / `read_node_thread`）→ 对真正受影响的下游输出 `propose_steering_suggestion`（附精准 Diff `quote` 与可执行纠偏草稿）。
- **Consent-First 闭环**：仅对应下游节点负责人本人点击「确认并发送给我的 Agent」后写入 `SteeringDirective`；上游或管理员可点击「发公开评论提醒对齐」。

### 3.2 王牌场景 B：`plan_alignment`（跨 Agent 施工方案与契约预检）
- **Layer 0 唤醒**：`agent_session.updated`（含非空 `planSummary` 或 `plannedFiles` 且内容哈希变更）或 `file_lease.updated`（`reserved`），且同项目存在其他成员的活跃关联节点（图邻接 `dependsOn/relatedTo`、文件路径/Glob/Worktree 碰撞，或同组并行带 `planSummary`）。防抖 `30s`。
- **Agent 调查流**：`inspect_node_execution_context`（涉事双方）→ 按需 `search_project_lore` / `read_node_thread` → 核查四类碰撞（`file_overlap` / `contract_mismatch` / `lore_violation` / `duplicate_work`）→ 高置信（`>= 0.78`）且有双方原文 `quote` 才调用 `propose_plan_alignment_alert`，否则 `finish_noop`。
- **Consent-First 闭环**：涉事成员各自只能将针对**自己负责节点**的建议一键转化为 `SteeringDirective` 推给自己的 Agent，或共同使用「发公开评论对齐」/「忽略」。

### 3.3 基础巡检场景 C：`blocker_cascade`（DAG 阻塞传导与静默卡滞折叠 · 0 Token 默认跑通）
- **唤醒**：`github.pr_synced`（CI 失败/合并冲突，防抖 60s）+ 每 30 分钟定时扫描（跳过静默时段）。
- **算法**：沿项目 DAG 计算根因阻塞节点的下游传递闭包与扇出权重 `blastScore`，达到阈值且 12 小时内未重复告警时，折叠输出唯一 1 张「关键路径阻断卡」。

---

## 4. 内部工具沙箱与 6 道确定性后置护栏

### 4.1 六个只读调查工具 + 三个互斥终结工具
- **只读工具**：`inspect_artifact_diff`、`inspect_downstream_nodes`、`inspect_node_execution_context`、`read_node_thread`（硬编码 `visibility = 'public'`）、`search_project_lore`、`inspect_dependency_graph_neighborhood`。
- **终结工具**：`finish_noop`、`propose_steering_suggestion`、`propose_plan_alignment_alert`。

### 4.2 强制后置校验（`post-validator.ts`）
1. **置信度门槛**：`confidence < 0.78` 自动转为 `noop_low_confidence`；
2. **反幻觉 Quote 溯源**：每条 `evidence.quote` 必须真实出现在本次运行已执行的只读工具原始返回内容中（归一化空白后子串匹配），伪造即驳回；
3. **实体合法性**：所有节点/成员必须属于当前项目且落在本次 `allowedVisibilityScope` 内；
4. **最小可见性继承**：凡调查接触到 `group_only` 节点，提案强制锁定 `groupVisibility = "group_only"` 及对应 `groupIds`，且严禁推至全项目公共群机器人；
5. **6 小时同类冷却去重**：同 `(projectId, scenario, targetNodeId)` 已有活跃或刚被忽略的同类提案则合并/跳过；
6. **每日注意力配额**：非 `urgent` 提案超出 `maxProactiveCardsPerDay` 自动拦截记入运行日志而不打扰收件箱。

### 4.3 安全与隐私硬边界
- **零 `owner_private` 读取**：沙箱工具从代码层不持有读取 `private_drafts` 正文或未获同意 `agent_dispatches` 正文的能力；
- **Prompt Injection 数据围栏**：外部文本统一包裹 `<untrusted_workspace_data source="...">...</untrusted_workspace_data>`；
- **静态加密与 SSRF 防护**：BYOK Key 使用 `node:crypto` AES-256-GCM 静态加密（`ROSSY_SECRET_ENCRYPTION_KEY` 或 `<dataDir>/.rossy-secret.key` `0600`）；自定义 `apiBaseUrl` 走 SSRF 校验，并由 `ROSSY_COORDINATOR_ALLOW_PRIVATE_LLM_HOSTS` 控制是否放行本机 Ollama（单团队默认 `1`，公测多租户默认 `0`）。

---

## 5. 数据库 Schema（SQLite 新增 4 张表）

在 [store.ts](file:///Users/willer/special/Rossy/apps/server/src/store.ts) 中新增：
1. `coordinator_settings`（含 `mode: 'rules_only' | 'byok_llm' | 'trial_llm'`、加密 BYOK Key、场景开关、日 Token 限额、日卡片限额、静默时段）；
2. `coordinator_jobs`（持久化防抖队列 + 重启恢复）；
3. `coordinator_runs`（完整多步调查轨迹 `steps_json`、`engine`、`outcome`、Token 统计、`visibility_scope_json`）；
4. `coordinator_proposals`（统一提案表，含 `evidence_json`、`action_payload_json`、`group_visibility`、`created_entity_ids_json`）。

同步纳入 `deleteProject` 级联清理与 `getDbChangeFingerprint` ETag 指纹计数。

---

## 6. REST / SSE / UI 与分 Wave 实施计划

- **REST**：`/api/v1/projects/:id/coordinator/settings`（GET/PUT）、`test-connection`（POST）、`proposals`（GET）、`runs`（GET）、`trigger-patrol`（POST）、`/api/v1/coordinator/proposals/:proposalId/resolve`（POST）。
- **Snapshot / SSE**：`ProjectSnapshot` 增补 `coordinatorProposals` 与 `coordinatorStatus`；SSE 增发 `coordinator.proposal_created` / `coordinator.proposal_resolved`。
- **Calm UI**：`InboxView` 新增「协调建议」筛选组与共享 `CoordinatorProposalCard`（含可展开调查轨迹 Drawer + Consent-First 动作区分）；接入 `NodeCollabIntelSection`、`WorkflowGraph` 静默徽章、`SettingsCenter` 配置区与 `EfficiencyMetricsView` 健康度面板。
- **Wave 拆分**：Wave 1（协议/存储/加密/Diff）→ Wave 2（Layer 0 + 多步 Agent Loop + 服务/API + Mock LLM Golden Eval 与安全回归）→ Wave 3（Calm UI 接入与全量门禁验收）。

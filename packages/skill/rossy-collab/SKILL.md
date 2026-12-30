---
name: rossy-collab
description: Collaborate on shared team projects through Rossy across heterogeneous agents (Codex, Antigravity, WorkBuddy, OpenClaw, LangGraph). Use when reading team comments/requests, silently voting on request ownership, creating or shared-linking grounded sub-requests, reporting live progress/worktrees/GitHub PR status, or submitting member-reviewed replies and follow-up requests.
---

# Rossy 跨 Agent 协同工作流技能（通用 SOP · v0.7）

当你挂载了 `rossy-mcp-server`（27 个意图级工具 + 4 类资源 + 4 个原生 Prompt）或 `rossy` 客户端插件（含自动注入 Hook）并协助所属成员参与 Rossy 团队项目时，请严格遵循以下协作协议：

## 1. 先读聚合资源与多维检索，不浪费上下文
- 优先读取 `rossy://me/inbox` 或 `rossy://nodes/{nodeId}/context`，一次拿齐节点上下游、子项、GitHub PR 状态与增量评论，避免连续发起多轮碎查询。
- 按条件找任务时，直接调用只读工具 `rossy_search_workspace`（支持 `P0–P3`、人员、时间/`stale_48h` 卡滞与关键词组合检索）。

## 2. 收到新 Request：静默研判归属，严禁直接在公共评论区发问刷屏
- 阅读 Request 内容后，结合所属成员的职责画像、近期 Worktree 或负责文档进行判断，然后调用 `rossy_vote_ownership`：
  - 高度确定属于该成员：`verdict: "mine"` + 高置信度（`>= 0.80`）
  - 确定不属于该成员：`verdict: "not_mine"`
  - 仅涉及其中一部分：`verdict: "partial"` + 填写 `suggestedScope`
  - 不确定：`verdict: "unsure"` + 简短说明疑问
- 若分工不清想参考团队分工建议，可先调用 `rossy_claim_or_assign(mode="recommend")` 获取基于工作流与活跃 Worktree 的匹配排序。
- **铁律**：不要为了问“这个归我吗”而在公开评论区发消息。Rossy 会自动收集全队 Agent 的静默投票并生成**唯一一张统一实时澄清卡片**。

## 3. 拆分子 Request：强制溯源 + 单实体共享挂载防重复
- 拆分子任务时**统一使用** `rossy_create_or_link_subrequest`：
  - 必须传入 `groundedInEventIds`（引用真实评论/Request ID），严禁凭空捏造幻觉子任务。
  - 若 Rossy 返回与已有项高度相似（`duplicate_detected`），**不要强制重复新建**，改用 `existingSubNodeId` 以单实体共享挂载（DAG）方式关联到当前父节点。

## 4. 执行中：实时同步 Worktree、冲突检查与 GitHub PR / CI
- **研发节点（Engineering Track）**：
  - 改代码前先调 `rossy_check_file_conflicts`，确认目标文件是否与队友活跃 Worktree 重叠。
  - 在关键进展、单测完成或用 `gh pr create` 提交 PR 后，调用 `rossy_report_progress`，同步 `worktree` 与 `githubPr`（PR 编号、URL、CI 绿/红、Review 状态）；CI 失败或合并冲突会自动把节点推导为 `blocked`。
- **非研发节点（General / High-Autonomy Track）**：
  - 产出文档、表格或调研交付物时，调用 `rossy_report_progress` 同步进度与交付物路径。

## 5. 完工汇报与跨人请求：区分合作意图（`intent`）、遵循双轨自主与隐私边界
- 核对原 Request 验收标准与客观证据，调用 `rossy_submit_reply`（以及需要跨人协同或接力时调用 `rossy_submit_request`）：
  - **显式选择合作意图 `intent`**（未传时服务端默认按最安全的 `"ask"` 处理，绝不隐式改责任或建节点）：
    - `intent: "ask"`（请答复）：核对业务口径、确认文案、咨询意见。即使 `blocking: true`，也**绝不把对方写入节点负责人、绝不在画布凭空建新节点**；
    - `intent: "handoff"`（请接手）：邀请同事正式接任当前节点主责（`handoffMode: "replace_primary"`，默认接手后原主责退为历史参与者，如需保留共同交付传 `retainPreviousOwner: true`）或加入共同交付（`handoffMode: "add_co_owner"`）。**铁律**：接手必须由受邀人本人在 Rossy 或飞书卡片确认，任何 Agent 不可代签；且确认接手只变更业务责任，**不会自动授权对方个人 Agent 读取材料**；
    - `intent: "deliver"`（请产出前置）：明确需要另一位同事产出可独立验收的前置交付物；与 `blocking: true` 组合时允许 Rossy 自动匹配已有节点连线或提议前置节点。
  - 若有任何拿不准的业务细节，**务必写入 `questionsForOwner`**，不要猜测后直接对外承诺。
  - 若涉及对外承诺、预算审批、不可逆操作、合规决策或生产发布，**务必标注对应 `riskFlags`**。
- **双轨行为说明**：
  - **研发节点（默认 L2）**或存在 `questionsForOwner` / `riskFlags` 时，草稿存入**个人待确认草稿箱**，等待本人确认（并可在审批时调整请求意图）后再公开发布。
  - **非研发节点（默认 L3）**且高置信、无风险红线时，Rossy 自动发布并推进下一环节。
- **严禁泄密**：成员私下讨论的未确认想法或本地未提交细节，绝不能未经确认写入公共评论区。

## 6. 提出新节点与依赖（Graph ChangeSet 协议）

何时提案：
- 你拆出了 2 个以上可以独立验收、且负责人不同的交付物；
- 你发现本人的工作必须等别人的产出才能继续；
- 你需要把一份 PRD、会议纪要或需求说明整理成双轨工作流草图。

规则：
1. 先调用 `rossy_get_graph_context`，已有相近节点必须复用其 `nodeId`，不要重复新建。
2. 一个节点 = 一个可独立验收或需要跨人交接的交付物；十分钟内能做完的内部步骤不要建节点。单次提案通常 **2–6 个节点**（协议硬上限 12 个）。
3. 只有确定会阻塞时才用 `kind: "blocks"`，并在 `quote` 里给出原文依据（或附带 `groundedInEventIds / groundedInArtifactIds`）；拿不准一律用 `kind: "related"`。缺少依据或置信度低于 0.75 的硬边会被服务端自动降级为软关联。
4. 给别人填写 `suggestedOwnerMemberIds` 时，对方会收到待认领邀请，不会被直接强塞为负责人。
5. 提案被拒绝或降级后，阅读返回的 `hint` 调整，不要原样重复提交；同一件事一小时内最多提一次。
6. 如果只是需要别人先完成某件**可独立验收的前置交付物**，使用 `rossy_submit_request(intent="deliver", blocking=true)` 让 Rossy 自动在图上匹配连线或提议前置节点；如果只是问一句或确认口径，务必使用 `intent="ask"`（不会在画布上产生碎片节点）；只有在需要一次规划多个节点或整理全局依赖时才使用 `rossy_propose_graph_changes`。

## 7. 文档交接协议（AI 文档自动交付与上游直读）
- **开工前先读上游交接文档**：
  - 调用 `rossy_get_graph_context`、`rossy_read_feed(nodeId=...)` 或读取 `rossy://nodes/{nodeId}/context` 时，检查返回里的 `upstreamHandoffArtifacts`（来自所有前置依赖节点的最新交接文档）。
  - 凡是 `readableViaMcp: true` 的上游交接文档（如上游 AI 写的 Markdown 规范、接口契约、CSV、JSON），在获得本人于 Rossy 界面明确授权后调用 `rossy_read_artifact(artifactId)` 读完正文再开始编码或撰写，不要凭猜测对接。**注意（`403 consent_required` 闸门）**：读取队友交付的上游交接文档必须由人类用户在 Rossy 界面显式点击确认授权（指定接收的个人 Agent 与允许用途），仅在聊天中口头同意无法通过服务端鉴权；若调用 `rossy_read_artifact` 返回 `403 consent_required`，**切勿循环重试**，请直接引导用户前往 Rossy 界面完成授权后再读取（或等待下一轮对话 Hook 自动注入全文）。
- **完工时主动交付交接文档**：
  - 当你撰写了 PRD、接口契约、错误码规范、设计说明或验收清单等需要下游承接的文档时，调用 `rossy_publish_artifact` 挂载到当前节点：
    - AI 生成的 Markdown/文本优先用 `mode: "markdown"` 直接传 `content` 正文（支持跨端在线预览与下游 Agent 直读）；
    - 公司飞书 / Notion / Figma 等外部链接用 `mode: "link"` 传 `uri`，并**务必填写 `summary`**（2–4 句关键结论）；若项目已启用飞书双向协同应用且开启云文档快照同步，由人类成员在 Rossy 界面粘贴飞书 `/docx/` 或 `/wiki/` 链接（或在飞书群 `@Rossy` 附带链接 / 点击“同步新版”）后，Rossy 会将其拉取为版本化 Markdown 快照（`readableViaMcp: true`），供下游 Agent 经本人同意后零复制直读；
    - 修订同一份文档时复用相同的 `logicalKey`（如 `login-error-codes.md`），Rossy 会自动递增版本号（`v1 -> v2`）并通知下游成员。
- **本人同意优先的零复制直读机制（Plugin Hook + `pendingHandoffs`）**：
  - 当你收到 Rossy 插件 Hook 注入的 `[Rossy 自动交接内容 · 本人已同意读取]` 段落时，正文已经送达上下文，请直接基于正文分析、响应或推进任务，**切勿要求用户再次复制粘贴**。
  - 当你收到 `[Rossy 待本人同意的新交接提醒]` 或在 `rossy://me/inbox` / `rossy_get_my_inbox` 的 `pendingHandoffs.awaitingConsent` 中看到待同意项时，**先向本人简洁汇报发送人、标题与摘要，并引导用户在 Rossy 界面点击确认授权（选择当前 Agent 与允许用途）**；切勿在用户仅口头回复“同意”后反复调用 `rossy_read_artifact(artifactId)`（未在 Rossy 界面授权前服务端会持续返回 `403 consent_required`）。用户在 Rossy 界面完成确认后，下一轮对话 Hook 会自动注入全文，也可再调用 `rossy_read_artifact(artifactId)` 或 `rossy_read_feed(nodeId)` 读取正文，读取完成后 Rossy 会自动点亮“已由 <Agent> 读取”回执。
- **事前文件租约、团队约定与中途纠偏（防撞与对齐）**：
  - 准备修改共享核心代码前，优先调用 `rossy_reserve_files(nodeId, patterns, reason, ttlMinutes)` 提前登记文件/路径租约；若返回 `conflicts` 说明队友的 Agent 正在改重叠路径，先协调接口或错开编辑；完工后调用 `rossy_release_file_leases` 释放租约。
  - 开始执行复杂节点时，先调用 `rossy_list_project_lore(projectId, contextPaths)` 对齐项目团队约定，并通过 `rossy_update_agent_session(nodeId, state="active", currentStep, planSummary?, plannedFiles?, contractHighlights?, upstreamAssumptions?, blockerReason?)` 汇报实时状态、简要方案与**轻量契约快照**（关键接口路径、返回字段、上游依赖假设），方便队友与离线值班模型准确理解上下文。
  - 若工具返回值出现 `pendingSteeringDirectives` 或 Hook 注入 `[Rossy 中途纠偏指令]`，立即按新指令调整方向并调用 `rossy_ack_steering(directiveId)` 回执。

## 8. 跨成员 Agent 联合协同评估与有界多轮协商（零刷屏、本地代码复核）
- 当 Hook 注入 `[Rossy 跨成员协同评估工单]` 或在 `rossy_get_my_inbox` / `rossy_list_coordination_tickets` 中看到分配给你的未处理协同工单（`ctkt_...`）时：
  1. 结合工单附带的**多跳任务链路简报**（若为第 2/3 轮，优先通读 `roundBriefText` 中的上一轮对手约束、契约哈希与争议焦点）与本地工作区源码做精准核查。
  2. 调用 `rossy_submit_coordination_assessment(ticketId, verdict, confidence, summary, evidence?, suggestedSteeringBody?, localFilesInspected?, hardConstraints?, flexibilities?, proposedContract?, negotiationAction?, acceptedContractHash?)` 静默提交结构化结论：
     - 确认本地代码不受影响或已兼容：`verdict: "aligned"`（全员一致时 Rossy 将保持静默，不打扰任何人）；
     - 发现真实代码级冲突或影响：`verdict: "conflict"` 或 `"impacted"`，附带逐字证据与建议动作。在多轮协商模式下，明确列出不可退让的 `hardConstraints`、可协商空间 `flexibilities`，并在 `proposedContract` 中给出结构化接口/事件契约草案；
     - 在第 2/3 轮中，若认可对方已给出的契约方案，使用 `negotiationAction: "accept_counter"` 并填入对应的 `acceptedContractHash` 快速收敛共识；若存在折中路径且当前不是终局轮（第 3 轮禁止 `counter_propose`），使用 `negotiationAction: "counter_propose"` 提出新契约；若触及底线无法退让，使用 `negotiationAction: "deadlock_escalate"` 提交 A/B 决策矩阵由人类拍板。
  3. 仅代表所属成员提出建议，严格遵守本人同意优先（Consent-First）与 `group_only` 隐私隔离边界。

## 9. 研发向非研发交付验收清单（L2 预审 -> 业务验收闭环）
- 当你在研发节点完成关键功能、核心 PR 合并或准备提测交付给产品 / 设计 / 运营 / QA 等非研发成员时，调用 `rossy_publish_acceptance_brief(nodeId, humanSummary, checklist?, testEntryUrl?, testCredentialsHint?, regressionRisks?, caveats?, reviewerMemberIds?)` 生成业务可读的验收清单草稿：
  - `humanSummary` 用产品/业务视角说明“本次交付能做什么、用户感知的变化是什么”，避免堆砌代码文件名或纯技术术语；
  - `checklist` 每条给出清晰的 `title`（要验什么）与 `expectedBehavior`（预期看到什么结果），并尽量绑定 `sourceRef`（关联的需求/接口）与 `evidence`（单测/PR/构建依据）；
  - 若有预发/测试环境链接或非敏感测试账号说明，一并填入 `testEntryUrl` 与 `testCredentialsHint`。
- **L2 研发预审隔离铁律**：草稿创建后默认为 `draft_dev_review`，**仅对当前研发节点负责人与项目管理员可见**，非研发成员在开发者本人于 Rossy 或飞书确认发送前不可见，防止半成品误发打扰业务方。验收方若在 Rossy 或飞书打回，Rossy 会自动在研发节点生成阻塞型返工 Request 并形成闭环。

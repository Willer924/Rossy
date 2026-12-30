# 14 · Rossy 架构设计规格书：Steward vs ImpactReview 边界 & P0 主责/答疑分离与插件 v0.7.0 升级

> **版本**：v1.0（已定稿 · 决策 1A / 2A / 3A 已拍板） · **日期**：2026-12-30
> **代码基线**：`main` (`b9701b3`) + 当前工作区交付/总览演进
> **前置上下文**：承接 [13 · Rossy 与 Linear 的产品架构对比](13-rossy-product-architecture.md) 与 [11 · Rossy Steward MVP 规格书](11-coordinator-agent-mvp-spec.md)

---

## 0. 已拍板的 3 项核心产品决策（锁定）

| 决策项 | 定稿选择 | 锁定行为细则 |
| :--- | :--- | :--- |
| **1. `replace_primary` 移交主责被接受后，原主责人去向** | **选项 A** | 默认**退为历史参与者（移出 `ownerMemberIds`）**，避免移交后继续收到后续改版复核打扰；仅当发起时显式勾选“同时保留我为共同交付人（`retainPreviousOwner: true`）”才留在 `ownerMemberIds`。原主责人保留对项目的正常访问权与历史记录。 |
| **2. 已有 `rules` 的文档经 MCP / 飞书无预览发布 `vN`** | **选项 A** | 事务内自动延续规则账本，为关联下游生成 `ImpactReview(unknown)` 挂给发布者，**暂不盲目广播全员**；同步唤醒 Steward 基于 Diff 为发布者生成规则命中与范围预判建议，发布者确认后再定向派发给真正受影响的下游。 |
| **3. MCP `rossy_submit_request` 未传 `intent` 的兼容策略** | **选项 A + 插件 `v0.7.0` 升级** | 服务端严格正交：未传 `intent` 一律默认 `"ask"`（永不隐式改责任、永不隐式触发 Scheme B 自动建图）。同步发布插件 `v0.7.0` 升级包、单源版本号治理、`--upgrade` 无损升级与 L2 草稿箱一键切意图过渡护栏。 |

---

## 1. Part A · `Steward (handoff_drift)` vs `DeliveryService (ImpactReview)` 边界设计

### 1.1 现状问题（源码实证的 6 处裂缝）

当前 [rules-engine.ts](../apps/server/src/coordinator/rules-engine.ts) 使用一行粗粒度互斥开关 `if (!nextArtifact || nextArtifact.impactScoped) return null;` 隔离两套系统，导致 6 处架构裂缝：

1. **普通发布“双卡轰炸”**：非预览发布（MCP / 飞书同步 / 普通上传）同时触发 `HandoffService`（`release:<artifactId>`）与 Steward `handoff_drift`（`cprop:<proposalId>`），[actionQueue.ts](../apps/desktop/src/utils/actionQueue.ts) 未合并分组键，下游收件箱出现两张重复卡。
2. **`impactScoped` 发布“砍废 Steward”**：规则预览发布时 Steward 一刀切静音，导致 `unknown` 范围失去 Diff 预判，且运行中的旧版 `AgentSession` 失去中途 `SteeringDirective` 纠偏。
3. **跨版本混发产生僵尸提案**：`v2` 普通发布生成 Steward 提案后，`v3` 带预览发布只清理 `AgentDispatchItem` 与 `ImpactReview`，旧 Steward 提案永久悬空。
4. **MCP / 飞书升版导致规则账本静默断链**：`v2` 带预览生成 `ImpactReview` 后，`v3` 无预览发布把旧复核全标 `superseded` 却不生成新复核，改版追踪断链。
5. **闭环动作互相不认账**：`ImpactReview` 决议 `adopted / unaffected` 不自动收敛对应 Steward 提案；反之亦然。
6. **`logicalKey` 规范化与选人分叉**：`DeliveryService` 把空格转 `-` 并截断 80 字符，`Steward` 仅 `.trim().toLowerCase()`；且 Steward 规则引擎用 `dn.ownerMemberIds[0]!` 硬猜唯一接收人并截断前 3 个下游。

### 1.2 目标架构原则：单一事实账本（Ledger）+ 分层智能副驾（Co-pilot）

- **`DeliveryService` + `HandoffService` = 唯一的版本影响与交接事实账本（System of Record）**。所有面向用户的“是否受影响、是否已授权 Agent 读取、是否已采用新版”以 `artifactId` 为唯一锚点。
- **`Rossy Steward` = 无权威写入权的按需侦察与执行纠偏副驾（Advisory Co-pilot）**。不再平行发放“版本升级提醒卡”，仅负责：
  1. `keep` 分支：**绝对硬静音**；
  2. `unknown` 复核行：**仅向发布者**生成基于 Diff 的范围预判建议（`driftRole: "unknown_scope_assist"`，折叠进 `scope:<artifactId>`）；
  3. `review` 分支或自由文档下游**且存在运行中旧版 `AgentSession`**：精准生成中途纠偏草稿（`driftRole: "session_steering"`，强制折叠进 `release:<artifactId>`）；
  4. 无 `unknown` 且无运行中旧版 `AgentSession`：**0-Token `finish_noop`**。

```mermaid
flowchart TB
    PUB["文档发布 (Web 带预览 | Web 普通 | MCP | 飞书同步)"] --> NORM["统一 normalizeArtifactLogicalKey()\n+ 原子事务保存 ArtifactRef vN"]
    NORM --> CLEAN["事务内清理同 logicalKey 旧版:\n1. dismiss 旧 AgentDispatch\n2. supersede 旧 ImpactReview\n3. supersede 旧 handoff_drift 提案 & 取消旧防抖 Job"]
    CLEAN --> BRANCH{"发布路径 & 规则账本判定"}

    BRANCH -->|"路径 1: 带规则预览 (impactScoped=true)"| L1["写入 ImpactReview (review|unknown|keep)\n仅向 review 下游发 AgentDispatch"]
    BRANCH -->|"路径 2: 无预览发布, 但该文档已有 rules/历史引用"| L2["自动延续账本!\n生成 unknown 复核挂给发布者\n暂不盲目广播全员"]
    BRANCH -->|"路径 3: 纯自由文档 (无 rules/引用)"| L3["标准 AgentDispatch 交接"]

    L1 & L2 & L3 --> GATE{"Steward Layer 0 分级唤醒"}
    GATE -->|"keep 分支"| MUTE["硬静音"]
    GATE -->|"存在 unknown 复核行"| ASSIST["仅向发布者提供范围预判\n(driftRole=unknown_scope_assist, 归并 scope:artifactId)"]
    GATE -->|"review/自由下游 + 有运行中旧版 AgentSession"| STEER["生成定向 SteeringDirective 草稿\n(driftRole=session_steering, 归并 release:artifactId)"]
    GATE -->|"其余情况"| NOOP["0-Token finish_noop"]
```

### 1.3 协议与联动契约

1. **统一函数上移**：在 [packages/protocol/src/delivery.ts](../packages/protocol/src/delivery.ts) 导出共享 `normalizeArtifactLogicalKey(raw?, fallback?)`，全仓统一调用。
2. **扩展 `CoordinatorProposalActionPayload`**（存于现有 `action_payload_json`，零表变更）：
   - `driftRole?: "session_steering" | "unknown_scope_assist"`
   - `linkedImpactReviewIds?: string[]`
   - `scopeSuggestions?: Array<{ impactReviewId: string; nodeId: string; outputId?: string; suggestedDecision: "review" | "keep"; suggestedRuleIds?: string[]; rationale: string; quote: string }>`
3. **双向生命周期自动闭环**：
   - 上游升版事务内自动 `supersede` 同 `(projectId, sourceNodeId, logicalKey)` 旧 `handoff_drift` 提案并移除未触发防抖 Job；
   - 发布者确认完所有 `unknown` 行 → 自动收敛对应 `unknown_scope_assist` 提案；
   - 下游成员在 `ImpactReview` 决议 `adopted / unaffected` → 自动消除其对应的 `session_steering` 待办目标，全部闭环则提案自动 `accepted / dismissed`（附 `resolutionNote`）；
   - 前端 [actionQueue.ts](../apps/desktop/src/utils/actionQueue.ts) 对 `scenario === "handoff_drift"` 按 `scope:<artifactId>` 或 `release:<artifactId>` 强制折叠，且主账本（`impact` / `handoff`）优先作 `primary`。

---

## 2. Part B · P0 主责人 / 被咨询人 / 验收人 / 执行 Agent 分离方案

### 2.1 领域模型与不变量

1. **`WorkNode` 新增可选字段 `primaryOwnerMemberId?: string`**（SQLite `work_nodes` 新增 `primary_owner_member_id TEXT`）：
   - 不变量：非空 `primaryOwnerMemberId` 必须包含于 `ownerMemberIds`；从 `ownerMemberIds` 移除该成员时同步清空 `primaryOwnerMemberId`（除非显式指定新主责）。
   - 单人创建默认主责：新建节点若 `ownerMemberIds.length === 1` 自动设为 `primaryOwnerMemberId`；历史多人节点（`ownerMemberIds.length > 1` 且无 `primaryOwnerMemberId`）**绝不按数组第 0 位推断**，保留原成员与权限并显式提示确认主责。
   - **全仓统一解析器**：在 [packages/protocol/src/permissions.ts](../packages/protocol/src/permissions.ts) 导出 `resolveNodeAccountability(node)`，返回 `{ primaryOwnerId, deliveryOwnerIds, needsPrimaryClarification }`，替换全仓所有 `ownerMemberIds[0]` 硬编码。
2. **`RequestPayload` 新增合作意图字段**（存于现有 `thread_items.payload_json`，零表变更）：
   - `intent?: "ask" | "handoff" | "accept" | "deliver"`（历史记录缺省视为 `"legacy"`；新请求默认 `"ask"`）
   - `handoffMode?: "replace_primary" | "add_co_owner"`
   - `retainPreviousOwner?: boolean`（`replace_primary` 时默认 `false`）
   - `handoffDecision?: "pending" | "accepted" | "declined" | "cancelled"`
   - `handoffDecidedBy?: string` / `handoffDecidedAt?: string` / `handoffDeclineReason?: string`
   - `baseOwnerFingerprint?: string`（乐观锁，防止待接手期间原负责人变化）

### 2.2 请求意图后果矩阵

| `intent` | UI 文案 | 写入 `ownerMemberIds`？ | 触发 Scheme B 自动建图？ | 影响后续改版预览名单？ | 权限与 Agent 边界 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`ask`** *(默认)* | 请答复 | **绝不写入**（关闭前后均不污染） | **不触发** | **绝不加入** | 咨询不提权（校验 `canViewNode`，`group_only` 组外返回 `403`）；被咨询人无需为 owner 即可回复该请求 |
| **`handoff`** | 请接手 | 确认前不变；仅目标人本人点击“接受接手”后生效（`replace_primary` 默认移出原主责，除非 `retainPreviousOwner: true`；`add_co_owner` 追加） | **不触发** | 接受前按原负责人；接受后按新责任人 | 仅目标人本人可响应（Agent 返回 `403`）；`replace_primary` 限定 1 位候选人；**接受业务接手 ≠ 授权个人 Agent 读取材料** |
| **`accept`** | 请验收 | **绝不写入**（验收人存 `AcceptanceBrief.reviewerMemberIds`） | **不触发** | 仅当改版命中对应验收项关联规则时提醒复验 | 验收人对结论负责，退回返工路由至 `resolveNodeAccountability()` |
| **`deliver`** | 请产出前置 | 不修改当前节点负责人 | **允许触发**（跨人阻塞生成/关联前置节点） | 仅对新节点的交付责任人生效 | 遵循独立节点标准权限与交接授权 |

---

## 3. Part C · 插件 `v0.7.0` 升级与零断层过渡架构

1. **版本单一真相源**：以 [packages/protocol/src/types.ts](../packages/protocol/src/types.ts) `CURRENT_ROSSY_PLUGIN_VERSION = "0.7.0"` 为唯一真相源；同步统一 `agentStatus.ts`、`mcp-server/package.json`、`mcp-server/src/index.ts`、`mcp-server/src/hook.ts`、`install-rossy-plugin.mjs` 及 `apps/desktop/src-tauri/resources/` 构建产物，并新增一致性回归单测拦截漂移。
2. **协议与 Skill v0.7 升级**：
   - `rossy_submit_request` 增加 `intent` / `handoffMode` / `retainPreviousOwner` 参数；
   - `rossy-hook.mjs` 在注入待办时显式渲染 `[请答复]`、`[邀请接手 · 需本人确认]`、`[请产出前置]` 与节点主责人，并支持服务端 `pluginUpgradeNotice` 按 24h 去重提示；
   - `SKILL.md` 升至 v0.7，明确三种合作意图边界并禁止代签接手。
3. **免凭据无损升级**：[install-rossy-plugin.mjs](../packages/plugins/install-rossy-plugin.mjs) 新增 `--upgrade` 模式，自动扫描本机已安装的 Antigravity / Codex / WorkBuddy / Claude 插件目录、复用既有凭据原地更新并备份 `.rossy.bak`。
4. **老插件过渡安全网**：
   - 服务端对未传 `intent` 且 `blocking: true` 的 MCP 请求仍严格按 `"ask"` 执行，同时在返回值中附带 `effectiveIntent: "ask"` 与 `upgradeHint`；
   - 研发轨 L2 私密草稿箱支持主人在批准发送前一键切换请求意图（`请答复 / 请接手 / 请产出前置`）。

---

## 4. 分 Wave 实施与必过验收标准

- **Wave 1（协议 + SQLite + 主责与意图底座）**：复跑 5.3 实验验证 `ask` 零污染；验证 `handoff` 接受/拒绝/撤回/并发锁与 `403` 防越权；验证历史多人节点不猜 `[0]`。
- **Wave 2（Steward vs ImpactReview 统一边界）**：验证普通发布不再双卡轰炸；验证 `v2 → v3` 混发无僵尸提案且规则账本不断链；验证 `keep` 分支硬静音与带空格标题 `logicalKey` 对齐。
- **Wave 3（API / MCP / IM / 插件 `v0.7.0` / 前端四角色与合并卡）**：验证 MCP 默认 `ask` + `upgradeHint`、L2 草稿切换意图、飞书 1v1 接手卡片、前端四角色展示与 `release:<artifactId>` 合并卡片、插件版本单源测试与 UI 视觉 QA 全绿。

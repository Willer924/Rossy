# 09 · Agent 建节点与语义自动建图：工程开发文档

> 版本：v1.1 · 2026-12-18（已完整吸纳 `09-dev-spec-review.md` 有效审核意见并完成逐行代码核查）  
> 关联前置文档：[08-auto-graph-building-plan.md](./08-auto-graph-building-plan.md) · [09-dev-spec-review.md](./09-dev-spec-review.md) · [Rossy_产品定位_v2.md](../Rossy_产品定位_v2.md)  
> 目标范围：交付 **公共底座（GraphChangeSet + 操作级授权 + 边来源追踪 + 软关联边 + 幽灵预览审核 + 观测埋点）** + **阶段 1（方案 B 阻塞 Request 确定性建边 + 方案 A 私人 Agent MCP 提案建图）** + **阶段 2（方案 C1/C2 文档与自然语言冷启动建图 + 单节点语义前置升级）**。  
> 明确暂不做：方案 D（服务端向量库与后台持续 LLM 扫描）、方案 E（Linear/多维表格外部导入）。

---

## 1. 背景与设计约束

### 1.1 现状缺口（经代码核实）
- `packages/mcp-server/src/tools.ts` 的 `ROSSY_MCP_TOOLS` 当前共有 **13 个工具**（另含 3 个 Resource、1 个 Resource Template 与 3 个 Prompt），仅提供 `rossy_create_or_link_subrequest`（强依赖 `parentNodeId`），缺少创建顶层节点、操作 `dependsOn` 依赖边、批量提议工作流子图的能力。
- `apps/server/src/http.ts` 的 `POST /api/v1/nodes` 已支持 `authorAgentId` 与 `dependsOn`，但缺乏面向 Agent 建图的提案审核层、操作级授权、批量原子落库与安全回滚机制。
- `packages/protocol/src/state-inference.ts` 中，阻塞型 `request` 只让发起节点变 `blocked`，未在拓扑图上显式形成跨人依赖边；`dependsOn` 任一前置未完成即标红，因此错边比多节点危害大得多。
- `apps/server/src/service.ts` 中 `createRequest`（第 2097–2102 行）会自动把 `targets` 合并进 `node.ownerMemberIds`，且 `updateRequestStatus(..., "resolved")` 存在 3 处入口（`resolveRequest`、`resolveElicitation`、`publishAgentReplyAndRequests`）；方案 B 必须针对这两个现状精确挂钩。
- `apps/desktop/src/utils/workflow.ts` 的 `suggestPredecessorNodes` 已预留 `source: "heuristic" | "semantic"` 契约，当前仅启用确定性规则引擎；`apps/desktop/src-tauri/src/lib.rs` 已具备 macOS Keychain `tier1_api_key` 调用能力（但参数偏小且通过命令行传参，建图需独立放大并改安全传参）。

### 1.2 六条不可违背的工程护栏
1. **边与节点分级治理**：新增 `relatedTo` 软关联边（仅视觉虚线展示，**绝不参与 `deriveNodeStatus` 的 `blocked` 判定**）；硬依赖 `dependsOn` 除“**人显式发出或经本人批准**的跨人阻塞型 `request`”外，一律必须经授权负责人人工确认才能写入主图。
2. **统一变更集入口与操作级授权**：无论是私人 Agent MCP 提案、确定性规则建图，还是自然语言冷启动拆图，全部走 `GraphChangeSet` 统一模型，共享校验、画布预览、审计日志、观测统计与回滚能力；审核权限精细到**单条操作（Per-Op）**，跨人硬依赖必须由被依赖方（上游负责人）或管理员确认，杜绝单方面替他人做承诺。
3. **零信任审批隔离**：Agent Token 仅能提交提案（需 `write_graph` Scope，并受频率限流）；`apply` / `reject` / `revert` 路由在 `permissions.ts` 中严格标记为 `"human_only"`，Agent 绝不可自批自建。
4. **BYOA 零服务端算力**：服务端不持有也不调用任何 LLM Key。语义拆图优先由成员自己的私人 Agent（经 MCP）完成；端内快捷拆图复用桌面端 Rust macOS Keychain 的 `tier1_api_key`，无 Key 或 Web 端无缝降级为离线规则切分 + 一键复制给私人 Agent。
5. **不破坏既有排版**：新落图节点采用三锚点增量防遮挡局部排版（顺着已有前置向右生长、顺着已有后继向左生长、或落在底部空闲区），绝不触发全局重排去打乱用户手摆的既有节点。
6. **UI 与文案红线**：严格遵守 `DESIGN.md` 与 `npm run lint:ui`（禁止硬编码 hex Tailwind 类、禁止小于 12px 字号、禁止左色条、禁止 `uppercase`、禁止直角引号与方头括号、全项目使用专业中性称谓如 `本人`、`负责人`、`所属成员`、`待本人确认`）。

---

## 2. 系统架构与端到端数据流

```mermaid
flowchart TB
    subgraph Entry["三大建图来源（统一输出 GraphOp[]）"]
        A["方案 A · 私人 Agent MCP\nrossy_propose_graph_changes\n(Codex / Claude / Antigravity / OpenClaw)"]
        B["方案 B · 阻塞 Request 钩子\n有明确接收人时触发 (人发出或本人批准)\nAgent 自主 L3 阻塞请求转 pending 提案"]
        C["方案 C · 冷启动建图\nC1: MCP Prompt 读文档\nC2: 端内粘贴文本 (Tier-1 Key / 离线规则)"]
    end

    subgraph Core["协议校验与服务端引擎"]
        G["validateGraphChangeSet + 操作级授权\n限额 · 查重 · 溯源 · Kahn 判环 · Per-Op Reviewer"]
        DB["SQLite\ngraph_changesets · graph_edge_origins\nwork_nodes.related_to_json · projects.graph_version"]
        TX["applyGraphChangeSet / revertGraphChangeSet\n单事务原子落图 · 三锚点增量排版 · 冲突检测回滚"]
        SSE["RealtimeHub (SseClient.canReceive -> service.canReceiveRealtime)\ngraph_changeset.created / applied / reverted"]
    end

    subgraph UI["桌面端 / Web 伴随端审核体验"]
        GHOST["WorkflowGraph.tsx\n幽灵虚线节点 + 虚线边 + 软关联线 + 误报反馈"]
        PANEL["GraphChangeSetReviewPanel.tsx\n按授权逐条勾选 · 复用已有节点 · 白名单微调"]
        INBOX["InboxView.tsx\n待确认图变更卡片 + 8 秒撤销 + 观测统计"]
    end

    A --> G
    C --> G
    B -->|"人发出/已批准: 自动落库并留存可回滚 ChangeSet"| TX
    B -->|"Agent L3 自主发出: 转待审提案"| G
    G --> DB
    DB --> SSE
    SSE --> GHOST
    SSE --> PANEL
    SSE --> INBOX
    PANEL -->|"human_only: apply / reject"| TX
    INBOX -->|"human_only: revert"| TX
    TX --> DB
```

---

## 3. 协议层与数据模型设计（`packages/protocol`）

### 3.1 新增与扩展类型（`packages/protocol/src/types.ts`）

```ts
// 1. 扩展 AgentScope，新增图变更提案权限
export type AgentScope =
  | "read"
  | "triage"
  | "write_progress"
  | "write_collab"
  | "write_graph"
  | "owner_private";

// 新建与未自定义 scopes 的 Agent 默认开启提案权（提案不直接改图，落图仍受 human_only + 操作级授权保护）；
// 已有显式自定义 scopes_json 的 Agent 不强制篡改，由成员在设置中心按需勾选。
export const DEFAULT_AGENT_SCOPES: AgentScope[] = [
  "read",
  "triage",
  "write_progress",
  "write_collab",
  "write_graph",
  "owner_private",
];

export const ALL_AGENT_SCOPES: AgentScope[] = [...DEFAULT_AGENT_SCOPES];

// 2. 边类型：blocks = 硬依赖（写入 dependsOn，影响状态）；related = 软关联（写入 relatedTo，不影响状态）
export type GraphEdgeKind = "blocks" | "related";

// 3. WorkNode 新增软关联字段与来源标记（向后兼容，全部可选）
export interface WorkNode {
  // ...保留全部现有字段
  /** Soft non-blocking related node IDs (visual cue only, NEVER triggers blocked status). */
  relatedTo?: string[];
  /** Optional origin request ID when auto-materialized by Scheme B (blocking request rule). */
  originRequestId?: string;
}

// 4. Project 新增图版本号与方案 B 开关
export interface Project {
  // ...保留全部现有字段
  /** Monotonic integer incremented automatically inside store on structural node/edge changes. */
  graphVersion?: number;
  /** Whether human-approved cross-member blocking requests auto-link or materialize upstream nodes (default true). */
  autoGraphFromBlockingRequest?: boolean;
}

// 5. 边来源记录（解决请求解决后精确降级与误报观测）
export type GraphEdgeOriginType =
  | "manual"
  | "request_rule"
  | "agent_proposal"
  | "doc_plan_agent"
  | "doc_plan_local";

export interface GraphEdgeOrigin {
  id: string;
  projectId: string;
  /** 下游等待节点 ID（即 dependsOn / relatedTo 所在节点） */
  nodeId: string;
  /** 上游前置/关联节点 ID */
  depNodeId: string;
  kind: GraphEdgeKind;
  originType: GraphEdgeOriginType;
  originRequestId?: string;
  changeSetId?: string;
  /** 用户点击“这条依赖不对”标记误报的时间 */
  dismissedAsFalsePositiveAt?: string;
  createdAt: string;
}

// 6. 图变更原子操作（*Ref 可为已有 nodeId，或同一变更集内的 tempId 如 "tmp_1"）
export type GraphOp =
  | {
      op: "add_node";
      tempId: string;
      title: string;
      description?: string;
      track: ProjectTrack;
      priority?: PriorityLevel;
      parentRef?: string;
      /** 建议负责人：仅当包含操作人本人时可直接落为负责人；指定他人时按“待认领 + 定向请求”流转，不强塞 */
      ownerMemberIds?: string[];
      groupIds?: string[];
      /** 若命中已有节点，审核时可切换为复用已有节点而非新建 */
      reuseExistingNodeId?: string;
      rationale?: string;
    }
  | {
      op: "add_edge";
      /** 上游前置节点引用（被依赖方） */
      fromRef: string;
      /** 下游后继节点引用（等待方，即 toRef.dependsOn 包含 fromRef） */
      toRef: string;
      kind: GraphEdgeKind;
      reason: string;
      quote?: string;
    }
  | {
      op: "link_parent";
      childRef: string;
      parentRef: string;
      reason?: string;
    }
  | {
      op: "remove_edge";
      fromNodeId: string;
      toNodeId: string;
      kind: GraphEdgeKind;
      reason: string;
    };

/** 审核时允许通过 opOverrides 修改的白名单字段（严禁修改 fromRef/toRef/parentRef 或把 related 升级为 blocks） */
export interface GraphOpOverride {
  title?: string;
  description?: string;
  track?: ProjectTrack;
  priority?: PriorityLevel;
  groupIds?: string[];
  reuseExistingNodeId?: string;
  /** 仅允许单向降级：blocks -> related */
  downgradeToRelated?: boolean;
}

export type GraphChangeSetSource =
  | "agent_proposal"
  | "request_rule"
  | "doc_plan_agent"
  | "doc_plan_local";

export type GraphChangeSetStatus =
  | "pending"
  | "partially_applied"
  | "applied"
  | "rejected"
  | "stale"
  | "reverted";

export interface GraphOpValidationIssue {
  opIndex: number;
  severity: "error" | "warn";
  code:
    | "duplicate_node"
    | "cycle_detected"
    | "missing_ref"
    | "depth_exceeded"
    | "fanout_exceeded"
    | "missing_grounding"
    | "downgraded_to_related"
    | "self_edge"
    | "edge_exists";
  message: string;
  suggestedExistingNodeId?: string;
  suggestedExistingTitle?: string;
}

export interface GraphOpAuthRequirement {
  opIndex: number;
  /** 有权确认该条 op 的成员 ID 列表（项目/工作空间管理员始终拥有兜底权限） */
  allowedReviewerIds: string[];
  /** 说明为何需要特定成员确认，如“需上游负责人确认阻塞承诺” */
  reason: string;
}

export interface GraphChangeSetUndoRecord {
  createdNodeIds: string[];
  addedBlocksEdges: Array<{ nodeId: string; depNodeId: string }>;
  addedRelatedEdges: Array<{ nodeId: string; relatedNodeId: string }>;
  removedBlocksEdges: Array<{ nodeId: string; depNodeId: string }>;
  removedRelatedEdges: Array<{ nodeId: string; relatedNodeId: string }>;
  addedParentLinks: Array<{ childId: string; parentId: string; wasPrimary: boolean }>;
}

export interface GraphChangeSet {
  id: string;
  projectId: string;
  source: GraphChangeSetSource;
  summary: string;
  proposedByMemberId: string;
  proposedByAgentId?: string;
  ops: GraphOp[];
  perOpConfidence: number[];
  groundedInEventIds: string[];
  groundedInArtifactIds: string[];
  /** 汇总所有待审 ops 的 allowedReviewerIds 并集，用于收件箱与 SSE 路由 */
  reviewerMemberIds: string[];
  /** 操作级授权明细（应用前按覆盖后的 ops 实时重算） */
  perOpAuth: GraphOpAuthRequirement[];
  validationIssues: GraphOpValidationIssue[];
  status: GraphChangeSetStatus;
  baseGraphVersion: number;
  appliedOpIndexes: number[];
  /** 是否在审核中被人工修改过（用于观测“直接接受率” vs “修改后接受率”） */
  editedOnApply?: boolean;
  appliedByMemberId?: string;
  appliedAt?: string;
  revertedByMemberId?: string;
  revertedAt?: string;
  undoRecord?: GraphChangeSetUndoRecord;
  createdAt: string;
  updatedAt: string;
}
```

> **方向约定（严防写反）**：`add_edge { fromRef: A, toRef: B, kind: "blocks" }` 语义为 **“A 阻塞 B / B 依赖 A”**，落库时将 `A` 写入 `B.dependsOn`，画布箭头方向为 `A ──→ B`（与现有 `WorkflowGraph.tsx` 从前置指向后继的箭头方向完全一致）。

### 3.2 协议校验、操作级授权与增量排版模块（新增 `packages/protocol/src/graph-changeset.ts`）

导出纯函数供服务端与前端共用，零外部依赖：

1. **三层节点数量口径（统一对齐）**：
   - **Skill / Prompt 推荐粒度**：`2–6` 个交付物节点（保证画布清晰不过载）；
   - **端内 Tier-1 轻量模型单次解析上限**：`10` 个节点；
   - **协议硬上限常量**：`MAX_NEW_NODES_PER_CHANGESET = 12`、`MAX_OPS_PER_CHANGESET = 24`、`MAX_AGENT_PROPOSALS_PER_HOUR = 10`。
2. **`validateGraphChangeSet(input)`（4 道防线 + 自动降级）**：
   - 检查 `ops.length` 与 `add_node` 数量上限；检查所有 `tempId` 唯一且不与已有 `nodeId` 冲突；
   - **逐条查重（复用 `findSimilarNodes`）**：
     - 对每条未设置 `reuseExistingNodeId` 的 `add_node`，与项目现有未删除节点比对：相似度 `>= 0.82` 输出 `warn` + `code: "duplicate_node"` + `suggestedExistingNodeId`。（设计说明：现有单节点创建接口中 `0.82` 为硬拦截以阻断手误；批量建图场景若因单个节点相似就整单拒收会丢失整张草图，因此有意调整为单条 `warn` 并在审核 UI 提供一键“改为复用已有节点”，同时配合 5.1(2) 的新增重复二次拦截兜底）；
     - 若同批内部两个 `add_node` 之间相似度 `>= 0.88`，属于明显的自相重复幻觉，直接标 `error` 拦截；
   - **溯源硬约束（与现有四道防线及方案 C2 统一对齐，移除 `summary` 绕过漏洞）**：
     - 设 `hasSourceGrounding = groundedInEventIds.length > 0 || groundedInArtifactIds.length > 0`；
     - `link_parent` 或带 `parentRef` 的 Agent 拆子项：若 `!hasSourceGrounding`，标 `error`（延续现有 `validateSubNodeCreation` 的强制溯源防线）；
     - Agent 提出的 `add_edge(kind="blocks")`：必须带非空 `quote` 或 `hasSourceGrounding`，否则在提案入库时**自动降级为 `kind: "related"`** 并记 `warn (code: "downgraded_to_related")`；
     - Agent 提出的顶层 `add_node`：若 `!hasSourceGrounding`，强制输出 `warn (code: "missing_grounding")`，审核抽屉显著标注“无来源依据，请核对必要性”；
   - **层级与扇出检查**：对 `parentRef` 和 `link_parent` 复用 `getNodeNestingDepth`（总深度 `<= 3`）与每父节点扇出上限（Agent `<= 5`，人类 `<= 12`）；
   - **合并图 Kahn 拓扑强判环（`detectCombinedDependencyCycle`）**：
     - 将现有项目全部未删除节点的 `dependsOn` 与本批 `add_edge(kind="blocks")`（以及 `remove_edge(kind="blocks")`）合并为虚拟有向图；
     - 运行 Kahn 算法检查是否存在环路；对每条引入环路的 `add_edge` 精准标注 `severity: "error", code: "cycle_detected"`；
     - 同理对 `parentRef` / `link_parent` 执行合并父子图判环。
3. **`computePerOpAuthorization(input)`（操作级授权，解决单方面承诺问题）**：
   - 输入：`ops`、`existingNodes`、`proposedByMemberId`、`projectAdminIds`；
   - 逐条规则：
     - **`add_edge(kind="blocks")`** 且 `fromRef` 解析为已有节点 `U` 且 `U.ownerMemberIds.length > 0` 且 `!U.ownerMemberIds.includes(proposedByMemberId)`：
       - `allowedReviewerIds = [...U.ownerMemberIds]`（跨人硬依赖必须由**上游被依赖方负责人**或管理员确认，不能由发起人单方面把别人标成阻塞方）；
     - **`remove_edge(kind="blocks")`**（删除硬边 `fromNodeId -> toNodeId`）：
       - `allowedReviewerIds = union(fromNode.ownerMemberIds, toNode.ownerMemberIds)`（若两端均无负责人则回退为 `[proposedByMemberId]`）；
     - **`add_node`、`link_parent`、`add_edge(kind="related")`、`remove_edge(kind="related")` 及同人硬边**：
       - `allowedReviewerIds = [proposedByMemberId]`；
     - **负责人防强塞原则**：对 `add_node` 中包含的非操作人 `ownerMemberIds`（例如 A 提案并确认新建一个归属 B 的节点），落库时**不直接写入 `ownerMemberIds`**，而是保持 `ownerMemberIds: []`（待认领）并自动附带一条定向给 B 的初始 `Request`（走 Rossy 既有认领闭环），仅当 `ownerMemberIds` 含确认人本人时才直接写入本人为负责人；
   - `reviewerMemberIds = unique(flatten(perOpAuth.map(a => a.allowedReviewerIds)))`。
4. **`inferTrackForMember(member, projectNodes, projectDefaultTrack)`（消除英文关键词与 UI 设计师误判）**：
   - 优先级 1：统计该成员在当前项目已有未删除节点中的 `engineering` vs `general` 数量，取严格多数者；
   - 优先级 2：匹配中英文职责画像：
     - 显式非研发角色先判定：`/(ui设计|ux设计|交互设计|视觉设计|design|product|pm|ops|marketing|research|copy|legal|设计|产品|运营|调研|文案|市场|法务)/i` → `"general"`；
     - 研发角色判定（剔除裸 `ui`）：`/(backend|frontend|fullstack|api|dev|eng|infra|sre|qa|ios|android|rust|后端|前端|全栈|研发|开发|架构|测试|运维|客户端|算法)/i` → `"engineering"`；
   - 优先级 3：兜底返回 `projectDefaultTrack`。
5. **`computeIncrementalLayout(existingNodes, newNodes, newEdges)`（三锚点增量防遮挡排版）**：
   - 仅计算本次新增节点的 `(posX, posY)`，**绝不修改任何既有节点坐标**；
   - 卡片占位尺寸常量：`NODE_W = 280`，`NODE_H = 190`，列间距 `COL_GAP = 380`，行间距 `ROW_GAP = 250`；
   - **三类锚点策略**：
     1. **顺流锚点（新节点依赖既有节点）**：取所有涉及的既有前置节点中最右 `maxX` 与平均 `avgY`，`anchorX = maxX + COL_GAP`，`anchorY = avgY`，按本批拓扑层从左向右生长；
     2. **逆流锚点（新节点无既有前置，但作为既有节点集合 `S` 的上游前置——覆盖方案 B）**：取 `S` 中最左 `minX` 与平均 `avgY`，设该子图最右层对齐 `minX - COL_GAP`（即 `anchorX = minX - (maxLayer + 1) * COL_GAP`，`anchorY = avgY`；React Flow 无限画布原生支持负坐标，确保新建上游节点紧贴发起节点左侧）；
     3. **独立锚点（冷启动整图，无既有上下游）**：取既有全部节点最大 `maxY`（空画布取 `60`），`anchorX = 48`，`anchorY = maxY + ROW_GAP`；
   - **上下交替碰撞避让**：每摆放一个新节点，检查矩形 `[x - 24, y - 24, x + NODE_W + 24, y + NODE_H + 24]` 是否与既有节点或已摆放新节点相交；若相交则按 `0, +1, -1, +2, -2, ...` 倍 `ROW_GAP` 沿纵轴上下交替探测直至无碰撞（最多探测 30 次）。

### 3.3 权限矩阵更新（`packages/protocol/src/permissions.ts`）

- **`requiredScopeForMcpTool` 新增**：
  - `rossy_get_graph_context` → `"read"`
  - `rossy_propose_graph_changes` → `"write_graph"`
- **`requiredScopeForRestRoute` 新增**：
  - `POST /api/v1/graph-changesets/:id/apply` → `"human_only"`
  - `POST /api/v1/graph-changesets/:id/reject` → `"human_only"`
  - `POST /api/v1/graph-changesets/:id/revert` → `"human_only"`
  - `POST /api/v1/nodes/:id/dependencies/:depId/false-positive` → `"human_only"`
  - `POST /api/v1/projects/:id/graph-changesets` → `"write_graph"`
  - `GET /api/v1/projects/:id/graph-changesets` → `"read"`
  - `GET /api/v1/projects/:id/graph-metrics` → `"read"`
  - `POST /api/v1/nodes/:id/related` / `DELETE /api/v1/nodes/:id/related/:relatedId` → `"write_collab"`

---

## 4. 存储层与迁移（`apps/server/src/store.ts`）

### 4.1 幂等 SQLite 迁移（在 `RossyStore.migrate()` 内追加）

```sql
-- 1. 图变更集表
CREATE TABLE IF NOT EXISTS graph_changesets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  source TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  proposed_by_member_id TEXT NOT NULL,
  proposed_by_agent_id TEXT,
  ops_json TEXT NOT NULL,
  per_op_confidence_json TEXT NOT NULL DEFAULT '[]',
  grounded_in_event_ids_json TEXT NOT NULL DEFAULT '[]',
  grounded_in_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
  reviewer_member_ids_json TEXT NOT NULL DEFAULT '[]',
  per_op_auth_json TEXT NOT NULL DEFAULT '[]',
  validation_issues_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  base_graph_version INTEGER NOT NULL DEFAULT 1,
  applied_op_indexes_json TEXT NOT NULL DEFAULT '[]',
  edited_on_apply INTEGER NOT NULL DEFAULT 0,
  applied_by_member_id TEXT,
  applied_at TEXT,
  reverted_by_member_id TEXT,
  reverted_at TEXT,
  undo_record_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_graph_changesets_project_status
  ON graph_changesets (project_id, status, created_at DESC);

-- 2. 边来源与误报观测表（支持请求解决后精确降级与“这条依赖不对”埋点）
CREATE TABLE IF NOT EXISTS graph_edge_origins (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  dep_node_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  origin_type TEXT NOT NULL,
  origin_request_id TEXT,
  changeset_id TEXT,
  dismissed_as_false_positive_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_graph_edge_origins_edge
  ON graph_edge_origins (project_id, node_id, dep_node_id, kind);

CREATE INDEX IF NOT EXISTS idx_graph_edge_origins_request
  ON graph_edge_origins (origin_request_id);
```

使用现有幂等 `ensureColumn` 辅助逻辑补列（不破坏老库）：
- `work_nodes` 增加 `related_to_json TEXT NOT NULL DEFAULT '[]'`、`origin_request_id TEXT`
- `projects` 增加 `graph_version INTEGER NOT NULL DEFAULT 1`、`auto_graph_from_blocking_request INTEGER NOT NULL DEFAULT 1`

### 4.2 `RossyStore` 统一收口与新增方法
- **自动递增 `graph_version`（消除遗漏）**：在 `store.upsertNode`、`markNodeDeleted`、`restoreDeletedNode` 内部比对既有行与新行的结构字段（新增、`deletedAt`、`parentId`、`linkedParentIds`、`dependsOn`、`relatedTo`），仅在结构发生变化时自动递增 `projects.graph_version`（纯拖动 `posX/posY`、改评论、改标题不递增版本）。
- `insertGraphChangeSet` / `updateGraphChangeSet` / `getGraphChangeSet` / `listGraphChangeSets` / `countRecentAgentChangeSets`。
- `insertGraphEdgeOrigin` / `listGraphEdgeOriginsForEdge` / `listGraphEdgeOriginsForRequest` / `deleteGraphEdgeOrigin` / `markEdgeOriginFalsePositive`。
- **删除联动清理**：在现有 `deleteNode` 与 `markNodeDeleted` 中顺带解除其他节点指向被删节点的 `relatedTo`（记录在 `deleteUndo` 中供恢复），防止产生失效软关联。

---

## 5. 服务端业务逻辑、API 与实时推送（`apps/server/src/`）

### 5.1 核心服务方法（`apps/server/src/service.ts`）

#### (1) `proposeGraphChangeSet(auth, input)`
1. 校验项目访问权限；若由 Agent 调用，校验 `write_graph` Scope 与 `countRecentAgentChangeSets(agentId, 1hAgo) < 10`（超限返回 `429`）。
2. 加载项目全部未删除节点与 `project.graphVersion`，调用 `validateGraphChangeSet`（含无依据 `blocks` 自动降级为 `related`）与 `computePerOpAuthorization`。
3. 若超出硬限额（`> 24` ops 或 `> 12` 新节点）抛出 `400`；单条 `error/warn` 保留在 `validationIssues` 中供审核抽屉高亮展示。
4. 持久化为 `status: "pending"`，通过 `RealtimeHub` 推送 `graph_changeset.created`（经 `SseClient.canReceive → service.canReceiveRealtime` 仅送达 `reviewerMemberIds` 与项目/工作空间管理员）。

#### (2) `applyGraphChangeSet(auth, changeSetId, input)`
入参：`{ acceptedOpIndexes?: number[]; opOverrides?: Record<number, GraphOpOverride>; acknowledgeNewDuplicates?: boolean }`
1. **白名单覆盖与实时重算授权**：
   - 仅从 `opOverrides` 抽取白名单字段（`title / description / track / priority / groupIds / reuseExistingNodeId / downgradeToRelated`）合并到本次申请执行的 ops，记录 `editedOnApply = Object.keys(opOverrides ?? {}).length > 0`；
   - **基于覆盖后的 ops 实时重算 `computePerOpAuthorization`**：校验本次请求的每条 `opIndex` 均尚未应用（未在 `appliedOpIndexes` 中），且当前操作人 `actorMemberId` 属于该条 op 的 `allowedReviewerIds` 或项目/工作空间管理员（否则返回 `403` 并指明需哪位上游负责人确认）。
2. **智能并发重检（拦截新错与新重复）**：
   - 基于最新项目节点对本次选中的 ops 重新运行 `validateGraphChangeSet`；
   - 若重检出现任何 `error`（如依赖的既有节点刚被删或形成新环），将变更集标为 `stale` 并返回 `409`；
   - 对比提案时的 `validationIssues` 与本次重检结果：若出现**新增的 `duplicate_node` 警告**且 `!input.acknowledgeNewDuplicates`，返回 `409`（`code: "new_duplicates_detected"`）并回传最新重复候选，要求审核人改选复用或显式确认后再提交。
3. **单事务原子落图（`this.store.transaction(() => { ... })`）**：
   - **Pass 1（处理本次选中的 `add_node`）**：
     - 若设置 `reuseExistingNodeId`，直接把 `tempId -> reuseExistingNodeId` 写入 `idMap`；
     - 否则用 `computeIncrementalLayout` 计算坐标并写入新节点：
       - 若 `ownerMemberIds` 仅含操作人本人，直接写入 `ownerMemberIds: [actorMemberId]`；
       - 若 `ownerMemberIds` 指定了其他成员，则**节点以 `ownerMemberIds: []`（待认领）落库**，并自动附带一条定向给目标成员的初始 `Request`（不绕过对方认领）；
       - 若 `ownerMemberIds` 为空，挂一条未指派初始 `Request` 触发静默分诊；
     - 记录 `idMap` 与 `undoRecord.createdNodeIds`。
   - **Pass 2（处理 `link_parent`、`add_edge`、`remove_edge`）**：
     - 通过 `idMap` 解析 `tempId`（支持已落库前置批次的 `tempId` 映射记录，以便 `partially_applied` 后其他审核人继续确认剩余边！）；
     - 写入 `dependsOn` / `relatedTo` 并同步写入 `graph_edge_origins`（`originType` 对应 `changeSet.source`、`changeSetId`）；
     - 精确记录 `undoRecord`（与既有 `undoRecord` 合并，支持部分应用后仍可完整回滚）。
   - **Pass 3（状态流转）**：
     - 合并 `appliedOpIndexes`；若全部非 `error` ops 均已处理（或不再存在可审 ops），置 `status = "applied"`；若仍有待其他负责人确认的 ops，置 `status = "partially_applied"` 并按剩余 ops 重算 `reviewerMemberIds` 通知对方收件箱。
4. 广播 `snapshot.changed` 与 `graph_changeset.applied`，返回 `{ changeSet, createdNodes, idMap }`。

#### (3) `revertGraphChangeSet(auth, changeSetId)`（含后续依赖冲突保护）
- 权限：`human_only`，仅 `appliedByMemberId`、原 `reviewerMemberIds` 或管理员可调用。
- **冲突检测（`inspectRevertConflicts`）**：
  - 检查距离 `appliedAt` 是否超出快速撤销窗口（5 分钟），或 `undoRecord.createdNodeIds` 是否存在以下后续变更：
    1. 节点上已有他人新增的非初始化评论/请求/交付物/PR；
    2. 节点已被其他节点新增为前置依赖或父节点（不含本次变更集自身的边）；
    3. 存在创建时间晚于本变更集且作用于同一批节点的未回滚变更集（需按倒序先回滚较新变更集）。
  - 若存在上述任一冲突，返回 `409` 并列出具体冲突节点与原因，**拒绝静默拆散他人后续工作**；
  - 无冲突时在单事务内逆向恢复边、删除对应 `graph_edge_origins`、对 `createdNodeIds` 调用软删除 `markNodeDeleted`，并将变更集置为 `reverted`。

#### (4) 方案 B：跨人阻塞 Request 确定性建图（全生命周期闭环）
1. **统一入口函数 `materializeBlockingRequestEdge(requestId, targetMemberId, options)`**：
   - 触发门槛（全部满足才自动落图，彻底堵住 L3 Agent 绕过漏洞）：
     - `project.autoGraphFromBlockingRequest !== false`；
     - `request.blocking === true`；
     - `originalNodeOwners`（**必须在 `createRequest` 第 2097 行合并 `targets` 之前快照**）不包含 `targetMemberId`；
     - **`humanIntended = !reqItem.authorAgentId || reqItem.approvedByOwner === true`**；
       - 若为 Agent 自主发出（`!humanIntended`，如非研发轨 L3 自动发起阻塞请求），**绝不自动改图**，改为生成一条 `source: "request_rule", status: "pending"` 的变更集交给相关负责人审核。
     - `graph_edge_origins` 中尚无该 `requestId` 的活跃记录（保证幂等，同一请求不重复物化）。
   - **4 处调用钩子（解决“后来才确定接收人”的漏建问题）**：
     1. `createRequest`（人创建/本人已批准，且 `targets.length === 1`）；
     2. `finalizeTriage`（静默分诊自动收敛到唯一外部成员）；
     3. `resolveElicitation`（人在统一澄清卡确认指派，多成员时首版取首位主责成员）；
     4. `claimRequest` / `assignNode`（未决阻塞请求被明确认领/指派给外部成员）。
   - **三级防膨胀承接策略（收敛画布节点数）**：
     - 在 `targetMemberId` 负责的、未完成、未删除节点中用 `computeTextSimilarity` 匹配请求标题与正文：
     - **相似度 `>= 0.65`**：直接挂接到已有节点 `M'`，添加 `node.dependsOn.push(M'.id)` 并写 `graph_edge_origins(originType="request_rule", originRequestId=requestId)`（若形成环路则降级写 `relatedTo` 不报错）；
     - **相似度 `[0.35, 0.65)`** 且存在最佳相关父节点 `P`：在 `P` 下新建子项 `M`（`parentId: P.id`、`originRequestId: requestId`、`ownerMemberIds: []` 待认领或当 `targetMemberId` 自己认领触发时写 `[targetMemberId]`），由现有 `classifySubNodeVisibility` 自动渲染为紧凑**卫星节点**，再连硬边 `M -> node`；
     - **相似度 `< 0.35`（无相关进行中节点）**：以**逆流锚点**（紧贴发起节点 `node` 左侧）新建顶层上游节点 `M`，轨道由 `inferTrackForMember` 推断，连硬边 `M -> node`；
     - 全部写入均附带一条 `source: "request_rule", status: "applied"` 的 `GraphChangeSet` 审计记录，支持 1 键回滚。
   - **非阻塞跨人 Request**：仅当相似度 `>= 0.65` 命中已有节点时写一条 `relatedTo` 软关联，绝不写 `dependsOn`。
2. **请求解决后的精确解阻塞闭环（`onRequestResolved(requestId)`）**：
   - 在全部 3 处 `store.updateRequestStatus(requestId, "resolved")` 路径（`resolveRequest`、`resolveElicitation`、`publishAgentReplyAndRequests`）统一调用 `onRequestResolved(requestId)`（同事务内执行）：
     - **路径 1（物化新节点 `M`）**：若存在 `originRequestId === requestId` 且无其他未决请求的节点 `M`，自动写入系统完工信号使其推导状态变为 `completed`，下游自动解阻塞；
     - **路径 2（挂接已有大节点 `M'`）**：查询 `graph_edge_origins` 中该 `requestId` 产生的全部 `blocks` 边；对每条 `(nodeId, depNodeId)` 检查是否仍存在**其他来源**（人工加边、其他未解决请求、或人工审核通过的变更集）支撑该硬边——若**仅由本条请求产生**，则将 `depNodeId` 从 `nodeId.dependsOn` 移除并迁移至 `nodeId.relatedTo`（同步更新 `graph_edge_origins.kind = "related"`），**保留历史追溯线，立刻解除下游误报阻塞！**

### 5.2 HTTP 路由清单（`apps/server/src/http.ts`）

| 方法与路径 | 权限 | 用途 |
|---|---|---|
| `GET /api/v1/projects/:projectId/graph-changesets` | `read` | 列出项目的图变更集（支持 `?status=pending,partially_applied`；按 `viewerMemberId` 过滤可见性） |
| `POST /api/v1/projects/:projectId/graph-changesets` | `write_graph` | 提交新图变更集（供 MCP 桥、端内方案 C2 调用） |
| `POST /api/v1/graph-changesets/:id/apply` | `human_only` | 按操作级授权原子应用（支持 `acceptedOpIndexes`、白名单 `opOverrides`、`acknowledgeNewDuplicates`） |
| `POST /api/v1/graph-changesets/:id/reject` | `human_only` | 拒绝提案（可选 `reason`） |
| `POST /api/v1/graph-changesets/:id/revert` | `human_only` | 回滚已应用的变更集（含后续依赖冲突检测） |
| `POST /api/v1/nodes/:id/dependencies/:depId/false-positive` | `human_only` | 用户标记“这条自动依赖不对”：移除硬边并记录误报埋点 |
| `GET /api/v1/projects/:projectId/graph-metrics` | `read` | 返回近 30 天自动建图观测指标（按来源统计接受率/修改率/拒绝率/误报数/每周新建节点数/自动边占比） |
| `POST /api/v1/nodes/:id/related` | `write_collab` | 手动添加软关联边 `{ relatedNodeId }` |
| `DELETE /api/v1/nodes/:id/related/:relatedId` | `write_collab` | 移除软关联边 |

同时更新 `getProjectSnapshot(projectId, viewerMemberId)`：返回新增字段 `pendingGraphChangeSets: GraphChangeSet[]`（仅包含 `viewerMemberId` 有权审核或发起的 `pending` / `partially_applied` 提案）。

### 5.3 SSE 与 MCP 推送（`apps/server/src/realtime.ts`）
- 新增事件：`graph_changeset.created`、`graph_changeset.applied`、`graph_changeset.rejected`、`graph_changeset.reverted`。
- `graph_changeset.created` 通过 `SseClient.canReceive`（委托 `service.canReceiveRealtime`）严格仅送达 `reviewerMemberIds` 与项目/工作空间管理员；MCP 通知 URI 映射为 `rossy://me/inbox`。

---

## 6. MCP 工具、Prompt 与 Skill 规范（方案 A + C1）

### 6.1 新增 MCP 工具（`packages/mcp-server/src/tools.ts` & `apps/server/src/service.ts`）

1. **`rossy_get_graph_context`**（`readOnlyHint: true`, Scope: `read`）
   - 入参：`{ projectId: string, groupId?: string, includeCompleted?: boolean }`
   - 返回精简图摘要（严格控 token）：`graphVersion`、项目小组列表、成员职责摘要（`id / displayName / roles / keywords`）、节点精简数组（`id / title / track / priority / status / ownerMemberIds / groupIds / parentId / dependsOn / relatedTo`）。
2. **`rossy_propose_graph_changes`**（`readOnlyHint: false`, Scope: `write_graph`）
   - 入参：
     ```json
     {
       "projectId": "string",
       "summary": "string (简述本次建图意图，<= 120 字)",
       "baseGraphVersion": "integer (可选，来自 rossy_get_graph_context)",
       "ops": "GraphOp[] (1..24 条，其中 add_node <= 12)",
       "perOpConfidence": "number[] (0..1，与 ops 等长)",
       "groundedInEventIds": "string[] (可选)",
       "groundedInArtifactIds": "string[] (可选)"
     }
     ```
   - 返回：`{ changeSetId, status: "pending", reviewerMemberIds, perOpAuth, validationIssues, hint }`。

### 6.2 新增 MCP Prompt（方案 C1 零成本冷启动）
- **`rossy_plan_from_document`**（`packages/mcp-server/src/tools.ts` & `index.ts`）：
  - 入参：`projectId`（必填）、`documentHint`（可选）；
  - Prompt 强制两步法：① 先调 `rossy_get_graph_context` 读既有节点与成员画像；② 提取 **2–6 个交付物级节点**（覆盖研发与非研发双轨），优先复用已有节点，仅在原文有明确先后因果且附 `quote` 原文片段时使用 `kind: "blocks"`，不确定顺序一律标 `kind: "related"`；③ 调用 `rossy_propose_graph_changes` 等待相关负责人审核。

### 6.3 更新 `packages/skill/rossy-collab/SKILL.md`（升级至 v0.3）
新增第 6 节“提出新节点与工作流依赖（Graph ChangeSet 协议）”：
- **交付物粒度铁律**：1 个节点 = 1 个可独立验收或需跨人交接的交付物，单次拆图推荐 **2–6 个节点**（硬上限 12）；单人 10 分钟内部代码步骤禁止拆成独立节点。
- **先读图再提案**：调用 `rossy_propose_graph_changes` 前必须先调 `rossy_get_graph_context`，已有相近节点必须直接引用其 `nodeId` 连边。
- **溯源与硬边克制**：所有 `blocks` 边必须附带 `quote` 或 `groundedInEventIds / groundedInArtifactIds`（否则会被服务端自动降级为 `related`）；拿不准是否真会阻塞下游时主动标 `related`。

---

## 7. 桌面端与 Web 端实现（UI + 方案 C2 + 语义前置）

### 7.1 端内语义引擎与安全调用改造（阶段 2 · 方案 C2）

#### (1) Rust 侧安全传参改造与新增 2 个 Tauri Command（`apps/desktop/src-tauri/src/lib.rs`）
- **安全修复（全量消除 `ps` 进程列表暴露 API Key，且保持零新增 crate 与 12.6 MiB 轻量包体）**：
  - 封装共享函数 `invoke_openai_compatible_json(endpoint, api_key, body_json, timeout_secs)`，调用 `/usr/bin/curl --config -` 并经 `Stdio::piped()` **从 stdin 写入 `header = "Authorization: Bearer ..."` 与请求配置**，彻底避免命令行参数暴露密钥（顺手升级现有 `try_tier1_llm_triage` 共用此函数）。
- **`parse_workflow_graph_tier1(source_text, existing_nodes_json, members_json, api_base_url, model, api_key?)`**：
  - 独立建图参数：`max_tokens: 2400`、`timeout: 55s`、`temperature: 0.1`；
  - 输入超过 `12,000` 字符时按段落边界安全截断，并在返回值附带 `truncated: true, originalLength, usedLength`，由前端明确告知用户；
  - 强制要求交付物上限 `<= 10` 个，每条 `blocks` 边必须输出 `quote` 与 `confidence`；Rust 侧二次把无 `quote` 或 `confidence < 0.75` 的 `blocks` 降级为 `related`。
- **`infer_semantic_predecessors_tier1(draft_text, candidate_nodes_json, api_base_url, model, api_key?)`**：
  - 参数：`max_tokens: 400`、`timeout: 12s`；
  - 返回最多 2 条 `PredecessorSuggestion`（`source: "semantic"`，`autoSelect` 恒为 `false`），在 `PredecessorPicker` 中以可点击建议条呈现。

#### (2) 零 Key / Web 伴随端离线降级（`apps/desktop/src/utils/workflow.ts`）
- 新增 `parseTextToGraphOpsOffline(text, existingNodes, members, activeGroupId)`：识别编号列表（`1. / 2. / ① ②`）、分段与显式顺序词（`首先…然后…最后…` / `确认后…再…`），产出标准 `GraphOp[]` 并仅在存在显式顺序词时串起相邻 `blocks` 边，其余标 `related`；
- 弹窗底部附 **“复制 Prompt 交给你的私人 Agent”** 按钮，零配置 Web/Windows 用户也能通过自己的 Agent 一键出高质量图。

### 7.2 前端交互与组件改造（`apps/desktop/src/`）

| 文件 | 改动说明 |
|---|---|
| `apps/desktop/src/types.ts` & `api.ts` | 同步 `GraphChangeSet`、`GraphOp`、`GraphOpOverride`、`GraphOpAuthRequirement`、`relatedTo`、观测指标类型；新增全部变更集、误报标记、观测统计及 2 个 Rust invoke 封装 |
| `apps/desktop/src/components/WorkflowGraph.tsx` | 1. **软关联边（`relatedTo`）**：极细浅灰点线（`strokeDasharray: "3 4"`，绝不标红，悬停说明“关联参考，不阻塞状态”）；<br>2. **自动硬边误报反馈**：点击或右键自动生成的 `blocks` 边，提供“这条依赖不对（移除并记误报）”入口，直接调用 `false-positive` 接口；<br>3. **幽灵预览层**：审阅 `GraphChangeSet` 时用三锚点 `computeIncrementalLayout` 叠加暖纸半透明虚线幽灵节点（标明 `拟新增` / `复用已有` / `待对方确认`）与虚线边，自动聚焦预览区 |
| `apps/desktop/src/components/GraphChangeSetReviewPanel.tsx`（新增） | 右侧审阅抽屉（宽 360px）：<br>- 按**操作级授权**清晰分组：“可由你立即确认（N 项）” vs “需上游负责人确认（M 项，应用后自动发往对方收件箱）”；<br>- 支持逐条勾选、白名单行内编辑（标题、轨道、优先级、将硬边降级为软关联、命中重复时一键切换“复用已有节点”）；<br>- 缺少溯源依据的 Agent 节点显著提示“无来源依据”；<br>- 触发 `409 new_duplicates_detected` 时行内展示最新重复项让用户二次决策；确认落图后弹出 **8 秒整批撤销 Toast** |
| `apps/desktop/src/components/NodeCreateDialog.tsx` | 顶部双段切换：**新建单个节点**（保留既有体验 + 停顿 600ms 异步叠加 Tier-1 语义前置建议，无 Key 静默跳过） / **一段话生成草图**（支持取消进行中的 LLM 请求、显示截断提示、无 Key 自动切离线切分并附“交给私人 Agent”快捷复制） |
| `apps/desktop/src/components/InboxView.tsx` & `App.tsx` | 左侧“需要你处理 / 等你确认”合并计数计入 `pendingGraphChangeSets.length`（含 `partially_applied` 中轮到本人审的项）；收件箱新增“图变更待确认”卡片；画布顶部在有待审提案时出现轻巧浮条“有 N 份建图提案待确认 · 查看预览” |
| `apps/desktop/src/components/SettingsCenter.tsx` | Agent 权限卡片新增 `write_graph` 开关；项目治理区新增“跨人阻塞请求自动生成上游关联”开关，以及轻量只读卡片 **“自动建图观测（近 30 天）”**（展示按来源的接受率、修改率、拒绝率、误报数与每周自动新建节点数） |

---

## 8. 分阶段实施顺序与务实排期（合计约 3–4 周）

### 阶段 0：公共底座（预计 9–12 天）
- [ ] `packages/protocol`：`types.ts`、`permissions.ts`、`graph-changeset.ts`（4 道护栏、操作级授权、`inferTrackForMember`、三锚点增量防遮挡排版）+ 协议单测。
- [ ] `apps/server`：`store.ts` 迁移（`graph_changesets`、`graph_edge_origins`、`upsertNode` 自动递增 `graph_version`）+ `service.ts`（提案、白名单覆盖与实时重算授权、新增重复二次拦截、单事务原子应用、冲突检测回滚、误报与观测统计）+ `http.ts` + `realtime.ts` + 集成测试。
- [ ] `apps/desktop`：`WorkflowGraph.tsx`（软关联边、误报反馈、幽灵预览）+ `GraphChangeSetReviewPanel.tsx` + `InboxView.tsx` + 8 秒撤销 Toast + `SettingsCenter.tsx`（权限开关与观测卡片）。

### 阶段 1：方案 B（阻塞 Request 确定性建图）+ 方案 A（私人 Agent MCP 提案）（预计 5–7 天）
- [ ] `apps/server/src/service.ts`：
  - `createRequest` 合并 `targets` 前快照 `originalOwnerIds` + `humanIntended` 门禁（Agent L3 自主请求转 `pending` 提案）；
  - `materializeBlockingRequestEdge` 接入 4 处确定接收人钩子 + 三级防膨胀承接（`>= 0.65` 挂接 / `[0.35, 0.65)` 建卫星子项 / `< 0.35` 建逆流顶层节点）；
  - `onRequestResolved` 接入全部 3 处 `resolved` 出口，对仅由该请求产生的挂接硬边自动降级为 `related`。
- [ ] `packages/mcp-server`：新增 `rossy_get_graph_context`、`rossy_propose_graph_changes` 与 `rossy_plan_from_document` Prompt；升级 `SKILL.md` 至 v0.3。
- [ ] 本机多 Agent（Codex / Antigravity / Claude Code）全链路实测。

### 阶段 2：方案 C2（端内一段话建图）+ 单节点语义前置升级（预计 5–6 天）
- [ ] `apps/desktop/src-tauri/src/lib.rs`：改造 `curl --config -` stdin 安全传参，新增 `parse_workflow_graph_tier1`（`max_tokens 2400`、`55s` 超时、12k 截断提示）与 `infer_semantic_predecessors_tier1`。
- [ ] `apps/desktop/src/utils/workflow.ts`：离线结构化切分 `parseTextToGraphOpsOffline`。
- [ ] `apps/desktop/src/components/NodeCreateDialog.tsx`：上线“一段话生成草图”标签页（含进度/取消/截断提示）与单节点 600ms 语义前置建议。

---

## 9. 自动化测试与质量门禁矩阵

每个阶段合并前必须全部通过：

1. **协议层单测（`packages/protocol/test/protocol.test.ts`）**：
   - `relatedTo` 软边绝不触发 `deriveNodeStatus` 的 `blocked`；
   - 溯源规则：Agent 拆子项缺溯源标 `error`；Agent 硬边缺 `quote` 与溯源自动降级 `related`；顶层无溯源标 `warn`；
   - 操作级授权：跨人 `blocks` 边必须上游负责人确认；给他人建节点不直接写 `ownerMemberIds`；`opOverrides` 尝试篡改 `fromRef` 或升级为 `blocks` 被忽略/拒绝；
   - `inferTrackForMember`：验证“UI 设计师”判 `general`、“后端”判 `engineering`、且已有节点多数轨道优先；
   - `computeIncrementalLayout`：覆盖顺流、**逆流（方案 B 左侧）**、独立三锚点，验证既有节点坐标零变动且上下交替避让无重叠。
2. **服务端安全、并发与方案 B 测试（`apps/server/test/graph-changeset.test.ts`）**：
   - **权限红线**：Agent Token 调 `apply / reject / revert / false-positive` 返回 `403`；缺 `write_graph` 返回 `403`；吊销返回 `401`；超 10 次/小时返回 `429`；A 尝试确认需 B 审批的跨人硬边返回 `403`，仅确认自己有权的 ops 后进入 `partially_applied`，随后 B 确认剩余硬边进入 `applied`；
   - **并发与回滚**：提案期间新冒出重复节点返回 `409 new_duplicates_detected`；前置被删标 `stale` 返回 `409`；超窗口且他人已追加评论/下游依赖时 `revert` 返回 `409` 列出冲突，无冲突时完整回滚；
   - **方案 B 全路径**：
     - 非研发 L3 Agent 自主发阻塞请求 → 生成 `pending` 提案，**不**直接改图；
     - 人类发阻塞请求（先快照 `originalOwnerIds`！）→ `>= 0.65` 挂接已有大节点 `M'`，请求经 `resolveRequest` / `publishAgentReplyAndRequests` 任一路径解决后，该边自动降级为 `related`、下游立刻解阻塞；
     - `[0.35, 0.65)` 建为目标成员已有父节点下的卫星子项；`< 0.35` 建在发起节点左侧；
     - 无 `@人` 请求经静默分诊或澄清卡指派确定接收人后补触发建边；
   - **观测接口**：验证误报标记与 `GET /graph-metrics` 口径准确。
3. **MCP 测试（`packages/mcp-server/test/mcp-server.test.ts`）**：
   - `tools/list` 数量由 13 增至 15（新增 `rossy_get_graph_context` 与 `rossy_propose_graph_changes`），`prompts/list` 增至 4（新增 `rossy_plan_from_document`）；
   - Streamable HTTP `/mcp` 与 stdio 双传输提交提案实测。
4. **前端与构建门禁**：
   - `npm run lint:ui`（0 违规）；
   - `npm test` 全量通过；
   - `npm run desktop:build` 与 `tauri build --bundles app` 编译 0 警告；
   - Headless Chrome 实测：幽灵预览、按授权分组审阅、复用切换、自动边误报移除、8 秒撤销、无 Key 离线降级零控制台报错。

# 09 · Agent 建节点与语义自动建图：工程开发文档

> 版本：**v1.2（定稿）** · 2026-12-18
> 前置文档：[08-auto-graph-building-plan.md](./08-auto-graph-building-plan.md) · [09-dev-spec-review.md](./09-dev-spec-review.md) · [Rossy_产品定位_v2.md](../Rossy_产品定位_v2.md)
> 交付范围：**阶段 0 公共底座** + **阶段 1 方案 B（阻塞请求确定性建边）与方案 A（私人 Agent 提案）** + **阶段 2 方案 C1/C2（文档与一段话冷启动建图）与单节点语义前置**。
> 明确不做：方案 D（服务端向量库与后台持续 LLM 扫描）、方案 E（Linear / GitHub / 多维表格导入）。

---

## 目录

1. 变更记录
2. 背景、目标与成功指标
3. 工程护栏
4. 术语与约定
5. 总体架构
6. 协议层（`packages/protocol`）
7. 存储层（`apps/server/src/store.ts`）
8. 服务层（`apps/server/src/service.ts`）
9. HTTP 接口
10. 实时推送
11. MCP 工具、Prompt 与 Skill
12. 桌面端与 Web 端
13. 安全与隐私
14. 观测与指标
15. 测试矩阵
16. 实施计划与上线
17. 风险与对策
18. 已决策事项与待确认事项
- 附录 A：错误码
- 附录 B：审核意见落实对照表

---

## 1. 变更记录

| 版本 | 日期 | 说明 |
|---|---|---|
| v1.0 | 2026-12-18 | 初版 |
| v1.1 | 2026-12-18 | 落实 09 号审核意见：4 项 P0、8 项 P1、6 项 P2 全部合入（对照表见附录 B）。主要变化：方案 B 只对人明确发出的阻塞请求免审；新增连线来源表，请求解决后自动降级；授权从“变更集级”改为“操作级”；Agent 硬依赖必须带依据；排版新增“上游锚点”；方案 B 触发时机改为“请求有了明确接收人时”；新增“待认领”负责人状态、回滚依赖检查与效果观测；排期调整为 3–4 周 |
| v1.2 | 2026-12-18 | 逐行对照代码完成红队复审，修补 6 项 P0 与 5 项 P1 遗留漏洞：① 修复 `createRequest`/`assignNode` 提前合并 `ownerMemberIds` 导致方案 B 失效及“待认领”被击穿的问题；② 补齐 `group_only` 私密节点在查重、引用、快照 `edgeOrigins` 与 SSE（新增 `onlyMemberIds`）四处的隐私隔离；③ 补全 `/pending-owner/decline` 的 `human_only` 映射；④ 修复多人分批确认（默认含 `awaiting_others`、跨批次合并 `idMap`、已部分通过禁止覆盖、撤销联动失效）；⑤ 补齐承接节点完成反向关闭原始阻塞请求的双向闭环与 `splitPlan` 跳过幽灵节点；⑥ 删除增量排版 `x < 0` 强制右移避免覆盖第 0 列；⑦ 补齐 `idempotency_key` 列、修正 `PATCH /api/v1/projects/:projectId` 与 MCP 13 个工具/阻塞状态现状事实，对齐 `Cargo.lock` 的 `reqwest 0.13` |

---

## 2. 背景、目标与成功指标

### 2.1 现状缺口（已对照代码核实）

| 能力 | 现状 | 位置 |
|---|---|---|
| Agent 在已有父节点下建子节点 | ✅ 已有，带查重（0.82 拦截）、强制溯源、深度 ≤ 3、Agent 扇出 ≤ 5、环检测 | `rossy_create_or_link_subrequest` → `service.createNode` → `validateSubNodeCreation` |
| Agent 建顶层节点 | ❌ 无（`parentNodeId` 必填） | — |
| Agent 增删依赖边 | ❌ 无；人可以通过 `addNodeDependency` / `removeNodeDependency` 操作 | `service.ts` |
| 跨人阻塞在图上可见 | ❌ 阻塞型请求目前不会把发起节点推导为 `blocked`（仅推导为 `active` 并提示“N 条阻塞请求处理中”），图上既不标红也看不出在等谁 | `state-inference.ts` 171–226、317 行 |
| 依赖的来源可追溯 | ❌ `dependsOn: string[]` 只存节点 ID | `types.ts` |
| 语义前置推荐 | ⚠️ 只有确定性规则，`PredecessorSuggestion.source` 已预留 `"semantic"` | `utils/workflow.ts` |
| 端内 LLM | ⚠️ 只用于归属初筛（`max_tokens 160`、超时 8 秒），API Key 作为 `curl` 命令行参数传入 | `lib.rs` `try_tier1_llm_triage` |
| 子节点隐藏时的连线 | ⚠️ 只有两端都显示在画布上的依赖才会画线；收进父节点进度条（micro-track）的子节点，其依赖线不显示 | `WorkflowGraph.tsx` 约 980 行 |
| MCP 工具 | **13 个**工具（另含 3 个 Resource、1 个 Resource Template、3 个 Prompt）；未在 `requiredScopeForMcpTool` 中列出的工具默认需要 `write_collab` | `tools.ts` / `permissions.ts` |

### 2.2 目标

1. 跨人、跨轨道的阻塞关系**自动出现在图上**，并在阻塞解除后**自动解除**。
2. 成员自己的 Agent 能提出建图提案（新节点、依赖、父子关系），由相关的人确认后落图。
3. 新项目可以从一份文档或一段话在几分钟内得到一张可用的双轨草图。
4. 任何自动改动都**可预览、可部分接受、可撤销、可追溯**。

### 2.3 非目标

- 不在服务端调用任何 LLM，不保存任何 LLM Key。
- 不做后台持续语义扫描（方案 D），不做外部任务系统导入（方案 E）。
- 不改变现有 `dependsOn` 对状态推导的语义。

### 2.4 成功指标（上线 4 周后评估）

| 指标 | 定义 | 目标 |
|---|---|---|
| 自动建图占比 | 新增节点与边中，来自变更集（A/B/C）的比例 | ≥ 60% |
| 提案直接接受率 | 不修改直接接受的操作数 / 提案操作总数 | ≥ 70%；低于 50% 视为噪音过多 |
| 误报阻塞 | 被标记“这条线不对”的自动硬边数 | 每项目每周 ≈ 0 |
| 自动降级及时率 | 请求解决后 1 分钟内完成降级的比例 | 100% |
| 图维护时间 | 访谈与操作日志估算，每人每周手动维护图的时间 | < 10 分钟 |
| 跨轨道边 | 研发与非研发节点之间的硬边与软边数量 | 每个活跃项目 ≥ 3 条 |

---

## 3. 工程护栏

以下 8 条不可违背，代码评审时逐条检查。

1. **边分两级**：新增软关联 `relatedTo`，只做视觉虚线，**绝不参与** `deriveNodeStatus` 的 `blocked` 判定；硬依赖 `dependsOn` 维持现有语义。
2. **只有人的明确意图可以免审画硬边**：唯一免审的场景是“由**人发出**或**本人批准过**的跨人阻塞请求”（方案 B）。Agent 自主发出的阻塞请求、Agent 提案、文档建图，一律进入待审变更集。
3. **操作级授权**：每条操作单独判断谁有权确认。会改变他人节点状态或替他人做承诺的操作，必须由该负责人（或管理员）确认；发起人不能单方面替别人确认。
4. **Agent 只能提案，不能批准**：`apply` / `reject` / `revert` 等接口为 `human_only`。
5. **每条硬边都有来源**：所有写入 `dependsOn` 的操作同时写入连线来源表；来源是请求的硬边，在请求解决后自动降级为软关联。
6. **无依据的 Agent 硬边自动降级**：Agent 提出的 `blocks` 边若没有原文引用或溯源 ID，自动降级为 `related`。
7. **服务端零 LLM**：语义推理由成员自己的 Agent（MCP）或桌面端本机 Key 完成；Web 端和无 Key 时降级为离线规则切分。
8. **不打乱用户手摆的布局，并遵守 UI 规范**：只为新节点计算坐标，不移动既有节点；遵守 `DESIGN.md` 与 `npm run lint:ui`（不写硬编码色值、字号不小于 12px、不用左色条、不用 `uppercase`、不用直角引号和方头括号，称谓使用“本人”“负责人”“待本人确认”等）。
9. **严格 `group_only` 可见性与私密路由隔离**：查重、提案引用校验、快照 `edgeOrigins` 与 SSE 推送全部严格执行 `canViewNode` 与目标成员过滤，绝不向无权成员或 Agent 泄露私密小组节点或他人未确认的提案。

---

## 4. 术语与约定

| 术语 | 含义 |
|---|---|
| 节点粒度 | **一个节点 = 一个可以独立验收、或需要跨人交接的交付物**（如“支付下单接口”“活动页文案定稿”）。一个人十分钟内能做完的步骤不建节点 |
| 请求与节点的界线 | **跨人 + 阻塞 + 有明确接收人**的请求，会在图上体现为一条硬边（必要时新建承接节点）；其余请求留在节点的评论流里，非阻塞跨人请求最多产生一条软关联 |
| 承接节点 | 方案 B 中，接收人名下用来“承接”这条阻塞请求的节点；可以是已有节点（匹配得到），也可以是新建节点 |
| 待认领 | 节点已指定建议负责人，但本人尚未认领。存于 `pendingOwnerMemberIds`，`ownerMemberIds` 为空，推导状态为 `unassigned`，界面显示“待某某认领” |
| 硬边 / 软边 | 硬边 = `blocks` = 写入 `dependsOn`，影响状态；软边 = `related` = 写入 `relatedTo`，只做提示 |
| 上游 / 下游 | 上游是被等待的一方（前置），下游是等待的一方 |
| 变更集 | `GraphChangeSet`，一组图操作的提案，带依据、置信度、逐条状态与审计记录 |
| 应用批次 | 对同一变更集的一次“确认”动作。因为操作级授权，一个变更集可能由多人分多次确认，每次确认是一个批次，可单独撤销 |

**方向约定（严防写反）**：`add_edge { fromRef: A, toRef: B, kind: "blocks" }` 表示“**A 阻塞 B，B 依赖 A**”，落库时把 `A` 写入 `B.dependsOn`，画布箭头为 `A ──→ B`，与现有 `WorkflowGraph.tsx` 从前置指向后继的方向一致。

---

## 5. 总体架构

```mermaid
flowchart TB
    subgraph Entry["建图来源（统一输出 GraphOp[]）"]
        A["方案 A · 私人 Agent\nrossy_propose_graph_changes"]
        B["方案 B · 阻塞请求钩子\n请求有了明确接收人时触发"]
        C["方案 C · 冷启动\nC1：MCP Prompt 读文档\nC2：端内一段话（本机 Key / 离线规则）"]
    end

    subgraph Core["协议校验与服务端"]
        V["validateGraphChangeSet\n限额 · 查重 · 引用 · 溯源 · 深度扇出 · 合并图判环"]
        AU["authorizeOps\n操作级授权：谁能确认哪一条"]
        TX["applyBatch / revertBatch\n单事务落图 · 增量排版 · 来源记录 · 撤销记录"]
        RH["请求状态中枢 setRequestStatus\n接收人确定 → 方案 B 建边\n请求解决 → 来源硬边降级"]
        DB["SQLite\ngraph_changesets · graph_edge_origins\ngraph_metric_events · work_nodes 新列"]
    end

    subgraph UI["桌面端 / Web 端"]
        GHOST["WorkflowGraph\n幽灵节点 · 虚线边 · 软关联点线"]
        PANEL["GraphChangeSetReviewPanel\n逐条勾选 · 复用已有节点 · 行内修改"]
        INBOX["InboxView\n图变更待确认 · 认领邀请 · 8 秒撤销"]
        STATS["SettingsCenter\n建图效果统计"]
    end

    A --> V
    C --> V
    B -->|"人发出：直接落图（留存可撤销记录）"| TX
    B -->|"Agent 自主发出：生成待审变更集"| V
    V --> AU --> DB
    DB -->|SSE| GHOST & PANEL & INBOX
    PANEL -->|"human_only：确认 / 拒绝"| TX
    INBOX -->|"human_only：撤销"| TX
    RH --> TX
    TX --> DB
    DB --> STATS
```

### 5.1 模块改动清单

| 模块 | 文件 | 改动 |
|---|---|---|
| 协议 | `packages/protocol/src/types.ts` | 新类型与字段（第 6.1 节） |
| 协议 | `packages/protocol/src/graph-changeset.ts`（新增） | 校验、授权、排版、轨道推断等纯函数 |
| 协议 | `packages/protocol/src/permissions.ts` | 新 Scope、新工具与路由映射 |
| 协议 | `packages/protocol/src/subrequest-guard.ts` | 子节点可见性新增“跨父依赖”规则 |
| 存储 | `apps/server/src/store.ts` | 3 张新表、4 个新列、图版本统一递增 |
| 服务 | `apps/server/src/service.ts` | 变更集全流程、请求状态中枢、方案 B、连线来源、指标 |
| 接口 | `apps/server/src/http.ts` | 新路由（第 9 节） |
| 推送 | `apps/server/src/realtime.ts` | 新事件（第 10 节） |
| MCP | `packages/mcp-server/src/tools.ts` / `index.ts` | 2 个工具、1 个 Prompt |
| Skill | `packages/skill/rossy-collab/SKILL.md` | 升级 v0.3 |
| 桌面 Rust | `apps/desktop/src-tauri/src/lib.rs` / `Cargo.toml` | 2 个命令，改用 `reqwest` |
| 前端 | `apps/desktop/src/` | 审核抽屉、幽灵预览、软边、一段话建图、统计页等 |

---

## 6. 协议层（`packages/protocol`）

### 6.1 类型（`types.ts`）

```ts
// ---------- 1. Scope ----------
export type AgentScope =
  | "read"
  | "triage"
  | "write_progress"
  | "write_collab"
  | "write_graph"        // 新增：提交建图提案（只能提案，不能批准）
  | "owner_private";

/** 未显式配置 scopes 的 Agent 使用此默认值（effectiveAgentScopes 的回退逻辑不变）。 */
export const DEFAULT_AGENT_SCOPES: AgentScope[] = [
  "read", "triage", "write_progress", "write_collab", "write_graph", "owner_private",
];

/** 设置中心渲染全部可选权限用。 */
export const ALL_AGENT_SCOPES: AgentScope[] = [...DEFAULT_AGENT_SCOPES];

// ---------- 2. 边 ----------
export type GraphEdgeKind = "blocks" | "related";

export type EdgeOriginType =
  | "manual"              // 人在画布或详情里手动连线（含历史无来源的存量边）
  | "changeset"           // 由变更集应用产生
  | "request_rule";       // 由方案 B 阻塞请求产生

// ---------- 3. WorkNode 新增字段（全部可选，向后兼容） ----------
export interface WorkNode {
  // ……保留全部现有字段
  /** 软关联（只做视觉提示，绝不参与 blocked 判定）。 */
  relatedTo?: string[];
  /** 待认领的建议负责人；本人认领后移入 ownerMemberIds。 */
  pendingOwnerMemberIds?: string[];
  /** 方案 B 为某条请求新建的承接节点，记录来源请求。 */
  originRequestId?: string;
  /** 由哪个变更集创建（用于撤销依赖检查与统计）。 */
  createdByChangeSetId?: string;
}

// ---------- 4. Project 新增字段 ----------
export interface Project {
  // ……保留全部现有字段
  /** 图结构版本号，结构字段变化时由存储层统一递增（仅用于提示，不作为并发锁）。 */
  graphVersion?: number;
  /** 方案 B 开关，默认 true。 */
  autoGraphFromBlockingRequest?: boolean;
}

// ---------- 5. 图操作 ----------
/** *Ref：既可以是已有 nodeId，也可以是同一变更集内的 tempId（形如 "tmp_1"）。 */
export type GraphOp =
  | {
      op: "add_node";
      tempId: string;
      title: string;
      description?: string;
      track: ProjectTrack;
      priority?: PriorityLevel;
      parentRef?: string;
      /** 建议负责人。非确认人本人时，写入 pendingOwnerMemberIds（待认领），不直接成为负责人。 */
      suggestedOwnerMemberIds?: string[];
      groupIds?: string[];
      /** 审核时可切换为复用已有节点，不新建。 */
      reuseExistingNodeId?: string;
      rationale?: string;
      quote?: string;
    }
  | {
      op: "add_edge";
      fromRef: string;   // 上游（被等待方）
      toRef: string;     // 下游（等待方）：toRef.dependsOn 包含 fromRef
      kind: GraphEdgeKind;
      reason: string;
      quote?: string;    // 原文依据。Agent 提出的 blocks 边缺 quote 且缺溯源时自动降级为 related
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

export type GraphChangeSetSource =
  | "agent_proposal"      // 方案 A
  | "request_rule"        // 方案 B（Agent 自主发出的阻塞请求，需审核时）
  | "doc_plan_agent"      // 方案 C1
  | "doc_plan_local";     // 方案 C2（含离线规则）

export type GraphChangeSetStatus =
  | "pending"             // 没有任何操作被应用
  | "partially_applied"   // 部分已应用，其余等待他人或被拒
  | "applied"             // 所有有效操作已应用
  | "rejected"            // 全部被拒
  | "stale"               // 校验失效或超过 14 天未处理
  | "reverted";           // 所有已应用批次都已撤销

export type GraphOpState =
  | "pending"             // 等待确认
  | "awaiting_others"     // 当前确认人无权确认，等待其他负责人
  | "applied"
  | "rejected"
  | "invalid"             // 校验错误，不可勾选
  | "reverted";

export interface GraphOpValidationIssue {
  opIndex: number;
  severity: "error" | "warn";
  code:
    | "duplicate_node" | "cycle_detected" | "missing_ref" | "depth_exceeded"
    | "fanout_exceeded" | "missing_grounding" | "self_edge" | "edge_exists"
    | "downgraded_to_related" | "new_since_proposal";
  message: string;
  suggestedExistingNodeId?: string;
  suggestedExistingTitle?: string;
}

/** 每条操作需要谁确认。 */
export interface GraphOpApproval {
  opIndex: number;
  /** 满足任一组即可：每组内任一成员确认即视为该组通过；所有组都通过才可应用。 */
  requiredApproverGroups: string[][];
  /** 已通过的组下标。 */
  satisfiedGroupIndexes: number[];
}

export interface GraphChangeSetUndoRecord {
  createdNodeIds: string[];
  addedBlocksEdges: Array<{ nodeId: string; depNodeId: string }>;
  addedRelatedEdges: Array<{ nodeId: string; relatedNodeId: string }>;
  removedBlocksEdges: Array<{ nodeId: string; depNodeId: string }>;
  removedRelatedEdges: Array<{ nodeId: string; relatedNodeId: string }>;
  addedParentLinks: Array<{ childId: string; parentId: string; wasPrimary: boolean }>;
  /** 删除硬边时被同时删除的来源记录，撤销时恢复。 */
  removedEdgeOrigins: EdgeOriginRecord[];
}

export interface GraphApplyBatch {
  batchId: string;
  actorMemberId: string;
  opIndexes: number[];
  /** 本批次中被修改过的操作（用于统计“修改后接受”）。 */
  editedOpIndexes: number[];
  idMap: Record<string, string>;       // tempId → 真实 nodeId
  undoRecord: GraphChangeSetUndoRecord;
  appliedAt: string;
  revertedAt?: string;
  revertedByMemberId?: string;
}

export interface GraphChangeSet {
  id: string;
  projectId: string;
  source: GraphChangeSetSource;
  summary: string;
  proposedByMemberId: string;
  proposedByAgentId?: string;
  /** 方案 B 生成的变更集记录来源请求，用于幂等。 */
  originRequestId?: string;
  /** 提交幂等键，重复提交返回同一个变更集。 */
  idempotencyKey?: string;
  ops: GraphOp[];
  perOpConfidence: number[];
  opStates: GraphOpState[];
  approvals: GraphOpApproval[];
  groundedInEventIds: string[];
  groundedInArtifactIds: string[];
  /** 所有组成员的并集，用于收件箱与推送。 */
  reviewerMemberIds: string[];
  validationIssues: GraphOpValidationIssue[];
  status: GraphChangeSetStatus;
  baseGraphVersion: number;
  batches: GraphApplyBatch[];
  createdAt: string;
  updatedAt: string;
}

export interface EdgeOriginRecord {
  projectId: string;
  nodeId: string;          // 下游
  depNodeId: string;       // 上游（related 边时为关联对象）
  kind: GraphEdgeKind;
  originType: EdgeOriginType;
  changeSetId?: string;
  originRequestId?: string;
  createdByMemberId: string;
  createdAt: string;
}
```

**与 v1.0 的差异**：`add_node.ownerMemberIds` 改名为 `suggestedOwnerMemberIds` 并改为“待认领”语义；新增 `opStates`、`approvals`、`batches` 以支持操作级授权与分批确认；新增 `EdgeOriginRecord`。

### 6.2 常量（`graph-changeset.ts`）

| 常量 | 值 | 说明 |
|---|---|---|
| `MAX_OPS_PER_CHANGESET` | 24 | 协议硬上限 |
| `MAX_NEW_NODES_PER_CHANGESET` | 12 | 协议硬上限 |
| `LOCAL_PARSE_MAX_NODES` | 10 | 端内 C2 解析上限 |
| `RECOMMENDED_NODES_PER_PLAN` | 2–6 | Prompt 与 Skill 中的推荐值 |
| `MAX_AGENT_PROPOSALS_PER_HOUR` | 10 | 每个 Agent |
| `MAX_PENDING_CHANGESETS_PER_PROJECT` | 50 | 超过后拒绝新提案（429） |
| `CHANGESET_STALE_AFTER_DAYS` | 14 | 超时未处理自动标 `stale` |
| `DUPLICATE_WARN_THRESHOLD` | 0.82 | 与现有拦截阈值相同，但变更集内降为警告（原因见下） |
| `DUPLICATE_INTRA_BATCH_ERROR` | 0.88 | 同一变更集内两个新节点互相重复则报错 |
| `REQUEST_MATCH_THRESHOLD` | 0.65 | 方案 B 匹配承接节点 |
| `REQUEST_PARENT_MATCH_THRESHOLD` | 0.5 | 方案 B 为新承接节点寻找父节点 |
| `UNDO_WINDOW_MS` | 8000 | 撤销提示条时长 |
| `AGENT_BLOCKS_MIN_CONFIDENCE` | 0.75 | 低于该置信度的 Agent / LLM 硬边降级为软边 |

> **查重阈值为什么从“拦截”改为“警告”**：现有 `createNode` 是单次写入，没有人工审核环节，所以 0.82 直接拦截；变更集有逐条审核和“一键改为复用已有节点”，降为警告可以避免整单被拒，同时不降低最终质量。请勿当作笔误改回。

### 6.3 校验：`validateGraphChangeSet(input)`

输入：`{ ops, perOpConfidence, source, proposedByAgentId?, groundedInEventIds, groundedInArtifactIds, existingNodes, members }`
输出：`{ ops: GraphOp[]（可能已降级）, issues: GraphOpValidationIssue[], fatal?: string }`

按顺序执行：

1. **限额**：`ops.length > 24` 或 `add_node` 数 > 12 → `fatal`（整单 400）。`perOpConfidence` 长度必须与 `ops` 相同。
2. **tempId**：唯一，且不与已有 nodeId 冲突，否则 `fatal`。
3. **引用存在性**：所有 `*Ref` 必须命中未删除的已有节点或本批 tempId，否则该条 `error / missing_ref`。
4. **自环与重复**：`fromRef === toRef` → `error / self_edge`；边已存在 → `warn / edge_exists`（应用时跳过，不报错）。
5. **查重**：每个未设 `reuseExistingNodeId` 的 `add_node`，用现有 `findSimilarNodes` 与已有节点和本批前序新节点比较：
   - 与已有节点 ≥ 0.82 → `warn / duplicate_node`，带 `suggestedExistingNodeId`；
   - 与本批另一个新节点 ≥ 0.88 → `error / duplicate_node`。
6. **依据与降级**（只针对 `proposedByAgentId` 存在或来源为 `doc_plan_*` 的变更集）：
   - `add_edge(kind = "blocks")` 同时缺少 `quote` 与变更集级溯源（`groundedInEventIds` 和 `groundedInArtifactIds` 都为空），或置信度 < 0.75 → **改写为 `related`**，并记 `warn / downgraded_to_related`；
   - `add_node` 缺少 `quote` 与变更集级溯源 → `warn / missing_grounding`，审核界面标注“无依据”；
   - `link_parent` 由 Agent 提出且缺溯源 → `error / missing_grounding`（延续现有子节点防线）。
7. **深度与扇出**：对 `parentRef` 和 `link_parent` 复用 `getNodeNestingDepth`（总深度 ≤ 3），每个父节点子项上限沿用现有规则（Agent 5、人 12）→ 超限 `error`。
8. **合并图判环**：把现有未删除节点的 `dependsOn` 与本批 `add_edge(blocks)`、`remove_edge(blocks)` 合并成虚拟有向图，用 Kahn 算法判环；对每条引入环的边逐条回退检测，精确标 `error / cycle_detected`。父子关系图同理。

### 6.4 授权：`computeOpApprovals(input)`

输入：`{ ops, existingNodes, proposedByMemberId, projectAdminIds, workspaceAdminIds }`，输出 `GraphOpApproval[]`。

**规则**（`owners(x)` = 节点 x 的 `ownerMemberIds`；本批新建节点的负责人视为空）：

| 操作 | 需要谁确认（每组任一人） | 理由 |
|---|---|---|
| `add_node`（无 `parentRef`，或父节点无负责人 / 属于发起人） | 发起人 | 新节点只是提议；建议负责人进入“待认领”，不替别人承诺 |
| `add_node`（父节点属于他人） | 父节点负责人 | 改变他人节点的结构 |
| `add_edge(blocks)` | 上游一侧：`owners(from)`；下游一侧：`owners(to)` —— 每侧若负责人非空且不包含发起人，则各成一组 | 上游做出承诺；下游的节点会因此变红 |
| `add_edge(related)` | 发起人 | 不影响状态，只通知双方 |
| `link_parent` | 父节点负责人（若属于他人） | 改变他人节点的结构 |
| `remove_edge(blocks)` | 下游（等待方）负责人 | 解除阻塞影响的是等待方的判断 |
| `remove_edge(related)` | 任一端负责人 | — |

- 项目管理员与工作空间管理员可确认任何一组（兜底）。
- 负责人为空的节点，视为发起人可确认。
- 某组只要有一人确认即通过；一条操作的所有组都通过后才真正落图。
- 应用时若审核人修改了操作（第 8.2 节白名单），**按修改后的操作重新计算授权**。

### 6.5 增量排版：`computeIncrementalLayout(existingNodes, newNodes, newEdges, newParentLinks)`

只计算新节点坐标，**绝不修改既有节点坐标**。尺寸常量：`NODE_W = 280`、`NODE_H = 190`、`COL_GAP = 380`、`ROW_GAP = 250`、`PAD = 24`。

1. 对新节点子图按本批 `blocks` 边做拓扑分层（最长路径）。
2. 为每个连通分量选锚点，优先级从高到低：
   - **下游锚点**（新节点有既有前置）：`x = max(前置.x) + COL_GAP`，`y = avg(前置.y)`；
   - **上游锚点**（新节点是既有节点的前置，方案 B 的典型情况）：`x = min(后继.x) - COL_GAP`，`y = avg(后继.y)`；
   - **父节点锚点**（有既有父节点）：沿用现有 `createNode` 的卫星排布 `x = parent.x + 40 + (i % 2) * 230`，`y = parent.y + 235 + floor(i / 2) * 140`；
   - **空白锚点**（以上都没有，例如冷启动）：`x = 48`，`y = max(既有.y) + ROW_GAP`（空画布为 60）。
3. 分量内按层从锚点向左或向右展开：`x = anchorX ± layer * COL_GAP`。
4. **碰撞避让**：矩形 `[x - PAD, y - PAD, x + NODE_W + PAD, y + NODE_H + PAD]` 与既有节点或已放置的新节点相交时，按 `+1, -1, +2, -2 …` 倍 `ROW_GAP` **上下交替**探测，最多 30 次；仍冲突则放在空白锚点。
5. **允许负坐标，禁止强制钳位**：不要在避让后把 `x < 0` 强行右移至 `48`（现有 `autoLayoutProject` 将第 0 列既有节点排在 `x = 36`，强制右移会直接覆盖第 0 列并导致上游箭头反向）。React Flow 无限画布原生支持负坐标，由 `fitView` 自动居中显示。

### 6.6 轨道推断：`inferTrackForMember(memberId, nodes, member, project)`

1. 该成员负责的未删除节点 ≥ 3 个，且某一轨道占比 ≥ 70% → 取该轨道；
2. 否则用 `manifest.roles` 与 `keywords` 匹配研发关键词（不区分大小写）：
   `backend, frontend, api, dev, developer, engineer, eng, infra, devops, sre, mobile, ios, android, qa, test, 后端, 前端, 开发, 工程, 研发, 架构, 运维, 测试, 客户端, 移动端, 算法` → `engineering`；
   **注意：不包含 `ui`、`design`、`设计`**（设计师属于非研发轨）；
3. 否则取 `project.defaultTrack`。

审核抽屉与节点详情中允许一键切换轨道。

### 6.7 子节点可见性（`subrequest-guard.ts` 与 `utils/workflow.ts` 的镜像实现同步修改）

`classifySubNodeVisibility` 新增一条显示为卫星节点的理由：

> **跨父依赖**：该子节点与其父节点子树之外的任何节点之间存在 `blocks` 边（作为上游或下游）→ `satellite`，理由文案“跨节点依赖”。

原因：画布只为两端都可见的节点画依赖线（`WorkflowGraph.tsx` 约 980 行），收在进度条里的子节点，其跨节点依赖线会消失。方案 B 会把承接节点挂成子节点，必须保证线可见。

### 6.8 权限映射（`permissions.ts`）

`requiredScopeForMcpTool` 显式新增（不要依赖默认分支）：

| 工具 | Scope |
|---|---|
| `rossy_get_graph_context` | `read` |
| `rossy_propose_graph_changes` | `write_graph` |

`requiredScopeForRestRoute` 新增：

| 方法与路径 | 结果 |
|---|---|
| `POST /api/v1/graph-changesets/:id/apply` | `human_only` |
| `POST /api/v1/graph-changesets/:id/reject` | `human_only` |
| `POST /api/v1/graph-changesets/:id/revert` | `human_only` |
| `POST /api/v1/nodes/:id/dependencies/:depId/flag` | `human_only` |
| `POST /api/v1/nodes/:id/pending-owner/decline` | `human_only` |
| `GET /api/v1/projects/:id/graph-metrics` | `human_only` |
| `POST /api/v1/projects/:id/graph-changesets` | `write_graph` |
| `GET /api/v1/projects/:id/graph-changesets`、`GET /api/v1/graph-changesets/:id` | `read`（落入现有 GET 默认分支即可） |
| `POST /api/v1/nodes/:id/related`、`DELETE /api/v1/nodes/:id/related/:relatedId` | `write_collab` |

`human_only` 只对 Agent 令牌生效，成员会话不受影响（与现有实现一致）。

**已有 Agent 的迁移**：`effectiveAgentScopes` 对“未配置 scopes”的 Agent 回退到 `DEFAULT_AGENT_SCOPES`，因此这类 Agent 自动获得 `write_graph`；**已显式配置过 scopes 的 Agent 不会自动获得**，需要成员在设置中心手动勾选。设置中心在这类 Agent 卡片上显示一次提示“新增权限：提议建图”。

---

## 7. 存储层（`apps/server/src/store.ts`）

### 7.1 迁移（追加到 `RossyStore.migrate()`，全部幂等）

```sql
-- 1. 图变更集
CREATE TABLE IF NOT EXISTS graph_changesets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  source TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  proposed_by_member_id TEXT NOT NULL,
  proposed_by_agent_id TEXT,
  origin_request_id TEXT,
  idempotency_key TEXT,
  ops_json TEXT NOT NULL,
  per_op_confidence_json TEXT NOT NULL DEFAULT '[]',
  op_states_json TEXT NOT NULL DEFAULT '[]',
  approvals_json TEXT NOT NULL DEFAULT '[]',
  grounded_in_event_ids_json TEXT NOT NULL DEFAULT '[]',
  grounded_in_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
  reviewer_member_ids_json TEXT NOT NULL DEFAULT '[]',
  validation_issues_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  base_graph_version INTEGER NOT NULL DEFAULT 1,
  batches_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_graph_changesets_project_status
  ON graph_changesets (project_id, status, created_at DESC);
-- 方案 B 幂等：同一条请求最多对应一个变更集
CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_changesets_origin_request
  ON graph_changesets (origin_request_id) WHERE origin_request_id IS NOT NULL;
-- 提案提交幂等：同项目相同 idempotency_key 返回同一变更集
CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_changesets_idempotency
  ON graph_changesets (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- 2. 连线来源（一条边可以有多条来源）
CREATE TABLE IF NOT EXISTS graph_edge_origins (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  node_id TEXT NOT NULL,          -- 下游
  dep_node_id TEXT NOT NULL,      -- 上游 / 关联对象
  kind TEXT NOT NULL,             -- 'blocks' | 'related'
  origin_type TEXT NOT NULL,      -- 'manual' | 'changeset' | 'request_rule'
  changeset_id TEXT,
  origin_request_id TEXT,
  created_by_member_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_edge_origins_edge
  ON graph_edge_origins (node_id, dep_node_id, kind);
CREATE INDEX IF NOT EXISTS idx_edge_origins_request
  ON graph_edge_origins (origin_request_id) WHERE origin_request_id IS NOT NULL;

-- 3. 建图效果事件
CREATE TABLE IF NOT EXISTS graph_metric_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  changeset_id TEXT,
  source TEXT,                    -- 变更集来源，或 'request_rule_auto'
  event TEXT NOT NULL,            -- 见第 14 节
  op_count INTEGER NOT NULL DEFAULT 0,
  edited_op_count INTEGER NOT NULL DEFAULT 0,
  actor_member_id TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_graph_metric_events_project
  ON graph_metric_events (project_id, created_at DESC);
```

使用现有 `ensureColumn` 补列：

| 表 | 列 |
|---|---|
| `work_nodes` | `related_to_json TEXT NOT NULL DEFAULT '[]'`、`pending_owner_member_ids_json TEXT NOT NULL DEFAULT '[]'`、`origin_request_id TEXT`、`created_by_changeset_id TEXT` |
| `projects` | `graph_version INTEGER NOT NULL DEFAULT 1`、`auto_graph_from_blocking_request INTEGER NOT NULL DEFAULT 1` |

### 7.2 图版本统一递增

不在各个业务方法里手动调用，而是在存储层统一处理，避免遗漏：

- `upsertNode(node)`：读取旧行，比较结构字段 `parent_id`、`linked_parent_ids_json`、`depends_on_json`、`related_to_json`、`deleted_at`；有变化（或为新插入）时，在同一事务里执行 `UPDATE projects SET graph_version = graph_version + 1 WHERE id = ?`；
- `markNodeDeleted` 与恢复节点的写入路径同样递增。

`graphVersion` 只用于界面提示（“提案之后图有变化”）和统计，**不作为并发锁**；并发正确性由应用前重新校验保证（第 8.3 节）。

### 7.3 新增方法

| 方法 | 说明 |
|---|---|
| `insertGraphChangeSet` / `updateGraphChangeSet` / `getGraphChangeSet` | 基本读写 |
| `listGraphChangeSets(projectId, { status?, reviewerMemberId?, limit? })` | 列表 |
| `getGraphChangeSetByOriginRequest(requestId)` | 方案 B 幂等 |
| `getGraphChangeSetByIdempotencyKey(projectId, key)` | 提交提案幂等 |
| `countRecentAgentChangeSets(agentId, sinceIso)` | 频率限制 |
| `countPendingChangeSets(projectId)` | 项目上限 |
| `insertEdgeOrigin(record)` / `deleteEdgeOrigins(filter)` / `listEdgeOrigins(filter)` | 连线来源 |
| `insertGraphMetricEvent(e)` / `aggregateGraphMetrics(projectId, sinceIso)` | 指标 |
| `markStaleChangeSets(olderThanIso)` | 超时标记 |

### 7.4 连线来源的一致性规则

- **以 `dependsOn` / `relatedTo` 的实际内容为准**：来源记录只是附属信息。边不存在时，它的来源记录不生效。
- 没有任何来源记录的存量边，视为 `manual`。
- 节点软删除时不删除来源记录（恢复节点时现有逻辑会重新接回依赖，来源记录随之重新生效）；每周清理一次两端都已硬删除的孤立记录。

---

## 8. 服务层（`apps/server/src/service.ts`）

### 8.1 连线写入的统一入口

新增私有方法，所有写边的地方都改为调用它们：

```ts
private addEdge(tx, p: {
  nodeId: string; depNodeId: string; kind: GraphEdgeKind;
  originType: EdgeOriginType; changeSetId?: string; originRequestId?: string;
  actorMemberId: string;
}): "added" | "already_exists";

private removeEdge(tx, p: {
  nodeId: string; depNodeId: string; kind: GraphEdgeKind; actorMemberId: string;
}): { removedOrigins: EdgeOriginRecord[] };

/** 删除某个来源；若该边已没有其他 blocks 来源，则把硬边降级为软边。 */
private dropEdgeOriginAndMaybeDowngrade(tx, p: {
  nodeId: string; depNodeId: string; originRequestId: string; actorMemberId: string;
}): "downgraded" | "kept" | "not_found";
```

需要改造的既有路径（都记录 `originType: "manual"`）：

- `addNodeDependency` / `removeNodeDependency`；
- `createNode` 传入 `dependsOn` 时；
- `updateNode` 中 PATCH `dependsOn` 时（按差集逐条增删）。

### 8.2 提案：`proposeGraphChangeSet(auth, input)`

1. 校验项目访问权限；若传入 `idempotencyKey` 且同项目已存在相同键的变更集，直接返回该变更集。Agent 调用时检查 `write_graph`、每小时 ≤ 10 次（超出 429）、项目待审变更集 ≤ 50（超出 429）。
2. **严格 `group_only` 可见性隔离**：
   - 对 `ops` 中引用的所有既有节点 ID（`fromRef`、`toRef`、`parentRef`、`childRef`、`reuseExistingNodeId`、`fromNodeId`、`toNodeId`）逐个调用 `assertCanAccessNode(auth, refId)`，越权引用直接返回 `403`；
   - 仅加载当前提案人可见的未删除节点（`canViewNode` 过滤）用于查重，防止通过 `validationIssues` 泄露私密小组节点标题或 ID；环检测仍基于完整项目边图（但错误消息不暴露不可见节点标题）。
3. 调用 `validateGraphChangeSet`（可能把部分硬边降级为软边，见 6.3 第 6 步）。`fatal` → 400。
4. 调用 `computeOpApprovals` 计算每条操作的确认组；`reviewerMemberIds` = 所有组成员 ∪ 发起人。
5. `opStates` 初始化：有 `error` 的为 `invalid`，其余为 `pending`。
6. 持久化，`status = "pending"`，写指标事件 `proposed`，通过 `onlyMemberIds` 推送 `graph_changeset.created`（严格仅推给 `reviewerMemberIds ∪ 项目管理员`）。
7. 返回 `{ changeSetId, status, reviewerMemberIds, validationIssues, approvals, hint }`。`hint` 用自然语言告诉 Agent：哪些操作被降级、哪些重复可以复用哪个已有节点、哪些需要谁确认。

### 8.3 确认：`applyGraphChangeSet(auth, changeSetId, input)`

入参：

```ts
{
  // 缺省 = 当前用户可满足至少一个未满足确认组的、状态为 pending 或 awaiting_others 的全部操作
  acceptedOpIndexes?: number[];
  opOverrides?: Record<number, GraphOpOverride>;
  acknowledgeNewWarnings?: boolean;      // 见第 4 步
}

/** 只允许修改这些字段；kind 只能从 blocks 降级为 related。 */
type GraphOpOverride = {
  title?: string; description?: string; track?: ProjectTrack; priority?: PriorityLevel;
  reuseExistingNodeId?: string | null;
  suggestedOwnerMemberIds?: string[];
  kind?: "related";
};
```

流程：

1. **鉴权与历史 `idMap` 合并**：HTTP 层已拦截 Agent 令牌；服务层确认当前成员是项目成员，并汇总历史未撤销批次的 `priorIdMap = merge(batches.filter(b => !b.revertedAt).map(b => b.idMap))`。缺省 `acceptedOpIndexes` 同时扫描 `pending` 与 `awaiting_others` 两种状态。
2. **合并修改与部分通过锁定**：按白名单合并 `opOverrides`，出现白名单以外的字段 → 400；**若目标操作已有 `satisfiedGroupIndexes.length > 0`（已被另一位负责人通过部分组），禁止再对其传入 `opOverrides`（返回 400 `override_locked_partial_approval`）**，防止篡改他人已批准的内容。若 `opOverrides.reuseExistingNodeId` 指定了既有节点，须调用 `assertCanAccessNode(auth, id)`。被修改的操作记入本批 `editedOpIndexes`，并写回 `changeSet.ops` 以便后续批次看到一致内容。
3. **重新授权**：对合并并经 `priorIdMap` 解析后的操作重新运行 `computeOpApprovals`。对每条选中的操作：
   - 当前成员能满足该操作**全部**未满足的组（或是管理员）→ 进入本批落图；
   - 只能满足部分组 → 记录已满足的组，操作状态改为 `awaiting_others`（不进入本批落图，等待其余组确认）；
   - 一个组也满足不了 → 403（若只是批量中的一部分，则跳过并在返回中说明）。
4. **重新校验**：先用 `priorIdMap` 将本批操作中引用的前序批次 `tempId` 解析为真实 `nodeId`，再基于当前最新图对本批操作运行 `validateGraphChangeSet`（查重仍按当前确认人可见节点过滤）：
   - 出现 `error`（前置节点刚被删除、现在会成环等）→ 本批对应操作标 `invalid`，若全部无效则变更集标 `stale`，返回 409 与具体问题；
   - **与提案时相比新出现的 `duplicate_node` 警告**（例如提案后有人手动建了相同节点）→ 若 `acknowledgeNewWarnings !== true`，返回 409 `new_since_proposal`，界面要求审核人重新确认；
5. **依赖顺序**：边或父子操作引用的 `tempId` 节点必须在 `priorIdMap` 中已落库或位于本批 `add_node` 中；引用的节点操作被拒、已撤销或无效 → 该操作自动标 `rejected` 或 `invalid`。
6. **单事务落图**（`this.store.transaction`）：
   - **第 1 轮 `add_node`**：`reuseExistingNodeId` 有值则直接写入 `idMap`；否则用 `computeIncrementalLayout` 计算坐标并创建节点：
     - `suggestedOwnerMemberIds` 中**等于当前确认人**的成员直接写入 `ownerMemberIds`，其余写入 `pendingOwnerMemberIds`；
     - **不**为待认领成员调用 `createRequest`（避免现有 `createRequest` 把 `targetMemberIds` 合并进 `ownerMemberIds` 并把节点状态误推为 `active`）；收件箱的“认领邀请”卡片直接由 `node.pendingOwnerMemberIds` 驱动，节点保持 `ownerMemberIds: []` 与 `unassigned` 状态；
     - 仅当 `ownerMemberIds` 与 `pendingOwnerMemberIds` **均为空**时，创建一条无接收人的初始请求，触发现有静默分诊；
     - 记录 `createdByChangeSetId`，`priority` 缺省走 `inferPriorityFromText`。
   - **第 2 轮** `link_parent`、`add_edge`、`remove_edge`：通过 `{ ...priorIdMap, ...batchIdMap }` 解析全部引用，调用第 8.1 节的统一入口（`originType: "changeset"`），逐条写入撤销记录。
   - **第 3 轮**：写入本批 `GraphApplyBatch`，更新 `opStates`、`approvals`、`reviewerMemberIds` 与变更集状态（不再有 `pending` / `awaiting_others` 且至少有一条已应用 → `applied`；否则 `partially_applied`）。
7. 写指标事件（`applied` 或 `partially_applied`，带 `edited_op_count`），广播 `snapshot.changed`（`reason: "graph_changeset.applied"`）与 `graph_changeset.applied`；对 `awaiting_others` 的操作通过 `onlyMemberIds` 向相应未满足组成员推送 `graph_changeset.awaiting_you`。
8. 返回 `{ changeSet, batchId, idMap, createdNodes, awaitingOps }`。

### 8.4 拒绝：`rejectGraphChangeSet(auth, changeSetId, { opIndexes?, reason? })`

- 只能拒绝自己有权确认的操作（管理员可拒绝全部）；缺省为全部。
- 被拒节点操作所依赖的边和父子操作同步标 `rejected`。
- 写指标事件 `rejected`（带原因），推送 `graph_changeset.rejected` 给发起人。

### 8.5 撤销：`revertGraphChangeSet(auth, changeSetId, { batchId?, mode? })`

- 权限：该批次的确认人、变更集的审核人或管理员（`human_only`）。缺省撤销最近一个未撤销的批次。
- **撤销窗口内**（应用后 8 秒内）：直接执行。
- **超过撤销窗口**，先做依赖检查：
  1. 本批创建的节点，是否被本批以外的节点通过 `dependsOn`、`relatedTo`、`parentId`、`linkedParentIds` 引用；
  2. 是否有更晚的批次（任何变更集）引用了这些节点；
  3. 本批创建的节点上，是否已有本批之后的评论、请求或产物（只提示，不阻止，因为软删除不会丢失这些内容）。
  - 存在 1 或 2 → 返回 409 `revert_has_dependents`，列出冲突；`mode: "partial"` 时只撤销没有被引用的部分。
- 执行（单事务，按撤销记录逆序）：恢复被删的边及其来源记录、移除新增的边与来源、解除新增的父子关系、对新建节点调用软删除（与回收站一致）。**同时联动检查本变更集内仍处于 `pending` / `awaiting_others` 的未应用操作：凡引用了本批被撤销 `tempId` 的边或父子操作，一律标为 `invalid`**，避免后续确认人把边落到已软删除节点上。
- 同一变更集有多个批次时，**必须按时间倒序撤销**；撤销较早批次时，若更晚批次尚未撤销 → 409。
- 写指标事件 `reverted`，广播 `snapshot.changed` 与 `graph_changeset.reverted`。

### 8.6 请求状态中枢：`setRequestStatus`

当前代码中有 6 处直接调用 `store.updateRequestStatus`，分别位于 `assignNode`（认领 / 指派后关闭澄清）、`resolveRequest`、`finalizeTriage`、`resolveElicitation`（两处）、`submitAgentAction`（回复并解决）。**全部改为调用新的私有方法**：

```ts
private setRequestStatus(
  requestId: string,
  status: "open" | "triaging" | "assigned" | "resolved",
  assignedMemberIds: string[] | undefined,
  actorMemberId: string,
  options?: {
    /** 节点在合并本次接收人之前的原始负责人快照（防止被 createRequest/assignNode 提前合并掩盖跨人关系） */
    originalNodeOwnerIds?: string[];
    /** resolveElicitation 拆分计划（splitPlan.length > 1）会立刻转 resolved，跳过中间态方案 B 避免造出出生即完成的幽灵节点 */
    skipBlockingGraphHook?: boolean;
  },
): void {
  const before = this.store.findRequestThreadItem(requestId);
  this.store.updateRequestStatus(requestId, status, assignedMemberIds);
  if (status === "assigned" && assignedMemberIds?.length && !options?.skipBlockingGraphHook) {
    this.onRequestTargetsKnown(
      requestId,
      assignedMemberIds,
      actorMemberId,
      options?.originalNodeOwnerIds,
    );
  }
  if (status === "resolved" && before?.request?.status !== "resolved") {
    this.onRequestResolved(requestId, actorMemberId);
  }
}
```

另外需要注意三处关键衔接：
1. 在 `createRequest` 中，**必须先在合并 `targets`（现有 `service.ts:2097`）之前快照 `originalOwnerIds = [...node.ownerMemberIds]`**，再在末尾调用 `onRequestTargetsKnown(requestId, targets, authorMemberId, originalOwnerIds)`；
2. 在 `assignNode` 中，同样在更新 `ownerMemberIds`（`service.ts:1300`）之前快照 `originalOwnerIds` 并传入 `setRequestStatus`；
3. 在 `resolveElicitation` 中，当 `splitPlan && splitPlan.length > 1` 时，首次设为 `assigned` 传入 `skipBlockingGraphHook: true`（由拆分出的具体子请求自行按规则处理）。在代码评审中用 `grep "store.updateRequestStatus"` 确认业务代码中只剩这一处调用。

### 8.7 方案 B：`onRequestTargetsKnown(requestId, targetIds, actorMemberId, originalNodeOwnerIds?)`

**触发条件**（全部满足）：

```ts
const req = reqItem.request!;
const node = store.getNode(reqItem.nodeId)!;
const project = store.getProject(node.projectId)!;
const baselineOwners = originalNodeOwnerIds ?? node.ownerMemberIds;

const enabled        = project.autoGraphFromBlockingRequest !== false;
const isBlocking     = req.blocking === true;
const crossMember    = targetIds.some((id) => !baselineOwners.includes(id));
const notProcessed   = !store.getGraphChangeSetByOriginRequest(req.requestId);   // 幂等
const humanIntended  = !reqItem.authorAgentId || reqItem.approvedByOwner === true;
```

非阻塞的跨人请求走第 8.7.3 节的软边逻辑。

#### 8.7.1 寻找承接节点

候选 = 接收人（`targetIds` 中不属于 `baselineOwners` 的成员）负责的、同项目、未删除、推导状态不是 `completed`、**且对发起人可见（遵守 `group_only`）**的节点，排除发起节点本身及其祖先。打分：`computeTextSimilarity(请求标题 + 正文 + 验收标准, 候选.title + 候选.description)`。

- 最高分 ≥ 0.65，且加边不成环 → **挂到已有节点**：操作为 `add_edge(from = 匹配节点, to = 发起节点, kind = blocks)`；
- 否则 → **新建承接节点 M**：
  - `title`：请求首行，最多 40 字；首行为空时取正文前 40 字；
  - `pendingOwnerMemberIds`：全部跨人接收人；`ownerMemberIds` 为空（待认领）；
  - `track`：`inferTrackForMember(第一位接收人)`；
  - `groupIds`：继承发起节点；
  - `originRequestId`：该请求；
  - **父节点**：接收人负责的进行中节点中，与请求相似度 ≥ 0.5 的最高者（有则作为 `parentRef`，成为卫星子节点；没有则为顶层节点）；
  - 操作为 `add_node(M)` + `add_edge(from = M, to = 发起节点, kind = blocks)`；
  - 坐标由 `computeIncrementalLayout` 的父节点锚点或上游锚点计算。

#### 8.7.2 落图方式

- `humanIntended === true`：生成 `source: "request_rule"` 的变更集，**直接以发起人身份应用**（跳过操作级授权，理由见第 18 节决策 3），写入来源 `originType: "request_rule"`、`originRequestId`；发起人界面出现 8 秒撤销提示；指标事件 `request_rule_auto_applied`。
- `humanIntended === false`（Agent 自主发出）：生成同样内容的 `pending` 变更集，确认人为发起节点负责人；不自动落图；指标事件 `proposed`。
- 接收人在承接节点上可以执行“改挂到其他节点”或“这不是我的节点”：前者是一次 `remove_edge` + `add_edge` 的人工操作；后者删除该边，记一次 `edge_flagged_wrong`。

#### 8.7.3 非阻塞跨人请求

若在接收人名下找到 ≥ 0.65 的未完成节点，在发起节点上追加软边 `related`（`originType: "request_rule"`），不新建节点，不影响状态。

#### 8.7.4 请求解决与承接节点完成的双向闭环

**正向（请求解决 → `onRequestResolved(requestId, actorMemberId)`）**，单事务内：

1. 查找 `originRequestId = requestId` 的全部来源记录，逐条调用 `dropEdgeOriginAndMaybeDowngrade`：
   - 若该硬边已没有其他 `blocks` 来源（其他请求、人工、变更集）→ 从 `dependsOn` 移除，加入 `relatedTo`（来源 `request_rule`，保留追溯），**下游节点随即不再因此变红**；
   - 若还有其他来源 → 保留硬边，只删除本条来源。
2. 若存在 `originRequestId = requestId` 的承接节点 M，且 M 上没有其他未解决的请求、没有子节点、负责人尚未在 M 上发布其他回复 → 在 M 上追加一条 `reply`（`marksNodeComplete: true`，正文“随请求解决自动完成”，作者为解决人），使 M 推导为 `completed`。
3. 写指标事件 `request_rule_downgraded`，通过 `onlyMemberIds` 向两端负责人推送 `graph.edge_downgraded`，并广播 `snapshot.changed`。

**反向（承接节点 `M` 直接完工 → `onOriginRequestNodeCompleted(node, actorMemberId)`）**：
- 当带有 `originRequestId` 的承接节点 `M` 因公开完工回复（`marksNodeComplete: true`）、人工状态覆盖为 `completed`、或研发轨关联 PR 合并而推导变为 `completed` 时，若对应 `originRequestId` 仍未 `resolved`，在同事务内自动调用 `setRequestStatus(M.originRequestId, "resolved", undefined, actorMemberId)` 并在发起节点追加一条简短回执（“承接节点《M.title》已完成，阻塞请求已自动关闭”），避免发起节点因残留未决请求而永远无法进入 `completed`。

举例：小李请求被匹配到小王的大节点“报名系统 v2”；小王当天完成去重并解决请求 → 硬边降级为软边，小李的节点立刻解除阻塞，“报名系统 v2”的进度不受影响。若方案 B 为小王新建了独立承接节点 M，小王直接在 M 上写完代码并标记完成或合并 PR → 小李节点上的原始阻塞请求也自动关闭并降级连线。

### 8.8 认领：待认领 → 负责人

以下任一动作发生时，把成员从 `pendingOwnerMemberIds` 移入 `ownerMemberIds`：

- `assignNode` 以 `claim` 模式认领该节点，或别人以 `assign` 模式指派；
- 待认领成员在该节点上发布回复或进度；
- 待认领成员（或其 Agent，经本人批准）回复了该节点的 `originRequestId` 对应请求。

接收人可以拒绝认领：从 `pendingOwnerMemberIds` 中移除自己，若列表变空，在节点上创建一条无接收人的请求，交给现有静默分诊。

### 8.9 快照扩展：`getProjectSnapshot`

新增字段：

- `pendingGraphChangeSets`：当前查看者有权确认、或由其发起的 `pending` / `partially_applied` 变更集；
- 每个节点带上 `relatedTo`、`pendingOwnerMemberIds`、`originRequestId`；
- `edgeOrigins`：当前项目所有生效的 `request_rule` 与 `changeset` 来源，**严格过滤仅返回 `nodeId` 与 `depNodeId` 两端均在 `viewerMemberId` 可见节点集内的记录**（防 `group_only` 节点 ID 泄露，存量手动边不下发）。

### 8.10 其他

- **超时**：服务启动时及每 6 小时调用 `markStaleChangeSets`，把超过 14 天仍为 `pending` 的变更集标 `stale`。
- **标记错边**：`flagWrongEdge(auth, nodeId, depNodeId, reason?)`，权限为任一端负责人或管理员；删除硬边及其来源，写指标事件 `edge_flagged_wrong`（带来源类型），若来源是变更集或请求规则，通知发起人。

---

## 9. HTTP 接口（`apps/server/src/http.ts`）

| 方法与路径 | 权限 | 请求体 | 成功返回 | 主要错误 |
|---|---|---|---|---|
| `GET /api/v1/projects/:projectId/graph-changesets?status=pending,partially_applied&mine=1` | `read` | — | `GraphChangeSet[]` | 403 无项目权限 |
| `GET /api/v1/graph-changesets/:id` | `read` | — | `GraphChangeSet` | 404 |
| `POST /api/v1/projects/:projectId/graph-changesets` | `write_graph` | `{ source, summary, ops, perOpConfidence, groundedInEventIds?, groundedInArtifactIds?, baseGraphVersion? }` | 第 8.2 节返回 | 400 超限 / 429 频率或项目上限 |
| `POST /api/v1/graph-changesets/:id/apply` | `human_only` | `{ acceptedOpIndexes?, opOverrides?, acknowledgeNewWarnings? }` | 第 8.3 节返回 | 400 非法修改 / 403 无权确认 / 409 `stale`、`new_since_proposal` |
| `POST /api/v1/graph-changesets/:id/reject` | `human_only` | `{ opIndexes?, reason? }` | `GraphChangeSet` | 403 |
| `POST /api/v1/graph-changesets/:id/revert` | `human_only` | `{ batchId?, mode?: "full" \| "partial" }` | `{ changeSet, revertedOpIndexes, conflicts? }` | 409 `revert_has_dependents`、`revert_order` |
| `POST /api/v1/nodes/:id/related` | `write_collab` | `{ relatedNodeId }` | `WorkNode` | 400 自关联 / 不同项目 |
| `DELETE /api/v1/nodes/:id/related/:relatedId` | `write_collab` | — | `WorkNode` | 404 |
| `POST /api/v1/nodes/:id/dependencies/:depId/flag` | `human_only` | `{ reason? }` | `WorkNode` | 403 非端点负责人 |
| `POST /api/v1/nodes/:id/pending-owner/decline` | `human_only` | — | `WorkNode` | 403 不在待认领名单 |
| `GET /api/v1/projects/:projectId/graph-metrics?days=28` | `human_only`（项目或工作空间管理员） | — | 第 14.2 节结构 | 403 |
| `PATCH /api/v1/projects/:projectId` | 沿用现有 | 新增 `autoGraphFromBlockingRequest` | `Project` | 沿用 |

提交提案的接口支持请求体中的 `idempotencyKey` 字段（与现有写接口的约定一致），重复提交返回同一个变更集。错误体沿用现有的 `{ error }`，并新增可选字段 `code` 与 `details`，`code` 见附录 A。

---

## 10. 实时推送（`apps/server/src/realtime.ts`）

| 事件 | 接收方（`onlyMemberIds`） | 载荷 |
|---|---|---|
| `graph_changeset.created` | `reviewerMemberIds ∪ 管理员` | `{ changeSetId, source, summary, opCount, proposedBy }` |
| `graph_changeset.awaiting_you` | 有未满足确认组的成员 | `{ changeSetId, opIndexes }` |
| `graph_changeset.applied` | 项目可见成员 | `{ changeSetId, batchId, createdNodeIds }` |
| `graph_changeset.rejected` | 发起人 | `{ changeSetId, opIndexes, reason? }` |
| `graph_changeset.reverted` | 项目可见成员 | `{ changeSetId, batchId }` |
| `graph.edge_downgraded` | 两端负责人 | `{ nodeId, depNodeId, requestId }` |
| `snapshot.changed` | 沿用 | 新增 `reason`：`graph_changeset.applied`、`graph_changeset.reverted`、`request_rule.applied`、`request_rule.downgraded`、`edge.flagged`、`related.changed`、`pending_owner.changed` |

**`RealtimeHub` 必做扩展**：现有 `apps/server/src/realtime.ts` 的 `RealtimeMessage` 仅支持单个 `onlyMemberId?: string`，必须新增 `onlyMemberIds?: string[]`（在 `broadcast` 中检查 `if (message.onlyMemberIds && (!client.memberId || !message.onlyMemberIds.includes(client.memberId))) continue;`），确保 `created`、`awaiting_you`、`rejected`、`edge_downgraded` 绝不广播给无关项目成员。可见性过滤复用 `SseClient.canReceive → service.canReceiveRealtime`。MCP 侧，`created` 与 `awaiting_you` 映射到 `rossy://me/inbox` 资源更新通知。Webhook 事件类型新增 `graph_changeset.created` 与 `graph_changeset.applied`（`RossyWebhookEventType` 同步扩展），供外部 Agent 订阅。

---

## 11. MCP 工具、Prompt 与 Skill（方案 A 与 C1）

### 11.1 `rossy_get_graph_context`（只读，`read`）

```json
{
  "type": "object",
  "properties": {
    "projectId": { "type": "string" },
    "groupId": { "type": "string" },
    "includeCompleted": { "type": "boolean", "default": false },
    "focusNodeId": { "type": "string", "description": "只返回该节点上下游两跳内的子图，节省 token" }
  },
  "required": ["projectId"],
  "additionalProperties": false
}
```

返回（严格控制体积，节点超过 120 个时只返回与 `focusNodeId` 或当前成员相关的部分，并给出 `truncated: true`）：

```json
{
  "graphVersion": 42,
  "groups": [{ "id": "g_1", "name": "支付改版" }],
  "members": [{ "id": "m_wang", "displayName": "小王", "roles": ["backend"], "keywords": ["支付", "接口"] }],
  "nodes": [{
    "id": "node_ab12", "title": "支付下单接口", "track": "engineering", "priority": "P1",
    "status": "active", "ownerMemberIds": ["m_wang"], "pendingOwnerMemberIds": [],
    "groupIds": ["g_1"], "parentId": null, "dependsOn": [], "relatedTo": []
  }],
  "truncated": false,
  "guidance": "节点 = 可独立验收或需跨人交接的交付物；不确定是否阻塞时用 related。"
}
```

### 11.2 `rossy_propose_graph_changes`（`write_graph`）

```json
{
  "type": "object",
  "properties": {
    "projectId": { "type": "string" },
    "summary": { "type": "string", "maxLength": 120 },
    "baseGraphVersion": { "type": "integer" },
    "ops": { "type": "array", "minItems": 1, "maxItems": 24, "items": { "$ref": "#/definitions/GraphOp" } },
    "perOpConfidence": { "type": "array", "items": { "type": "number", "minimum": 0, "maximum": 1 } },
    "groundedInEventIds": { "type": "array", "items": { "type": "string" } },
    "groundedInArtifactIds": { "type": "array", "items": { "type": "string" } },
    "planFromDocument": { "type": "boolean", "default": false, "description": "由 rossy_plan_from_document 流程调用时设为 true，来源记为 doc_plan_agent" },
    "idempotencyKey": { "type": "string", "description": "重复提交时返回同一个变更集" }
  },
  "required": ["projectId", "summary", "ops", "perOpConfidence"],
  "additionalProperties": false
}
```

`GraphOp` 的 JSON Schema 与第 6.1 节一致，用 `oneOf` 按 `op` 字段区分。注解：`readOnlyHint: false`、`destructiveHint: false`、`idempotentHint: false`、`openWorldHint: false`。

返回示例：

```json
{
  "changeSetId": "gcs_7f3a",
  "status": "pending",
  "reviewerMemberIds": ["m_li", "m_wang"],
  "approvals": [{ "opIndex": 2, "requiredApproverGroups": [["m_wang"]], "satisfiedGroupIndexes": [] }],
  "validationIssues": [
    { "opIndex": 0, "severity": "warn", "code": "duplicate_node", "message": "与“支付下单接口”重合 86%", "suggestedExistingNodeId": "node_ab12" },
    { "opIndex": 3, "severity": "warn", "code": "downgraded_to_related", "message": "缺少原文依据，已改为软关联" }
  ],
  "hint": "第 1 条建议复用 node_ab12；第 3 条需要小王确认；第 4 条已降级为软关联。提案已进入本人与小王的收件箱，请勿重复提交。"
}
```

### 11.3 Prompt：`rossy_plan_from_document`（方案 C1）

- 参数：`projectId`（必填）、`documentHint`（可选，如 PRD 路径或主题）。
- 在 `prompts/list` 与 `getMcpPrompt` 中注册。
- Prompt 正文要点：
  1. 先调用 `rossy_get_graph_context` 读取现有节点与成员画像；
  2. 读取用户提供的文档，提取 **2–6 个**交付物节点，覆盖研发与非研发两条轨道，优先复用已有节点；
  3. 每个节点附 `quote`（原文片段）与建议负责人（按成员画像匹配，不确定就留空）；
  4. 只有原文明确写出先后或因果时才用 `kind: "blocks"`，并附 `quote`；其余一律 `related`；
  5. 调用 `rossy_propose_graph_changes`（`planFromDocument: true`），然后告诉用户“草图已提交，请在 Rossy 画布上确认”。

### 11.4 `SKILL.md` 升级到 v0.3：新增第 6 节“提出新节点与依赖”

```markdown
## 6. 提出新节点与依赖（Graph ChangeSet）

何时提案：
- 你拆出了 2 个以上可以独立验收、且负责人不同的交付物；
- 你发现本人的工作必须等别人的产出才能继续；
- 你发现两个节点其实是同一件事。

规则：
1. 先调用 rossy_get_graph_context，已有相近节点必须复用，不要重复新建。
2. 一个节点 = 一个可以独立验收或需要跨人交接的交付物；十分钟内能做完的步骤不要建节点。单次提案通常 2–6 个节点。
3. 只有确定会阻塞时才用 kind: "blocks"，并在 quote 里给出原文依据；拿不准就用 "related"。没有依据的 blocks 会被自动降级。
4. 给别人建议负责人时，对方会收到认领邀请，不会被直接指派。
5. 提案被拒绝或降级后，阅读返回的 hint 调整，不要原样重复提交。同一件事一小时内最多提一次。
6. 如果你需要别人先完成某件事，优先发一条阻塞请求（rossy_submit_request，blocking: true），Rossy 会自动在图上连线；只有在需要一次规划多个节点时才使用建图提案。
```

---

## 12. 桌面端与 Web 端

### 12.1 端内语义推理（阶段 2，方案 C2）

#### 12.1.1 HTTP 客户端与密钥

- `Cargo.toml` 新增 **`reqwest = { version = "0.13", default-features = false, features = ["json", "native-tls"] }`**（精准对齐 `Cargo.lock` 中 Tauri 2.13.1 已引入的 `reqwest 0.13.5` 与 `tokio`/`hyper`，避免重复编译两份 `reqwest`；`native-tls` 复用 macOS 系统证书链与代理配置，包体增量最小；如后续支持 Linux 静态打包可按目标平台切换 `rustls` + `rustls-tls-native-roots`）。
- 新命令不再拼接 `curl` 命令行，API Key 只存在于进程内存中，避免出现在进程列表里；在 Tauri 异步运行时直接配合 `AbortHandle` 毫秒级取消长请求。
- 顺带把现有 `try_tier1_llm_triage` 迁移到同一个 HTTP 辅助函数 `post_chat_completion(base, model, key, messages, max_tokens, timeout)`。

#### 12.1.2 `parse_workflow_graph_tier1`

| 参数 | 说明 |
|---|---|
| `source_text` | 用户粘贴的文本。超过 12,000 字时截断，并在返回中带 `truncated: true` |
| `existing_nodes_json` | 精简节点列表（同 11.1，最多 120 个） |
| `members_json` | 成员 id、名字、职责摘要 |
| `api_base_url` / `model` | 来自设备设置 |

调用参数：`temperature 0.1`、`max_tokens 2400`、超时 60 秒；前端显示进度与取消按钮（取消通过 `AbortHandle` 中止请求）。

两步推理（一次调用内用结构化输出完成）：先列交付物（≤ 10 个，带轨道、建议负责人、`quote`），再列依赖边（每条带 `quote` 与置信度）。返回严格 JSON，解析失败时重试一次，仍失败则返回错误并建议改用离线切分或交给私人 Agent。

前端把结果转换成 `GraphOp[]`，提交到 `POST /api/v1/projects/:id/graph-changesets`（`source: "doc_plan_local"`）。服务端第 6.3 节第 6 步会把无 `quote` 或置信度 < 0.75 的硬边降级为软边。

#### 12.1.3 `infer_semantic_predecessors_tier1`

- 输入：新节点草稿文本、候选节点（同组优先，最多 40 个）。
- 参数：`max_tokens 400`、超时 10 秒。
- 返回最多 2 条 `PredecessorSuggestion`（`source: "semantic"`、`autoSelect: false`），只在 `PredecessorPicker` 中作为可点击建议出现，永远不自动勾选。
- 与 Phase 1 规则引擎合并展示：两者都推荐同一节点时显示一次，理由取规则引擎的（更可解释）。

#### 12.1.4 无 Key 与 Web 端降级：`parseTextToGraphOpsOffline`（`utils/workflow.ts`）

- 识别编号列表（`1.`、`2)`、`①`、`-`）、空行分段、标题行；
- 每段生成一个 `add_node`：优先级用 `inferPriorityFromText`，轨道用关键词表（与 6.6 第 2 步相同），建议负责人用 `recommendMembersForNodeLocal`；
- 只有出现显式顺序词（“首先 / 然后 / 接着 / 最后 / 确认后再 / 完成后 / 之后”）时，才在相邻节点间加 `blocks`，并把顺序词所在句子作为 `quote`；否则只加 `related`；
- 输出格式与 LLM 路径完全一致；
- 弹窗底部提供“复制给私人 Agent”按钮，复制内容为：`projectId` + 原文 + 一句指令“请使用 rossy_plan_from_document 的规则为这段内容建图”。

### 12.2 前端组件改动

| 文件 | 改动 |
|---|---|
| `types.ts` / `api.ts` | 同步新类型；新增 `listGraphChangeSets`、`getGraphChangeSet`、`proposeGraphChangeSet`、`applyGraphChangeSet`、`rejectGraphChangeSet`、`revertGraphChangeSet`、`addNodeRelated`、`removeNodeRelated`、`flagWrongEdge`、`declinePendingOwner`、`getGraphMetrics`，以及两个 Rust 命令的封装（Web 端检测到没有 Tauri 时返回 `unavailable`） |
| `WorkflowGraph.tsx` | ① 软边：细点线（`strokeDasharray: "3 4"`，中性浅色，不用警示色），悬停提示“关联参考，不影响状态”；② 来源标签：来自请求或提案的硬边，悬停显示“来自小李的阻塞请求”“来自小王的 Agent 提案”，并提供“这条线不对”入口；③ 幽灵预览：审阅变更集时，半透明虚线框表示拟新增节点（角标“拟新增”或“复用已有”），虚线边表示拟新增依赖（硬边用强调色虚线，软边用浅灰点线），自动聚焦到预览区域；④ 待认领节点：负责人位置显示“待某某认领” |
| `GraphChangeSetReviewPanel.tsx`（新增） | 右侧抽屉（宽 360px）。顶部：来源（某成员的 Agent / 文档建图 / 阻塞请求）、摘要、平均置信度；中部：节点与边分两块列表，每条可勾选，可行内改标题、轨道、优先级、建议负责人（复用 `AssigneePickerPopover`），硬边可一键“改为软关联”；查重警告显示“与某节点重合 86%，改为复用已有节点”；需要他人确认的条目显示“需小王确认”且不可勾选；被降级或无依据的条目显示提示；底部：主按钮“确认落图（N 个节点 · M 条连线）”、次按钮“拒绝提案”。确认后出现 8 秒“撤销”提示条 |
| `NodeCreateDialog.tsx` | 顶部两段切换：“新建单个节点”（默认，保留现有交互；输入停顿 600ms 后异步叠加语义前置建议，无 Key 静默跳过）/“一段话生成草图”（大文本框、轨道与小组预设、“生成预览”按钮；自动判断本机是否配置了 Key，无 Key 走离线切分，并显示“复制给私人 Agent”） |
| `InboxView.tsx` / `App.tsx` | 左侧“需要你处理”计数加入待确认的图变更与认领邀请；收件箱新增两类卡片：“图变更待确认”（点击切到画布并打开预览）与“认领邀请”（认领 / 拒绝）；画布顶部有待审提案时显示一行浮条“有 N 份建图提案待确认 · 查看” |
| `RightInspector.tsx` | 节点详情新增“关联”区（软边列表，可增删）与“来源”区（承接节点显示来源请求链接） |
| `SettingsCenter.tsx` | Agent 权限卡片新增“提议建图”（`write_graph`）；已显式配置过权限的 Agent 显示一次新增权限提示；项目设置新增“跨人阻塞请求自动连线”开关；管理员可见“建图效果”统计页（第 14.2 节） |

### 12.3 界面文案（统一使用，避免各处说法不一）

| 场景 | 文案 |
|---|---|
| 抽屉标题 | 建图提案 |
| 来源 | 来自小王的 Agent / 来自文档建图 / 来自阻塞请求 |
| 需他人确认 | 需小王确认 |
| 降级提示 | 缺少原文依据，已改为关联 |
| 查重 | 与“支付下单接口”重合 86% · 改为复用 |
| 认领邀请 | 小李请你接手“报名接口：手机号去重” · 认领 / 不是我 |
| 撤销 | 已落图 · 撤销 |
| 错边入口 | 这条线不对 |
| 降级通知 | 小王已解决请求，“发布活动页”不再等待这条线 |

---

## 13. 安全与隐私

| 风险 | 措施 |
|---|---|
| Agent 自批自建 | `apply` / `reject` / `revert` / `flag` / `pending-owner/decline` / `graph-metrics` 为 `human_only`；服务层再次校验成员身份与操作级授权 |
| 发起人替他人承诺 | 操作级授权（6.4）；建议负责人进入待认领（不调用 `createRequest` 写入 `ownerMemberIds`）；部分通过后锁定 `opOverrides`；审核时修改后重新计算授权 |
| Agent 自主触发免审画线 | 方案 B 仅对 `humanIntended` 请求自动落图（8.7），且在合并 `targets` 前快照 `originalOwnerIds` |
| 提案刷屏 | 每 Agent 每小时 10 次、每项目待审 50 个、单变更集 24 条 / 12 节点 |
| 越权读取与 `group_only` 泄露 | `rossy_get_graph_context`、提案查重、提案引用（`assertCanAccessNode`）、快照 `edgeOrigins` 全部严格执行 `group_only` 过滤；SSE 新增 `onlyMemberIds` 严格私密投递 |
| 跨项目引用 | 所有引用经 `assertRefsInProject` 检查 |
| API Key 泄露 | 改用 `reqwest`，Key 不进入命令行参数；仍存于 macOS Keychain，不上传服务端 |
| 文档内容外发 | C2 只发送到成员自己配置的 LLM 地址；界面在首次使用时提示“内容将发送到你在设置中配置的模型服务” |
| 提示注入（文档中夹带指令） | 解析结果只是待审提案，不会自动落图；硬边必须带原文引用，界面显示引用便于人工判断 |
| 审计 | 每个批次记录确认人、时间、修改项与撤销记录；Agent 提案经 MCP 时同时写入现有 `mcp_audit_logs` |

---

## 14. 观测与指标

### 14.1 事件（写入 `graph_metric_events`）

| 事件 | 触发时机 |
|---|---|
| `proposed` | 变更集创建 |
| `applied` / `partially_applied` | 每个应用批次（带 `op_count`、`edited_op_count`） |
| `rejected` | 拒绝（带原因） |
| `reverted` | 撤销（带是否在撤销窗口内） |
| `request_rule_auto_applied` | 方案 B 自动落图 |
| `request_rule_downgraded` | 请求解决后硬边降级 |
| `edge_flagged_wrong` | 用户标记“这条线不对”（带来源类型） |
| `pending_owner_claimed` / `pending_owner_declined` | 认领或拒绝认领 |
| `stale` | 超时 |

### 14.2 统计接口返回结构

```json
{
  "days": 28,
  "bySource": {
    "agent_proposal": { "proposedOps": 120, "appliedOps": 88, "appliedUnedited": 71, "rejectedOps": 20, "revertedOps": 3 },
    "request_rule":   { "autoApplied": 46, "downgraded": 39, "flaggedWrong": 1 },
    "doc_plan_agent": { "...": "..." },
    "doc_plan_local": { "...": "..." }
  },
  "autoShareOfNewNodes": 0.64,
  "autoShareOfNewEdges": 0.71,
  "crossTrackEdges": { "blocks": 9, "related": 14 },
  "pendingOwner": { "claimed": 30, "declined": 4, "medianHoursToClaim": 3.5 }
}
```

统计页只展示这些数字和最近 20 条“这条线不对”的明细，供判断第 2.4 节的成功指标。

---

## 15. 测试矩阵

测试命令沿用根目录 `npm test`（`node --test`）。

### 15.1 协议层（`packages/protocol/test/`，新增 `graph-changeset.test.ts`）

| 用例 | 覆盖 |
|---|---|
| `related` 边不会让节点变成 `blocked` | 护栏 1 |
| 超过 24 条或 12 个节点 → fatal；tempId 重复 → fatal | 6.3 |
| 跨既有图的环（A → tmp1 → tmp2 → A）只标出引入环的那条边 | 6.3 第 8 步 |
| 与已有节点相似 ≥ 0.82 → `warn` 并带建议；设置 `reuseExistingNodeId` 后警告消失；本批内互相重复 ≥ 0.88 → `error` | 6.3 第 5 步 |
| Agent 提出的 `blocks` 边无 `quote` 且无溯源 → 降级为 `related`；有 `quote` 但置信度 0.6 → 降级；有溯源 ID → 保留 | P0-4 |
| Agent 提出的 `link_parent` 无溯源 → `error` | 6.3 第 6 步 |
| 授权：A 提出“A 的节点依赖 B 的节点” → 需要 B 组；A 提出“B 的节点依赖 A 的节点” → 需要 B 组；双方都是 A → 只需 A；负责人为空 → 发起人；管理员可满足任意组 | P0-3 |
| 授权：修改 `kind` 为 `related` 后，不再需要他人确认 | P0-3 |
| 排版：既有节点坐标零变化；新节点互不重叠；上游锚点把新节点放在后继节点左侧（含第 0 列 `x = 36` 生成负坐标 `-344` 不右移覆盖） | P1-1 / v1.2 |
| 轨道推断：多数轨道优先；中文角色“后端”→ 研发；“UI 设计”→ 非研发；无匹配 → 项目默认轨道 | P1-3 |
| 子节点可见性：与父子树外节点有硬边的子节点显示为卫星 | 6.7 |

### 15.2 服务端（`apps/server/test/`，新增 `graph-changeset.test.ts` 与 `request-rule.test.ts`）

**权限与隐私隔离**

- Agent 令牌调用 `apply` / `reject` / `revert` / `flag` / `pending-owner/decline` / `graph-metrics` → 403；
- 缺少 `write_graph` 的 Agent 提案 → 403；已吊销 → 401；超过每小时 10 次 → 429；项目待审超过 50 → 429；
- 非确认组成员确认跨人硬边 → 403；管理员可以确认；
- `opOverrides` 包含 `fromRef` 或把 `related` 改成 `blocks` → 400；对已部分通过的操作传 `opOverrides` → 400 `override_locked_partial_approval`；
- 修改后需要新的确认人时，按修改后结果判断授权；
- **`group_only` 隐私隔离**：无权成员/Agent 提交相似节点提案，查重结果**绝不**泄露私密节点标题或 ID；直接引用私密 `nodeId` → 403；快照 `edgeOrigins` 不含不可见节点边；SSE `graph_changeset.created` 不送达非审核人。

**分批与并发**

- A 确认自己的部分（`tmp_1 -> node_real_1`），需 B 确认的引用 `tmp_1` 的边变为 `awaiting_others`；B 不传 `acceptedOpIndexes` 直接默认确认时能命中 `awaiting_others` 并正确解析前序批次的 `idMap` → `applied`，两个批次分别可撤销；
- A 撤销 Batch 1 后，仍处于 `awaiting_others` 且依赖 `tmp_1` 的边自动标 `invalid`；
- 提案后有人删除了被引用的节点 → 对应操作 `invalid`，全部无效时 `stale` + 409；
- 提案后有人手动新建了同名节点 → 409 `new_since_proposal`；带 `acknowledgeNewWarnings: true` 再次提交成功；
- 无关的评论或节点变更不影响应用；
- 引用了被拒节点的边自动 `rejected`；
- 待认领节点应用后 `ownerMemberIds` 为空、`pendingOwnerMemberIds = [B]`、推导状态为 `unassigned`（不会被 `createRequest` 误改为 `active`）。

**撤销**

- 8 秒内撤销：节点软删除、边与来源完整恢复；
- 超过窗口，新节点已被他人依赖 → 409 `revert_has_dependents`；`mode: "partial"` 只撤销未被引用部分；
- 同一变更集两个批次，先撤销较早批次 → 409 `revert_order`。

**方案 B**

- 人发出的跨人阻塞请求，接收人名下有 ≥ 0.65 的节点 → 自动加硬边，来源为 `request_rule`；
- 没有匹配 → 新建承接节点，`pendingOwnerMemberIds = [接收人]`，`ownerMemberIds = []`，有相似父节点时成为子节点；
- **Agent 自主发出**（`authorAgentId` 有值且 `approvedByOwner` 为 false）→ 只生成 `pending` 变更集，图不变；
- 无接收人的请求在分诊完成（`finalizeTriage`）后触发；通过澄清卡确认（`resolveElicitation`）后触发；通过认领（`assignNode`）后触发；
- 同一请求多次进入 `assigned` 只处理一次（唯一索引）；
- **请求解决后**：挂在已有大节点上的硬边降级为软边，发起节点不再 `blocked`，已有大节点状态不受影响；若同一条边另有人工来源，则保留硬边；
- **双向闭环**：新建的承接节点在请求解决后变为 `completed`；**反向**：直接在承接节点 M 上标记完成或合并 PR 后，下游发起节点上的原始阻塞请求自动关闭为 `resolved` 且硬边降级为软边；
- `resolveElicitation` 走 `splitPlan.length > 1` 拆分路径时，不产生“出生即完成”的幽灵承接节点；
- 非阻塞跨人请求只加软边；
- 会成环时降级为软边且不报错；
- 项目关闭 `autoGraphFromBlockingRequest` 后不触发；
- 回归：`grep` 断言业务代码中只剩 `setRequestStatus` 一处调用 `store.updateRequestStatus`。

**认领**

- 待认领成员认领、回复、报告进度 → 移入负责人；拒绝认领且列表为空 → 创建无接收人请求进入分诊。

**指标**

- 每个流程写入对应事件；统计接口数字与事件一致；非管理员访问 → 403。

### 15.3 MCP（`packages/mcp-server/test/mcp-server.test.ts`）

- `tools/list` 含两个新工具，`prompts/list` 含 `rossy_plan_from_document`；
- 通过 stdio 与 `/mcp` 两种传输提交提案，返回 `validationIssues`、`approvals`、`hint`；
- `rossy_get_graph_context` 不返回 `group_only` 下当前 Agent 所属成员不可见的节点；节点超过 120 个时 `truncated: true`；
- 相同 `idempotencyKey` 重复提交返回同一个 `changeSetId`。

### 15.4 前端与构建

- `npm run lint:ui` 零违规；`npm test` 全部通过；`npm run desktop:build` 与 `npm run tauri:build` 成功；
- 无头浏览器手动脚本：幽灵预览渲染、改为复用、行内修改、需他人确认条目不可勾选、确认落图、8 秒撤销、认领邀请卡片、“这条线不对”、Web 端无 Key 降级，全程无控制台错误；
- Rust：`parse_workflow_graph_tier1` 对超长文本截断、对非 JSON 响应重试一次后报错、取消能中止请求。

---

## 16. 实施计划与上线

### 16.1 排期（一人，含 AI 编码辅助）

| 阶段 | 任务 | 预计 | 依赖 |
|---|---|---|---|
| **0 底座** | 0.1 协议类型、常量、校验、判环（6.1–6.3） | 2 天 | — |
| | 0.2 操作级授权、排版、轨道推断、可见性规则（6.4–6.7）及协议单测 | 2 天 | 0.1 |
| | 0.3 存储迁移、图版本、连线来源、指标表（第 7 节） | 1 天 | 0.1 |
| | 0.4 连线统一入口与既有路径改造（8.1） | 1 天 | 0.3 |
| | 0.5 提案、分批确认、拒绝、撤销与依赖检查（8.2–8.5）及服务端测试 | 3 天 | 0.2、0.4 |
| | 0.6 HTTP、SSE、权限映射（第 9、10 节） | 0.5 天 | 0.5 |
| | 0.7 前端：软边、幽灵预览、审核抽屉、收件箱、撤销提示条、设置开关 | 3 天 | 0.6 |
| | 0.8 指标统计接口与统计页 | 1 天 | 0.5 |
| | **小计** | **约 13.5 天** | |
| **1 方案 B + A** | 1.1 `setRequestStatus` 中枢与 6 处替换 | 0.5 天 | 0.5 |
| | 1.2 方案 B：匹配、新建承接节点、自动落图 / 待审、软边、请求解决后降级 | 2.5 天 | 1.1 |
| | 1.3 待认领与认领流程（8.8）及前端卡片 | 1.5 天 | 1.2 |
| | 1.4 MCP 两个工具、SKILL.md v0.3 | 1 天 | 0.6 |
| | 1.5 端到端实测：本机 Codex / Claude Code / Antigravity 连接 MCP，完成“读图 → 提案 → 预览 → 修改 → 落图 → 撤销 → 再落图”与“阻塞请求 → 自动连线 → 解决 → 自动降级” | 1 天 | 1.2–1.4 |
| | **小计** | **约 6.5 天** | |
| **2 方案 C + 语义前置** | 2.1 Rust：`reqwest` 辅助函数，迁移现有 Tier-1，两个新命令 | 2 天 | — |
| | 2.2 离线切分 `parseTextToGraphOpsOffline` | 1 天 | 0.1 |
| | 2.3 `NodeCreateDialog` 两段切换、语义前置建议 | 1.5 天 | 2.1、2.2 |
| | 2.4 Prompt `rossy_plan_from_document` | 0.5 天 | 1.4 |
| | **小计** | **约 5 天** | |
| **合计** | | **约 25 个工作日（4–5 周）** | |

> 比审核意见估计的 3–4 周略长，因为 v1.1 增加了分批确认、待认领与指标统计。若需要压缩，优先推迟 0.8（统计页可以先只做接口）与 2.3 中的语义前置建议，可节省约 2 天。

### 16.2 里程碑与验收

| 里程碑 | 验收标准 |
|---|---|
| M0 底座可用 | 人工通过 HTTP 提交一个变更集，可预览、部分确认、他人确认、撤销；所有协议与服务端测试通过 |
| M1 阻塞连线 | 两个账号演示：运营发阻塞请求 → 图上自动出现承接节点与连线 → 后端认领 → 解决 → 连线自动降级、运营节点解除阻塞 |
| M2 Agent 提案 | 至少两种 Agent（例如 Claude Code 与 Codex）各成功提交并落地一次提案 |
| M3 冷启动 | 粘贴一份真实 PRD，2 分钟内得到可确认的双轨草图；无 Key 时离线切分可用 |

### 16.3 上线与回滚

- **功能开关**：环境变量 `ROSSY_FEATURE_GRAPH_CHANGESETS`（默认开）与项目级 `autoGraphFromBlockingRequest`（默认开）。关闭前者时隐藏入口并拒绝新提案，已应用的数据保留。
- **数据迁移**：只新增表与列，旧版本程序可以忽略新列，回滚程序版本无需回滚数据库。
- **灰度**：先在你自己的团队项目开启 1 周，看统计页的接受率与错边数，再给种子团队开启。

---

## 17. 风险与对策

| 风险 | 表现 | 对策 |
|---|---|---|
| 承接节点过多 | 一周几十个小节点挤满画布 | 优先挂到接收人已有节点下作为子节点；跨父依赖规则保证线可见；统计“每周自动新建节点数”，超过阈值时考虑把匹配阈值从 0.65 下调 |
| 匹配错节点 | 请求被挂到不相关的大节点上 | 请求解决后自动降级，错误不会长期存在；接收人可一键改挂；“这条线不对”计入指标 |
| 词法相似度不准 | 中文短句匹配质量一般 | 先观察统计数据；若错配率高，阶段 3 再引入向量相似度（不在本期范围） |
| Agent 不遵守 Skill | 大量低质量提案 | 频率上限、无依据降级、拒绝原因回传给 Agent；统计按 Agent 拆分，必要时在设置中关闭某个 Agent 的 `write_graph` |
| 分批确认让人困惑 | 用户不理解为什么只落了一半 | 抽屉中逐条标注“需某某确认”；收件箱推送给对方；变更集详情显示每条状态 |
| 撤销与后续修改冲突 | 撤销失败 | 依赖检查给出具体冲突；支持部分撤销 |
| 工期超出 | 一人开发 | 按 16.1 的可推迟项压缩；阶段之间都可以独立上线 |

---

## 18. 已决策事项与待确认事项

### 18.1 已决策

| # | 问题 | 决定 | 理由 |
|---|---|---|---|
| 1 | `write_graph` 默认开启吗 | **默认开启提案权**（加入 `DEFAULT_AGENT_SCOPES`）；落图必须人确认 | 提案不会改动图，风险在确认环节控制；显式配置过权限的 Agent 需手动开启 |
| 2 | 方案 B 找不到相似节点时 | **新建承接节点并自动落图，可撤销**；但仅限人发出或本人批准过的请求；新节点负责人为待认领 | 让跨轨道阻塞线零延迟出现，同时不替接收人做承诺 |
| 3 | 跨人硬依赖由谁确认 | **提案类（A、C）：上游与下游中非发起人的负责人分别确认**。**方案 B：发起人发出阻塞请求即视为确认**，不需要接收人确认 | 提案是推测，需要当事人确认；阻塞请求是发起人明确表达的事实（“我在等你”），而接收人的承诺通过“认领”表达，承接节点在认领前显示为待认领，不会被误读为对方已承诺 |
| 4 | 节点粒度 | 一个节点 = 一个可独立验收或需跨人交接的交付物 | 见第 4 节 |
| 5 | 请求解决后的连线 | 来源只有这条请求的硬边降级为软边 | 避免误报阻塞，同时保留追溯 |
| 6 | 服务端是否调用 LLM | 不调用 | BYOA；避免算力成本与密钥管理 |

### 18.2 待确认（不阻塞开工，阶段 1 结束前确认即可）

1. **承接节点放在哪里**：当前设计是“有相似父节点就作为子节点，否则顶层”。如果实测画布仍然拥挤，是否改为“始终作为接收人最近活跃节点的子节点”？
2. **待认领超时**：待认领超过多久（例如 48 小时）未处理时，是否提醒发起人或自动转入分诊？
3. **统计页可见范围**：只给管理员，还是项目成员都能看？

---

## 附录 A：错误码

| HTTP | `code` | 含义 |
|---|---|---|
| 400 | `changeset_too_large` | 超过 24 条操作或 12 个新节点 |
| 400 | `invalid_temp_id` | tempId 重复或与已有节点冲突 |
| 400 | `override_not_allowed` | 修改了白名单以外的字段，或把 `related` 改为 `blocks` |
| 400 | `override_locked_partial_approval` | 该操作已有部分确认组通过，不允许再修改字段 |
| 403 | `scope_missing` | Agent 缺少 `write_graph` |
| 403 | `not_an_approver` | 当前成员无权确认所选操作 |
| 403 | `human_only` | Agent 令牌调用了仅限人的接口 |
| 409 | `changeset_stale` | 重新校验后无可应用操作 |
| 409 | `new_since_proposal` | 提案后出现新的重复警告，需要重新确认 |
| 409 | `revert_has_dependents` | 撤销的内容已被后续引用 |
| 409 | `revert_order` | 需先撤销更晚的批次 |
| 409 | `changeset_closed` | 变更集已被拒绝、撤销或过期 |
| 429 | `agent_rate_limited` | Agent 每小时提案数超限 |
| 429 | `project_pending_limit` | 项目待审提案超过 50 个 |

---

## 附录 B：审核意见落实对照表

| 审核意见 | 落实位置 |
|---|---|
| P0-1 Agent 自主触发方案 B | 3 护栏 2；8.7 `humanIntended`；8.7.2；15.2 方案 B 用例 |
| P0-2 请求解决后连线不解除 | 3 护栏 5；6.1 `EdgeOriginRecord`；7.1 `graph_edge_origins`；8.1；8.6；8.7.4；15.2 |
| P0-3 审核权限粒度 | 3 护栏 3；6.1 `GraphOpApproval`、`suggestedOwnerMemberIds`；6.4；8.3 第 2–3 步与白名单；8.8；15.1、15.2 |
| P0-4 溯源要求被取消 | 3 护栏 6；6.3 第 6 步；15.1 |
| P1-1 增量排版缺上游锚点 | 6.5 第 2 步；15.1 |
| P1-2 后来才确定接收人的请求 | 8.6 中枢；8.7 触发；15.2 |
| P1-3 轨道推断 | 6.6；15.1 |
| P1-4 画布拥挤 | 6.7；8.7.1 父节点规则；17 |
| P1-5 新出现的重复 | 8.3 第 4 步；附录 A `new_since_proposal`；15.2 |
| P1-6 回滚依赖 | 6.1 `GraphApplyBatch`；8.5；15.2 |
| P1-7 LLM 参数与密钥传递 | 12.1.1–12.1.3；13 |
| P1-8 缺少观测 | 7.1 `graph_metric_events`；8.10 标记错边；第 14 节；12.2 统计页 |
| P2-1 工具数量 | 2.1（经代码核实确为 13 个工具，另注 3 个 Resource + 1 个 Template + 3 个 Prompt） |
| P2-2 `write_graph` 默认值矛盾 | 6.1 `DEFAULT_AGENT_SCOPES`；6.8 迁移说明；18.1 决策 1 |
| P2-3 节点上限不一致 | 6.2 常量表 |
| P2-4 查重阈值说明 | 6.2 说明 |
| P2-5 图版本递增易遗漏 | 7.2 |
| P2-6 工期偏乐观 | 16.1 |

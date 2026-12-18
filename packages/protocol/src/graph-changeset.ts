import {
  computeTextSimilarity,
  findSimilarNodes,
  getAllParentIds,
  getNodeNestingDepth,
} from "./subrequest-guard.ts";
import type {
  GraphChangeSetSource,
  GraphEdgeKind,
  GraphOp,
  GraphOpApproval,
  GraphOpOverride,
  GraphOpValidationIssue,
  Member,
  PriorityLevel,
  Project,
  ProjectTrack,
  WorkNode,
} from "./types.ts";

export const MAX_OPS_PER_CHANGESET = 24;
export const MAX_NEW_NODES_PER_CHANGESET = 12;
export const LOCAL_PARSE_MAX_NODES = 10;
export const MAX_AGENT_PROPOSALS_PER_HOUR = 10;
export const MAX_PENDING_CHANGESETS_PER_PROJECT = 50;
export const CHANGESET_STALE_AFTER_DAYS = 14;
export const DUPLICATE_WARN_THRESHOLD = 0.82;
export const DUPLICATE_INTRA_BATCH_ERROR = 0.88;
export const REQUEST_MATCH_THRESHOLD = 0.65;
export const REQUEST_PARENT_MATCH_THRESHOLD = 0.5;
export const UNDO_WINDOW_MS = 8_000;
export const AGENT_BLOCKS_MIN_CONFIDENCE = 0.75;

const ALLOWED_OVERRIDE_KEYS = new Set<string>([
  "title",
  "description",
  "track",
  "priority",
  "reuseExistingNodeId",
  "suggestedOwnerMemberIds",
  "kind",
]);

const VALID_TRACKS = new Set<ProjectTrack>(["engineering", "general"]);
const VALID_PRIORITIES = new Set<PriorityLevel>(["P0", "P1", "P2", "P3"]);

export function applyAllowedOpOverride(
  op: GraphOp,
  rawOverride: Record<string, unknown>,
): { ok: true; op: GraphOp; edited: boolean } | { ok: false; error: string } {
  const keys = Object.keys(rawOverride);
  for (const key of keys) {
    if (!ALLOWED_OVERRIDE_KEYS.has(key)) {
      return { ok: false, error: `不允许在审核时修改字段：${key}` };
    }
  }

  const override = rawOverride as GraphOpOverride;
  let edited = false;

  if (op.op === "add_node") {
    if ("kind" in rawOverride) {
      return { ok: false, error: "新增节点操作不支持修改 kind 字段" };
    }
    const next = { ...op };
    if (override.title !== undefined) {
      const trimmed = String(override.title).trim();
      if (!trimmed) return { ok: false, error: "节点标题不能为空" };
      if (trimmed !== next.title) {
        next.title = trimmed;
        edited = true;
      }
    }
    if (override.description !== undefined) {
      const desc = String(override.description);
      if (desc !== (next.description ?? "")) {
        next.description = desc;
        edited = true;
      }
    }
    if (override.track !== undefined) {
      if (!VALID_TRACKS.has(override.track)) {
        return { ok: false, error: `无效的轨道：${String(override.track)}` };
      }
      if (override.track !== next.track) {
        next.track = override.track;
        edited = true;
      }
    }
    if (override.priority !== undefined) {
      if (!VALID_PRIORITIES.has(override.priority)) {
        return { ok: false, error: `无效的优先级：${String(override.priority)}` };
      }
      if (override.priority !== next.priority) {
        next.priority = override.priority;
        edited = true;
      }
    }
    if (override.reuseExistingNodeId !== undefined) {
      const nextReuse =
        override.reuseExistingNodeId === null || override.reuseExistingNodeId === ""
          ? undefined
          : String(override.reuseExistingNodeId).trim();
      if (nextReuse !== next.reuseExistingNodeId) {
        if (nextReuse) next.reuseExistingNodeId = nextReuse;
        else delete next.reuseExistingNodeId;
        edited = true;
      }
    }
    if (override.suggestedOwnerMemberIds !== undefined) {
      if (!Array.isArray(override.suggestedOwnerMemberIds)) {
        return { ok: false, error: "suggestedOwnerMemberIds 必须为数组" };
      }
      const cleaned = Array.from(
        new Set(override.suggestedOwnerMemberIds.map((v) => String(v).trim()).filter(Boolean)),
      );
      const prev = next.suggestedOwnerMemberIds ?? [];
      if (JSON.stringify(cleaned) !== JSON.stringify(prev)) {
        next.suggestedOwnerMemberIds = cleaned;
        edited = true;
      }
    }
    return { ok: true, op: next, edited };
  }

  if (op.op === "add_edge") {
    for (const key of keys) {
      if (key !== "kind") {
        return { ok: false, error: `连线操作不允许修改字段：${key}` };
      }
    }
    if (override.kind !== undefined) {
      if (override.kind !== "related") {
        return { ok: false, error: "仅允许将硬依赖降级为软关联（related），不允许升级为硬依赖" };
      }
      if (op.kind === "blocks") {
        return { ok: true, op: { ...op, kind: "related" }, edited: true };
      }
    }
    return { ok: true, op, edited: false };
  }

  if (keys.length > 0) {
    return { ok: false, error: `${op.op} 操作不支持字段覆盖` };
  }
  return { ok: true, op, edited: false };
}

export function resolveOpRefsWithIdMap(
  op: GraphOp,
  idMap: Record<string, string>,
): GraphOp {
  const resolve = (ref: string) => idMap[ref] ?? ref;
  if (op.op === "add_node") {
    return {
      ...op,
      ...(op.parentRef ? { parentRef: resolve(op.parentRef) } : {}),
    };
  }
  if (op.op === "add_edge") {
    return {
      ...op,
      fromRef: resolve(op.fromRef),
      toRef: resolve(op.toRef),
    };
  }
  if (op.op === "link_parent") {
    return {
      ...op,
      childRef: resolve(op.childRef),
      parentRef: resolve(op.parentRef),
    };
  }
  return {
    ...op,
    fromNodeId: resolve(op.fromNodeId),
    toNodeId: resolve(op.toNodeId),
  };
}

function hasDirectedCycleKahn(
  nodeIds: Iterable<string>,
  edges: Array<{ from: string; to: string }>,
): boolean {
  const nodes = new Set<string>(nodeIds);
  for (const e of edges) {
    nodes.add(e.from);
    nodes.add(e.to);
  }
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of nodes) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const e of edges) {
    if (!nodes.has(e.from) || !nodes.has(e.to)) continue;
    adj.get(e.from)!.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  let visited = 0;
  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++]!;
    visited++;
    for (const next of adj.get(curr) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }
  return visited < nodes.size;
}

export interface ValidateGraphChangeSetInput {
  ops: GraphOp[];
  perOpConfidence: number[];
  source: GraphChangeSetSource;
  proposedByAgentId?: string;
  groundedInEventIds?: string[];
  groundedInArtifactIds?: string[];
  /** Complete non-deleted project nodes (for accurate cycle & ref checks). */
  existingNodes: WorkNode[];
  /** Subset of existingNodes visible to the caller (for privacy-safe duplicate checks). */
  visibleNodes?: WorkNode[];
  /** Already-committed tempId -> real nodeId mappings from prior non-reverted batches. */
  priorIdMap?: Record<string, string>;
}

export interface ValidateGraphChangeSetResult {
  ops: GraphOp[];
  issues: GraphOpValidationIssue[];
  fatal?: string;
}

export function validateGraphChangeSet(
  input: ValidateGraphChangeSetInput,
): ValidateGraphChangeSetResult {
  const {
    perOpConfidence,
    source,
    proposedByAgentId,
    groundedInEventIds = [],
    groundedInArtifactIds = [],
    existingNodes,
    visibleNodes = existingNodes,
    priorIdMap = {},
  } = input;

  if (!Array.isArray(input.ops) || input.ops.length === 0) {
    return { ops: [], issues: [], fatal: "变更集至少需要包含 1 条图操作" };
  }
  if (input.ops.length > MAX_OPS_PER_CHANGESET) {
    return {
      ops: [],
      issues: [],
      fatal: `单次变更集最多包含 ${MAX_OPS_PER_CHANGESET} 条操作（当前 ${input.ops.length} 条）`,
    };
  }
  if (!Array.isArray(perOpConfidence) || perOpConfidence.length !== input.ops.length) {
    return {
      ops: [],
      issues: [],
      fatal: "perOpConfidence 长度必须与 ops 完全一致",
    };
  }

  const ops: GraphOp[] = input.ops.map((op) => ({ ...op }));
  const addNodeOps = ops.filter((o): o is Extract<GraphOp, { op: "add_node" }> => o.op === "add_node");
  const newNodeCount = addNodeOps.filter((o) => !o.reuseExistingNodeId).length;
  if (newNodeCount > MAX_NEW_NODES_PER_CHANGESET) {
    return {
      ops,
      issues: [],
      fatal: `单次变更集最多新建 ${MAX_NEW_NODES_PER_CHANGESET} 个节点（当前 ${newNodeCount} 个）`,
    };
  }

  const existingById = new Map(existingNodes.map((n) => [n.id, n]));
  const visibleById = new Map(visibleNodes.map((n) => [n.id, n]));
  const tempIds = new Set<string>();
  const reuseByTempId = new Map<string, string>();

  // Step 2: tempId uniqueness & non-collision with existing node IDs
  for (const op of addNodeOps) {
    const tid = op.tempId?.trim();
    if (!tid) {
      return { ops, issues: [], fatal: "add_node 必须提供非空 tempId" };
    }
    if (tempIds.has(tid)) {
      return { ops, issues: [], fatal: `变更集内存在重复 tempId：${tid}` };
    }
    if (existingById.has(tid)) {
      return { ops, issues: [], fatal: `tempId 与已有节点 ID 冲突：${tid}` };
    }
    tempIds.add(tid);
    if (op.reuseExistingNodeId) {
      reuseByTempId.set(tid, op.reuseExistingNodeId);
    }
  }

  const resolveRef = (ref: string): string => {
    if (reuseByTempId.has(ref)) return reuseByTempId.get(ref)!;
    if (priorIdMap[ref]) return priorIdMap[ref]!;
    return ref;
  };
  const refExists = (ref: string): boolean => {
    const resolved = resolveRef(ref);
    return existingById.has(resolved) || tempIds.has(resolved);
  };

  const issues: GraphOpValidationIssue[] = [];
  const hasBatchGrounding = groundedInEventIds.length > 0 || groundedInArtifactIds.length > 0;
  const requiresGroundingCheck =
    Boolean(proposedByAgentId) || source === "doc_plan_agent" || source === "doc_plan_local";

  // Pre-track prior new add_node titles for intra-batch duplicate detection
  const seenNewNodes: Array<{ opIndex: number; tempId: string; title: string; text: string }> = [];

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    const rawConf = perOpConfidence[i];
    const conf = typeof rawConf === "number" && Number.isFinite(rawConf) ? rawConf : 0.5;

    if (op.op === "add_node") {
      if (!op.title || !op.title.trim()) {
        issues.push({
          opIndex: i,
          severity: "error",
          code: "missing_ref",
          message: "新增节点缺少标题",
        });
        continue;
      }
      if (op.reuseExistingNodeId) {
        if (!existingById.has(op.reuseExistingNodeId)) {
          issues.push({
            opIndex: i,
            severity: "error",
            code: "missing_ref",
            message: `指定复用的既有节点不存在：${op.reuseExistingNodeId}`,
          });
        }
        continue;
      }
      if (op.parentRef && !refExists(op.parentRef)) {
        issues.push({
          opIndex: i,
          severity: "error",
          code: "missing_ref",
          message: `指定的父节点不存在：${op.parentRef}`,
        });
      }

      // Step 5: Duplicate check (privacy-safe against visibleNodes ONLY)
      const candidateText = `${op.title} ${op.description ?? ""}`.trim();
      const similar = findSimilarNodes(visibleNodes, candidateText, {
        candidateTitle: op.title,
        warnThreshold: DUPLICATE_WARN_THRESHOLD,
        blockThreshold: DUPLICATE_WARN_THRESHOLD,
      });
      if (similar.length > 0) {
        const top = similar[0]!;
        issues.push({
          opIndex: i,
          severity: "warn",
          code: "duplicate_node",
          message: `与“${top.title}”重合 ${Math.round(top.score * 100)}%，建议改为复用已有节点`,
          suggestedExistingNodeId: top.nodeId,
          suggestedExistingTitle: top.title,
        });
      }

      // Intra-batch duplicate check (>= 0.88 -> error)
      for (const prev of seenNewNodes) {
        const score = Math.max(
          computeTextSimilarity(op.title, prev.title),
          Math.round(computeTextSimilarity(candidateText, prev.text) * 0.94 * 100) / 100,
        );
        if (score >= DUPLICATE_INTRA_BATCH_ERROR) {
          issues.push({
            opIndex: i,
            severity: "error",
            code: "duplicate_node",
            message: `与本批第 ${prev.opIndex + 1} 条“${prev.title}”高度重复（${Math.round(score * 100)}%）`,
          });
          break;
        }
      }
      seenNewNodes.push({ opIndex: i, tempId: op.tempId, title: op.title, text: candidateText });

      // Step 6: Grounding check
      if (requiresGroundingCheck) {
        const hasOpQuote = Boolean(op.quote?.trim());
        if (op.parentRef && proposedByAgentId && !hasBatchGrounding && !hasOpQuote) {
          issues.push({
            opIndex: i,
            severity: "error",
            code: "missing_grounding",
            message: "Agent 拆分子节点时必须提供来源事件/产物 ID 或原文依据",
          });
        } else if (!hasBatchGrounding && !hasOpQuote) {
          issues.push({
            opIndex: i,
            severity: "warn",
            code: "missing_grounding",
            message: "缺少来源依据，请核对是否需要新建该节点",
          });
        }
      }
      continue;
    }

    if (op.op === "add_edge") {
      if (!refExists(op.fromRef) || !refExists(op.toRef)) {
        issues.push({
          opIndex: i,
          severity: "error",
          code: "missing_ref",
          message: `连线引用的节点不存在（${op.fromRef} → ${op.toRef}）`,
        });
        continue;
      }
      const fromResolved = resolveRef(op.fromRef);
      const toResolved = resolveRef(op.toRef);
      if (fromResolved === toResolved) {
        issues.push({
          opIndex: i,
          severity: "error",
          code: "self_edge",
          message: "不能将节点连向自身",
        });
        continue;
      }

      // Step 6: Auto-downgrade ungrounded or low-confidence blocks edges from Agent / doc plans
      if (op.kind === "blocks" && requiresGroundingCheck) {
        const hasQuote = Boolean(op.quote?.trim());
        if ((!hasQuote && !hasBatchGrounding) || conf < AGENT_BLOCKS_MIN_CONFIDENCE) {
          ops[i] = { ...op, kind: "related" };
          issues.push({
            opIndex: i,
            severity: "warn",
            code: "downgraded_to_related",
            message:
              !hasQuote && !hasBatchGrounding
                ? "缺少原文依据，已自动降级为软关联"
                : `置信度 ${Math.round(conf * 100)}% 低于 ${Math.round(AGENT_BLOCKS_MIN_CONFIDENCE * 100)}%，已自动降级为软关联`,
          });
        }
      }

      const effectiveOp = ops[i] as Extract<GraphOp, { op: "add_edge" }>;
      const existingTo = existingById.get(toResolved);
      if (existingTo) {
        const alreadyExists =
          effectiveOp.kind === "blocks"
            ? existingTo.dependsOn.includes(fromResolved)
            : (existingTo.relatedTo ?? []).includes(fromResolved);
        if (alreadyExists) {
          issues.push({
            opIndex: i,
            severity: "warn",
            code: "edge_exists",
            message: "该连线已存在，应用时将自动跳过",
          });
        }
      }
      continue;
    }

    if (op.op === "link_parent") {
      if (!refExists(op.childRef) || !refExists(op.parentRef)) {
        issues.push({
          opIndex: i,
          severity: "error",
          code: "missing_ref",
          message: `父子挂载引用的节点不存在（${op.childRef} → ${op.parentRef}）`,
        });
        continue;
      }
      if (resolveRef(op.childRef) === resolveRef(op.parentRef)) {
        issues.push({
          opIndex: i,
          severity: "error",
          code: "self_edge",
          message: "节点不能作为自己的父节点",
        });
        continue;
      }
      if (proposedByAgentId && !hasBatchGrounding) {
        issues.push({
          opIndex: i,
          severity: "error",
          code: "missing_grounding",
          message: "Agent 挂载子节点必须提供来源事件或产物 ID",
        });
      }
      continue;
    }

    if (op.op === "remove_edge") {
      const fromNode = existingById.get(resolveRef(op.fromNodeId));
      const toNode = existingById.get(resolveRef(op.toNodeId));
      if (!fromNode || !toNode) {
        issues.push({
          opIndex: i,
          severity: "error",
          code: "missing_ref",
          message: "要移除的连线端点节点不存在",
        });
      }
    }
  }

  // Step 7: Nesting depth (<= 3) and fan-out caps (Agent 5, Human 12)
  const fanOutCap = proposedByAgentId ? 5 : 12;
  const addedChildrenPerParent = new Map<string, number>();
  const childCountExisting = (parentId: string) =>
    existingNodes.filter((n) => getAllParentIds(n).includes(parentId)).length;

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    let parentId: string | undefined;
    if (op.op === "add_node" && !op.reuseExistingNodeId && op.parentRef) {
      parentId = resolveRef(op.parentRef);
    } else if (op.op === "link_parent") {
      parentId = resolveRef(op.parentRef);
    }
    if (!parentId || !refExists(parentId)) continue;

    const parentDepth = existingById.has(parentId)
      ? getNodeNestingDepth(existingNodes, parentId)
      : 0;
    if (parentDepth + 1 > 3) {
      issues.push({
        opIndex: i,
        severity: "error",
        code: "depth_exceeded",
        message: "子项层级最多 3 层，请平级挂在上层节点下",
      });
    }

    const baseCount = existingById.has(parentId) ? childCountExisting(parentId) : 0;
    const added = addedChildrenPerParent.get(parentId) ?? 0;
    if (baseCount + added >= fanOutCap) {
      issues.push({
        opIndex: i,
        severity: "error",
        code: "fanout_exceeded",
        message: `该父节点下的子项已达上限（${fanOutCap} 条）`,
      });
    } else {
      addedChildrenPerParent.set(parentId, added + 1);
    }
  }

  // Step 8a: Combined dependency graph cycle check via Kahn's algorithm
  const removedBlocksKeys = new Set<string>();
  for (const op of ops) {
    if (op.op === "remove_edge" && op.kind === "blocks") {
      removedBlocksKeys.add(`${resolveRef(op.fromNodeId)}=>${resolveRef(op.toNodeId)}`);
    }
  }

  const allGraphNodeIds = new Set<string>([
    ...existingNodes.map((n) => n.id),
    ...Array.from(tempIds).map((t) => resolveRef(t)),
  ]);

  const baseDepEdges: Array<{ from: string; to: string }> = [];
  for (const n of existingNodes) {
    for (const dep of n.dependsOn) {
      if (!existingById.has(dep)) continue;
      if (removedBlocksKeys.has(`${dep}=>${n.id}`)) continue;
      baseDepEdges.push({ from: dep, to: n.id });
    }
  }

  // Incrementally test each add_edge(blocks) so we flag ONLY the exact edge(s) that introduce a cycle
  const acceptedDepEdges = [...baseDepEdges];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op.op !== "add_edge" || op.kind !== "blocks") continue;
    if (issues.some((iss) => iss.opIndex === i && iss.severity === "error")) continue;
    const fromId = resolveRef(op.fromRef);
    const toId = resolveRef(op.toRef);
    const candidateEdges = [...acceptedDepEdges, { from: fromId, to: toId }];
    if (hasDirectedCycleKahn(allGraphNodeIds, candidateEdges)) {
      const fromLabel = visibleById.get(fromId)?.title ?? (tempIds.has(op.fromRef) ? op.fromRef : "前置节点");
      const toLabel = visibleById.get(toId)?.title ?? (tempIds.has(op.toRef) ? op.toRef : "后继节点");
      issues.push({
        opIndex: i,
        severity: "error",
        code: "cycle_detected",
        message: `添加 ${fromLabel} → ${toLabel} 会形成循环依赖`,
      });
    } else {
      acceptedDepEdges.push({ from: fromId, to: toId });
    }
  }

  // Step 8b: Combined parent hierarchy cycle check via Kahn's algorithm
  const acceptedParentEdges: Array<{ from: string; to: string }> = [];
  for (const n of existingNodes) {
    for (const pid of getAllParentIds(n)) {
      if (existingById.has(pid)) {
        acceptedParentEdges.push({ from: pid, to: n.id });
      }
    }
  }
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (issues.some((iss) => iss.opIndex === i && iss.severity === "error")) continue;
    let parentId: string | undefined;
    let childId: string | undefined;
    if (op.op === "add_node" && !op.reuseExistingNodeId && op.parentRef) {
      parentId = resolveRef(op.parentRef);
      childId = op.tempId;
    } else if (op.op === "link_parent") {
      parentId = resolveRef(op.parentRef);
      childId = resolveRef(op.childRef);
    }
    if (!parentId || !childId) continue;
    const candidateEdges = [...acceptedParentEdges, { from: parentId, to: childId }];
    if (hasDirectedCycleKahn(allGraphNodeIds, candidateEdges)) {
      issues.push({
        opIndex: i,
        severity: "error",
        code: "cycle_detected",
        message: "父子层级关联会形成循环嵌套",
      });
    } else {
      acceptedParentEdges.push({ from: parentId, to: childId });
    }
  }

  return { ops, issues };
}

export interface ComputeOpApprovalsInput {
  ops: GraphOp[];
  existingNodes: WorkNode[];
  proposedByMemberId: string;
  priorIdMap?: Record<string, string>;
  existingApprovals?: GraphOpApproval[];
}

export function computeOpApprovals(input: ComputeOpApprovalsInput): GraphOpApproval[] {
  const { ops, existingNodes, proposedByMemberId, priorIdMap = {}, existingApprovals } = input;
  const nodeById = new Map(existingNodes.map((n) => [n.id, n]));
  const reuseByTempId = new Map<string, string>();
  for (const op of ops) {
    if (op.op === "add_node" && op.reuseExistingNodeId) {
      reuseByTempId.set(op.tempId, op.reuseExistingNodeId);
    }
  }
  const resolveRef = (ref: string) => reuseByTempId.get(ref) ?? priorIdMap[ref] ?? ref;
  const ownersOf = (ref: string): string[] => nodeById.get(resolveRef(ref))?.ownerMemberIds ?? [];

  return ops.map((op, opIndex) => {
    const groups: string[][] = [];

    if (op.op === "add_node") {
      if (op.parentRef) {
        const parentOwners = ownersOf(op.parentRef);
        if (parentOwners.length > 0 && !parentOwners.includes(proposedByMemberId)) {
          groups.push([...parentOwners]);
        } else {
          groups.push([proposedByMemberId]);
        }
      } else {
        groups.push([proposedByMemberId]);
      }
    } else if (op.op === "add_edge") {
      if (op.kind === "blocks") {
        const fromOwners = ownersOf(op.fromRef);
        const toOwners = ownersOf(op.toRef);
        if (fromOwners.length > 0 && !fromOwners.includes(proposedByMemberId)) {
          groups.push([...fromOwners]);
        }
        if (toOwners.length > 0 && !toOwners.includes(proposedByMemberId)) {
          // Deduplicate identical group if upstream and downstream have identical owner set
          const sig = [...toOwners].sort().join(",");
          const alreadyHasSame = groups.some((g) => [...g].sort().join(",") === sig);
          if (!alreadyHasSame) {
            groups.push([...toOwners]);
          }
        }
        if (groups.length === 0) {
          groups.push([proposedByMemberId]);
        }
      } else {
        groups.push([proposedByMemberId]);
      }
    } else if (op.op === "link_parent") {
      const parentOwners = ownersOf(op.parentRef);
      if (parentOwners.length > 0 && !parentOwners.includes(proposedByMemberId)) {
        groups.push([...parentOwners]);
      } else {
        groups.push([proposedByMemberId]);
      }
    } else if (op.op === "remove_edge") {
      if (op.kind === "blocks") {
        const toOwners = ownersOf(op.toNodeId);
        if (toOwners.length > 0) {
          groups.push([...toOwners]);
        } else {
          groups.push([proposedByMemberId]);
        }
      } else {
        const either = Array.from(new Set([...ownersOf(op.fromNodeId), ...ownersOf(op.toNodeId)]));
        groups.push(either.length > 0 ? either : [proposedByMemberId]);
      }
    }

    const prev = existingApprovals?.find((a) => a.opIndex === opIndex);
    const preservedSatisfied =
      prev &&
      prev.requiredApproverGroups.length === groups.length &&
      prev.requiredApproverGroups.every(
        (g, idx) =>
          [...g].sort().join(",") === [...(groups[idx] ?? [])].sort().join(","),
      )
        ? [...prev.satisfiedGroupIndexes]
        : [];

    return {
      opIndex,
      requiredApproverGroups: groups,
      satisfiedGroupIndexes: preservedSatisfied,
    };
  });
}

export function memberCanSatisfyGroup(
  memberId: string,
  group: string[],
  adminMemberIds: Set<string>,
): boolean {
  if (adminMemberIds.has(memberId)) return true;
  return group.includes(memberId);
}

export function computeReviewerMemberIds(
  approvals: GraphOpApproval[],
  proposedByMemberId: string,
): string[] {
  const set = new Set<string>([proposedByMemberId]);
  for (const a of approvals) {
    for (const group of a.requiredApproverGroups) {
      for (const m of group) {
        if (m) set.add(m);
      }
    }
  }
  return Array.from(set);
}

export interface LayoutNodeInput {
  id: string;
  posX: number;
  posY: number;
}

export interface NewLayoutNodeInput {
  tempId: string;
  parentRef?: string;
}

export interface IncrementalLayoutEdge {
  fromRef: string;
  toRef: string;
  kind: GraphEdgeKind;
}

export interface IncrementalParentLink {
  childRef: string;
  parentRef: string;
}

const NODE_W = 280;
const NODE_H = 190;
const COL_GAP = 380;
const ROW_GAP = 250;
const PAD = 24;

function overlapsAny(
  x: number,
  y: number,
  occupied: Array<{ x: number; y: number }>,
): boolean {
  const left = x - PAD;
  const top = y - PAD;
  const right = x + NODE_W + PAD;
  const bottom = y + NODE_H + PAD;
  for (const o of occupied) {
    if (left < o.x + NODE_W && right > o.x && top < o.y + NODE_H && bottom > o.y) {
      return true;
    }
  }
  return false;
}

function findNonCollidingY(
  x: number,
  idealY: number,
  occupied: Array<{ x: number; y: number }>,
): { x: number; y: number; placed: boolean } {
  if (!overlapsAny(x, idealY, occupied)) {
    return { x, y: Math.round(idealY), placed: true };
  }
  for (let step = 1; step <= 30; step++) {
    const downY = idealY + step * ROW_GAP;
    if (!overlapsAny(x, downY, occupied)) {
      return { x, y: Math.round(downY), placed: true };
    }
    const upY = idealY - step * ROW_GAP;
    if (!overlapsAny(x, upY, occupied)) {
      return { x, y: Math.round(upY), placed: true };
    }
  }
  return { x, y: Math.round(idealY), placed: false };
}

/**
 * Three-anchor incremental anti-overlap layout (v1.2 §6.5).
 * Strictly preserves all existing node positions; never clamps negative x back to 48
 * so upstream nodes (Scheme B) cleanly sit left of Column-0 nodes on React Flow's infinite canvas.
 */
export function computeIncrementalLayout(
  existingNodes: LayoutNodeInput[],
  newNodes: NewLayoutNodeInput[],
  newEdges: IncrementalLayoutEdge[],
  newParentLinks: IncrementalParentLink[] = [],
): Record<string, { posX: number; posY: number }> {
  const result: Record<string, { posX: number; posY: number }> = {};
  if (newNodes.length === 0) return result;

  const existingById = new Map(existingNodes.map((n) => [n.id, n]));
  const newIds = new Set(newNodes.map((n) => n.tempId));
  const occupied: Array<{ x: number; y: number }> = existingNodes.map((n) => ({
    x: n.posX,
    y: n.posY,
  }));

  const parentOfNew = new Map<string, string>();
  for (const nn of newNodes) {
    if (nn.parentRef) parentOfNew.set(nn.tempId, nn.parentRef);
  }
  for (const pl of newParentLinks) {
    if (newIds.has(pl.childRef) && !parentOfNew.has(pl.childRef)) {
      parentOfNew.set(pl.childRef, pl.parentRef);
    }
  }

  const blocksEdges = newEdges.filter((e) => e.kind === "blocks");
  const internalPreds = new Map<string, string[]>();
  const internalSuccs = new Map<string, string[]>();
  const existingPreds = new Map<string, LayoutNodeInput[]>();
  const existingSuccs = new Map<string, LayoutNodeInput[]>();

  for (const id of newIds) {
    internalPreds.set(id, []);
    internalSuccs.set(id, []);
    existingPreds.set(id, []);
    existingSuccs.set(id, []);
  }

  for (const e of blocksEdges) {
    const fromNew = newIds.has(e.fromRef);
    const toNew = newIds.has(e.toRef);
    if (fromNew && toNew) {
      internalPreds.get(e.toRef)!.push(e.fromRef);
      internalSuccs.get(e.fromRef)!.push(e.toRef);
    } else if (!fromNew && toNew && existingById.has(e.fromRef)) {
      existingPreds.get(e.toRef)!.push(existingById.get(e.fromRef)!);
    } else if (fromNew && !toNew && existingById.has(e.toRef)) {
      existingSuccs.get(e.fromRef)!.push(existingById.get(e.toRef)!);
    }
  }

  // Split new nodes into weakly connected components (over internal blocks edges)
  const visited = new Set<string>();
  const components: string[][] = [];
  for (const nn of newNodes) {
    if (visited.has(nn.tempId)) continue;
    const comp: string[] = [];
    const stack = [nn.tempId];
    visited.add(nn.tempId);
    while (stack.length > 0) {
      const curr = stack.pop()!;
      comp.push(curr);
      for (const nxt of [...(internalPreds.get(curr) ?? []), ...(internalSuccs.get(curr) ?? [])]) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          stack.push(nxt);
        }
      }
    }
    components.push(comp);
  }

  const blankAnchorY = () => {
    if (occupied.length === 0) return 60;
    return Math.max(...occupied.map((o) => o.y)) + ROW_GAP;
  };

  for (const comp of components) {
    // Special case: single child node attached to an existing parent with no cross-node upstream/downstream anchor
    const compExistingPreds = comp.flatMap((id) => existingPreds.get(id) ?? []);
    const compExistingSuccs = comp.flatMap((id) => existingSuccs.get(id) ?? []);

    // Compute longest-path layer within component
    const layerCache = new Map<string, number>();
    const dfsLayer = (id: string, trail: Set<string>): number => {
      if (layerCache.has(id)) return layerCache.get(id)!;
      if (trail.has(id)) return 0;
      trail.add(id);
      let maxL = 0;
      for (const p of internalPreds.get(id) ?? []) {
        maxL = Math.max(maxL, dfsLayer(p, trail) + 1);
      }
      trail.delete(id);
      layerCache.set(id, maxL);
      return maxL;
    };
    let maxLayer = 0;
    for (const id of comp) {
      maxLayer = Math.max(maxLayer, dfsLayer(id, new Set()));
    }

    // Check parent anchor (priority 3) if no downstream/upstream existing anchor
    const compParentIds = comp
      .map((id) => parentOfNew.get(id))
      .filter((pid): pid is string => Boolean(pid && existingById.has(pid)));

    let anchorX: number;
    let anchorY: number;
    let useParentOrbit = false;

    if (compExistingPreds.length > 0) {
      // Priority 1: Downstream anchor (to the right of existing predecessors)
      anchorX = Math.max(...compExistingPreds.map((n) => n.posX)) + COL_GAP;
      anchorY =
        compExistingPreds.reduce((s, n) => s + n.posY, 0) / compExistingPreds.length;
    } else if (compExistingSuccs.length > 0) {
      // Priority 2: Upstream anchor (to the left of existing successors — Scheme B)
      const minSuccX = Math.min(...compExistingSuccs.map((n) => n.posX));
      anchorX = minSuccX - (maxLayer + 1) * COL_GAP;
      anchorY =
        compExistingSuccs.reduce((s, n) => s + n.posY, 0) / compExistingSuccs.length;
    } else if (compParentIds.length > 0) {
      // Priority 3: Parent satellite anchor
      const parent = existingById.get(compParentIds[0]!)!;
      anchorX = parent.posX + 40;
      anchorY = parent.posY + 235;
      useParentOrbit = true;
    } else {
      // Priority 4: Blank canvas anchor
      anchorX = 48;
      anchorY = blankAnchorY();
    }

    if (useParentOrbit) {
      comp.forEach((id, idx) => {
        const idealX = Math.round(anchorX + (idx % 2) * 230);
        const idealY = Math.round(anchorY + Math.floor(idx / 2) * 140);
        const spot = findNonCollidingY(idealX, idealY, occupied);
        const finalPos = spot.placed
          ? { posX: spot.x, posY: spot.y }
          : { posX: 48, posY: Math.round(blankAnchorY()) };
        result[id] = finalPos;
        occupied.push({ x: finalPos.posX, y: finalPos.posY });
      });
      continue;
    }

    const byLayer = new Map<number, string[]>();
    for (const id of comp) {
      const l = layerCache.get(id) ?? 0;
      const list = byLayer.get(l) ?? [];
      list.push(id);
      byLayer.set(l, list);
    }

    for (const [layer, ids] of Array.from(byLayer.entries()).sort((a, b) => a[0] - b[0])) {
      const colX = Math.round(anchorX + layer * COL_GAP);
      const startY = anchorY - ((ids.length - 1) * ROW_GAP) / 2;
      ids.forEach((id, idx) => {
        const idealY = startY + idx * ROW_GAP;
        const spot = findNonCollidingY(colX, idealY, occupied);
        const finalPos = spot.placed
          ? { posX: spot.x, posY: spot.y }
          : { posX: 48 + layer * COL_GAP, posY: Math.round(blankAnchorY()) };
        result[id] = finalPos;
        occupied.push({ x: finalPos.posX, y: finalPos.posY });
      });
    }
  }

  return result;
}

const ENGINEERING_ROLE_RE =
  /(backend|frontend|fullstack|api|developer|\bdev\b|engineer|\beng\b|infra|devops|sre|mobile|ios|android|\bqa\b|\btest\b|后端|前端|全栈|开发|工程|研发|架构|运维|测试|客户端|移动端|算法)/i;

const NON_DEV_DESIGN_RE = /(ui设计|ux设计|交互设计|视觉设计|\bdesign\b|designer|设计|产品|运营|调研|文案|市场|法务)/i;

/**
 * Infers engineering vs general track for a member (v1.2 §6.6):
 * 1. Majority track across >= 3 existing non-deleted nodes (>= 70% share)
 * 2. Bilingual role/keyword matching (explicitly excludes bare `ui` & design roles from engineering)
 * 3. Fallback to project defaultTrack
 */
export function inferTrackForMember(
  memberId: string,
  nodes: Array<Pick<WorkNode, "ownerMemberIds" | "track">>,
  member: Pick<Member, "manifest"> | undefined,
  project: Pick<Project, "defaultTrack">,
): ProjectTrack {
  const owned = nodes.filter((n) => n.ownerMemberIds.includes(memberId));
  if (owned.length >= 3) {
    const engCount = owned.filter((n) => n.track === "engineering").length;
    const ratio = engCount / owned.length;
    if (ratio >= 0.7) return "engineering";
    if (1 - ratio >= 0.7) return "general";
  }

  if (member) {
    const rolesCorpus = member.manifest.roles.join(" ");
    if (ENGINEERING_ROLE_RE.test(rolesCorpus)) return "engineering";
    if (NON_DEV_DESIGN_RE.test(rolesCorpus)) return "general";

    const kwCorpus = member.manifest.keywords.join(" ");
    if (ENGINEERING_ROLE_RE.test(kwCorpus)) return "engineering";
    if (NON_DEV_DESIGN_RE.test(kwCorpus)) return "general";
  }

  return project.defaultTrack;
}

import type {
  AgentIdentity,
  InferredNodeStatus,
  Member,
  PriorityLevel,
  ThreadItem,
  WorkNode,
  WorktreeSnapshot,
} from "./types.ts";

export interface SimilarItemMatch {
  nodeId: string;
  title: string;
  score: number;
  isSubNode: boolean;
  parentIds: string[];
  severity: "block" | "warn";
  reason: string;
}

export interface SubNodeGuardResult {
  allowed: boolean;
  warnings: string[];
  blockingError?: string;
  similarMatches: SimilarItemMatch[];
}

export interface SubNodeVisibilityDecision {
  displayMode: "satellite" | "micro_track";
  reasons: string[];
}

export interface MemberAssignRecommendation {
  memberId: string;
  displayName: string;
  agentName?: string;
  agentKind?: AgentIdentity["kind"];
  online: boolean;
  score: number;
  reasons: string[];
}

/**
 * Extracts normalized CJK character bigrams and alphanumeric word tokens for
 * dependency-free bilingual semantic/lexical similarity checks.
 */
export function extractNormalizedTokens(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[，。！？、；：""''（）()[\]{}<>《》【】.,!?;:/\\|@#$%^&*+=~`_-]+/g, " ")
    .trim();

  const tokens = new Set<string>();
  if (!cleaned) return tokens;

  // English / alphanumeric words (>= 2 chars)
  const latinWords = cleaned.match(/[a-z0-9]{2,}/g) ?? [];
  for (const w of latinWords) {
    tokens.add(w);
  }

  // CJK contiguous runs -> unigrams + bigrams (bigrams capture semantic phrases accurately)
  const cjkRuns = cleaned.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) {
      tokens.add(run.slice(i, i + 2));
    }
  }

  return tokens;
}

/**
 * Computes hybrid Jaccard + overlap containment similarity in [0, 1].
 * Handles short sub-request titles compared against longer existing titles gracefully.
 */
export function computeTextSimilarity(a: string, b: string): number {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const setA = extractNormalizedTokens(normA);
  const setB = extractNormalizedTokens(normB);
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection++;
  }
  if (intersection === 0) return 0;

  const union = setA.size + setB.size - intersection;
  const jaccard = intersection / union;
  const containment = intersection / Math.min(setA.size, setB.size);
  // Weighted blend: avoids false positives on tiny 1-token overlap while catching near-duplicates.
  const blend = jaccard * 0.65 + containment * 0.35;
  return Math.round(blend * 100) / 100;
}

export function getAllParentIds(node: Pick<WorkNode, "parentId" | "linkedParentIds">): string[] {
  const set = new Set<string>();
  if (node.parentId) set.add(node.parentId);
  for (const pid of node.linkedParentIds ?? []) {
    if (pid) set.add(pid);
  }
  return Array.from(set);
}

/**
 * Checks whether adding an edge `childId -> newParentId` (making childId a sub-node of newParentId)
 * would introduce a cycle in the multi-parent DAG.
 */
export function wouldCreateParentCycle(
  nodes: WorkNode[],
  childId: string,
  newParentId: string,
): boolean {
  if (childId === newParentId) return true;
  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  // Walk upward from newParentId: if we can reach childId, then childId is an ancestor of newParentId -> cycle!
  const visited = new Set<string>();
  const stack = [newParentId];
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (curr === childId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    const node = nodeById.get(curr);
    if (!node) continue;
    for (const p of getAllParentIds(node)) {
      stack.push(p);
    }
  }
  return false;
}

/**
 * Checks whether setting `targetNodeId`'s `dependsOn` to `candidateDependsOn`
 * would introduce a cycle in the workflow dependency DAG (A -> B -> ... -> A).
 */
export function wouldCreateDependencyCycle(
  nodes: Array<Pick<WorkNode, "id" | "dependsOn">>,
  targetNodeId: string,
  candidateDependsOn: string[],
): boolean {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const visited = new Set<string>();
  const stack: string[] = [];

  for (const depId of candidateDependsOn) {
    if (!depId) continue;
    if (depId === targetNodeId) return true;
    stack.push(depId);
  }

  // Walk upstream through `dependsOn` from every proposed predecessor.
  // If we can reach `targetNodeId`, then `targetNodeId` is already upstream of `depId` -> cycle.
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (curr === targetNodeId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    const node = nodeById.get(curr);
    if (!node) continue;
    for (const up of node.dependsOn ?? []) {
      if (up) stack.push(up);
    }
  }
  return false;
}

/**
 * Computes maximum nesting depth of a node in the parent hierarchy (root = 0, child = 1, ...).
 */
export function getNodeNestingDepth(nodes: WorkNode[], nodeId: string): number {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const visiting = new Set<string>();

  function dfs(id: string): number {
    if (visiting.has(id)) return 0;
    const node = nodeById.get(id);
    if (!node) return 0;
    const parents = getAllParentIds(node);
    if (parents.length === 0) return 0;
    visiting.add(id);
    let maxParentDepth = 0;
    for (const p of parents) {
      maxParentDepth = Math.max(maxParentDepth, dfs(p) + 1);
    }
    visiting.delete(id);
    return maxParentDepth;
  }

  return dfs(nodeId);
}

/**
 * Pre-write semantic/lexical duplicate detector across all existing WorkNodes in the project.
 */
export function findSimilarNodes(
  nodes: WorkNode[],
  candidateText: string,
  options: {
    candidateTitle?: string;
    excludeNodeId?: string;
    warnThreshold?: number;
    blockThreshold?: number;
  } = {},
): SimilarItemMatch[] {
  const warnThreshold = options.warnThreshold ?? 0.52;
  const blockThreshold = options.blockThreshold ?? 0.82;
  const matches: SimilarItemMatch[] = [];

  for (const n of nodes) {
    if (options.excludeNodeId && n.id === options.excludeNodeId) continue;
    const directTitleScore = options.candidateTitle
      ? computeTextSimilarity(options.candidateTitle, n.title)
      : 0;
    const textVsTitleScore = computeTextSimilarity(candidateText, n.title);
    const combinedScore = computeTextSimilarity(
      candidateText,
      `${n.title} ${n.description}`.trim(),
    );
    const score = Math.max(
      directTitleScore,
      textVsTitleScore,
      Math.round(combinedScore * 0.94 * 100) / 100,
    );
    if (score >= warnThreshold) {
      const parentIds = getAllParentIds(n);
      matches.push({
        nodeId: n.id,
        title: n.title,
        score,
        isSubNode: parentIds.length > 0,
        parentIds,
        severity: score >= blockThreshold ? "block" : "warn",
        reason:
          score >= blockThreshold
            ? `与已有项 ${n.title} 高度重合（${Math.round(score * 100)}%），建议直接关联`
            : `与已有项 ${n.title} 相近（${Math.round(score * 100)}%），可考虑直接关联`,
      });
    }
  }

  return matches.sort((a, b) => b.score - a.score).slice(0, 5);
}

/**
 * 4-Layer Anti-Duplicate & Anti-Hallucination Guard for creating sub-nodes/sub-requests:
 * 1. Pre-write semantic duplicate detection (>= 0.82 blocks unless forceCreate)
 * 2. Mandatory source grounding when created by an Agent
 * 3. Depth (<= 3) & fan-out (<= 5 for agents, <= 10 for humans) caps
 * 4. Parent existence & cycle prevention
 */
export function validateSubNodeCreation(input: {
  existingNodes: WorkNode[];
  title: string;
  description?: string;
  parentId?: string;
  linkedParentIds?: string[];
  authorAgentId?: string;
  groundedInEventIds?: string[];
  forceCreate?: boolean;
}): SubNodeGuardResult {
  const warnings: string[] = [];
  const allParents = Array.from(
    new Set(
      [input.parentId, ...(input.linkedParentIds ?? [])].filter(
        (id): id is string => Boolean(id),
      ),
    ),
  );

  // Layer 4: parent existence & depth/fan-out check
  for (const pid of allParents) {
    const parent = input.existingNodes.find((n) => n.id === pid);
    if (!parent) {
      return {
        allowed: false,
        warnings,
        blockingError: `指定的父节点不存在：${pid}`,
        similarMatches: [],
      };
    }

    const parentDepth = getNodeNestingDepth(input.existingNodes, pid);
    if (parentDepth + 1 > 3) {
      return {
        allowed: false,
        warnings,
        blockingError: `子项层级最多 3 层，请平级挂在 ${parent.title} 或上层节点下`,
        similarMatches: [],
      };
    }

    const existingChildrenCount = input.existingNodes.filter((n) =>
      getAllParentIds(n).includes(pid),
    ).length;
    const fanOutCap = input.authorAgentId ? 5 : 12;
    if (existingChildrenCount >= fanOutCap) {
      return {
        allowed: false,
        warnings,
        blockingError: input.authorAgentId
          ? `Agent 在 ${parent.title} 下拆分的子项已达上限（${fanOutCap} 条），请人工确认后再拆分`
          : `${parent.title} 下的子项已达上限（${fanOutCap} 条），建议拆分为独立节点`,
        similarMatches: [],
      };
    }
  }

  // Layer 2: Mandatory source grounding for agent-generated sub-nodes
  if (
    allParents.length > 0 &&
    input.authorAgentId &&
    (!input.groundedInEventIds || input.groundedInEventIds.length === 0)
  ) {
    return {
      allowed: false,
      warnings,
      blockingError: "Agent 拆分子项时需提供来源事件 ID（groundedInEventIds）",
      similarMatches: [],
    };
  }

  // Layer 1: Pre-write semantic duplicate check (checks both exact/near title match and combined context)
  const similarMatches = findSimilarNodes(
    input.existingNodes,
    `${input.title} ${input.description ?? ""}`.trim(),
    { candidateTitle: input.title },
  );
  const blocker = similarMatches.find((m) => m.severity === "block");
  if (blocker && !input.forceCreate) {
    return {
      allowed: false,
      warnings: similarMatches.map((m) => m.reason),
      blockingError: blocker.reason,
      similarMatches,
    };
  }

  for (const m of similarMatches) {
    warnings.push(m.reason);
  }

  return {
    allowed: true,
    warnings,
    similarMatches,
  };
}

/**
 * Tiered Visibility Classifier for sub-nodes on the Spatial Map:
 * - Never hides cross-person, shared (multi-parent), blocking, P0, unassigned/clarification,
 *   or assigned-to-viewer sub-requests -> renders them as outer Satellite Sub-Nodes on canvas.
 * - Keeps single-owner internal non-blocking micro steps as an always-visible Micro-Track Strip
 *   inside the parent card (and expands them when `expandAll` or `promotedToCanvas` is true).
 */
export function hasCrossParentDependency(
  node: Pick<WorkNode, "id" | "parentId" | "linkedParentIds" | "dependsOn">,
  allNodes: Array<Pick<WorkNode, "id" | "parentId" | "linkedParentIds" | "dependsOn">>,
): boolean {
  const parentIds = new Set(getAllParentIds(node));
  if (parentIds.size === 0) return false;
  const primaryParentId = node.parentId ?? Array.from(parentIds)[0];
  if (!primaryParentId) return false;

  // Build subtree of primaryParentId (primaryParent + all its descendants).
  const subtree = new Set<string>([primaryParentId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const candidate of allNodes) {
      if (subtree.has(candidate.id)) continue;
      if (getAllParentIds(candidate).some((pid) => subtree.has(pid))) {
        subtree.add(candidate.id);
        changed = true;
      }
    }
  }

  // Upstream dependency outside parent's subtree?
  if (node.dependsOn.some((depId) => !subtree.has(depId))) {
    return true;
  }
  // Downstream node outside parent's subtree depending on this sub-node?
  if (allNodes.some((other) => !subtree.has(other.id) && other.dependsOn.includes(node.id))) {
    return true;
  }
  return false;
}

export function classifySubNodeVisibility(input: {
  node: WorkNode;
  derivedStatus: InferredNodeStatus;
  parentNodes: WorkNode[];
  allNodes?: WorkNode[];
  viewerMemberId: string;
  expandAll?: boolean;
}): SubNodeVisibilityDecision {
  const { node, derivedStatus, parentNodes, allNodes, viewerMemberId, expandAll } = input;
  const reasons: string[] = [];

  if (expandAll) {
    reasons.push("已展开全部子项");
  }
  if (node.promotedToCanvas) {
    reasons.push("已固定显示");
  }
  const allParents = getAllParentIds(node);
  if (allParents.length >= 2) {
    reasons.push(`关联到 ${allParents.length} 个父节点`);
  }
  if ((node.priority ?? "P2") === "P0") {
    reasons.push("P0 最高优先级");
  }
  if (allNodes && hasCrossParentDependency(node, allNodes)) {
    reasons.push("跨节点依赖");
  }
  if (
    derivedStatus === "blocked" ||
    derivedStatus === "needs_clarification" ||
    derivedStatus === "unassigned"
  ) {
    reasons.push(
      derivedStatus === "blocked"
        ? "阻塞中"
        : derivedStatus === "needs_clarification"
          ? "待确认分工"
          : "待认领",
    );
  }
  // Cross-owner check: child owner differs from primary parent's owner set
  const primaryParent = parentNodes.find((p) => p.id === node.parentId) ?? parentNodes[0];
  const viewerOwnsPrimaryParent = primaryParent
    ? primaryParent.ownerMemberIds.includes(viewerMemberId)
    : false;

  if (node.ownerMemberIds.includes(viewerMemberId) && !viewerOwnsPrimaryParent) {
    reasons.push("指派给我");
  }

  if (primaryParent) {
    const parentOwners = new Set(primaryParent.ownerMemberIds);
    const hasDifferentOwner =
      node.ownerMemberIds.length === 0 ||
      node.ownerMemberIds.some((oid) => !parentOwners.has(oid));
    if (hasDifferentOwner) {
      reasons.push("跨成员协作");
    }
  }

  if (reasons.length > 0) {
    return { displayMode: "satellite", reasons };
  }
  return {
    displayMode: "micro_track",
    reasons: ["同负责人子步骤"],
  };
}

/**
 * Infers default PriorityLevel from natural-language urgency signals when omitted.
 */
export function inferPriorityFromText(text: string): PriorityLevel {
  const lower = text.toLowerCase();
  if (/(p0|紧急|线上故障|阻塞上线|critical|sev0|立刻|马上)/.test(lower)) {
    return "P0";
  }
  if (/(p1|高优|重点|本周必须|urgent|high)/.test(lower)) {
    return "P1";
  }
  if (/(p3|低优|后续|有空|nice to have|backlog)/.test(lower)) {
    return "P3";
  }
  return "P2";
}

/**
 * Smart Drag-to-Assign Member Recommender:
 * Computes explainable match scores from Workflow adjacency, responsibility manifests,
 * live Agent Worktree path/activity telemetry (strictly paths/branches, zero private drafts),
 * and current workload balance.
 */
export function recommendMembersForNode(input: {
  node: WorkNode;
  allNodes: WorkNode[];
  members: Member[];
  agents: AgentIdentity[];
  worktrees: WorktreeSnapshot[];
  threadItems: ThreadItem[];
}): MemberAssignRecommendation[] {
  const { node, allNodes, members, agents, worktrees, threadItems } = input;
  const searchCorpus = `${node.title} ${node.description} ${node.artifactRefs
    .map((a) => `${a.title} ${a.uri}`)
    .join(" ")}`.toLowerCase();

  const upstreamIds = new Set([...node.dependsOn, ...getAllParentIds(node)]);
  const downstreamIds = new Set(
    allNodes
      .filter((n) => n.dependsOn.includes(node.id) || getAllParentIds(n).includes(node.id))
      .map((n) => n.id),
  );
  const nodeThreadParticipants = new Set(
    threadItems.filter((t) => t.nodeId === node.id).map((t) => t.authorMemberId),
  );

  const recs: MemberAssignRecommendation[] = members.map((member) => {
    const memberAgent = agents.find((a) => a.ownerMemberId === member.id);
    const online = memberAgent?.presence === "online";
    const memberWorktrees = worktrees.filter((w) => w.ownerMemberId === member.id);
    const reasons: string[] = [];
    let score = 26;

    // 1. Responsibility manifest keyword & role hit
    const matchedKeywords = member.manifest.keywords.filter(
      (kw) => kw.trim() && searchCorpus.includes(kw.toLowerCase()),
    );
    if (matchedKeywords.length > 0) {
      score += Math.min(34, matchedKeywords.length * 14);
      reasons.push(`职责命中：${matchedKeywords.slice(0, 3).join(" / ")}`);
    }

    // 2. Track & role alignment
    const isDevRole = member.manifest.roles.some((r) =>
      /(backend|frontend|api|desktop|ui|dev|eng|infra)/i.test(r),
    );
    if (node.track === "engineering" && isDevRole) {
      score += 10;
    } else if (node.track === "general" && !isDevRole) {
      score += 12;
      reasons.push("适合非研发分工");
    }

    // 3. Workflow adjacency (owns direct upstream/downstream or parent)
    const ownsAdjacent = allNodes.some(
      (n) =>
        (upstreamIds.has(n.id) || downstreamIds.has(n.id)) &&
        n.ownerMemberIds.includes(member.id),
    );
    if (ownsAdjacent) {
      score += 15;
      reasons.push("负责上下游节点");
    }

    // 4. Live Worktree / Agent active file-path resonance (zero private code exposure)
    const activeFiles = memberWorktrees.flatMap((w) => w.changedFiles);
    const pathHit = activeFiles.some((fp) => {
      const base = fp.split("/").slice(-1)[0]?.toLowerCase() ?? "";
      return (
        searchCorpus.includes(base.replace(/\.\w+$/, "")) ||
        member.manifest.ownedPaths.some((p) => fp.includes(p))
      );
    });
    if (node.track === "engineering" && memberWorktrees.length > 0) {
      score += pathHit ? 16 : 6;
      reasons.push(
        `活跃分支：${memberWorktrees[0]!.branch}（${activeFiles.length} 个改动文件）`,
      );
    }

    // 5. Existing thread participation
    if (nodeThreadParticipants.has(member.id)) {
      score += 6;
    }

    // 6. Workload balance & online presence
    const activeCount = allNodes.filter((n) => n.ownerMemberIds.includes(member.id)).length;
    if (activeCount <= 1) {
      score += 5;
    } else if (activeCount >= 4) {
      score -= 8;
      reasons.push(`当前负载较高（${activeCount} 项）`);
    }

    if (online) {
      score += 4;
    } else {
      score -= 5;
      reasons.push("Agent 离线（指派后将留存待认领提示）");
    }

    if (node.ownerMemberIds.includes(member.id)) {
      reasons.unshift("当前负责人");
    }

    if (reasons.length === 0) {
      reasons.push(member.manifest.summary);
    }

    return {
      memberId: member.id,
      displayName: member.displayName,
      ...(memberAgent ? { agentName: memberAgent.name, agentKind: memberAgent.kind } : {}),
      online,
      score: Math.max(12, Math.min(98, Math.round(score))),
      reasons,
    };
  });

  return recs.sort((a, b) => b.score - a.score);
}

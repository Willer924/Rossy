import type {
  EnrichedWorkNode,
  MemberAssignRecommendation,
  PriorityLevel,
  ProjectSnapshot,
  SimilarItemMatch,
  WorkflowFilterState,
} from "../types";

export { GROUP_COLOR_TOKENS } from "../tokens.ts";

export function getGroupLensSets(
  nodes: EnrichedWorkNode[],
  groupId: string | null,
): { primaryIds: Set<string>; neighborIds: Set<string> } {
  const primaryIds = new Set<string>();
  const neighborIds = new Set<string>();
  if (!groupId) return { primaryIds, neighborIds };

  for (const n of nodes) {
    if ((n.groupIds ?? []).includes(groupId)) {
      primaryIds.add(n.id);
    }
  }

  for (const n of nodes) {
    if (primaryIds.has(n.id)) {
      for (const dep of n.dependsOn) {
        if (!primaryIds.has(dep)) neighborIds.add(dep);
      }
      for (const pid of getAllParentIds(n)) {
        if (!primaryIds.has(pid)) neighborIds.add(pid);
      }
    } else {
      const touchesPrimary =
        n.dependsOn.some((dep) => primaryIds.has(dep)) ||
        getAllParentIds(n).some((pid) => primaryIds.has(pid));
      if (touchesPrimary) neighborIds.add(n.id);
    }
  }
  return { primaryIds, neighborIds };
}

export const PRIORITY_ORDER: Record<PriorityLevel, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

export function getAllParentIds(
  node: Pick<EnrichedWorkNode, "parentId" | "linkedParentIds">,
): string[] {
  const set = new Set<string>();
  if (node.parentId) set.add(node.parentId);
  for (const pid of node.linkedParentIds ?? []) {
    if (pid) set.add(pid);
  }
  return Array.from(set);
}

export function isSubNode(node: Pick<EnrichedWorkNode, "parentId" | "linkedParentIds">): boolean {
  return getAllParentIds(node).length > 0;
}

export function isSharedSubNode(
  node: Pick<EnrichedWorkNode, "parentId" | "linkedParentIds">,
): boolean {
  return getAllParentIds(node).length >= 2;
}

/**
 * Tiered Visibility Classifier (exact mirror of protocol engine for instant 0ms UI rendering):
 * Shows a sub-node as an outer canvas Satellite Sub-Node if ANY of:
 * - expandAll or node.promotedToCanvas
 * - Shared across >= 2 parent nodes
 * - P0 priority or blocked / needs_clarification / unassigned
 * - Cross-owner (owner differs from primary parent's owners, or assigned to viewer inside another member's parent)
 * Otherwise renders inside its parent's always-visible Micro-Track Strip.
 */
export function classifySubNodeVisibility(input: {
  node: EnrichedWorkNode;
  allNodes: EnrichedWorkNode[];
  viewerMemberId: string;
  expandAll: boolean;
}): { displayMode: "satellite" | "micro_track"; reasons: string[] } {
  const { node, allNodes, viewerMemberId, expandAll } = input;
  const reasons: string[] = [];
  const parentIds = getAllParentIds(node);
  const parentNodes = parentIds
    .map((pid) => allNodes.find((n) => n.id === pid))
    .filter((n): n is EnrichedWorkNode => Boolean(n));

  if (expandAll) reasons.push("已展开全部子项");
  if (node.promotedToCanvas) reasons.push("已固定显示");
  if (parentIds.length >= 2) reasons.push(`关联到 ${parentIds.length} 个父节点`);
  if ((node.priority ?? "P2") === "P0") reasons.push("P0 最高优先级");

  const st = node.derivedState.status;
  if (st === "blocked" || st === "needs_clarification" || st === "unassigned") {
    reasons.push(
      st === "blocked" ? "阻塞中" : st === "needs_clarification" ? "待确认分工" : "待认领",
    );
  }

  const primaryParent = parentNodes.find((p) => p.id === node.parentId) ?? parentNodes[0];
  // B-8 fix: if parent is deleted or hidden by group_only visibility, promote child to canvas so it never vanishes.
  if (!primaryParent) {
    reasons.push("独立展示子项");
  }
  const viewerOwnsPrimary = primaryParent
    ? primaryParent.ownerMemberIds.includes(viewerMemberId)
    : false;
  if (node.ownerMemberIds.includes(viewerMemberId) && !viewerOwnsPrimary) {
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

  return reasons.length > 0
    ? { displayMode: "satellite", reasons }
    : { displayMode: "micro_track", reasons: ["同负责人子步骤"] };
}

/**
 * Computes bilingual token + CJK bigram similarity in [0, 1] for instant 0ms pre-write dedup.
 */
function extractTokens(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[，。！？、；：""''（）()[\]{}<>《》\u3010\u3011.,!?;:/\\|@#$%^&*+=~`_-]+/g, " ")
    .trim();
  const tokens = new Set<string>();
  if (!cleaned) return tokens;
  for (const w of cleaned.match(/[a-z0-9]{2,}/g) ?? []) {
    tokens.add(w);
  }
  for (const run of cleaned.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 1) {
      tokens.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

export function computeTextSimilarity(a: string, b: string): number {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  const setA = extractTokens(normA);
  const setB = extractTokens(normB);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  if (inter === 0) return 0;
  const jaccard = inter / (setA.size + setB.size - inter);
  const containment = inter / Math.min(setA.size, setB.size);
  return Math.round((jaccard * 0.65 + containment * 0.35) * 100) / 100;
}

export function findSimilarNodesLocal(
  nodes: EnrichedWorkNode[],
  candidateText: string,
  excludeNodeId?: string,
): SimilarItemMatch[] {
  if (candidateText.trim().length < 3) return [];
  const firstLine = candidateText.trim().split("\n")[0] ?? candidateText.trim();
  const matches: SimilarItemMatch[] = [];
  for (const n of nodes) {
    if (excludeNodeId && n.id === excludeNodeId) continue;
    const directTitleScore = computeTextSimilarity(firstLine, n.title);
    const titleScore = computeTextSimilarity(candidateText, n.title);
    const combinedScore = computeTextSimilarity(candidateText, `${n.title} ${n.description}`);
    const score = Math.max(
      directTitleScore,
      titleScore,
      Math.round(combinedScore * 0.94 * 100) / 100,
    );
    if (score >= 0.52) {
      const parentIds = getAllParentIds(n);
      matches.push({
        nodeId: n.id,
        title: n.title,
        score,
        isSubNode: parentIds.length > 0,
        parentIds,
        severity: score >= 0.82 ? "block" : "warn",
        reason:
          score >= 0.82
            ? `与 ${n.title} 高度重合（${Math.round(score * 100)}%），建议直接关联`
            : `与 ${n.title} 相近（${Math.round(score * 100)}%），可考虑直接关联`,
      });
    }
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, 3);
}

/**
 * Client-side 0ms smart drag-to-assign recommender (mirrors protocol engine).
 */
export function recommendMembersForNodeLocal(
  snapshot: ProjectSnapshot,
  node: EnrichedWorkNode,
): MemberAssignRecommendation[] {
  const searchCorpus = `${node.title} ${node.description} ${node.artifactRefs
    .map((a) => `${a.title} ${a.uri}`)
    .join(" ")}`.toLowerCase();

  const upstreamIds = new Set([...node.dependsOn, ...getAllParentIds(node)]);
  const downstreamIds = new Set(
    snapshot.nodes
      .filter((n) => n.dependsOn.includes(node.id) || getAllParentIds(n).includes(node.id))
      .map((n) => n.id),
  );
  const threadParticipants = new Set(
    snapshot.threadItems.filter((t) => t.nodeId === node.id).map((t) => t.authorMemberId),
  );

  return snapshot.members
    .map((member) => {
      const memberAgent = snapshot.agents.find((a) => a.ownerMemberId === member.id);
      const online = memberAgent?.presence === "online";
      const memberWorktrees = snapshot.worktrees.filter((w) => w.ownerMemberId === member.id);
      const reasons: string[] = [];
      let score = 26;

      const matchedKw = member.manifest.keywords.filter(
        (kw) => kw.trim() && searchCorpus.includes(kw.toLowerCase()),
      );
      if (matchedKw.length > 0) {
        score += Math.min(34, matchedKw.length * 14);
        reasons.push(`职责命中：${matchedKw.slice(0, 3).join(" / ")}`);
      }

      const isDevRole = member.manifest.roles.some((r) =>
        /(backend|frontend|api|desktop|ui|dev|eng|infra)/i.test(r),
      );
      if (node.track === "engineering" && isDevRole) {
        score += 10;
      } else if (node.track === "general" && !isDevRole) {
        score += 12;
        reasons.push("适合非研发分工");
      }

      const ownsAdj = snapshot.nodes.some(
        (n) =>
          (upstreamIds.has(n.id) || downstreamIds.has(n.id)) &&
          n.ownerMemberIds.includes(member.id),
      );
      if (ownsAdj) {
        score += 15;
        reasons.push("负责上下游节点");
      }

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
        reasons.push(`活跃分支：${memberWorktrees[0]!.branch}`);
      }

      if (threadParticipants.has(member.id)) score += 6;

      const activeCount = snapshot.nodes.filter((n) =>
        n.ownerMemberIds.includes(member.id),
      ).length;
      if (activeCount <= 1) score += 5;
      else if (activeCount >= 4) {
        score -= 8;
        reasons.push(`当前负载 ${activeCount} 项`);
      }

      if (online) score += 4;
      else {
        score -= 5;
        reasons.push("Agent 离线");
      }

      if (node.ownerMemberIds.includes(member.id)) {
        reasons.unshift("当前负责人");
      }
      if (reasons.length === 0) reasons.push(member.manifest.summary);

      return {
        memberId: member.id,
        displayName: member.displayName,
        ...(memberAgent ? { agentName: memberAgent.name, agentKind: memberAgent.kind } : {}),
        online,
        score: Math.max(12, Math.min(98, Math.round(score))),
        reasons,
      };
    })
    .sort((a, b) => b.score - a.score);
}

export function isNodeStale48h(node: EnrichedWorkNode): boolean {
  if (node.derivedState.status === "completed") return false;
  const ms = Date.parse(node.updatedAt);
  if (Number.isNaN(ms)) return false;
  return Date.now() - ms >= 48 * 60 * 60 * 1000;
}

export function formatRelativeTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "刚刚";
  const diffMin = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} 小时前`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays} 天前`;
}

export function filterSnapshotNodes(
  snapshot: ProjectSnapshot,
  filter: WorkflowFilterState,
  _currentMemberId?: string,
): EnrichedWorkNode[] {
  const q = filter.q.trim().toLowerCase();
  const nowMs = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  return snapshot.nodes.filter((n) => {
    if (filter.groupId && filter.groupId !== "all") {
      if (filter.groupId === "__ungrouped__") {
        if ((n.groupIds ?? []).length > 0) return false;
      } else if (!(n.groupIds ?? []).includes(filter.groupId)) {
        return false;
      }
    }
    if (filter.track !== "all" && n.track !== filter.track) return false;
    if (filter.priority !== "all") {
      if (filter.priority === "P0_P1") {
        if (n.priority !== "P0" && n.priority !== "P1") return false;
      } else if (n.priority !== filter.priority) {
        return false;
      }
    }
    if (filter.memberId !== "all") {
      const owns = n.ownerMemberIds.includes(filter.memberId);
      const inThread = snapshot.threadItems.some(
        (ti) =>
          ti.nodeId === n.id &&
          (ti.authorMemberId === filter.memberId ||
            ti.request?.targetMemberIds.includes(filter.memberId)),
      );
      if (!owns && !inThread) return false;
    }
    if (filter.timeRange !== "all") {
      const updatedMs = Date.parse(n.updatedAt);
      const ageMs = Number.isNaN(updatedMs) ? 0 : nowMs - updatedMs;
      if (filter.timeRange === "today" && ageMs > dayMs) return false;
      if (filter.timeRange === "7d" && ageMs > 7 * dayMs) return false;
      if (filter.timeRange === "stale_48h" && !isNodeStale48h(n)) return false;
    }
    if (q) {
      const ownersText = snapshot.members
        .filter((m) => n.ownerMemberIds.includes(m.id))
        .map((m) => m.displayName)
        .join(" ");
      const threadText = snapshot.threadItems
        .filter((ti) => ti.nodeId === n.id)
        .map((ti) => ti.body)
        .join(" ");
      const haystack = `${n.title} ${n.description} ${n.priority} ${ownersText} ${threadText}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

export function getContextNeighborhoodIds(
  nodes: EnrichedWorkNode[],
  focusedNodeId: string | null,
): Set<string> {
  const result = new Set<string>();
  if (!focusedNodeId) return result;
  const focused = nodes.find((n) => n.id === focusedNodeId);
  if (!focused) return result;

  result.add(focused.id);

  // Direct upstream dependencies & parent nodes
  for (const dep of focused.dependsOn) result.add(dep);
  for (const pid of getAllParentIds(focused)) result.add(pid);

  // Direct downstream dependents & attached child sub-nodes
  for (const other of nodes) {
    if (other.dependsOn.includes(focused.id)) result.add(other.id);
    if (getAllParentIds(other).includes(focused.id)) result.add(other.id);
  }

  return result;
}

/**
 * Returns true when a node's inferred `blocked` state comes *exclusively* from
 * unfinished upstream dependencies (planned sequential waiting, not an error/conflict).
 */
export function isWaitingOnPredecessorsOnly(
  node: Pick<EnrichedWorkNode, "derivedState">,
): boolean {
  const { status, isManualOverride, reasons, waitingOnPredecessorsOnly } = node.derivedState;
  if (typeof waitingOnPredecessorsOnly === "boolean") {
    return status === "blocked" && !isManualOverride && waitingOnPredecessorsOnly;
  }
  return (
    status === "blocked" &&
    !isManualOverride &&
    reasons.length > 0 &&
    reasons.every(
      (r) => r.startsWith("等待前置：") || r.startsWith("前置依赖未完成："),
    )
  );
}

/**
 * Extracts member IDs from hand-typed `@成员名` or `@小组名` in text so users don't lose
 * target assignment when typing `@姓名` directly without clicking the autocomplete popup.
 */
export function extractMentionedMemberIds(
  text: string,
  members: Array<{ id: string; displayName: string }>,
  groups: Array<{ id: string; name: string; memberIds: string[]; archivedAt?: string }>,
): string[] {
  if (!text || !text.includes("@")) return [];
  const lower = text.toLowerCase();
  const found = new Set<string>();
  for (const m of members) {
    const name = m.displayName.trim().toLowerCase();
    if (name && lower.includes(`@${name}`)) {
      found.add(m.id);
    }
  }
  for (const g of groups) {
    if (g.archivedAt) continue;
    const gName = g.name.trim().toLowerCase();
    if (gName && lower.includes(`@${gName}`)) {
      for (const mid of g.memberIds) found.add(mid);
    }
  }
  return Array.from(found);
}

/**
 * Client-side 0ms DAG cycle guard (mirrors protocol `wouldCreateDependencyCycle`).
 */
export function wouldCreateDependencyCycleLocal(
  nodes: Array<Pick<EnrichedWorkNode, "id" | "dependsOn">>,
  targetNodeId: string,
  candidateDependsOn: string[],
): boolean {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const visited = new Set<string>();
  const stack: string[] = [];
  for (const depId of candidateDependsOn) {
    if (!depId) continue;
    if (depId === targetNodeId) return true;
    stack.push(depId);
  }
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (curr === targetNodeId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    const node = byId.get(curr);
    if (!node) continue;
    for (const up of node.dependsOn) {
      if (up) stack.push(up);
    }
  }
  return false;
}

export interface PredecessorSuggestion {
  nodeId: string;
  title: string;
  confidence: "high" | "medium";
  score: number;
  reason: string;
  cueText?: string;
  sameGroup: boolean;
  /** True only when an explicit ordering cue + strong candidate match are both present. */
  autoSelect: boolean;
  /** Pluggable source tag so Phase 2 Tier-1 semantic LLM can feed the exact same UI. */
  source: "heuristic" | "semantic";
}

const SEQUENCE_CLAUSE_PATTERNS: RegExp[] = [
  /在([^，。；！？,\n]{2,28}?)(?:之后|以后|完成后|确认后|通过后|上线后|评审后|定稿后|落地后|结束后)/,
  /(?:先等|需要等|等待|等|待)([^，。；！？,\n]{2,28}?)(?:完成|确认|通过|定稿|上线|结束|评审|落地|出来|搞定|做好|之后|后)/,
  /(?:基于|依赖|前置(?:为|是)?|承接|接续)([^，。；！？,\n]{2,24}?)(?:[，。；！？,\s]|来|去|做|开发|设计|实现|推进|上线|$)/,
  /([^，。；！？,\n]{2,24}?)(?:完成后|确认后|通过后|评审后|定稿后|上线后|结束后|落地后)/,
  /(?:after|once|following|depends\s+on|blocked\s+by|waiting\s+for|based\s+on)\s+([^,.;!\n]{2,40})/i,
];

const GENERAL_ORDER_CUE_RE =
  /(?:之后|以后|完成后|确认后|通过后|评审后|定稿后|上线后|下一步|接着|紧接着|随后|后续|前置|依赖|先等|等待|基于|\b(?:after|once|then|next|depends\s+on|blocked\s+by|following)\b)/i;

const ANAPHORIC_BACKREF_RE =
  /(?:上一个|上一步|前面那个|前一个|刚建的|上述|前序|上面那个|该方案|这步|这一步|\b(?:previous|prior|above)\b)/i;

const GENERIC_CLAUSE_STRIP_RE = /^(?:先把|把|先|完成|确认|做完|做好|搞定|这个|那个|该|上述)/;

function extractSequenceCue(text: string): {
  hasOrderCue: boolean;
  hasAnaphoricCue: boolean;
  cueClause: string;
  cueText: string;
} {
  const trimmed = text.trim();
  if (!trimmed) {
    return { hasOrderCue: false, hasAnaphoricCue: false, cueClause: "", cueText: "" };
  }
  const hasAnaphoricCue = ANAPHORIC_BACKREF_RE.test(trimmed);
  for (const re of SEQUENCE_CLAUSE_PATTERNS) {
    const m = re.exec(trimmed);
    if (m && m[1]) {
      const clause = m[1].trim();
      if (clause.length >= 2) {
        return {
          hasOrderCue: true,
          hasAnaphoricCue,
          cueClause: clause,
          cueText: m[0].trim(),
        };
      }
    }
  }
  return {
    hasOrderCue: GENERAL_ORDER_CUE_RE.test(trimmed) || hasAnaphoricCue,
    hasAnaphoricCue,
    cueClause: "",
    cueText: "",
  };
}

function computeClauseMatchScore(clause: string, targetTitle: string, targetDesc: string): number {
  const normClause = clause.trim().toLowerCase();
  if (normClause.length < 2) return 0;
  const normTitle = targetTitle.trim().toLowerCase();
  const normFull = `${normTitle} ${targetDesc.trim().toLowerCase()}`.trim();

  if (normTitle.includes(normClause)) {
    return normClause.length >= 3 ? 0.96 : 0.72;
  }
  const stripped = normClause.replace(GENERIC_CLAUSE_STRIP_RE, "").trim();
  if (stripped.length >= 2 && normTitle.includes(stripped)) {
    return stripped.length >= 3 ? 0.9 : 0.68;
  }
  if (normClause.length >= 3 && normFull.includes(normClause)) {
    return 0.84;
  }

  const clauseTokens = extractTokens(stripped.length >= 2 ? stripped : normClause);
  const titleTokens = extractTokens(normTitle);
  const fullTokens = extractTokens(normFull);
  if (clauseTokens.size === 0) return 0;

  let hitTitle = 0;
  let hitFull = 0;
  for (const tok of clauseTokens) {
    if (titleTokens.has(tok)) hitTitle++;
    if (fullTokens.has(tok)) hitFull++;
  }
  const titleContainment = hitTitle / clauseTokens.size;
  const fullContainment = hitFull / clauseTokens.size;
  return Math.round(Math.max(titleContainment * 0.92, fullContainment * 0.8) * 100) / 100;
}

/**
 * Deterministic 0ms predecessor recommender (Phase 1).
 * Never auto-selects without an explicit ordering cue so parallel tasks are never
 * falsely chained into `blocked`. Designed to share the `PredecessorSuggestion`
 * contract with Phase 2 Tier-1 semantic LLM inference.
 */
export function suggestPredecessorNodes(
  nodes: EnrichedWorkNode[],
  draftText: string,
  options: {
    activeGroupId?: string | null;
    excludeNodeId?: string;
  } = {},
): PredecessorSuggestion[] {
  const trimmed = draftText.trim();
  if (trimmed.length < 2 || nodes.length === 0) return [];

  const { hasOrderCue, hasAnaphoricCue, cueClause, cueText } = extractSequenceCue(trimmed);
  const activeGroupId = options.activeGroupId ?? null;
  const nowMs = Date.now();

  const eligible = nodes.filter((n) => n.id !== options.excludeNodeId);
  if (eligible.length === 0) return [];

  // Identify most recently created node in the active group (for anaphoric back-references).
  const sameGroupSorted = activeGroupId
    ? eligible
        .filter((n) => (n.groupIds ?? []).includes(activeGroupId))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    : [];
  const latestSameGroupId = sameGroupSorted[0]?.id ?? null;

  const scored: Array<PredecessorSuggestion & { rawClauseScore: number }> = [];

  for (const n of eligible) {
    const sameGroup = Boolean(activeGroupId && (n.groupIds ?? []).includes(activeGroupId));
    const rawClauseScore = cueClause
      ? computeClauseMatchScore(cueClause, n.title, n.description)
      : 0;
    const fullTextScore = computeTextSimilarity(trimmed, `${n.title} ${n.description}`.trim());

    const createdMs = Date.parse(n.createdAt);
    const ageMs = Number.isNaN(createdMs) ? Number.MAX_SAFE_INTEGER : Math.max(0, nowMs - createdMs);
    const recencyBoost =
      ageMs <= 2 * 60 * 60 * 1000
        ? 0.1
        : ageMs <= 24 * 60 * 60 * 1000
          ? 0.06
          : ageMs <= 7 * 24 * 60 * 60 * 1000
            ? 0.03
            : 0;

    let baseScore = Math.max(rawClauseScore, fullTextScore * 0.72);
    const isLatestSameGroup = Boolean(latestSameGroupId && n.id === latestSameGroupId);
    if (hasAnaphoricCue && isLatestSameGroup) {
      baseScore = Math.max(baseScore, 0.72);
    } else if (hasOrderCue && !cueClause && isLatestSameGroup && ageMs <= 24 * 60 * 60 * 1000) {
      baseScore = Math.max(baseScore, 0.42);
    }

    if (baseScore <= 0) continue;

    const groupMultiplier = sameGroup ? 1.32 : 1;
    const finalScore = Math.min(0.99, Math.round((baseScore * groupMultiplier + recencyBoost) * 100) / 100);

    if (!hasOrderCue) {
      // Strictly never auto-select without an ordering cue; only offer a quiet hint when
      // a same-group node shares clear topical overlap.
      if (sameGroup && fullTextScore >= 0.28) {
        scored.push({
          nodeId: n.id,
          title: n.title,
          confidence: "medium",
          score: finalScore,
          rawClauseScore,
          reason: "同组相关节点，如需先后顺序可点此关联",
          sameGroup,
          autoSelect: false,
          source: "heuristic",
        });
      }
      continue;
    }

    const isHigh =
      rawClauseScore >= 0.5 ||
      (rawClauseScore >= 0.35 && sameGroup) ||
      (hasAnaphoricCue && isLatestSameGroup);

    const isMedium =
      !isHigh &&
      (rawClauseScore >= 0.22 ||
        fullTextScore >= 0.18 ||
        (sameGroup && (isLatestSameGroup || ageMs <= 24 * 60 * 60 * 1000)));

    if (!isHigh && !isMedium) continue;

    scored.push({
      nodeId: n.id,
      title: n.title,
      confidence: isHigh ? "high" : "medium",
      score: finalScore,
      rawClauseScore,
      reason: isHigh
        ? cueText
          ? `命中顺序词“${cueText}”${sameGroup ? "，匹配同组节点" : ""}`
          : sameGroup
            ? "命中前序指向，匹配同组最新节点"
            : "命中顺序依赖"
        : sameGroup
          ? "检测到顺序词，可关联同组节点"
          : "检测到顺序词，可设为前置",
      ...(cueText ? { cueText } : {}),
      sameGroup,
      autoSelect: false, // set below only for the clear #1 high-confidence winner
      source: "heuristic",
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 3);
  if (top[0] && top[0].confidence === "high") {
    const runnerUp = top[1];
    const clearWinner =
      !runnerUp ||
      top[0].score - runnerUp.score >= 0.08 ||
      top[0].rawClauseScore >= 0.8;
    if (clearWinner) {
      top[0].autoSelect = true;
    }
  }

  return top.map(({ rawClauseScore: _r, ...rest }) => rest);
}

/**
 * Mirrors server permission rule for node deletion:
 * - Unassigned nodes can be deleted by any project member (fixes accidental creation quickly).
 * - Owned nodes can be deleted by an owner, project admin, or workspace admin.
 */
export function canMemberDeleteNode(
  snapshot: ProjectSnapshot,
  node: EnrichedWorkNode,
  memberId: string,
): boolean {
  if (!memberId) return false;
  if (node.ownerMemberIds.length === 0) return true;
  if (node.ownerMemberIds.includes(memberId)) return true;
  const member = snapshot.members.find((m) => m.id === memberId);
  if (member?.workspaceRole === "admin") return true;
  if (snapshot.project.adminMemberIds?.includes(memberId)) return true;
  return false;
}

export function describeNodeDeleteImpact(
  snapshot: ProjectSnapshot,
  node: EnrichedWorkNode,
): string {
  const downstreamCount = snapshot.nodes.filter(
    (n) => n.id !== node.id && n.dependsOn.includes(node.id),
  ).length;
  const childCount = snapshot.nodes.filter(
    (n) => n.id !== node.id && getAllParentIds(n).includes(node.id),
  ).length;
  const threadCount = snapshot.threadItems.filter((ti) => ti.nodeId === node.id).length;
  const worktreeCount = snapshot.worktrees.filter((w) => w.nodeId === node.id).length;

  const impacts: string[] = [];
  if (downstreamCount > 0) impacts.push(`解除 ${downstreamCount} 条下游依赖连线`);
  if (childCount > 0) impacts.push(`保留 ${childCount} 个子项为独立节点`);
  if (threadCount > 0) impacts.push(`隐藏 ${threadCount} 条讨论与未决待办`);
  if (worktreeCount > 0) impacts.push(`断开 ${worktreeCount} 个活跃分支关联`);

  const prefix =
    impacts.length > 0
      ? `删除后将${impacts.join("、")}。`
      : "这是一个尚未产生讨论的节点。";
  return `${prefix}删除后 8 秒内可点击撤销恢复，也可在项目设置的最近删除中找回。`;
}

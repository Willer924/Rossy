import type {
  EnrichedWorkNode,
  GroupColor,
  MemberAssignRecommendation,
  PriorityLevel,
  ProjectSnapshot,
  SimilarItemMatch,
  WorkflowFilterState,
} from "../types";

export const GROUP_COLOR_TOKENS: Record<
  GroupColor,
  {
    label: string;
    spine: string;
    bg: string;
    border: string;
    text: string;
    halo: string;
  }
> = {
  terracotta: {
    label: "赤陶",
    spine: "#C96442",
    bg: "#F9EAE3",
    border: "#E6BEB0",
    text: "#9C4629",
    halo: "rgba(201, 100, 66, 0.14)",
  },
  sage: {
    label: "鼠尾草",
    spine: "#2D6A4F",
    bg: "#E9F3EE",
    border: "#B7D9C8",
    text: "#23533E",
    halo: "rgba(45, 106, 79, 0.14)",
  },
  ochre: {
    label: "赭石",
    spine: "#A86411",
    bg: "#FBF1DF",
    border: "#E8CCA0",
    text: "#844E0D",
    halo: "rgba(168, 100, 17, 0.14)",
  },
  slate: {
    label: "暮蓝",
    spine: "#3D5A80",
    bg: "#EBF0F6",
    border: "#C0CFE0",
    text: "#2D4563",
    halo: "rgba(61, 90, 128, 0.14)",
  },
  plum: {
    label: "梅紫",
    spine: "#7A4D6D",
    bg: "#F4ECF1",
    border: "#D8BFD0",
    text: "#5F3954",
    halo: "rgba(122, 77, 109, 0.14)",
  },
  stone: {
    label: "岩灰",
    spine: "#6B655B",
    bg: "#EFECE4",
    border: "#D4CEC2",
    text: "#4E4942",
    halo: "rgba(107, 101, 91, 0.14)",
  },
};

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

  if (expandAll) reasons.push("已开启全量展开");
  if (node.promotedToCanvas) reasons.push("已固定外显");
  if (parentIds.length >= 2) reasons.push(`共享挂载于 ${parentIds.length} 个父节点`);
  if ((node.priority ?? "P2") === "P0") reasons.push("P0 最高优");

  const st = node.derivedState.status;
  if (st === "blocked" || st === "needs_clarification" || st === "unassigned") {
    reasons.push(
      st === "blocked" ? "阻塞中" : st === "needs_clarification" ? "待统一澄清" : "待认领",
    );
  }

  const primaryParent = parentNodes.find((p) => p.id === node.parentId) ?? parentNodes[0];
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
    : { displayMode: "micro_track", reasons: ["同负责人内部微步骤"] };
}

/**
 * Computes bilingual token + CJK bigram similarity in [0, 1] for instant 0ms pre-write dedup.
 */
function extractTokens(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[，。！？、；：""''（）()[\]{}<>《》【】.,!?;:/\\|@#$%^&*+=~`_-]+/g, " ")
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
            ? `与已有项「${n.title}」高度重合（${Math.round(score * 100)}%），建议直接共享挂载`
            : `与已有项「${n.title}」语义相近（${Math.round(score * 100)}%），可考虑改为共享挂载`,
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
        reasons.push("匹配非研发高自主分工");
      }

      const ownsAdj = snapshot.nodes.some(
        (n) =>
          (upstreamIds.has(n.id) || downstreamIds.has(n.id)) &&
          n.ownerMemberIds.includes(member.id),
      );
      if (ownsAdj) {
        score += 15;
        reasons.push("负责直接上下游/父节点，上下文连贯");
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
        reasons.push(`活跃 Worktree：${memberWorktrees[0]!.branch}`);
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
  currentMemberId: string,
): EnrichedWorkNode[] {
  const q = filter.q.trim().toLowerCase();
  const nowMs = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  return snapshot.nodes.filter((n) => {
    if (filter.onlyMine && !n.ownerMemberIds.includes(currentMemberId)) return false;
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

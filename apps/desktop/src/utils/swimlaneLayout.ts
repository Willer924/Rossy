import type {
  AgentInfo,
  EnrichedWorkNode,
  Member,
  PriorityLevel,
  ProjectTrack,
} from "../types";

export type SwimlaneMode = "member" | "track";

export interface SwimlaneGhostInput {
  id: string;
  track: ProjectTrack;
  ownerMemberId?: string;
  dependsOnIds?: string[];
}

export interface SwimlaneLaneMetrics {
  id: string;
  kind: SwimlaneMode;
  label: string;
  subtitle: string;
  memberId?: string;
  isCurrentMember?: boolean;
  isUnassigned?: boolean;
  track?: ProjectTrack;
  onlineAgentNames: string[];
  x: number;
  y: number;
  width: number;
  height: number;
  nodeCount: number;
  completedCount: number;
  activeCount: number;
  blockedCount: number;
  avgProgressPct: number;
}

export interface SwimlaneLayoutResult {
  lanes: SwimlaneLaneMetrics[];
  positions: Record<string, { x: number; y: number }>;
  laneByNodeId: Record<string, string>;
  maxCol: number;
}

export const SWIMLANE_CONSTANTS = {
  LANE_HEADER_WIDTH: 224,
  LANE_PAD_X: 36,
  LANE_PAD_Y: 28,
  LANE_GAP: 24,
  COL_STRIDE: 388,
  ROW_STRIDE: 224,
  MIN_LANE_HEIGHT: 248,
  MIN_LANE_WIDTH: 920,
} as const;

const PRIORITY_RANK: Record<PriorityLevel, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function computeTopologicalColumns(
  nodes: EnrichedWorkNode[],
  ghosts: SwimlaneGhostInput[] = [],
): Map<string, number> {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const ghostById = new Map(ghosts.map((g) => [g.id, g]));
  const depthCache = new Map<string, number>();
  const visiting = new Set<string>();

  const getCol = (id: string): number => {
    if (depthCache.has(id)) return depthCache.get(id)!;
    if (visiting.has(id)) return 0;

    visiting.add(id);
    let col = 0;

    const real = nodeById.get(id);
    if (real) {
      for (const depId of real.dependsOn) {
        if (nodeById.has(depId) && depId !== id) {
          col = Math.max(col, getCol(depId) + 1);
        }
      }
      if (real.parentId && nodeById.has(real.parentId) && real.parentId !== id) {
        col = Math.max(col, getCol(real.parentId) + 1);
      }
    } else {
      const ghost = ghostById.get(id);
      if (ghost) {
        for (const depId of ghost.dependsOnIds ?? []) {
          if ((nodeById.has(depId) || ghostById.has(depId)) && depId !== id) {
            col = Math.max(col, getCol(depId) + 1);
          }
        }
      }
    }

    visiting.delete(id);
    depthCache.set(id, col);
    return col;
  };

  for (const n of nodes) {
    getCol(n.id);
  }
  for (const g of ghosts) {
    getCol(g.id);
  }
  return depthCache;
}

export function computeSwimlaneLayout(input: {
  nodes: EnrichedWorkNode[];
  members: Member[];
  agents?: AgentInfo[];
  currentMemberId?: string;
  mode: SwimlaneMode;
  isEn?: boolean;
  ghosts?: SwimlaneGhostInput[];
}): SwimlaneLayoutResult {
  const {
    nodes,
    members,
    agents = [],
    currentMemberId,
    mode,
    isEn = false,
    ghosts = [],
  } = input;

  if (nodes.length === 0 && ghosts.length === 0) {
    return { lanes: [], positions: {}, laneByNodeId: {}, maxCol: 0 };
  }

  const colById = computeTopologicalColumns(nodes, ghosts);
  const memberById = new Map(members.map((m) => [m.id, m]));

  const onlineAgentNamesForMember = (memberId: string): string[] => {
    const now = Date.now();
    return agents
      .filter((a) => {
        if (a.ownerMemberId !== memberId || a.revokedAt) return false;
        if (!a.lastHeartbeatAt) return false;
        const ageMs = now - Date.parse(a.lastHeartbeatAt);
        return Number.isFinite(ageMs) && ageMs <= 15 * 60 * 1000;
      })
      .map((a) => a.name);
  };

  type LaneBucket = {
    id: string;
    label: string;
    subtitle: string;
    memberId?: string;
    isCurrentMember?: boolean;
    isUnassigned?: boolean;
    track?: ProjectTrack;
    onlineAgentNames: string[];
    nodes: EnrichedWorkNode[];
    ghosts: SwimlaneGhostInput[];
  };

  const buckets = new Map<string, LaneBucket>();

  const ensureBucket = (key: string, factory: () => LaneBucket): LaneBucket => {
    const existing = buckets.get(key);
    if (existing) return existing;
    const created = factory();
    buckets.set(key, created);
    return created;
  };

  const resolveLaneKey = (ownerMemberId?: string, track: ProjectTrack = "engineering"): string => {
    if (mode === "track") {
      return track === "general" ? "lane_track_general" : "lane_track_engineering";
    }
    if (ownerMemberId && memberById.has(ownerMemberId)) {
      return `lane_member_${ownerMemberId}`;
    }
    if (ownerMemberId) {
      return `lane_member_${ownerMemberId}`;
    }
    return "lane_unassigned";
  };

  const createBucketForKey = (
    key: string,
    ownerMemberId?: string,
    track: ProjectTrack = "engineering",
  ): LaneBucket => {
    if (mode === "track") {
      const isEng = track !== "general";
      return {
        id: key,
        label: isEng
          ? isEn
            ? "Engineering Track"
            : "研发轨道"
          : isEn
            ? "General Track"
            : "非研发轨道",
        subtitle: isEng
          ? isEn
            ? "Code, PRs & worktrees"
            : "代码、PR 与 Worktree"
          : isEn
            ? "Specs, docs & handoffs"
            : "文档、评审与交付物",
        track: isEng ? "engineering" : "general",
        onlineAgentNames: [],
        nodes: [],
        ghosts: [],
      };
    }

    if (key === "lane_unassigned") {
      return {
        id: key,
        label: isEn ? "Unassigned" : "待认领",
        subtitle: isEn ? "Needs an owner" : "尚未指派负责人",
        isUnassigned: true,
        onlineAgentNames: [],
        nodes: [],
        ghosts: [],
      };
    }

    const member = ownerMemberId ? memberById.get(ownerMemberId) : undefined;
    const displayName = member?.displayName ?? ownerMemberId ?? (isEn ? "Member" : "成员");
    const online = ownerMemberId ? onlineAgentNamesForMember(ownerMemberId) : [];
    const localizeRole = (raw: string): string => {
      const lower = raw.trim().toLowerCase();
      if (lower === "admin") return isEn ? "Workspace Admin" : "空间管理员";
      if (lower === "member") return isEn ? "Member" : "空间成员";
      return raw.trim();
    };
    const roleHint =
      member?.manifest?.roles
        ?.filter(Boolean)
        .slice(0, 2)
        .map(localizeRole)
        .join(" / ") ||
      (member?.workspaceRole === "admin"
        ? isEn
          ? "Workspace Admin"
          : "空间管理员"
        : isEn
          ? "Workspace Member"
          : "协作空间成员");
    return {
      id: key,
      label: displayName,
      subtitle: roleHint,
      ...(ownerMemberId ? { memberId: ownerMemberId } : {}),
      isCurrentMember: Boolean(currentMemberId && ownerMemberId === currentMemberId),
      onlineAgentNames: online,
      nodes: [],
      ghosts: [],
    };
  };

  for (const n of nodes) {
    const primaryOwner = n.ownerMemberIds[0];
    const key = resolveLaneKey(primaryOwner, n.track);
    const bucket = ensureBucket(key, () => createBucketForKey(key, primaryOwner, n.track));
    bucket.nodes.push(n);
  }

  for (const g of ghosts) {
    const key = resolveLaneKey(g.ownerMemberId, g.track);
    const bucket = ensureBucket(key, () => createBucketForKey(key, g.ownerMemberId, g.track));
    bucket.ghosts.push(g);
  }

  // Deterministic, intuitive lane ordering
  const orderedBuckets = Array.from(buckets.values()).sort((a, b) => {
    if (mode === "track") {
      if (a.track === b.track) return 0;
      return a.track === "engineering" ? -1 : 1;
    }
    if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
    if (a.isCurrentMember !== b.isCurrentMember) return a.isCurrentMember ? -1 : 1;
    const countDiff = b.nodes.length + b.ghosts.length - (a.nodes.length + a.ghosts.length);
    if (countDiff !== 0) return countDiff;
    return a.label.localeCompare(b.label);
  });

  // Compute global max column across all lanes for uniform Swiss-grid lane width
  let maxCol = 0;
  for (const col of colById.values()) {
    if (col > maxCol) maxCol = col;
  }

  const {
    LANE_HEADER_WIDTH,
    LANE_PAD_X,
    LANE_PAD_Y,
    LANE_GAP,
    COL_STRIDE,
    ROW_STRIDE,
    MIN_LANE_HEIGHT,
    MIN_LANE_WIDTH,
  } = SWIMLANE_CONSTANTS;

  const uniformWidth = Math.max(
    MIN_LANE_WIDTH,
    LANE_HEADER_WIDTH + LANE_PAD_X * 2 + (maxCol + 1) * COL_STRIDE - 56,
  );

  const lanes: SwimlaneLaneMetrics[] = [];
  const positions: Record<string, { x: number; y: number }> = {};
  const laneByNodeId: Record<string, string> = {};

  let cursorY = 24;
  for (const bucket of orderedBuckets) {
    // Group all items in this lane by topological column
    type LaneItem =
      | { kind: "node"; id: string; col: number; priority: PriorityLevel; createdAt: string }
      | { kind: "ghost"; id: string; col: number };

    const itemsByCol = new Map<number, LaneItem[]>();
    for (const n of bucket.nodes) {
      const col = colById.get(n.id) ?? 0;
      const list = itemsByCol.get(col) ?? [];
      list.push({
        kind: "node",
        id: n.id,
        col,
        priority: n.priority ?? "P2",
        createdAt: n.createdAt,
      });
      itemsByCol.set(col, list);
    }
    for (const g of bucket.ghosts) {
      const col = colById.get(g.id) ?? 0;
      const list = itemsByCol.get(col) ?? [];
      list.push({ kind: "ghost", id: g.id, col });
      itemsByCol.set(col, list);
    }

    let maxRows = 1;
    for (const [, colItems] of itemsByCol) {
      colItems.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "node" ? -1 : 1;
        if (a.kind === "node" && b.kind === "node") {
          const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
          if (pDiff !== 0) return pDiff;
          const tDiff = a.createdAt.localeCompare(b.createdAt);
          if (tDiff !== 0) return tDiff;
        }
        return a.id.localeCompare(b.id);
      });
      if (colItems.length > maxRows) maxRows = colItems.length;
    }

    const laneHeight = Math.max(
      MIN_LANE_HEIGHT,
      LANE_PAD_Y * 2 + maxRows * ROW_STRIDE - 26,
    );

    for (const [col, colItems] of itemsByCol) {
      colItems.forEach((item, rowIdx) => {
        positions[item.id] = {
          x: Math.round(LANE_HEADER_WIDTH + LANE_PAD_X + col * COL_STRIDE),
          y: Math.round(cursorY + LANE_PAD_Y + rowIdx * ROW_STRIDE),
        };
        laneByNodeId[item.id] = bucket.id;
      });
    }

    const nodeCount = bucket.nodes.length;
    const completedCount = bucket.nodes.filter(
      (n) => n.derivedState.status === "completed",
    ).length;
    const blockedCount = bucket.nodes.filter(
      (n) =>
        n.derivedState.status === "blocked" ||
        n.derivedState.status === "needs_clarification",
    ).length;
    const activeCount = bucket.nodes.filter(
      (n) =>
        n.derivedState.status === "active" ||
        n.derivedState.status === "pending_owner_confirm",
    ).length;
    const avgProgressPct =
      nodeCount > 0
        ? Math.round(
            bucket.nodes.reduce(
              (sum, n) => sum + (n.derivedState.completionPercent ?? 0),
              0,
            ) / nodeCount,
          )
        : 0;

    lanes.push({
      id: bucket.id,
      kind: mode,
      label: bucket.label,
      subtitle: bucket.subtitle,
      ...(bucket.memberId ? { memberId: bucket.memberId } : {}),
      ...(bucket.isCurrentMember ? { isCurrentMember: true } : {}),
      ...(bucket.isUnassigned ? { isUnassigned: true } : {}),
      ...(bucket.track ? { track: bucket.track } : {}),
      onlineAgentNames: bucket.onlineAgentNames,
      x: 16,
      y: Math.round(cursorY),
      width: Math.round(uniformWidth),
      height: Math.round(laneHeight),
      nodeCount,
      completedCount,
      activeCount,
      blockedCount,
      avgProgressPct,
    });

    cursorY += laneHeight + LANE_GAP;
  }

  return { lanes, positions, laneByNodeId, maxCol };
}

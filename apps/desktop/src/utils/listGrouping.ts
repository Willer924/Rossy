import type {
  EnrichedWorkNode,
  InferredNodeStatus,
  Member,
  ProjectGroup,
  WorkflowFilterState,
} from "../types";
import { PRIORITY_ORDER } from "./workflow.ts";

export type ListGroupByMode = "status" | "owner" | "track" | "group" | "none";

export interface NodeListBucket {
  id: string;
  label: string;
  tone?: "collide" | "wait" | "done" | "default";
  defaultCollapsed?: boolean;
  nodes: EnrichedWorkNode[];
}

export interface SavedListView {
  id: string;
  name: string;
  builtIn?: boolean;
  groupBy: ListGroupByMode;
  presetKind?: "all" | "related_to_me" | "attention_needed" | "general_track";
  filter?: Partial<WorkflowFilterState>;
}

export const BUILTIN_SAVED_VIEWS: SavedListView[] = [
  {
    id: "builtin_all",
    name: "全部事项",
    builtIn: true,
    groupBy: "status",
    presetKind: "all",
  },
  {
    id: "builtin_related_me",
    name: "与我相关",
    builtIn: true,
    groupBy: "status",
    presetKind: "related_to_me",
  },
  {
    id: "builtin_attention",
    name: "卡点与待拍板",
    builtIn: true,
    groupBy: "status",
    presetKind: "attention_needed",
  },
  {
    id: "builtin_general",
    name: "非研发交付流",
    builtIn: true,
    groupBy: "owner",
    presetKind: "general_track",
  },
];

const STATUS_BUCKET_ORDER: Array<{
  status: InferredNodeStatus;
  label: string;
  tone: NodeListBucket["tone"];
  defaultCollapsed?: boolean;
}> = [
  { status: "blocked", label: "已阻塞", tone: "collide" },
  { status: "needs_clarification", label: "待澄清分工", tone: "wait" },
  { status: "pending_owner_confirm", label: "待本人确认", tone: "wait" },
  { status: "active", label: "进行中", tone: "default" },
  { status: "unassigned", label: "待认领", tone: "default" },
  { status: "idle", label: "未开始", tone: "default" },
  { status: "completed", label: "已完成", tone: "done", defaultCollapsed: true },
];

export function sortNodesForList(nodes: EnrichedWorkNode[]): EnrichedWorkNode[] {
  return [...nodes].sort((a, b) => {
    const pDiff =
      (PRIORITY_ORDER[a.priority ?? "P2"] ?? 2) - (PRIORITY_ORDER[b.priority ?? "P2"] ?? 2);
    if (pDiff !== 0) return pDiff;
    if (a.derivedState.status === "blocked" && b.derivedState.status !== "blocked") return -1;
    if (b.derivedState.status === "blocked" && a.derivedState.status !== "blocked") return 1;
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });
}

export function applySavedViewPreset(
  nodes: EnrichedWorkNode[],
  allProjectNodes: EnrichedWorkNode[],
  view: SavedListView,
  currentMemberId: string,
): EnrichedWorkNode[] {
  if (!view.presetKind || view.presetKind === "all") {
    return nodes;
  }
  if (view.presetKind === "attention_needed") {
    return nodes.filter((n) => {
      const s = n.derivedState.status;
      return s === "blocked" || s === "needs_clarification" || s === "pending_owner_confirm";
    });
  }
  if (view.presetKind === "general_track") {
    return nodes.filter((n) => n.track === "general");
  }
  // related_to_me: owned by me, pending owner for me, OR 1-hop upstream/downstream neighbor of my nodes
  const myOwnedIds = new Set<string>();
  for (const n of allProjectNodes) {
    if (
      n.ownerMemberIds.includes(currentMemberId) ||
      (n.pendingOwnerMemberIds ?? []).includes(currentMemberId)
    ) {
      myOwnedIds.add(n.id);
    }
  }
  const relatedIds = new Set<string>(myOwnedIds);
  for (const n of allProjectNodes) {
    if (myOwnedIds.has(n.id)) {
      for (const dep of n.dependsOn) relatedIds.add(dep);
    }
    if (n.dependsOn.some((dep) => myOwnedIds.has(dep))) {
      relatedIds.add(n.id);
    }
  }
  return nodes.filter((n) => relatedIds.has(n.id));
}

export function groupNodesForListView(
  nodes: EnrichedWorkNode[],
  mode: ListGroupByMode,
  ctx: {
    members: Member[];
    groups: ProjectGroup[];
    currentMemberId: string;
  },
): NodeListBucket[] {
  const sorted = sortNodesForList(nodes);

  if (mode === "none") {
    return [{ id: "all", label: "全部事项", tone: "default", nodes: sorted }];
  }

  if (mode === "status") {
    const byStatus = new Map<InferredNodeStatus, EnrichedWorkNode[]>();
    for (const n of sorted) {
      const list = byStatus.get(n.derivedState.status) ?? [];
      list.push(n);
      byStatus.set(n.derivedState.status, list);
    }
    const buckets: NodeListBucket[] = [];
    for (const meta of STATUS_BUCKET_ORDER) {
      const list = byStatus.get(meta.status);
      if (!list || list.length === 0) continue;
      buckets.push({
        id: `status:${meta.status}`,
        label: meta.label,
        tone: meta.tone,
        ...(meta.defaultCollapsed ? { defaultCollapsed: true } : {}),
        nodes: list,
      });
    }
    return buckets;
  }

  if (mode === "track") {
    const general = sorted.filter((n) => n.track === "general");
    const engineering = sorted.filter((n) => n.track === "engineering");
    const out: NodeListBucket[] = [];
    if (general.length > 0) {
      out.push({ id: "track:general", label: "非研发事项", tone: "default", nodes: general });
    }
    if (engineering.length > 0) {
      out.push({ id: "track:engineering", label: "研发事项", tone: "default", nodes: engineering });
    }
    return out;
  }

  if (mode === "owner") {
    const memberNameById = new Map(ctx.members.map((m) => [m.id, m.displayName]));
    const bucketMap = new Map<string, EnrichedWorkNode[]>();
    const unassigned: EnrichedWorkNode[] = [];
    for (const n of sorted) {
      if (n.ownerMemberIds.length === 0) {
        unassigned.push(n);
        continue;
      }
      const primaryOwner = n.ownerMemberIds.includes(ctx.currentMemberId)
        ? ctx.currentMemberId
        : n.ownerMemberIds[0]!;
      const list = bucketMap.get(primaryOwner) ?? [];
      list.push(n);
      bucketMap.set(primaryOwner, list);
    }
    const buckets: NodeListBucket[] = [];
    if (bucketMap.has(ctx.currentMemberId)) {
      const myName = memberNameById.get(ctx.currentMemberId) ?? "我";
      buckets.push({
        id: `owner:${ctx.currentMemberId}`,
        label: `${myName}（我）`,
        tone: "default",
        nodes: bucketMap.get(ctx.currentMemberId)!,
      });
      bucketMap.delete(ctx.currentMemberId);
    }
    for (const [mid, list] of bucketMap) {
      buckets.push({
        id: `owner:${mid}`,
        label: memberNameById.get(mid) ?? mid,
        tone: "default",
        nodes: list,
      });
    }
    if (unassigned.length > 0) {
      buckets.push({
        id: "owner:unassigned",
        label: "待认领 / 未指派",
        tone: "wait",
        nodes: unassigned,
      });
    }
    return buckets;
  }

  // Group mode
  const activeGroups = ctx.groups.filter((g) => !g.archivedAt);
  const groupById = new Map(activeGroups.map((g) => [g.id, g]));
  const bucketMap = new Map<string, EnrichedWorkNode[]>();
  const ungrouped: EnrichedWorkNode[] = [];
  for (const n of sorted) {
    const primaryGroup = (n.groupIds ?? []).find((gid) => groupById.has(gid));
    if (!primaryGroup) {
      ungrouped.push(n);
      continue;
    }
    const list = bucketMap.get(primaryGroup) ?? [];
    list.push(n);
    bucketMap.set(primaryGroup, list);
  }
  const buckets: NodeListBucket[] = [];
  for (const g of activeGroups) {
    const list = bucketMap.get(g.id);
    if (!list || list.length === 0) continue;
    buckets.push({
      id: `group:${g.id}`,
      label: g.name,
      tone: "default",
      nodes: list,
    });
  }
  if (ungrouped.length > 0) {
    buckets.push({
      id: "group:ungrouped",
      label: "未分组事项",
      tone: "default",
      nodes: ungrouped,
    });
  }
  return buckets;
}

export function loadCustomSavedViews(projectId: string, memberId: string): SavedListView[] {
  if (typeof localStorage === "undefined" || !projectId || !memberId) return [];
  try {
    const raw = localStorage.getItem(`rossy_saved_views_v1:${memberId}:${projectId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedListView[];
    return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
  } catch {
    return [];
  }
}

export function saveCustomSavedViews(
  projectId: string,
  memberId: string,
  views: SavedListView[],
): void {
  if (typeof localStorage === "undefined" || !projectId || !memberId) return;
  try {
    localStorage.setItem(
      `rossy_saved_views_v1:${memberId}:${projectId}`,
      JSON.stringify(views.slice(0, 12)),
    );
  } catch {
    // ignore storage quota errors
  }
}

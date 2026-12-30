import type { EnrichedWorkNode, ProjectSnapshot } from "../types";
import type { ActionGroup } from "./actionQueue.ts";

export function viewKey(snapshot: ProjectSnapshot, member: string, purpose: string) {
  return ["rossy", "view2", snapshot.project.workspaceId ?? snapshot.workspace?.id, snapshot.project.id, member, purpose].join(":");
}
type Camera = { x: number; y: number; zoom: number };
export function readCamera(key: string): Camera | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (value && [value.x, value.y, value.zoom].every(Number.isFinite) && value.zoom > 0 && value.zoom <= 4)
      return { x: value.x, y: value.y, zoom: value.zoom };
  } catch { /* storage unavailable */ }
}
export function saveCamera(key: string, viewport: Camera) {
  try { sessionStorage.setItem(key, JSON.stringify(viewport)); } catch { /* private window */ }
}
function outputs(n: EnrichedWorkNode) {
  return n.artifactRefs.filter(a => a.status !== "draft" && a.status !== "superseded" && a.role !== "working_draft");
}
export const WORKFLOW_VIEW_MODE_KEY = "rossy_workflow_view_mode_v1";
export const OVERVIEW_PILL_DISMISSED_KEY = "rossy_overview_pill_dismissed_v1";

// Exclude rossy_device_settings_v2 because main.tsx calls loadDeviceSettings() on first boot,
// which auto-writes default device settings even for a brand-new empty origin.
const PRIOR_STATE_EXACT_KEYS = [
  "rossy_saved_profiles_v1",
  "rossy_active_profile_id_v1",
  "rossy_canvas_layout_mode_v1",
  "rossy_last_repo_path",
] as const;

const PRIOR_STATE_PREFIXES = [
  "rossy_read_items_v1:",
  "rossy_saved_views_v1:",
  "rossy.onboarding.dismissed.",
  "rossy.welcome.seen.",
] as const;

export function hasPriorRossyLocalState(
  storage: Pick<Storage, "length" | "key" | "getItem"> | undefined,
): boolean {
  if (!storage) return false;
  try {
    for (const k of PRIOR_STATE_EXACT_KEYS) {
      const val = storage.getItem(k);
      if (val && val !== "[]" && val !== "{}") return true;
    }
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && PRIOR_STATE_PREFIXES.some((prefix) => k.startsWith(prefix))) return true;
    }
  } catch { /* storage unavailable */ }
  return false;
}

export function resolveInitialWorkflowViewMode(opts: {
  hasNodeDeepLink: boolean;
  storage?: Pick<Storage, "length" | "key" | "getItem">;
  priorStateHint?: boolean;
}): { mode: "overview" | "map" | "list"; returningUserDefault: boolean } {
  if (opts.hasNodeDeepLink) {
    return { mode: "map", returningUserDefault: false };
  }
  try {
    const saved = opts.storage?.getItem(WORKFLOW_VIEW_MODE_KEY);
    if (saved === "overview" || saved === "map" || saved === "list") {
      return { mode: saved, returningUserDefault: false };
    }
  } catch { /* storage unavailable */ }
  const hasPrior = opts.priorStateHint ?? hasPriorRossyLocalState(opts.storage);
  if (hasPrior) {
    return { mode: "map", returningUserDefault: true };
  }
  return { mode: "overview", returningUserDefault: false };
}

export function branchSummary(members: EnrichedWorkNode[], active: ActionGroup[]) {
  const ids = new Set(members.map(n => n.id));
  const firstBlocker = members.find(n => {
    const { status, waitingOnPredecessorsOnly, isManualOverride } = n.derivedState;
    if (status === "blocked" && waitingOnPredecessorsOnly && !isManualOverride) return false;
    return ["blocked", "needs_clarification", "pending_owner_confirm"].includes(status);
  });
  const pending = active.filter(g => g.items.some(a => ids.has(a.nodeId) ||
    (a.kind === "steward" && a.proposal.relatedNodeIds.some(id => ids.has(id))) ||
    (a.kind === "acceptance" && a.brief.targetNodeIds.some(id => ids.has(id))))).length;
  const latest = members.flatMap(outputs).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  return { firstBlocker, pending, latest };
}

// Store only identifiers and action states. A new heartbeat, drag, edit or read receipt is not a project event.
interface VisitPoint {
  state: string;
  releases: string;
  decisions: string;
  requests: string;
}
export type Visit = Record<string, VisitPoint>;
export type Change = "new" | "status" | "release" | "decision" | "request";
export function visitPoints(s: ProjectSnapshot): Visit {
  const decisions = new Map<string, string[]>();
  const requests = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, id: string, value: string) => {
    const values = map.get(id) ?? [];
    values.push(value);
    map.set(id, values);
  };
  for (const b of s.acceptanceBriefs ?? []) if (b.status !== "draft_dev_review")
    add(decisions, b.sourceNodeId, b.id + "." + b.status);
  for (const p of s.coordinatorProposals ?? []) if (p.status !== "pending")
    for (const id of p.relatedNodeIds) add(decisions, id, p.id + "." + p.status);
  for (const r of s.impactReviews ?? []) if (r.decision === "review" || r.resolution)
    add(decisions, r.nodeId, r.id + "." + (r.resolution ?? r.decision));
  for (const r of s.threadItems ?? []) if (r.request?.blocking && r.request.status !== "resolved")
    add(requests, r.nodeId, r.request.requestId);
  return Object.fromEntries(s.nodes.map(n => [n.id, {
    state: n.derivedState.status,
    releases: outputs(n).map(a => a.id + "." + (a.version ?? 1)).sort().join(","),
    decisions: decisions.get(n.id)?.sort().join(",") ?? "",
    requests: requests.get(n.id)?.sort().join(",") ?? "",
  }]));
}

export function changesSince(previous: Visit | null, current: Visit) {
  const changed = new Map<string, Change[]>();
  if (!previous) return changed;
  for (const [id, point] of Object.entries(current)) {
    const was = previous[id];
    const kinds: Change[] = [];
    if (!was) kinds.push("new");
    else {
      if (point.releases !== was.releases) kinds.push("release");
      if (point.decisions !== was.decisions) kinds.push("decision");
      if (point.requests !== was.requests) kinds.push("request");
      if (point.state !== was.state && [point.state, was.state].some(s =>
        ["blocked", "completed", "needs_clarification", "pending_owner_confirm"].includes(s))) kinds.push("status");
    }
    if (kinds.length) changed.set(id, kinds);
  }
  return changed;
}

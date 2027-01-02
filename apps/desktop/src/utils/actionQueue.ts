import type {
  AcceptanceBrief, AgentDispatchItem, AgentSession, CoordinatorProposal, EnrichedWorkNode,
  GraphChangeSet, PrivateDraft, ProjectSnapshot, ThreadItem, UnifiedElicitation,
} from "../types";
import type { ImpactReview } from "../../../../packages/protocol/src/delivery.ts";
import type { InboxSummary } from "./inbox.ts";

export type InboxQueueTab = "all" | "gate" | "decisions" | "requests" | "waiting" | "later";

export type FlatInboxItem =
  | { kind: "recovery"; queue: "decisions" | "waiting"; key: string; timestamp: string; nodeId: string; session: AgentSession }
  | { kind: "impact"; queue: "gate"; key: string; timestamp: string; nodeId: string; review: ImpactReview }
  | {
      kind: "steward";
      queue: "decisions";
      key: string;
      timestamp: string;
      nodeId: string;
      proposal: CoordinatorProposal;
    }
  | {
      kind: "acceptance";
      queue: "gate";
      key: string;
      timestamp: string;
      nodeId: string;
      brief: AcceptanceBrief;
    }
  | {
      kind: "handoff";
      queue: "gate" | "waiting";
      key: string;
      timestamp: string;
      nodeId: string;
      dispatch: AgentDispatchItem;
    }
  | {
      kind: "draft";
      queue: "gate";
      key: string;
      timestamp: string;
      nodeId: string;
      draft: PrivateDraft;
    }
  | {
      kind: "changeset";
      queue: "gate";
      key: string;
      timestamp: string;
      nodeId: string;
      changeSetId: string;
      cs: GraphChangeSet;
    }
  | {
      kind: "elicitation";
      queue: "decisions";
      key: string;
      timestamp: string;
      nodeId: string;
      elicitation: UnifiedElicitation;
    }
  | {
      kind: "claim";
      queue: "decisions";
      key: string;
      timestamp: string;
      nodeId: string;
      node: EnrichedWorkNode;
    }
  | {
      kind: "request";
      queue: "requests" | "waiting";
      key: string;
      timestamp: string;
      nodeId: string;
      req: ThreadItem;
    };


function actions(snapshot: ProjectSnapshot, currentMemberId: string, summary: InboxSummary) {
  const out: FlatInboxItem[] = [];

  for (const proposal of summary.pendingCoordinatorProposals) {
    const primaryNodeId =
      proposal.actionPayload.steeringTargets?.[0]?.targetNodeId ??
      proposal.relatedNodeIds[0] ??
      "";
    out.push({
      kind: "steward",
      queue: "decisions",
      key: `cprop:${proposal.id}`,
      timestamp: proposal.updatedAt,
      nodeId: primaryNodeId,
      proposal,
    });
  }

  for (const brief of summary.pendingAcceptanceBriefs) {
    out.push({
      kind: "acceptance",
      queue: "gate",
      key: `acc:${brief.id}`,
      timestamp: brief.updatedAt,
      nodeId: brief.sourceNodeId,
      brief,
    });
  }

  for (const dispatch of summary.pendingHandoffDispatches) {
    if (dispatch.targetKind !== "artifact") continue;
    out.push({
      kind: "handoff",
      queue: dispatch.status === "approved_for_agent" ? "waiting" : "gate",
      key: `dsp:${dispatch.id}`,
      timestamp: dispatch.updatedAt,
      nodeId: dispatch.nodeId,
      dispatch,
    });
  }

  for (const draft of summary.pendingDrafts) {
    out.push({
      kind: "draft",
      queue: "gate",
      key: `draft:${draft.id}`,
      timestamp: draft.createdAt,
      nodeId: draft.nodeId,
      draft,
    });
  }

  for (const cs of summary.pendingGraphChangeSets) {
    out.push({
      kind: "changeset",
      queue: "gate",
      key: `cs:${cs.id}`,
      timestamp: cs.updatedAt,
      nodeId: "",
      changeSetId: cs.id,
      cs,
    });
  }

  for (const elicitation of summary.relevantElicitations) {
    out.push({
      kind: "elicitation",
      queue: "decisions",
      key: `el:${elicitation.id}`,
      timestamp: elicitation.createdAt,
      nodeId: elicitation.nodeId,
      elicitation,
    });
  }

  for (const node of summary.pendingClaimNodes) {
    out.push({
      kind: "claim",
      queue: "decisions",
      key: `claim:${node.id}`,
      timestamp: node.updatedAt,
      nodeId: node.id,
      node,
    });
  }

  for (const req of summary.incomingRequests) {
    out.push({
      kind: "request",
      queue: "requests",
      key: `req:${req.id}`,
      timestamp: req.createdAt,
      nodeId: req.nodeId,
      req,
    });
  }

  for (const req of summary.outgoingPendingHandoffs ?? []) {
    out.push({
      kind: "request",
      queue: "waiting",
      key: `req_out:${req.id}`,
      timestamp: req.createdAt,
      nodeId: req.nodeId,
      req,
    });
  }

  const nodes = new Map(snapshot.nodes.map(n => [n.id, n]));
  for (const review of snapshot.impactReviews ?? []) {
    const target = nodes.get(review.nodeId);
    if (!target || !nodes.has(review.sourceNodeId) || review.resolution || review.decision === "keep") continue;
    const mine = review.decision === "unknown" ? review.createdBy === currentMemberId :
      target.ownerMemberIds.includes(currentMemberId) ||
      target.artifactRefs.some(a => a.id === review.outputId && a.uploadedByMemberId === currentMemberId);
    if (mine) out.push({
      kind: "impact", queue: "gate", key: `impact:${review.id}`,
      timestamp: review.createdAt, nodeId: target.id, review,
    });
  }
  for (const session of snapshot.agentSessions ?? []) {
    if (session.memberId !== currentMemberId || !nodes.has(session.nodeId) ||
        !["error", "awaiting_input", "stale"].includes(session.state)) continue;
    const { continuation } = session;
    if (!continuation?.obsolete && (continuation?.status === "manual" || continuation?.receivedAt)) continue;
    out.push({
      kind: "recovery", queue: continuation?.status === "delegated" && !continuation.obsolete ? "waiting" : "decisions",
      key: `session:${session.id}`, timestamp: continuation?.savedAt ?? session.lastHeartbeatAt, nodeId: session.nodeId, session,
    });
  }
  return out;
}

export type Deferred = Record<string, { until: number; signature: string }>;
export interface ActionGroup {
  id: string;
  items: FlatInboxItem[];
  primary: FlatInboxItem;
  signature: string;
  until?: number;
  blocking: boolean;
}

export interface InboxFocus {
  groupId: string;
  itemKey: string;
  index: number;
}

// A live queue can reorder while someone is typing. Follow the selected item
// within its group and use the previous row only if that group disappeared.
export function resolveInboxFocus(shown: ActionGroup[], previous: InboxFocus): InboxFocus {
  const found = shown.findIndex(group => group.id === previous.groupId);
  const index = found >= 0 ? found : Math.max(0, Math.min(previous.index, shown.length - 1));
  const group = shown[index];
  const item = group?.items.find(i => i.key === previous.itemKey) ?? group?.primary;
  return { groupId: group?.id ?? "", itemKey: item?.key ?? "", index };
}

function identity(a: FlatInboxItem): string {
  if (a.kind === "request" && a.req.request) return "request:" + a.req.request.requestId;
  if (a.kind === "elicitation" && a.elicitation.requestId) return "request:" + a.elicitation.requestId;
  if (a.kind === "handoff" && a.dispatch.artifactId) return "release:" + a.dispatch.artifactId;
  if (a.kind === "impact") return (a.review.decision === "unknown" ? "scope:" : "release:") + a.review.artifactId;
  if (a.kind === "steward") {
    // Coalesce handoff_drift Steward advisory proposals into the canonical artifact ledger card.
    if (a.proposal.scenario === "handoff_drift" && a.proposal.actionPayload.artifactId) {
      const prefix =
        a.proposal.actionPayload.driftRole === "unknown_scope_assist" ? "scope:" : "release:";
      return prefix + a.proposal.actionPayload.artifactId;
    }
    if (a.proposal.ticketId) return "ticket:" + a.proposal.ticketId;
  }
  return a.key;
}
function urgency(a: FlatInboxItem) {
  if (a.kind === "request" && a.req.request?.blocking) return 0;
  if (a.kind === "impact") return 1;
  if (a.kind === "handoff" && a.queue === "gate") return 2;
  if (a.kind === "steward" && a.proposal.severity === "urgent") return 3;
  if (a.kind === "recovery" && a.session.state === "error") return 3;
  if (a.queue === "waiting") return 8;
  return a.queue === "decisions" ? 4 : a.queue === "gate" ? 5 : 6;
}
function signature(a: FlatInboxItem) {
  // Avoid waking snoozed sessions on heartbeats or claims on canvas movement.
  if (a.kind === "recovery") return [a.key, a.session.state, a.session.startedAt, a.session.continuation?.status, a.session.continuation?.obsolete];
  if (a.kind === "claim") return [a.key, a.node.pendingOwnerMemberIds];
  if (a.kind === "request") return [a.key, a.req.request?.status, a.req.request?.blocking, a.req.request?.priority];
  if (a.kind === "handoff") return [a.key, a.dispatch.artifactVersion, a.dispatch.status, a.dispatch.releasedAt];
  if (a.kind === "impact") return [a.key, a.review.decision, a.review.artifactId];
  return [a.key, a.timestamp];
}

export function actionGroups(snapshot: ProjectSnapshot | null | undefined, me: string, summary: InboxSummary,
  deferred: Deferred = {}, now = Date.now()): ActionGroup[] {
  if (!snapshot || !me) return [];
  const groups = new Map<string, FlatInboxItem[]>();
  for (const a of actions(snapshot, me, summary)) {
    const id = identity(a);
    const list = groups.get(id) ?? [];
    list.push(a);
    groups.set(id, list);
  }
  const compare = (a: FlatInboxItem, b: FlatInboxItem) => urgency(a) - urgency(b) ||
    b.timestamp.localeCompare(a.timestamp) || a.key.localeCompare(b.key);
  return [...groups].map(([id, items]) => {
    const primary = items.sort(compare)[0];
    const key = JSON.stringify(items.map(signature).sort(([a], [b]) => String(a).localeCompare(String(b))));
    const delay = deferred[id];
    return { id, primary, items, signature: key,
      blocking: items.some(i => i.kind === "request" && i.req.request?.blocking),
      until: delay?.signature === key && delay.until > now && primary.queue !== "waiting" ? delay.until : undefined };
  }).sort((a, b) => compare(a.primary, b.primary));
}

/** Only count observable blockers. Never treat a consent or reply as completing its whole node. */
export function relatedBranches(snapshot: ProjectSnapshot, group: ActionGroup) {
  const requestIds = new Set(group.items.flatMap(a => a.kind === "request" && a.req.request ?
    [a.req.request.requestId] : []));
  const questions = new Set(group.items.flatMap(a => a.kind === "elicitation" ? [a.elicitation.id] : []));
  const ids = new Set(group.items.flatMap(a => a.kind === "steward" ? a.proposal.relatedNodeIds :
    a.kind === "acceptance" ? [a.nodeId, ...a.brief.targetNodeIds] : [a.nodeId]));
  const nodes = new Map(snapshot.nodes.map(n => [n.id, n]));
  const blockers = new Map<string, number>();
  for (const { nodeId, request } of snapshot.threadItems) {
    if (request?.blocking && request.status !== "resolved" && !requestIds.has(request.requestId))
      blockers.set(nodeId, (blockers.get(nodeId) ?? 0) + 1);
  }
  return snapshot.nodes.filter(n => ids.has(n.id) || n.dependsOn.some(dep => ids.has(dep)) ||
    (n.originRequestId && requestIds.has(n.originRequestId))).map(node => {
    const state = node.derivedState;
    const dependencies = (state.unmetDependencyIds ?? node.dependsOn.filter(id => nodes.get(id)?.derivedState.status !== "completed"))
      .map(id => nodes.get(id)?.title);
    const remaining = (blockers.get(node.id) ?? 0) +
      (state.openElicitationIds ?? []).filter(id => !questions.has(id)).length;
    const blocked = state.status === "blocked" && (!state.waitingOnPredecessorsOnly || dependencies.length === 0);
    const complete = state.status === "completed";
    const clear = !complete && !blocked && !remaining && !dependencies.length && ids.has(node.id) &&
      group.blocking && !group.items.some(a => a.kind === "request" && a.req.request?.requiresBusinessAcceptance);
    return { node, dependencies, remaining, blocked, complete, clear };
  }).sort((a, b) => Number(b.clear) - Number(a.clear) || Number(a.complete) - Number(b.complete));
}

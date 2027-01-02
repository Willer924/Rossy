import type {
  AcceptanceBrief,
  AgentDispatchItem,
  ArtifactRef,
  CoordinatorProposal,
  EnrichedWorkNode,
  ProjectSnapshot,
} from "../types.ts";
import { resolveNodeAccountability } from "../../../../packages/protocol/src/permissions.ts";
import { selectLatestActiveArtifacts } from "./handoff.ts";

export type ReceiptState = "current" | "queued" | "older" | "signed" | "pending" | "dismissed" | "unknown";
export interface Delivery {
  referenceOnly?: boolean;
  pendingImpactCount?: number;
  unknownImpactCount?: number;
  id: string;
  source: EnrichedWorkNode;
  target?: EnrichedWorkNode;
  memberId: string;
  artifact: ArtifactRef;
  revisions: ArtifactRef[];
  dispatch?: AgentDispatchItem;
  agentVersion?: number;
  agentName?: string;
  signedVersion?: number;
  status: ReceiptState;
}

function receipt(
  revisions: ArtifactRef[],
  latest: ArtifactRef,
  memberId: string,
  dispatch?: AgentDispatchItem,
) {
  const agentRead = revisions.flatMap(r => r.agentReadBy?.[memberId] ?? [])
    .sort((a, b) => b.version - a.version || b.readAt.localeCompare(a.readAt))[0];
  const signedVersion = revisions.flatMap(r => r.acknowledgedBy?.[memberId]?.version ?? [])
    .sort((a, b) => b - a)[0];
  const version = latest.version ?? 1;
  const consumed = dispatch?.status === "consumed_by_agent";
  const agentVersion = consumed ? version : agentRead?.version;
  const agentName = consumed ? dispatch.consumedByAgentName ?? agentRead?.agentName : agentRead?.agentName;
  let status: ReceiptState = "unknown";
  if (agentVersion === version) status = "current";
  else if (dispatch?.status === "approved_for_agent") status = "queued";
  else if (agentVersion && agentVersion < version) status = "older";
  else if (signedVersion === version) status = "signed";
  else if (dispatch?.status === "awaiting_consent") status = "pending";
  else if (dispatch?.status === "dismissed") status = "dismissed";
  return { agentVersion, agentName, signedVersion, status };
}

export function isMyConsent(item: Delivery, me: string) {
  return item.memberId === me && item.dispatch?.status === "awaiting_consent" && item.status !== "current";
}

export function canReviewProposal(snapshot: ProjectSnapshot, item: CoordinatorProposal, me: string) {
  if (item.actionPayload.driftRole === "unknown_scope_assist") {
    return item.targetMemberIds.includes(me);
  }
  return snapshot.project.adminMemberIds?.includes(me)
    || snapshot.members.some(m => m.id === me && m.workspaceRole === "admin")
    || item.targetMemberIds.includes(me)
    || snapshot.nodes.some(n => item.relatedNodeIds.includes(n.id) && n.ownerMemberIds.includes(me));
}

export function myAcceptance(item: AcceptanceBrief, me: string) {
  return !item.superseded && item.status === "awaiting_acceptance" &&
    (!item.reviewerMemberIds.length || item.reviewerMemberIds.includes(me));
}

// Versions are numbered across a node, but only a newer checklist for the
// same request can replace its retest action. Old servers omitted the request
// ID when retesting a closed request, so also recognize a direct successor.
export function latestAcceptanceInScope(brief: AcceptanceBrief, briefs: readonly AcceptanceBrief[]) {
  let latest = brief;
  for (const entry of briefs) {
    if (entry.sourceNodeId !== brief.sourceNodeId || entry.version <= latest.version) continue;
    if ((entry.businessRequestId ?? null) === (brief.businessRequestId ?? null) ||
        (!entry.businessRequestId && entry.checklist[0]?.previous?.briefId === brief.id)) {
      latest = entry;
    }
  }
  return latest;
}

export function overviewData(snapshot: ProjectSnapshot, nodes: EnrichedWorkNode[], me: string) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const downstream = new Map(nodes.map(n => [n.id, [] as EnrichedWorkNode[]]));
  for (const n of nodes) {
    for (const dep of n.dependsOn) downstream.get(dep)?.push(n);
  }
  const dispatches = new Map<string, Map<string, AgentDispatchItem>>();
  for (const d of snapshot.agentDispatches ?? []) {
    if (d.targetKind !== "artifact" || !d.artifactId) continue;
    const items = dispatches.get(d.artifactId) ?? new Map<string, AgentDispatchItem>();
    const prev = items.get(d.recipientMemberId);
    if (!prev || prev.updatedAt < d.updatedAt) items.set(d.recipientMemberId, d);
    dispatches.set(d.artifactId, items);
  }

  const deliveries: Delivery[] = [];
  // Count outputs once irrespective of how many owners or personal Agents read them.
  const pendingImpacts = new Map<string, "unknown" | "review">();
  for (const source of nodes) {
    const published = source.artifactRefs.filter(a => a.role !== "working_draft" && a.status !== "draft" &&
      (a.role !== "reference" || a.handoffToMemberIds?.length || dispatches.has(a.id) ||
        snapshot.impactReviews?.some(r =>
          r.sourceNodeId === source.id && r.artifactId === a.id && !r.resolution && (r.decision === "review" || r.decision === "unknown"))));
    const dependents = downstream.get(source.id)!;
    for (const artifact of selectLatestActiveArtifacts(published)) {
      if (artifact.status === "superseded") continue;
      const key = artifact.logicalKey ?? artifact.title;
      const revisions = published.filter(a => (a.logicalKey ?? a.title) === key);
      const unresolvedImpacts = (snapshot.impactReviews ?? []).filter(r =>
        r.sourceNodeId === source.id && r.artifactId === artifact.id && !r.resolution &&
        (r.decision === "review" || r.decision === "unknown"));
      for (const review of unresolvedImpacts) {
        if (review.decision !== "keep") pendingImpacts.set(review.id, review.decision);
      }
      const targets = new Map<string, EnrichedWorkNode[]>();
      const monitored = new Set<string>();
      for (const n of dependents) {
        const review = !artifact.impactScoped || snapshot.impactReviews?.some(r =>
          r.artifactId === artifact.id && r.nodeId === n.id && r.decision === "review" && r.resolution !== "superseded");
        const unknownImpact = unresolvedImpacts.some(r => r.nodeId === n.id && r.decision === "unknown");
        const declared = snapshot.deliveryReferences?.some(r => r.sourceNodeId === source.id &&
          r.nodeId === n.id && revisions.some(v=>v.id === r.artifactId));
        if (!review && !unknownImpact && !declared) continue;
        for (const id of new Set([...n.ownerMemberIds, ...(n.pendingOwnerMemberIds ?? [])])) {
          if (id === artifact.uploadedByMemberId) continue;
          if (review) monitored.add(id);
          targets.set(id, [...(targets.get(id) ?? []), n]);
        }
      }
      // A receipt is scoped to a member and an artifact version, never to an entire branch.
      const records = dispatches.get(artifact.id);
      const recipients = new Set([
        ...targets.keys(), ...(artifact.handoffToMemberIds ?? []),
        ...Object.keys(artifact.acknowledgedBy ?? {}), ...Object.keys(artifact.agentReadBy ?? {}),
        ...(records?.keys() ?? []),
      ]);
      const beforeCount = deliveries.length;
      for (const memberId of recipients) {
        const found = records?.get(memberId);
        const dispatch = found && found.sourceNodeId === source.id &&
          (found.artifactVersion ?? artifact.version ?? 1) === (artifact.version ?? 1) ? found : undefined;
        const possible = targets.get(memberId) ?? [];
        const target = dispatch ? byId.get(dispatch.nodeId) : possible.length === 1 ? possible[0] : undefined;
        if (dispatch && !target) continue;
        const memberImpacts = unresolvedImpacts.filter(r =>
          possible.some(n => n.id === r.nodeId) || (target && r.nodeId === target.id));
        deliveries.push({
          // Keep the open panel anchored to the document when a new revision arrives.
          id: JSON.stringify([source.id, key, memberId]),
          referenceOnly: !!artifact.impactScoped && !monitored.has(memberId) && !dispatch,
          ...(memberImpacts.length ? {
            pendingImpactCount: memberImpacts.length,
            unknownImpactCount: memberImpacts.filter(r => r.decision === "unknown").length,
          } : {}),
          source, artifact, revisions, memberId, dispatch,
          target: target?.id === source.id ? undefined : target,
          ...receipt(revisions, artifact, memberId, dispatch),
        });
      }
      // Ensure unresolved impact reviews (including decision="unknown" on unowned/self-owned downstream)
      // always surface in the versions dataset so VersionWorkspace remains reachable.
      if (deliveries.length === beforeCount && unresolvedImpacts.length > 0) {
        const anchorMemberId =
          unresolvedImpacts[0]!.createdBy ||
          artifact.uploadedByMemberId ||
          resolveNodeAccountability(source).primaryOwnerId ||
          me;
        const firstTarget = byId.get(unresolvedImpacts[0]!.nodeId);
        deliveries.push({
          id: JSON.stringify([source.id, key, anchorMemberId]),
          referenceOnly: true,
          pendingImpactCount: unresolvedImpacts.length,
          unknownImpactCount: unresolvedImpacts.filter(r => r.decision === "unknown").length,
          source, artifact, revisions, memberId: anchorMemberId,
          target: firstTarget && firstTarget.id !== source.id ? firstTarget : undefined,
          ...receipt(revisions, artifact, anchorMemberId),
        });
      }
    }
  }
  deliveries.sort((a, b) =>
    Number(isMyConsent(b, me)) - Number(isMyConsent(a, me))
      || Number(b.memberId === me) - Number(a.memberId === me)
      || b.artifact.updatedAt.localeCompare(a.artifact.updatedAt) || a.id.localeCompare(b.id));
  const briefs = (snapshot.acceptanceBriefs ?? [])
    .filter(b => byId.has(b.sourceNodeId) || b.targetNodeIds.some(id => byId.has(id)))
    .sort((a, b) => Number(!!a.superseded) - Number(!!b.superseded)
      || Number(myAcceptance(b, me)) - Number(myAcceptance(a, me))
      || Number(b.status === "awaiting_acceptance") - Number(a.status === "awaiting_acceptance")
      || b.updatedAt.localeCompare(a.updatedAt));
  const proposals = (snapshot.coordinatorProposals ?? [])
    .filter(p => {
      if (p.actionPayload.driftRole === "unknown_scope_assist" && !p.targetMemberIds.includes(me)) {
        return false;
      }
      return (!p.relatedNodeIds.length && nodes.length === snapshot.nodes.length)
        || p.relatedNodeIds.some(id => byId.has(id));
    })
    .sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending")
      || Number(b.targetMemberIds.includes(me)) - Number(a.targetMemberIds.includes(me))
      || b.updatedAt.localeCompare(a.updatedAt));

  const complete = nodes.filter(n => n.derivedState.status === "completed").length;
  const joins = nodes.filter(n => n.dependsOn.length > 1 && !downstream.get(n.id)?.length);
  const join = joins.length === 1 && joins[0].dependsOn.every(id => byId.has(id)) ? joins[0] : undefined;
  const ready = join?.dependsOn.filter(id => byId.get(id)?.derivedState.status === "completed").length ?? 0;
  const unknownCount = [...pendingImpacts.values()].filter(decision => decision === "unknown").length;
  return { byId, deliveries: deliveries.filter(d => !d.referenceOnly), versions: deliveries, briefs, proposals, complete, join, ready,
    reviewCount: pendingImpacts.size - unknownCount, unknownCount };
}

export type OverviewData = ReturnType<typeof overviewData>;

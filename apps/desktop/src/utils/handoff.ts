import type {
  AgentDispatchItem,
  AgentDispatchStatus,
  ArtifactAgentReadRecord,
  ArtifactRef,
  EnrichedWorkNode,
  ProjectSnapshot,
} from "../types.ts";

export interface UpstreamHandoffEntry {
  sourceNode: EnrichedWorkNode;
  artifact: ArtifactRef;
  version: number;
  logicalKey: string;
  acknowledgedByMe: boolean;
  priorAckVersion: number | null;
  hasNewerVersionSinceAck: boolean;
  agentReadByMe: ArtifactAgentReadRecord | null;
  dispatchId: string | null;
  dispatchStatus: AgentDispatchStatus | null;
  consumedByAgentName: string | null;
}

export function selectLatestActiveArtifacts(artifacts: ArtifactRef[]): ArtifactRef[] {
  const byKey = new Map<string, ArtifactRef[]>();
  for (const art of artifacts) {
    const key = art.logicalKey ?? art.title;
    const list = byKey.get(key) ?? [];
    list.push(art);
    byKey.set(key, list);
  }
  const latest: ArtifactRef[] = [];
  for (const [, revisions] of byKey) {
    const active = revisions.filter((a) => a.status !== "superseded");
    const chosen = (active.length > 0 ? active : revisions).sort(
      (a, b) => (b.version ?? 1) - (a.version ?? 1) || b.updatedAt.localeCompare(a.updatedAt),
    )[0];
    if (chosen) latest.push(chosen);
  }
  return latest.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function selectUpstreamHandoffArtifacts(
  snapshot: ProjectSnapshot,
  node: EnrichedWorkNode,
  viewerMemberId: string,
): UpstreamHandoffEntry[] {
  const nodeById = new Map(snapshot.nodes.map((n) => [n.id, n]));
  const dispatchByArtifactId = new Map<string, AgentDispatchItem>();
  for (const d of snapshot.agentDispatches ?? []) {
    if (d.targetKind === "artifact" && d.artifactId && d.recipientMemberId === viewerMemberId) {
      if (!dispatchByArtifactId.has(d.artifactId)) {
        dispatchByArtifactId.set(d.artifactId, d);
      }
    }
  }
  const entries: UpstreamHandoffEntry[] = [];

  for (const depId of node.dependsOn) {
    const upstream = nodeById.get(depId);
    if (!upstream) continue;
    const byKey = new Map<string, ArtifactRef[]>();
    for (const art of upstream.artifactRefs) {
      if (art.role === "working_draft" || art.status === "draft") continue;
      const key = art.logicalKey ?? art.title;
      const list = byKey.get(key) ?? [];
      list.push(art);
      byKey.set(key, list);
    }
    for (const [logicalKey, revisions] of byKey) {
      const active = revisions.filter((a) => a.status !== "superseded");
      const latest = (active.length > 0 ? active : revisions).sort(
        (a, b) => (b.version ?? 1) - (a.version ?? 1) || b.updatedAt.localeCompare(a.updatedAt),
      )[0];
      if (!latest) continue;
      const version = latest.version ?? 1;
      const acknowledgedByMe = Boolean(latest.acknowledgedBy?.[viewerMemberId]);
      const agentReadByMe = latest.agentReadBy?.[viewerMemberId] ?? null;
      const dispatch = dispatchByArtifactId.get(latest.id) ?? null;
      let priorAckVersion: number | null = null;
      for (const rev of revisions) {
        if (rev.id === latest.id) continue;
        const rec = rev.acknowledgedBy?.[viewerMemberId];
        if (rec && (priorAckVersion === null || rec.version > priorAckVersion)) {
          priorAckVersion = rec.version;
        }
      }
      entries.push({
        sourceNode: upstream,
        artifact: latest,
        version,
        logicalKey,
        acknowledgedByMe,
        priorAckVersion,
        hasNewerVersionSinceAck: Boolean(
          priorAckVersion !== null && priorAckVersion < version && !acknowledgedByMe,
        ),
        agentReadByMe,
        dispatchId: dispatch?.id ?? null,
        dispatchStatus: dispatch?.status ?? null,
        consumedByAgentName:
          agentReadByMe?.agentName ?? dispatch?.consumedByAgentName ?? null,
      });
    }
  }

  return entries.sort((a, b) => {
    const aNeedsAttention = !a.acknowledgedByMe && !a.agentReadByMe ? 1 : 0;
    const bNeedsAttention = !b.acknowledgedByMe && !b.agentReadByMe ? 1 : 0;
    if (aNeedsAttention !== bNeedsAttention) return bNeedsAttention - aNeedsAttention;
    return b.artifact.updatedAt.localeCompare(a.artifact.updatedAt);
  });
}

export function selectPendingConsentDispatches(
  snapshot: ProjectSnapshot | null | undefined,
  viewerMemberId: string,
): AgentDispatchItem[] {
  if (!snapshot) return [];
  return (snapshot.agentDispatches ?? [])
    .filter(
      (d) =>
        d.recipientMemberId === viewerMemberId &&
        (d.status === "awaiting_consent" || d.status === "approved_for_agent"),
    )
    .sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === "awaiting_consent" ? -1 : 1;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
}

export function buildAgentReadArtifactPrompt(input: {
  sourceNodeTitle: string;
  targetNodeTitle: string;
  artifact: ArtifactRef;
}): string {
  const versionLabel = `v${input.artifact.version ?? 1}`;
  return `请通过 Rossy MCP 调用 rossy_read_artifact(artifactId="${input.artifact.id}") 读取上游节点 ${input.sourceNodeTitle} 交接的文档 ${input.artifact.title}（${versionLabel}），并结合该文档推进当前任务 ${input.targetNodeTitle}。`;
}

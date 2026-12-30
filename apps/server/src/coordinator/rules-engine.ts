import {
  deriveAgentSessionState,
  deriveNodeStatus,
  getAllParentIds,
  mergeVisibilityScopes,
  normalizeArtifactLogicalKey,
  patternsMayOverlap,
  resolveNodeAccountability,
  type ArtifactRef,
  type CoordinatorScopeSuggestion,
  type CoordinatorVisibilityScope,
  type DerivedNodeState,
  type HandoffDriftRole,
  type InferredNodeStatus,
  type PrivateDraft,
  type ThreadItem,
  type UnifiedElicitation,
  type WorktreeSnapshot,
} from "../../../../packages/protocol/src/index.ts";
import type { RossyStore, StoredWorkNode } from "../store.ts";
import { computeUnifiedTextDiff } from "./diff.ts";
import type { CandidateProposalDraft } from "./post-validator.ts";

export interface HandoffDriftWakeup {
  sourceNode: StoredWorkNode;
  logicalKey: string;
  prevArtifact: ArtifactRef;
  nextArtifact: ArtifactRef;
  driftRole: HandoffDriftRole;
  linkedImpactReviewIds: string[];
  publisherMemberId?: string;
  requestedMemberIds: string[];
  impactedDownstreamNodes: StoredWorkNode[];
  allowedNodeIds: Set<string>;
  visibilityScope: CoordinatorVisibilityScope;
  triggerSummary: string;
  initialPrompt: string;
  /** Optional: undefined in free-doc mode when no downstream node has an active old-version AgentSession (prevents double cards). */
  fallbackDraft?: CandidateProposalDraft;
}

export interface PlanAlignmentWakeup {
  triggerNode: StoredWorkNode;
  candidatePeerNodes: StoredWorkNode[];
  deterministicFileOverlaps: Array<{
    peerNodeId: string;
    peerTitle: string;
    peerOwnerIds: string[];
    triggerPattern: string;
    peerPattern: string;
  }>;
  allowedNodeIds: Set<string>;
  visibilityScope: CoordinatorVisibilityScope;
  triggerSummary: string;
  initialPrompt: string;
  /** Mode 0 fallback is ONLY emitted when deterministic file/lease overlaps exist. */
  fallbackDraft?: CandidateProposalDraft;
}

export interface BlockerCascadeCandidate {
  rootNode: StoredWorkNode;
  impactedNodes: StoredWorkNode[];
  blastScore: number;
  stalledHours: number;
  visibilityScope: CoordinatorVisibilityScope;
  allowedNodeIds: Set<string>;
  draft: CandidateProposalDraft;
}

/**
 * Checks whether two nodes can safely be co-inspected without crossing incompatible `group_only` boundaries.
 */
export function areNodesVisibilityCompatible(a: StoredWorkNode, b: StoredWorkNode): boolean {
  const aPriv = a.groupVisibility === "group_only";
  const bPriv = b.groupVisibility === "group_only";
  if (!aPriv && !bPriv) return true;
  if (aPriv && !bPriv) return true; // resulting proposal inherits a's group_only scope
  if (!aPriv && bPriv) return true; // resulting proposal inherits b's group_only scope
  // Both are group_only: they must share at least one group
  const aGroups = new Set(a.groupIds ?? []);
  return (b.groupIds ?? []).some((gid) => aGroups.has(gid));
}

function buildAllowedNodeSetForTrigger(
  triggerNode: StoredWorkNode,
  allNodes: StoredWorkNode[],
): Set<string> {
  const allowed = new Set<string>();
  const isTriggerPriv = triggerNode.groupVisibility === "group_only";
  const triggerGroups = new Set(triggerNode.groupIds ?? []);
  for (const n of allNodes) {
    if (n.groupVisibility !== "group_only") {
      allowed.add(n.id);
      continue;
    }
    if (!isTriggerPriv) {
      // Do NOT let a public trigger pull unrelated group_only nodes into context!
      continue;
    }
    if ((n.groupIds ?? []).some((gid) => triggerGroups.has(gid))) {
      allowed.add(n.id);
    }
  }
  allowed.add(triggerNode.id);
  return allowed;
}

function readArtifactPlaintext(store: RossyStore, art: ArtifactRef): string {
  const blob = store.getArtifactBlob(art.id);
  if (blob) {
    const isText =
      blob.meta.mimeType.startsWith("text/") ||
      blob.meta.mimeType.includes("json") ||
      /\.(md|txt|csv|json)$/i.test(blob.meta.fileName);
    if (isText) return blob.buffer.toString("utf8");
  }
  return art.previewText ?? art.summary ?? "";
}

/**
 * Layer 0 Wake-Up Gate for Scenario A (`handoff_drift`):
 * Unified boundary with `DeliveryService (ImpactReview)`:
 * - `keep` branches are strictly muted (excluded from `allowedNodeIds` and downstream list).
 * - Unresolved `unknown` ImpactReviews wake Steward in publisher-only `unknown_scope_assist` mode.
 * - `impactScoped` releases with no `unknown` wake Steward ONLY when a `review` downstream has an active AgentSession.
 * - Free-form releases (no ImpactReviews) omit `fallbackDraft` unless an active downstream AgentSession exists,
 *   eliminating duplicate rules-engine cards alongside `AgentDispatchItem`.
 */
export function evaluateHandoffDriftWakeup(
  store: RossyStore,
  projectId: string,
  sourceNodeId: string,
  artifactId: string,
  options?: { roleFilter?: "unknown_scope_assist" | "session_steering" },
): HandoffDriftWakeup | null {
  const allNodes = store.listNodes(projectId);
  const sourceNode = allNodes.find((n) => n.id === sourceNodeId);
  if (!sourceNode) return null;

  const nextArtifact = sourceNode.artifactRefs.find((a) => a.id === artifactId);
  if (!nextArtifact) return null;
  if (nextArtifact.role === "working_draft" || nextArtifact.status === "draft") return null;

  const nextVer = nextArtifact.version ?? 1;
  if (nextVer < 2) return null;

  const logicalKey = normalizeArtifactLogicalKey(nextArtifact.logicalKey, nextArtifact.title);
  const priorCandidates = sourceNode.artifactRefs
    .filter((a) => {
      if (a.id === nextArtifact.id) return false;
      if (a.role === "working_draft" || a.status === "draft") return false;
      const k = normalizeArtifactLogicalKey(a.logicalKey, a.title);
      return k === logicalKey && (a.version ?? 1) < nextVer;
    })
    .sort((a, b) => (b.version ?? 1) - (a.version ?? 1));

  const prevArtifact = priorCandidates[0];
  if (!prevArtifact) return null;

  // Quick zero-cost check: if text blobs are identical or pure whitespace-only, don't wake LLM!
  const oldText = readArtifactPlaintext(store, prevArtifact);
  const newText = readArtifactPlaintext(store, nextArtifact);
  const quickDiff =
    oldText && newText
      ? computeUnifiedTextDiff(oldText, newText, { contextLines: 1, maxChars: 600 })
      : null;
  if (quickDiff && (!quickDiff.hasChanges || quickDiff.whitespaceOnly)) {
    return null;
  }

  const baseAllowedNodeIds = buildAllowedNodeSetForTrigger(sourceNode, allNodes);
  const sessions = store.listProjectAgentSessions(projectId);
  const nowMs = Date.now();
  const activeSessionNodeIds = new Set(
    sessions
      .filter((s) => {
        const st = deriveAgentSessionState(s, nowMs);
        return st === "active" || st === "pending" || st === "awaiting_input";
      })
      .map((s) => s.nodeId),
  );

  const openReviews = store
    .listImpactReviews(projectId)
    .filter((r) => r.artifactId === nextArtifact.id && !r.resolution);
  const allReviewsForArtifact = store
    .listImpactReviews(projectId)
    .filter((r) => r.artifactId === nextArtifact.id);
  const hasLedgerRows = allReviewsForArtifact.length > 0 || Boolean(nextArtifact.impactScoped);

  const unknownReviews = openReviews.filter((r) => r.decision === "unknown");
  const reviewRows = openReviews.filter((r) => r.decision === "review");
  const keepOnlyNodeIds = new Set<string>();
  if (hasLedgerRows) {
    for (const r of allReviewsForArtifact) {
      if (r.decision === "keep" && !openReviews.some((o) => o.nodeId === r.nodeId && o.decision !== "keep")) {
        keepOnlyNodeIds.add(r.nodeId);
      }
    }
  }

  // Hard mute rule: `keep` branches are never exposed to Steward context.
  const allowedNodeIds = new Set(
    Array.from(baseAllowedNodeIds).filter((id) => !keepOnlyNodeIds.has(id)),
  );

  const prevVer = prevArtifact.version ?? 1;
  const publisherMemberId =
    unknownReviews[0]?.createdBy ??
    nextArtifact.uploadedByMemberId ??
    resolveNodeAccountability(sourceNode).primaryOwnerId;

  // Mode 1: Unresolved `unknown` rows exist -> publisher-only scope assistance.
  if (
    options?.roleFilter !== "session_steering" &&
    unknownReviews.length > 0 &&
    publisherMemberId
  ) {
    const unknownNodeIds = new Set(unknownReviews.map((r) => r.nodeId));
    const unknownNodes = allNodes.filter((n) => unknownNodeIds.has(n.id) && allowedNodeIds.has(n.id));
    if (unknownNodes.length === 0) return null;

    const visibilityScope = mergeVisibilityScopes([sourceNode, ...unknownNodes]);
    const linkedImpactReviewIds = unknownReviews.map((r) => r.id);
    const diffSnippet =
      quickDiff?.diffText?.split("\n").find((l) => l.startsWith("+") || l.startsWith("-"))?.slice(0, 180) ||
      nextArtifact.summary ||
      `${nextArtifact.title} v${prevVer} -> v${nextVer}`;
    const scopeSuggestions: CoordinatorScopeSuggestion[] = unknownReviews.map((r) => {
      const targetNode = unknownNodes.find((n) => n.id === r.nodeId);
      return {
        impactReviewId: r.id,
        nodeId: r.nodeId,
        ...(r.outputId ? { outputId: r.outputId } : {}),
        suggestedDecision: "review",
        rationale: `文档“${nextArtifact.title}”发生实质变更，下游节点“${targetNode?.title ?? r.nodeId}”尚未登记完整规则引用，建议核对后决定复核或保留。`,
        quote: diffSnippet,
      };
    });

    const triggerSummary = `文档“${nextArtifact.title}”升至 v${nextVer}，有 ${unknownReviews.length} 项未明范围待发布者确认`;
    const initialPrompt = [
      `事件触发：上游节点 ${sourceNode.id}（“${sourceNode.title}”）的文档“${nextArtifact.title}”（logicalKey="${logicalKey}"）从 v${prevVer} 更新到 v${nextVer}（artifactId=${nextArtifact.id}）。`,
      `当前有 ${unknownReviews.length} 条范围待确认（unknown）的下游节点：${unknownNodes.map((n) => `${n.id}（${n.title}）`).join("、")}。`,
      `请注意：本建议仅展示给发布者 ${publisherMemberId} 用于辅助判断范围，严禁通知已被判定为 keep 的下游分支。`,
      `请先调用 inspect_artifact_diff(sourceNodeId="${sourceNode.id}", logicalKey="${logicalKey}", fromVersion=${prevVer}, toVersion=${nextVer}) 检查精确变更并给出简明范围建议，若仅排版则调用 finish_noop。`,
    ].join("\n");

    const fallbackDraft: CandidateProposalDraft = {
      scenario: "handoff_drift",
      kind: "steering_suggestion",
      severity: "info",
      title: `范围预判：“${nextArtifact.title}” v${nextVer} 有 ${unknownReviews.length} 项待确认`,
      rationale: `文档“${nextArtifact.title}”从 v${prevVer} 升至 v${nextVer} 且包含实质内容变更，以下直接下游缺少完整规则引用（unknown），请由发布者确认是否需要复核。`,
      confidence: 0.84,
      targetMemberIds: [publisherMemberId],
      relatedNodeIds: [sourceNode.id, ...unknownNodes.map((n) => n.id)],
      evidence: [
        {
          sourceKind: "artifact_diff",
          sourceId: nextArtifact.id,
          label: `${nextArtifact.title} v${prevVer} -> v${nextVer}`,
          quote: diffSnippet,
        },
      ],
      actionPayload: {
        sourceNodeId: sourceNode.id,
        artifactId: nextArtifact.id,
        artifactVersion: nextVer,
        logicalKey,
        driftRole: "unknown_scope_assist",
        linkedImpactReviewIds,
        scopeSuggestions,
      },
    };

    return {
      sourceNode,
      logicalKey,
      prevArtifact,
      nextArtifact,
      driftRole: "unknown_scope_assist",
      linkedImpactReviewIds,
      publisherMemberId,
      requestedMemberIds: [publisherMemberId],
      impactedDownstreamNodes: unknownNodes,
      allowedNodeIds,
      visibilityScope,
      triggerSummary,
      initialPrompt,
      fallbackDraft,
    };
  }

  if (options?.roleFilter === "unknown_scope_assist") {
    return null;
  }

  // Mode 2: Rule-scoped release -> wake ONLY for `review` branches with active AgentSession.
  // All-keep / formattingOnly / idle-review releases are muted at 0 tokens.
  let downstreamNodes: StoredWorkNode[];
  let linkedImpactReviewIds: string[] = [];
  if (hasLedgerRows) {
    const reviewNodeIds = new Set(reviewRows.map((r) => r.nodeId));
    downstreamNodes = allNodes.filter(
      (n) => allowedNodeIds.has(n.id) && reviewNodeIds.has(n.id) && activeSessionNodeIds.has(n.id),
    );
    if (downstreamNodes.length === 0) return null;
    linkedImpactReviewIds = reviewRows
      .filter((r) => downstreamNodes.some((n) => n.id === r.nodeId))
      .map((r) => r.id);
  } else {
    // Mode 3: Free-form release (no rules/references).
    downstreamNodes = allNodes.filter((n) => {
      if (!allowedNodeIds.has(n.id)) return false;
      if (!n.dependsOn.includes(sourceNode.id)) return false;
      const owners = resolveNodeAccountability(n).deliveryOwnerIds;
      const hasActiveSession = activeSessionNodeIds.has(n.id);
      const hasPriorRead = owners.some(
        (mid) =>
          Boolean(prevArtifact.acknowledgedBy?.[mid]) ||
          Boolean(prevArtifact.agentReadBy?.[mid]),
      );
      return hasActiveSession || hasPriorRead || owners.length > 0;
    });
    if (downstreamNodes.length === 0) return null;
  }

  const activeDownstreamNodes = downstreamNodes.filter((n) => activeSessionNodeIds.has(n.id));
  const visibilityScope = mergeVisibilityScopes([sourceNode, ...downstreamNodes]);
  const triggerSummary = `上游节点“${sourceNode.title}”交接文档“${nextArtifact.title}”由 v${prevVer} 升级至 v${nextVer}，波及 ${downstreamNodes.length} 个下游节点`;

  const initialPrompt = [
    `事件触发：上游节点 ${sourceNode.id}（“${sourceNode.title}”）的交接文档“${nextArtifact.title}”（logicalKey="${logicalKey}"）刚从 v${prevVer} 更新到 v${nextVer}（新 artifactId=${nextArtifact.id}）。`,
    `已知下游依赖节点 ID：${downstreamNodes.map((n) => `${n.id}（${n.title}）`).join("、")}。`,
    `请先调用 inspect_artifact_diff(sourceNodeId="${sourceNode.id}", logicalKey="${logicalKey}", fromVersion=${prevVer}, toVersion=${nextVer}) 查看精确变更，再决定是否需要调用 inspect_downstream_nodes 评估真实影响，最后给出终结裁决。`,
  ].join("\n");

  // Rules-only fallback ONLY emits a steering proposal when at least one downstream node has an active AgentSession.
  // Otherwise HandoffService's AgentDispatchItem already handles consent cleanly (no duplicate cards).
  const fallbackTargets = activeDownstreamNodes.flatMap((dn) => {
    const owners = resolveNodeAccountability(dn).deliveryOwnerIds;
    const activeSessionsOnNode = sessions.filter(
      (s) =>
        s.nodeId === dn.id &&
        ["active", "pending", "awaiting_input"].includes(deriveAgentSessionState(s, nowMs)),
    );
    const targetMembers = Array.from(
      new Set([
        ...activeSessionsOnNode.map((s) => s.memberId).filter((id) => owners.includes(id)),
        ...owners,
      ]),
    );
    return targetMembers.map((targetMemberId) => {
      const sess = activeSessionsOnNode.find((s) => s.memberId === targetMemberId);
      return {
        targetNodeId: dn.id,
        targetMemberId,
        ...(sess ? { targetAgentId: sess.agentId } : {}),
        suggestedSteeringBody: `上游节点“${sourceNode.title}”的交接文档“${nextArtifact.title}”已更新至 v${nextVer}（${nextArtifact.summary || "请重新读取最新正文"}），请先调用 rossy_read_artifact("${nextArtifact.id}") 核对最新约定后再继续当前工作。`,
        priority: "normal" as const,
        artifactId: nextArtifact.id,
        artifactVersion: nextVer,
      };
    });
  });

  const fallbackDraft: CandidateProposalDraft | undefined =
    fallbackTargets.length > 0
      ? {
          scenario: "handoff_drift",
          kind: "steering_suggestion",
          severity: "warn",
          title: `运行中会话纠偏：“${nextArtifact.title}”已升至 v${nextVer}`,
          rationale: `上游节点“${sourceNode.title}”已发布 v${nextVer}，当前有 ${activeDownstreamNodes.length} 个下游节点存在运行中会话，建议本人确认后将变更作为中途纠偏推给对应 Agent。`,
          confidence: 0.85,
          targetMemberIds: Array.from(new Set(fallbackTargets.map((t) => t.targetMemberId))),
          relatedNodeIds: [sourceNode.id, ...activeDownstreamNodes.map((n) => n.id)],
          evidence: [
            {
              sourceKind: "artifact_diff",
              sourceId: nextArtifact.id,
              label: `${nextArtifact.title} v${prevVer} -> v${nextVer}`,
              quote: nextArtifact.summary || `${nextArtifact.title} v${nextVer}`,
            },
          ],
          actionPayload: {
            sourceNodeId: sourceNode.id,
            artifactId: nextArtifact.id,
            artifactVersion: nextVer,
            logicalKey,
            driftRole: "session_steering",
            ...(linkedImpactReviewIds.length > 0 ? { linkedImpactReviewIds } : {}),
            steeringTargets: fallbackTargets,
            ...(activeDownstreamNodes[0]
              ? {
                  suggestedCommentNodeId: activeDownstreamNodes[0].id,
                  suggestedCommentBody: `【上游文档更新提醒】“${sourceNode.title}”的交接文档“${nextArtifact.title}”已升级至 v${nextVer}，请核对最新约定。`,
                }
              : {}),
          },
        }
      : undefined;

  const requestedMemberIds = Array.from(
    new Set(downstreamNodes.flatMap((n) => resolveNodeAccountability(n).deliveryOwnerIds)),
  );

  return {
    sourceNode,
    logicalKey,
    prevArtifact,
    nextArtifact,
    driftRole: "session_steering",
    linkedImpactReviewIds,
    requestedMemberIds,
    impactedDownstreamNodes: downstreamNodes,
    allowedNodeIds,
    visibilityScope,
    triggerSummary,
    initialPrompt,
    ...(fallbackDraft ? { fallbackDraft } : {}),
  };
}

/**
 * Evaluates independent Steward wakeups for a v2+ artifact release:
 * - publisher-only `unknown_scope_assist` when unresolved `unknown` ImpactReviews exist
 * - downstream `session_steering` when `review` (or free-form) branches have active AgentSessions
 * Evaluating both independently guarantees a mixed `unknown` + active `review` release never drops
 * steering alerts for already-confirmed branches (R8).
 */
export function evaluateHandoffDriftWakeups(
  store: RossyStore,
  projectId: string,
  sourceNodeId: string,
  artifactId: string,
): HandoffDriftWakeup[] {
  const out: HandoffDriftWakeup[] = [];
  const unknownWakeup = evaluateHandoffDriftWakeup(store, projectId, sourceNodeId, artifactId, {
    roleFilter: "unknown_scope_assist",
  });
  if (unknownWakeup) out.push(unknownWakeup);
  const steeringWakeup = evaluateHandoffDriftWakeup(store, projectId, sourceNodeId, artifactId, {
    roleFilter: "session_steering",
  });
  if (steeringWakeup) out.push(steeringWakeup);
  return out;
}

/**
 * Layer 0 Wake-Up Gate for Scenario B (`plan_alignment`):
 * Triggers when a node's AgentSession reports a plan/plannedFiles OR creates a FileLease,
 * AND at least one cross-member peer node is active & related (graph neighbor, file overlap, or same-group parallel plan).
 */
export function evaluatePlanAlignmentWakeup(
  store: RossyStore,
  projectId: string,
  triggerNodeId: string,
  triggerMemberId?: string,
): PlanAlignmentWakeup | null {
  const allNodes = store.listNodes(projectId);
  const triggerNode = allNodes.find((n) => n.id === triggerNodeId);
  if (!triggerNode) return null;

  const nowMs = Date.now();
  const sessions = store.listProjectAgentSessions(projectId);
  const activeLeases = store.listActiveFileLeases(projectId);
  const worktrees = store.listWorktreesForProject(projectId);

  const triggerSessions = sessions.filter((s) => {
    if (s.nodeId !== triggerNode.id) return false;
    const st = deriveAgentSessionState(s, nowMs);
    return st === "active" || st === "pending" || st === "awaiting_input";
  });
  const triggerLeases = activeLeases.filter((l) => l.nodeId === triggerNode.id);
  const triggerPatterns = Array.from(
    new Set([
      ...triggerSessions.flatMap((s) => s.plannedFiles),
      ...triggerLeases.flatMap((l) => l.patterns),
    ]),
  );
  const triggerHasPlan = triggerSessions.some((s) => Boolean(s.planSummary?.trim()));

  if (!triggerHasPlan && triggerPatterns.length === 0) {
    return null;
  }

  const allowedNodeIds = buildAllowedNodeSetForTrigger(triggerNode, allNodes);
  const triggerOwnerSet = new Set([
    ...triggerNode.ownerMemberIds,
    ...(triggerMemberId ? [triggerMemberId] : []),
    ...triggerSessions.map((s) => s.memberId),
  ]);
  const triggerGroups = new Set(triggerNode.groupIds ?? []);

  const candidatePeerNodes: StoredWorkNode[] = [];
  const deterministicFileOverlaps: PlanAlignmentWakeup["deterministicFileOverlaps"] = [];

  for (const peer of allNodes) {
    if (peer.id === triggerNode.id) continue;
    if (!allowedNodeIds.has(peer.id)) continue;

    const peerSessions = sessions.filter((s) => {
      if (s.nodeId !== peer.id) return false;
      const st = deriveAgentSessionState(s, nowMs);
      return st === "active" || st === "pending" || st === "awaiting_input";
    });
    const peerLeases = activeLeases.filter((l) => l.nodeId === peer.id);
    const peerWorktrees = worktrees.filter((w) => w.nodeId === peer.id);

    const peerMembers = new Set([
      ...peer.ownerMemberIds,
      ...peerSessions.map((s) => s.memberId),
      ...peerLeases.map((l) => l.holderMemberId),
    ]);
    // Must involve at least one OTHER member (cross-person coordination)
    const hasOtherMember = Array.from(peerMembers).some((mid) => !triggerOwnerSet.has(mid));
    if (!hasOtherMember) continue;

    const peerPatterns = Array.from(
      new Set([
        ...peerSessions.flatMap((s) => s.plannedFiles),
        ...peerLeases.flatMap((l) => l.patterns),
        ...peerWorktrees.flatMap((w) => w.changedFiles),
      ]),
    );
    const peerHasPlan = peerSessions.some((s) => Boolean(s.planSummary?.trim()));

    // Check deterministic file/glob overlaps
    let foundOverlap = false;
    for (const tp of triggerPatterns) {
      for (const pp of peerPatterns) {
        if (patternsMayOverlap(tp, pp)) {
          foundOverlap = true;
          if (deterministicFileOverlaps.length < 8) {
            deterministicFileOverlaps.push({
              peerNodeId: peer.id,
              peerTitle: peer.title,
              peerOwnerIds: Array.from(peerMembers),
              triggerPattern: tp,
              peerPattern: pp,
            });
          }
          break;
        }
      }
      if (foundOverlap) break;
    }

    const isGraphNeighbor =
      triggerNode.dependsOn.includes(peer.id) ||
      peer.dependsOn.includes(triggerNode.id) ||
      (triggerNode.relatedTo ?? []).includes(peer.id) ||
      (peer.relatedTo ?? []).includes(triggerNode.id);

    const sharesGroup =
      triggerGroups.size > 0 && (peer.groupIds ?? []).some((g) => triggerGroups.has(g));

    if (
      foundOverlap ||
      (isGraphNeighbor && (peerHasPlan || peerPatterns.length > 0 || peer.artifactRefs.length > 0)) ||
      (sharesGroup && triggerHasPlan && peerHasPlan)
    ) {
      candidatePeerNodes.push(peer);
    }
  }

  if (candidatePeerNodes.length === 0) return null;

  const topPeers = candidatePeerNodes.slice(0, 4);
  const visibilityScope = mergeVisibilityScopes([triggerNode, ...topPeers]);
  const triggerSummary = `节点“${triggerNode.title}”更新施工方案/文件租约，检测到 ${topPeers.length} 个跨人活跃关联节点${deterministicFileOverlaps.length > 0 ? `（含 ${deterministicFileOverlaps.length} 处路径重叠）` : ""}`;

  const overlapNote =
    deterministicFileOverlaps.length > 0
      ? `已确定性检测到的文件路径重叠：${deterministicFileOverlaps
          .map((o) => `${o.triggerPattern} <-> ${o.peerPattern}（节点 ${o.peerNodeId}）`)
          .join("；")}。`
      : "当前未检测到直接文件路径重叠，重点核查跨节点接口/字段/业务契约语义及 Team Lore 一致性。";

  const initialPrompt = [
    `事件触发：节点 ${triggerNode.id}（“${triggerNode.title}”）的 Agent 上报了新的执行方案（planSummary/plannedFiles）或文件租约。`,
    `跨人活跃候选关联节点：${topPeers.map((p) => `${p.id}（${p.title}）`).join("、")}。`,
    overlapNote,
    `请调用 inspect_node_execution_context 分别核对触发节点和候选节点的方案细节，必要时调用 search_project_lore 或 read_node_thread，确认是否存在真实跨人冲突；如无实质冲突请直接调用 finish_noop。`,
  ].join("\n");

  let fallbackDraft: CandidateProposalDraft | undefined;
  if (deterministicFileOverlaps.length > 0) {
    const firstOverlap = deterministicFileOverlaps[0]!;
    const involvedIds = Array.from(
      new Set([triggerNode.id, ...deterministicFileOverlaps.map((o) => o.peerNodeId)]),
    );
    const targetMembers = Array.from(
      new Set([
        ...triggerNode.ownerMemberIds,
        ...deterministicFileOverlaps.flatMap((o) => o.peerOwnerIds),
      ]),
    );
    const steeringTargets = triggerNode.ownerMemberIds.slice(0, 1).map((mid) => ({
      targetNodeId: triggerNode.id,
      targetMemberId: mid,
      ...(triggerSessions[0] ? { targetAgentId: triggerSessions[0].agentId } : {}),
      suggestedSteeringBody: `注意文件并发冲突：你的计划路径 ${firstOverlap.triggerPattern} 与队友节点“${firstOverlap.peerTitle}”的活跃路径 ${firstOverlap.peerPattern} 重叠，请先对齐接口边界或错开修改同一文件。`,
      priority: "urgent" as const,
    }));

    fallbackDraft = {
      scenario: "plan_alignment",
      kind: "plan_alignment_alert",
      severity: "warn",
      title: `跨人计划文件重叠：${firstOverlap.triggerPattern}`,
      rationale: `节点“${triggerNode.title}”的计划修改路径（${firstOverlap.triggerPattern}）与队友活跃节点“${firstOverlap.peerTitle}”（${firstOverlap.peerPattern}）重叠，建议提前对齐修改边界避免合并冲突。`,
      confidence: 0.92,
      targetMemberIds: targetMembers,
      relatedNodeIds: involvedIds,
      evidence: deterministicFileOverlaps.slice(0, 3).map((o) => ({
        sourceKind: "file_lease",
        sourceId: o.peerNodeId,
        label: o.peerTitle,
        quote: `${o.triggerPattern} <-> ${o.peerPattern}`,
      })),
      actionPayload: {
        conflictKind: "file_overlap",
        ...(steeringTargets.length > 0 ? { steeringTargets } : {}),
        suggestedCommentNodeId: triggerNode.id,
        suggestedCommentBody: `【文件冲突预检】“${triggerNode.title}”与“${firstOverlap.peerTitle}”计划同时修改 ${firstOverlap.triggerPattern} / ${firstOverlap.peerPattern}，建议先拉齐改动范围。`,
      },
    };
  }

  return {
    triggerNode,
    candidatePeerNodes: topPeers,
    deterministicFileOverlaps,
    allowedNodeIds,
    visibilityScope,
    triggerSummary,
    initialPrompt,
    ...(fallbackDraft ? { fallbackDraft } : {}),
  };
}

/**
 * Layer 0 Deterministic DAG Blocker Cascade Patrol (0 Token):
 * Traverses the project DAG, finds stalled/blocked root causes with real downstream blast radius,
 * and collapses each root cause into a single high-signal card while respecting `group_only` isolation.
 */
export function evaluateBlockerCascadePatrol(
  store: RossyStore,
  projectId: string,
  nowMs: number = Date.now(),
): BlockerCascadeCandidate[] {
  const allNodes = store.listNodes(projectId);
  if (allNodes.length === 0) return [];

  const allItems = store.listThreadItemsForProject(projectId);
  const allElicitations = store.listElicitationsForProject(projectId);
  const allWorktrees = store.listWorktreesForProject(projectId);
  const allSessions = store.listProjectAgentSessions(projectId);
  // Aggregate-only draft metadata (NEVER reads private draft bodies!)
  const draftSummaries = store.listProjectDraftSummaries(
    projectId,
    new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString(),
  );
  const dispatches = store.listAgentDispatches({
    projectId,
    statuses: ["awaiting_consent"],
    limit: 200,
  });

  const itemsByNode = new Map<string, ThreadItem[]>();
  for (const t of allItems) {
    const arr = itemsByNode.get(t.nodeId) ?? [];
    arr.push(t);
    itemsByNode.set(t.nodeId, arr);
  }
  const elicByNode = new Map<string, UnifiedElicitation[]>();
  for (const e of allElicitations) {
    const arr = elicByNode.get(e.nodeId) ?? [];
    arr.push(e);
    elicByNode.set(e.nodeId, arr);
  }
  const wtByNode = new Map<string, WorktreeSnapshot[]>();
  for (const w of allWorktrees) {
    const arr = wtByNode.get(w.nodeId) ?? [];
    arr.push(w);
    wtByNode.set(w.nodeId, arr);
  }
  const childrenByParent = new Map<string, StoredWorkNode[]>();
  for (const n of allNodes) {
    for (const pid of getAllParentIds(n)) {
      const arr = childrenByParent.get(pid) ?? [];
      arr.push(n);
      childrenByParent.set(pid, arr);
    }
  }

  // Construct sanitized stub drafts (status only, zero body) for deriveNodeStatus
  const stubDraftsByNode = new Map<string, PrivateDraft[]>();
  for (const d of draftSummaries) {
    if (d.status !== "pending_owner") continue;
    const arr = stubDraftsByNode.get(d.nodeId) ?? [];
    arr.push({
      id: d.id,
      nodeId: d.nodeId,
      ownerMemberId: d.ownerMemberId,
      agentId: d.agentId,
      actionType: "reply",
      confidence: 0.8,
      evidence: [],
      questionsForOwner: [],
      proposedRequests: [],
      riskFlags: [],
      baseThreadVersion: 0,
      chainDepth: 0,
      status: "pending_owner",
      createdAt: d.createdAt,
    });
    stubDraftsByNode.set(d.nodeId, arr);
  }

  const statusRecord: Record<string, InferredNodeStatus> = {};
  const derivedMap = new Map<string, DerivedNodeState>();
  const nowIso = new Date(nowMs).toISOString();

  for (let pass = 0; pass < Math.max(3, allNodes.length + 1); pass++) {
    let changed = false;
    for (const node of allNodes) {
      const childStates = (childrenByParent.get(node.id) ?? [])
        .map((c) => {
          const st = derivedMap.get(c.id);
          return st
            ? {
                id: c.id,
                title: c.title,
                status: st.status,
                completionPercent: st.completionPercent,
              }
            : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      const derived = deriveNodeStatus({
        node,
        dependencyStatuses: statusRecord,
        threadItems: itemsByNode.get(node.id) ?? [],
        elicitations: elicByNode.get(node.id) ?? [],
        privateDrafts: stubDraftsByNode.get(node.id) ?? [],
        worktrees: wtByNode.get(node.id) ?? [],
        childStates,
        nowIso,
      });
      if (statusRecord[node.id] !== derived.status) changed = true;
      statusRecord[node.id] = derived.status;
      derivedMap.set(node.id, derived);
    }
    if (!changed) break;
  }

  // Build adjacency: upstreamId -> downstream nodes
  const downstreamMap = new Map<string, StoredWorkNode[]>();
  for (const n of allNodes) {
    for (const depId of n.dependsOn) {
      const arr = downstreamMap.get(depId) ?? [];
      arr.push(n);
      downstreamMap.set(depId, arr);
    }
  }

  const results: BlockerCascadeCandidate[] = [];

  for (const node of allNodes) {
    const derived = derivedMap.get(node.id);
    if (!derived || derived.status === "completed") continue;

    // Only treat as a ROOT blocker if it is NOT merely blocked by another unmet upstream node
    if (derived.status === "blocked" && derived.unmetDependencyIds.length > 0) {
      continue;
    }

    const wts = wtByNode.get(node.id) ?? [];
    const failingPr = wts.find(
      (w) =>
        w.githubPr &&
        w.githubPr.state === "OPEN" &&
        (w.githubPr.ciStatus === "failing" || w.githubPr.mergeable === "CONFLICTING"),
    );
    const errorSession = allSessions.find(
      (s) => s.nodeId === node.id && deriveAgentSessionState(s, nowMs) === "error",
    );
    const oldestPendingDraft = draftSummaries
      .filter((d) => d.nodeId === node.id && d.status === "pending_owner")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    const oldestAwaitingConsent = dispatches
      .filter((d) => d.nodeId === node.id && d.status === "awaiting_consent")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];

    const updatedMs = Date.parse(node.updatedAt);
    const nodeIdleHours = Number.isFinite(updatedMs)
      ? Math.max(0, (nowMs - updatedMs) / 3_600_000)
      : 0;

    const rootSignals: string[] = [];
    let stalledHours = 0;

    if (failingPr?.githubPr) {
      rootSignals.push(
        failingPr.githubPr.ciStatus === "failing"
          ? `PR #${failingPr.githubPr.number} CI 检查失败`
          : `PR #${failingPr.githubPr.number} 存在合并冲突`,
      );
      stalledHours = Math.max(stalledHours, 6);
    }
    if (errorSession) {
      rootSignals.push(`Agent 会话处于异常状态（${errorSession.currentStep || "执行报错"}）`);
      stalledHours = Math.max(stalledHours, 4);
    }
    if (oldestPendingDraft) {
      const draftHrs = (nowMs - Date.parse(oldestPendingDraft.createdAt)) / 3_600_000;
      if (draftHrs >= 24) {
        rootSignals.push(`有待本人确认的草稿已积压 ${Math.round(draftHrs)} 小时`);
        stalledHours = Math.max(stalledHours, draftHrs);
      }
    }
    if (oldestAwaitingConsent) {
      const dspHrs = (nowMs - Date.parse(oldestAwaitingConsent.createdAt)) / 3_600_000;
      if (dspHrs >= 12) {
        rootSignals.push(`上游交接文档待本人同意推送已等待 ${Math.round(dspHrs)} 小时`);
        stalledHours = Math.max(stalledHours, dspHrs);
      }
    }
    if (derived.status === "needs_clarification" && nodeIdleHours >= 12) {
      rootSignals.push(`统一澄清卡已等待 ${Math.round(nodeIdleHours)} 小时未决策`);
      stalledHours = Math.max(stalledHours, nodeIdleHours);
    }

    if (rootSignals.length === 0) continue;

    // BFS transitive downstream closure within visibility-compatible scope
    const allowedNodeIds = buildAllowedNodeSetForTrigger(node, allNodes);
    const impacted: StoredWorkNode[] = [];
    const seen = new Set<string>([node.id]);
    const queue: StoredWorkNode[] = [node];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const next of downstreamMap.get(cur.id) ?? []) {
        if (seen.has(next.id)) continue;
        if (!allowedNodeIds.has(next.id)) continue;
        if (derivedMap.get(next.id)?.status === "completed") continue;
        seen.add(next.id);
        impacted.push(next);
        queue.push(next);
      }
    }

    const p0Count = [node, ...impacted].filter((n) => n.priority === "P0").length;
    const p1Count = [node, ...impacted].filter((n) => n.priority === "P1").length;
    const blastScore =
      impacted.length * 3 +
      p0Count * 4 +
      p1Count * 2 +
      Math.min(stalledHours / 12, 4) +
      (failingPr ? 3 : 0);

    // Threshold: must either impact downstream nodes OR be high-priority/CI-failing stalled root
    if (blastScore < 5) continue;

    const visibilityScope = mergeVisibilityScopes([node, ...impacted]);
    const targetMemberIds = Array.from(
      new Set([...node.ownerMemberIds, ...impacted.flatMap((n) => n.ownerMemberIds)]),
    );
    const relatedNodeIds = [node.id, ...impacted.map((n) => n.id)];

    const impactedLabel =
      impacted.length > 0
        ? `直接/间接阻塞 ${impacted.length} 个下游节点（${impacted
            .slice(0, 3)
            .map((n) => `“${n.title}”`)
            .join("、")}${impacted.length > 3 ? " 等" : ""}）`
        : "属于高优关键节点且持续卡滞";

    const draft: CandidateProposalDraft = {
      scenario: "blocker_cascade",
      kind: "blocker_cascade",
      severity: p0Count > 0 || impacted.length >= 2 || Boolean(failingPr) ? "urgent" : "warn",
      title: `关键路径阻断：“${node.title}”${impacted.length > 0 ? `影响 ${impacted.length} 个下游节点` : "需要优先解除卡滞"}`,
      rationale: `根因：${rootSignals.join("；")}。该节点${impactedLabel}，优先解除此处阻塞可释放整条下游链路。`,
      confidence: 0.95,
      targetMemberIds,
      relatedNodeIds,
      evidence: rootSignals.map((sig, idx) => ({
        sourceKind: "dag_blocker",
        sourceId: `${node.id}#sig${idx + 1}`,
        label: node.title,
        quote: sig,
      })),
      actionPayload: {
        rootBlockerNodeId: node.id,
        impactedNodeIds: impacted.map((n) => n.id),
        blastScore: Math.round(blastScore * 10) / 10,
        stalledHours: Math.round(stalledHours * 10) / 10,
        suggestedCommentNodeId: node.id,
        suggestedCommentBody: `【关键路径阻断提醒】节点“${node.title}”当前存在阻塞（${rootSignals.join("；")}），${impactedLabel}，请优先排查处理。`,
      },
    };

    results.push({
      rootNode: node,
      impactedNodes: impacted,
      blastScore,
      stalledHours,
      visibilityScope,
      allowedNodeIds,
      draft,
    });
  }

  return results.sort((a, b) => b.blastScore - a.blastScore).slice(0, 5);
}

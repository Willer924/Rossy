import {
  deriveAgentSessionState,
  deriveNodeStatus,
  selectRelevantProjectLore,
  type AgentSession,
  type ArtifactRef,
  type FileLease,
  type PrivateDraft,
  type ProjectGroup,
  type WorktreeSnapshot,
} from "../../../../packages/protocol/src/index.ts";
import type { RossyStore, StoredWorkNode } from "../store.ts";

export interface TaskChainDossierInput {
  store: RossyStore;
  projectId: string;
  workspaceId: string;
  focusNodeIds: string[];
  /** Strictly pre-computed visible nodes for this run (prevents group_only cross-leak). */
  allowedNodeIds: Set<string>;
  maxUpHops?: number;
  maxDownHops?: number;
  maxNodes?: number;
  maxChars?: number;
}

export interface TaskChainDossierResult {
  text: string;
  includedNodeIds: string[];
  redactedHopCount: number;
  redactedGroupNames: string[];
}

function deriveQuickNodeStatus(
  node: StoredWorkNode,
  allNodes: StoredWorkNode[],
  allThreadItems: ReturnType<RossyStore["listThreadItemsForProject"]>,
  allElicitations: ReturnType<RossyStore["listElicitationsForProject"]>,
  stubDraftsByNode: Map<string, PrivateDraft[]>,
  allWorktrees: WorktreeSnapshot[],
): { status: string; reasons: string[] } {
  const nodeThreads = allThreadItems.filter((t) => t.nodeId === node.id);
  const nodeElicitations = allElicitations.filter((e) => e.nodeId === node.id);
  const nodeDrafts = stubDraftsByNode.get(node.id) ?? [];
  const nodeWorktrees = allWorktrees.filter((w) => w.nodeId === node.id);
  const depStatuses: Record<string, ReturnType<typeof deriveNodeStatus>["status"]> = {};
  for (const depId of node.dependsOn) {
    const dep = allNodes.find((n) => n.id === depId);
    if (!dep) continue;
    if (dep.manualStatusOverride) {
      depStatuses[depId] = dep.manualStatusOverride.status;
    }
  }
  const derived = deriveNodeStatus({
    node,
    threadItems: nodeThreads,
    elicitations: nodeElicitations,
    privateDrafts: nodeDrafts,
    worktrees: nodeWorktrees,
    dependencyStatuses: depStatuses,
  });
  return { status: derived.status, reasons: derived.reasons };
}

function summarizeLatestArtifacts(node: StoredWorkNode): Array<{
  title: string;
  version: number;
  summary: string;
  contractHighlights: string[];
}> {
  const byKey = new Map<string, ArtifactRef[]>();
  for (const art of node.artifactRefs) {
    if (art.role === "working_draft" || art.status === "draft") continue;
    const key = (art.logicalKey ?? art.title).trim().toLowerCase();
    const list = byKey.get(key) ?? [];
    list.push(art);
    byKey.set(key, list);
  }
  const out: Array<{
    title: string;
    version: number;
    summary: string;
    contractHighlights: string[];
  }> = [];
  for (const [, revs] of byKey) {
    const active = revs.filter((r) => r.status !== "superseded");
    const latest = (active.length > 0 ? active : revs).sort(
      (a, b) => (b.version ?? 1) - (a.version ?? 1),
    )[0];
    if (!latest) continue;
    out.push({
      title: latest.title,
      version: latest.version ?? 1,
      summary: (latest.summary ?? "").trim().slice(0, 180),
      contractHighlights: (latest.contractHighlights ?? []).slice(0, 4),
    });
  }
  return out.slice(0, 3);
}

/**
 * Deterministic 0-token Task Chain Dossier compiler.
 *
 * Pre-compiles an upstream/downstream multi-hop DAG snapshot around the focal nodes so that:
 * 1. Cloud on-call models (L3) start Step 1 with complete multi-hop context instead of spending
 *    steps discovering topology one hop at a time.
 * 2. Federated user Agents (L1) receive cross-node context & contract snapshots alongside local code.
 * 3. `group_only` privacy boundaries are NEVER breached: nodes outside `allowedNodeIds` are
 *    rendered ONLY as redacted topology hops (status + group label, zero title/body/files/comments)
 *    so multi-hop dependency chains don't silently break across private squads.
 */
export function buildTaskChainDossier(input: TaskChainDossierInput): TaskChainDossierResult {
  const maxUpHops = Math.max(1, Math.min(4, input.maxUpHops ?? 3));
  const maxDownHops = Math.max(1, Math.min(4, input.maxDownHops ?? 3));
  const maxNodes = Math.max(4, Math.min(18, input.maxNodes ?? 12));
  const maxChars = Math.max(800, Math.min(4200, input.maxChars ?? 2800));

  const allNodes = input.store.listNodes(input.projectId);
  const nodeById = new Map<string, StoredWorkNode>(allNodes.map((n) => [n.id, n]));
  const groups = input.store.listGroupsForProject(input.projectId, false);
  const groupById = new Map<string, ProjectGroup>(groups.map((g) => [g.id, g]));
  const members = input.store.listMembersForWorkspace(input.workspaceId);
  const memberNameById = new Map(members.map((m) => [m.id, m.displayName]));

  // Build reverse dependency map (upstream -> downstreams)
  const downstreamById = new Map<string, string[]>();
  for (const n of allNodes) {
    for (const depId of n.dependsOn) {
      const list = downstreamById.get(depId) ?? [];
      list.push(n.id);
      downstreamById.set(depId, list);
    }
  }

  // Track discovered nodes with signed hop distance: negative = upstream, 0 = focus, positive = downstream
  const visitedHop = new Map<string, number>();
  const orderedIds: string[] = [];
  const visit = (id: string, hop: number): boolean => {
    if (!nodeById.has(id)) return false;
    if (visitedHop.has(id)) return false;
    if (orderedIds.length >= maxNodes) return false;
    visitedHop.set(id, hop);
    orderedIds.push(id);
    return true;
  };

  const focusSeeds = input.focusNodeIds.filter((id) => nodeById.has(id));
  for (const id of focusSeeds) {
    visit(id, 0);
  }

  // Upstream BFS (traverses through redacted hops so chains across group_only nodes stay connected!)
  let upFrontier = [...focusSeeds];
  for (let d = 1; d <= maxUpHops && orderedIds.length < maxNodes; d++) {
    const next: string[] = [];
    for (const curId of upFrontier) {
      const cur = nodeById.get(curId);
      if (!cur) continue;
      for (const upId of cur.dependsOn) {
        if (visit(upId, -d)) next.push(upId);
      }
    }
    upFrontier = next;
    if (upFrontier.length === 0) break;
  }

  // Downstream BFS (also preserves topology across redacted hops)
  let downFrontier = [...focusSeeds];
  for (let d = 1; d <= maxDownHops && orderedIds.length < maxNodes; d++) {
    const next: string[] = [];
    for (const curId of downFrontier) {
      const downs = downstreamById.get(curId) ?? [];
      for (const downId of downs) {
        if (visit(downId, d)) next.push(downId);
      }
    }
    downFrontier = next;
    if (downFrontier.length === 0) break;
  }

  // 1-hop relatedTo peers for focus nodes (allowed only)
  for (const seedId of focusSeeds) {
    if (orderedIds.length >= maxNodes) break;
    const seed = nodeById.get(seedId);
    if (!seed) continue;
    for (const relId of seed.relatedTo ?? []) {
      if (input.allowedNodeIds.has(relId)) {
        visit(relId, 0);
      }
    }
  }

  const allThreads = input.store.listThreadItemsForProject(input.projectId);
  const allElicitations = input.store.listElicitationsForProject(input.projectId);
  // Zero owner_private access: use aggregate metadata summaries ONLY (never reads private draft bodies)
  const draftSummaries = input.store.listProjectDraftSummaries(
    input.projectId,
    new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
  );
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
  const allWorktrees = input.store.listWorktreesForProject(input.projectId);
  const allSessions = input.store.listProjectAgentSessions(input.projectId);
  const activeLeases = input.store.listActiveFileLeases(input.projectId);
  const nowMs = Date.now();

  const sessionsByNode = new Map<string, AgentSession[]>();
  for (const s of allSessions) {
    const list = sessionsByNode.get(s.nodeId) ?? [];
    list.push(s);
    sessionsByNode.set(s.nodeId, list);
  }
  const leasesByNode = new Map<string, FileLease[]>();
  for (const l of activeLeases) {
    const list = leasesByNode.get(l.nodeId) ?? [];
    list.push(l);
    leasesByNode.set(l.nodeId, list);
  }
  const worktreesByNode = new Map<string, WorktreeSnapshot[]>();
  for (const w of allWorktrees) {
    const list = worktreesByNode.get(w.nodeId) ?? [];
    list.push(w);
    worktreesByNode.set(w.nodeId, list);
  }

  // Sort nodes upstream -> focus -> downstream for readable chain flow
  const sortedIds = [...orderedIds].sort((a, b) => (visitedHop.get(a) ?? 0) - (visitedHop.get(b) ?? 0));

  const lines: string[] = [
    `[任务链路简报 · 共 ${sortedIds.length} 个关联节点（上游≤${maxUpHops}跳 / 下游≤${maxDownHops}跳）]`,
  ];
  const includedNodeIds: string[] = [];
  let redactedHopCount = 0;
  const redactedGroupNameSet = new Set<string>();
  const chainPaths: string[] = [];

  for (const id of sortedIds) {
    const node = nodeById.get(id)!;
    const hop = visitedHop.get(id) ?? 0;
    const hopLabel = hop < 0 ? `上游${Math.abs(hop)}跳` : hop > 0 ? `下游${hop}跳` : "焦点";
    const statusInfo = deriveQuickNodeStatus(
      node,
      allNodes,
      allThreads,
      allElicitations,
      stubDraftsByNode,
      allWorktrees,
    );

    // HARD PRIVACY INVARIANT: Redacted Hop for group_only nodes outside `allowedNodeIds`
    if (!input.allowedNodeIds.has(node.id)) {
      redactedHopCount += 1;
      const gNames = (node.groupIds ?? [])
        .map((gid) => groupById.get(gid)?.name)
        .filter((x): x is string => Boolean(x));
      for (const gn of gNames) redactedGroupNameSet.add(gn);
      const groupTag = gNames.length > 0 ? gNames.join("/") : "私密小组";
      const upLinks = node.dependsOn
        .filter((d) => visitedHop.has(d))
        .map((d) => (input.allowedNodeIds.has(d) ? d : `redacted:${d.slice(0, 8)}`));
      const downLinks = (downstreamById.get(node.id) ?? [])
        .filter((d) => visitedHop.has(d))
        .map((d) => (input.allowedNodeIds.has(d) ? d : `redacted:${d.slice(0, 8)}`));
      lines.push(
        `- [${hopLabel}] [受限小组节点 redacted:${node.id.slice(0, 8)} · 状态:${statusInfo.status} · 归属小组:${groupTag} · 内容已隔离]` +
          `${upLinks.length > 0 ? ` <- 上游(${upLinks.join(",")})` : ""}` +
          `${downLinks.length > 0 ? ` -> 下游(${downLinks.join(",")})` : ""}`,
      );
      continue;
    }

    includedNodeIds.push(node.id);
    const owners = node.ownerMemberIds.map((m) => memberNameById.get(m) ?? m).join("、") || "待认领";
    const depTags = node.dependsOn
      .filter((d) => visitedHop.has(d))
      .map((d) => (input.allowedNodeIds.has(d) ? d : `redacted:${d.slice(0, 8)}`));
    const head = `- [${hopLabel}] ${node.id}「${node.title}」(${node.track}/${node.priority ?? "P2"} · 状态:${statusInfo.status} · 负责人:${owners})${depTags.length > 0 ? ` dependsOn=[${depTags.join(",")}]` : ""}`;
    lines.push(head);

    if (statusInfo.status === "blocked" && statusInfo.reasons.length > 0) {
      lines.push(`  阻塞原因: ${statusInfo.reasons.slice(0, 2).join("；").slice(0, 180)}`);
    }

    const arts = summarizeLatestArtifacts(node);
    for (const a of arts) {
      const ch = a.contractHighlights.length > 0 ? ` | 契约要点: ${a.contractHighlights.join("；")}` : "";
      lines.push(`  交接产物: ${a.title} (v${a.version})${a.summary ? ` — ${a.summary}` : ""}${ch}`);
    }

    const nodeSessions = sessionsByNode.get(node.id) ?? [];
    for (const s of nodeSessions.slice(0, 2)) {
      const st = deriveAgentSessionState(s, nowMs);
      for (const f of s.plannedFiles) chainPaths.push(f);
      const parts: string[] = [`状态=${st}`];
      if (s.currentStep) parts.push(`步骤=${s.currentStep.slice(0, 80)}`);
      if (s.planSummary) parts.push(`方案=${s.planSummary.slice(0, 180)}`);
      if (s.plannedFiles.length > 0) parts.push(`计划文件=[${s.plannedFiles.slice(0, 6).join(", ")}]`);
      if (s.contractHighlights && s.contractHighlights.length > 0) {
        parts.push(`契约快照=[${s.contractHighlights.slice(0, 4).join("；")}]`);
      }
      if (s.upstreamAssumptions && s.upstreamAssumptions.length > 0) {
        parts.push(`上游假设=[${s.upstreamAssumptions.slice(0, 3).join("；")}]`);
      }
      if (s.blockerReason) {
        parts.push(`卡点=${s.blockerReason.slice(0, 140)}`);
      }
      lines.push(`  Agent会话(${memberNameById.get(s.memberId) ?? s.memberId}): ${parts.join(" | ")}`);
    }

    const leases = leasesByNode.get(node.id) ?? [];
    if (leases.length > 0) {
      const leasePats = leases.flatMap((l) => l.patterns).slice(0, 8);
      for (const p of leasePats) chainPaths.push(p);
      lines.push(`  活跃文件租约: [${leasePats.join(", ")}]`);
    }

    const wts = worktreesByNode.get(node.id) ?? [];
    for (const wt of wts.slice(0, 2)) {
      for (const f of wt.changedFiles) chainPaths.push(f);
      const prTag = wt.githubPr ? ` PR#${wt.githubPr.number}(${wt.githubPr.state}/CI:${wt.githubPr.ciStatus})` : "";
      lines.push(`  Worktree(${wt.branch}): test=${wt.testStatus}${prTag} changed=${wt.changedFiles.length}文件`);
    }
  }

  // Attach top matching Project Team Lore (respecting allowedNodeIds)
  const activeLore = input.store
    .listProjectLore(input.projectId, false)
    .filter((l) => !l.sourceNodeId || input.allowedNodeIds.has(l.sourceNodeId));
  const selectedLore =
    chainPaths.length > 0
      ? selectRelevantProjectLore(activeLore, chainPaths, 5)
      : activeLore.slice(0, 4);
  if (selectedLore.length > 0) {
    lines.push("[关联团队约定 (Project Lore)]");
    for (const l of selectedLore) {
      lines.push(`- (${l.category}) ${l.title}: ${l.body.slice(0, 140)}`);
    }
  }

  if (redactedHopCount > 0) {
    lines.push(
      `[隐私隔离提示] 链路中经过 ${redactedHopCount} 个受限小组节点（${Array.from(redactedGroupNameSet).join("、") || "私密小组"}），已严格脱敏内容仅保留状态与拓扑，请勿猜测其内部细节。`,
    );
  }

  let text = lines.join("\n");
  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars - 36)}\n... [链路简报已按预算截断] ...`;
  }

  return {
    text,
    includedNodeIds,
    redactedHopCount,
    redactedGroupNames: Array.from(redactedGroupNameSet),
  };
}

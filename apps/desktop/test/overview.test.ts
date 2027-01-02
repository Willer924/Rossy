import {
  WORKFLOW_VIEW_MODE_KEY,
  branchSummary,
  changesSince,
  hasPriorRossyLocalState,
  resolveInitialWorkflowViewMode,
  visitPoints,
} from "../src/utils/overviewState.ts";
import { actionGroups, relatedBranches, resolveInboxFocus } from "../src/utils/actionQueue.ts";
import { classifyAgentConnection, firstCollaboration } from "../src/utils/firstCollaboration.ts";
import { selectInboxSummary } from "../src/utils/inbox.ts";
import assert from "node:assert/strict";
import test from "node:test";
import type { AcceptanceBrief, AgentDispatchItem, AgentInfo, ArtifactRef, EnrichedWorkNode, ProjectSnapshot } from "../src/types.ts";
import { isMyConsent, latestAcceptanceInScope, overviewData } from "../src/utils/overview.ts";
import { overviewGeometry, overviewGraph } from "../src/utils/overviewGraph.ts";
import { createNavHistory, pushNavEntry, stepNavBack, stepNavForward } from "../src/utils/navHistory.ts";

function node(id: string, deps: string[] = [], owner = id, posY = 0): EnrichedWorkNode {
  return {
    id, title: id, projectId: "project", track: "engineering", priority: "P1", description: "",
    ownerMemberIds: [owner], dependsOn: deps, posX: 0, posY, artifactRefs: [], threadVersion: 1,
    promotedToCanvas: false, groundedInEventIds: [], linkedParentIds: [], groupIds: [],
    groupVisibility: "project", createdAt: "", updatedAt: "",
    derivedState: {
      status: "idle", reasons: [], completionPercent: 0, isManualOverride: false,
      openRequestIds: [], openElicitationIds: [], pendingOwnerDraftCount: 0,
    },
  };
}
function sample() {
  const source = node("source");
  const previous: ArtifactRef = {
    id: "v2", logicalKey: "spec", title: "spec.md", version: 2, kind: "doc", uri: "doc.md",
    updatedAt: "2026-12-01", status: "superseded",
    agentReadBy: { me: { version: 2, agentId: "a", agentName: "Codex", readAt: "2026-12-01" } },
  };
  const current: ArtifactRef = {
    id: "v3", logicalKey: "spec", title: "spec.md", version: 3, kind: "doc", uri: "doc.md",
    updatedAt: "2026-12-02", status: "delivered", uploadedByMemberId: "sender",
    acknowledgedBy: { other: { version: 3, acknowledgedAt: "2026-12-02" } },
    agentReadBy: { test: { version: 3, agentId: "b", agentName: "Other", readAt: "2026-12-02" } },
  };
  source.artifactRefs = [previous, current];
  const nodes = [source, node("api", ["source"], "me"), node("doc", ["source"], "other"), node("qa", ["source"], "test")];
  const dispatch: AgentDispatchItem = {
    id: "d", projectId: "project", recipientMemberId: "me", senderMemberId: "sender",
    artifactId: "v3", artifactVersion: 3, targetKind: "artifact", status: "awaiting_consent",
    sourceNodeId: "source", nodeId: "api", title: "spec.md", summary: "", createdAt: "", updatedAt: "",
  };
  const snapshot = { nodes, agentDispatches: [dispatch] } as ProjectSnapshot;
  return { snapshot, nodes, source, dispatch, current };
}

test("retest controls use the latest version of each independent business request", () => {
  const a: AcceptanceBrief = {
    id: "a1", sourceNodeId: "node", workspaceId: "ws", projectId: "project",
    businessRequestId: "a", version: 1, status: "accepted", authorMemberId: "dev",
    reviewerMemberIds: ["pm"], targetNodeIds: [], groupIds: [], groupVisibility: "project",
    checklist: [], humanSummary: "", regressionRisks: [], caveats: [], prRefs: [], createdAt: "", updatedAt: "",
  };
  const b = { ...a, id: "b1", businessRequestId: "b", version: 2 };
  const third: AcceptanceBrief = { ...a, id: "a2", version: 3, status: "draft_dev_review" };
  const fourth = { ...third, id: "b2", version: 4, businessRequestId: "b" };
  assert.equal(latestAcceptanceInScope(a, [b, a]), a);
  assert.equal(latestAcceptanceInScope(b, [third, b, a]), b);
  const history = [a, fourth, b, third, { ...third, sourceNodeId: "other", version: 5 }];
  assert.equal(latestAcceptanceInScope(a, history), third);
  assert.equal(latestAcceptanceInScope(b, history), fourth);
  const legacy: AcceptanceBrief = { ...third, businessRequestId: undefined, checklist: [{
    id: "again", title: "check", expectedBehavior: "", status: "pending",
    previous: { briefId: a.id, version: 1, itemId: "old", status: "passed", carried: false },
  }] };
  assert.equal(latestAcceptanceInScope(a, [b, legacy]), legacy);
  assert.equal(latestAcceptanceInScope(b, [a, legacy]), b);
});

test("handoff keeps old agent version, human signature and latest agent receipt separate", () => {
  const { snapshot, nodes } = sample();
  const { deliveries, complete } = overviewData(snapshot, nodes, "me");
  assert.equal(deliveries.length, 3);
  assert.equal(deliveries[0].memberId, "me");
  assert.deepEqual([deliveries[0].agentVersion, deliveries[0].status], [2, "older"]);
  assert.ok(isMyConsent(deliveries[0], "me"));
  assert.equal(isMyConsent(deliveries[0], "other"), false);
  assert.equal(deliveries.find(d => d.memberId === "other")?.status, "signed");
  assert.equal(deliveries.find(d => d.memberId === "test")?.status, "current");
  assert.equal(complete, 0);
});

test("authorization never grants a read receipt or completes work", () => {
  const { snapshot, nodes, dispatch, current } = sample();
  current.acknowledgedBy!.me = { version: 3, acknowledgedAt: "2026-12-03" };
  dispatch.status = "approved_for_agent";
  const data = overviewData(snapshot, nodes, "me");
  assert.equal(data.complete, 0);
  assert.equal(data.deliveries[0].status, "queued");
  assert.equal(data.deliveries[0].agentVersion, 2);
  assert.equal(data.deliveries[0].signedVersion, 3);
  dispatch.status = "consumed_by_agent";
  assert.equal(overviewData(snapshot, nodes, "me").deliveries[0].status, "current");
  dispatch.artifactVersion = 2;
  assert.equal(overviewData(snapshot, nodes, "me").deliveries[0].status, "older");
});

test("drafts, replaced artifacts and invisible endpoints never create handoff pins", () => {
  const { snapshot, nodes, source, current } = sample();
  const draft = { ...current, version: 4, id: "v4", status: "draft" as const };
  source.artifactRefs.push(draft, { ...draft, id: "work", role: "working_draft", status: undefined });
  const filtered = overviewData(snapshot, nodes.filter(n => n.id !== "api"), "me");
  assert.equal(filtered.deliveries.some(d => d.target?.id === "api" || d.memberId === "me"), false);
  assert.ok(filtered.deliveries.every(d => d.artifact.id === "v3"));
  assert.equal(overviewData(snapshot, nodes.slice(1), "me").deliveries.length, 0);
  current.status = "superseded";
  assert.equal(overviewData(snapshot, nodes, "me").deliveries.length, 0);
});

test("the same person on several branches is counted once and linked only by direct evidence", () => {
  const { snapshot, nodes, dispatch } = sample();
  nodes.push(node("other-api", ["source"], "me"));
  const data = overviewData(snapshot, nodes, "me");
  assert.equal(data.deliveries.filter(d => d.memberId === "me").length, 1);
  assert.equal(data.deliveries[0].target?.id, dispatch.nodeId);
  snapshot.agentDispatches = [];
  assert.equal(overviewData(snapshot, nodes, "me").deliveries[0].target, undefined);
});

test("folding preserves forks, merges, the focused path and the original editor coordinates", () => {
  const nodes = [node("start"), node("a", ["start"], "m", 1), node("b", ["start"], "n", 2),
    node("a2", ["a"]), node("b2", ["b"]), node("end", ["b2", "a2"])];
  const copy = structuredClone(nodes);
  const { clusters, links, size } = overviewGraph(nodes, true, ["a2"]);
  const cluster = (id: string) => clusters.find(c => c.id === id)!;
  assert.equal(clusters.length, 5);
  assert.deepEqual(cluster("b").members.map(m => m.id), ["b", "b2"]);
  assert.equal(cluster("a").y, cluster("a2").y);
  assert.ok(links.some(e => e.source === "b" && e.from === "b2" && e.target === "end"));
  assert.ok(links.some(e => e.source === "a2" && e.target === "end"));
  assert.deepEqual(nodes, copy);
  assert.equal(overviewGraph(nodes, false, []).clusters.length, nodes.length);
  for (const width of [390, 580, 740, 1200]) {
    const boxes = clusters.map(c => overviewGeometry(c, width, 600, size));
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
      assert.ok(Math.abs(a.position.x - b.position.x) >= a.width || Math.abs(a.position.y - b.position.y) >= a.height);
    }
  }
});

test("graph includes disconnected tasks, handles cycles and ignores unavailable or soft links", () => {
  const nodes = [node("a", ["b"]), node("b", ["a"]), node("solo", ["hidden"])];
  nodes[2].relatedTo = ["a"];
  const graph = overviewGraph(nodes, true, []);
  assert.equal(graph.hasCycle, true);
  assert.equal(graph.clusters.length, 3);
  assert.equal(graph.links.length, 2);
  assert.ok(graph.clusters.every(n => Number.isFinite(n.x) && Number.isFinite(n.y)));
  assert.equal(overviewGraph([], false, []).clusters.length, 0);
});

test("join readiness uses its own visible prerequisites rather than project-wide counts", () => {
  const { snapshot, nodes } = sample();
  nodes[0].derivedState.status = "completed";
  nodes[1].derivedState.status = "completed";
  nodes.push(node("finish", ["api", "doc", "qa"]));
  const data = overviewData(snapshot, nodes, "me");
  assert.equal(data.complete, 2);
  assert.equal(data.join?.id, "finish");
  assert.equal(data.ready, 1);
  assert.equal(overviewData(snapshot, nodes.filter(n => n.id !== "doc"), "me").join, undefined);
});

test("overview and editor work with back and forward navigation", () => {
  const initial = { tab: "workflow", workflowViewMode: "overview", nodeId: null, groupId: "all", settingsSection: null } as const;
  const state = pushNavEntry(createNavHistory(initial), { ...initial, workflowViewMode: "map", nodeId: "node" });
  const back = stepNavBack(state);
  assert.deepEqual(back.entry, initial);
  assert.equal(stepNavForward(back.state).entry?.nodeId, "node");
});

function queueSnapshot() {
  const { snapshot, nodes, dispatch } = sample();
  Object.assign(snapshot, { project: { id: "project" }, members: [], conflicts: [], ownerDrafts: [],
    threadItems: [], elicitations: [], agents: [] });
  snapshot.impactReviews = ["api", "qa"].map((nodeId, i) => ({
    id: "change" + i, nodeId, sourceNodeId: "source", artifactId: "v3", projectId: "project",
    previousId: "v2", changedRuleIds: [], reason: "rule", decision: "review", createdAt: "2026-12-02", createdBy: "sender",
  }));
  return { snapshot, nodes, dispatch };
}

test("personal queue merges one publication, hides other people's reviews, and wakes on a changed scope", () => {
  const { snapshot, dispatch, nodes } = queueSnapshot();
  const raw = () => selectInboxSummary(snapshot,"me");
  const before = actionGroups(snapshot,"me",raw());
  assert.equal(before.length, 1);
  assert.deepEqual(before[0].items.map(i => i.kind), ["impact", "handoff"]);
  const later = { [before[0].id]: { signature: before[0].signature, until: 500 } };
  assert.equal(actionGroups(snapshot, "me", raw(), later, 499)[0].until, 500);
  assert.equal(actionGroups(snapshot, "me", raw(), later, 500)[0].until, undefined);
  nodes[3].ownerMemberIds.push("me");
  assert.equal(actionGroups(snapshot, "me", raw(), later, 300)[0].until, undefined);
  snapshot.impactReviews = [];
  dispatch.status = "approved_for_agent";
  assert.equal(actionGroups(snapshot, "me", raw())[0].primary.queue, "waiting");
});

test("inbox focus survives another member resolving a preceding card while I reply", () => {
  const { snapshot } = queueSnapshot();
  snapshot.threadItems = ["replying", "other"].map((id, index) => ({
    id, kind: "request", nodeId: "source", body: id, authorMemberId: "sender",
    request: { requestId: id, targetMemberIds: ["me"], blocking: false, acceptanceCriteria: [], status: "open" },
    createdAt: index ? "2026-12-01" : "2026-12-02", approvedByOwner: true, chainDepth: 0, visibility: "public",
  }));
  const [review, replying, other] = actionGroups(snapshot, "me", selectInboxSummary(snapshot, "me"));
  const initial = resolveInboxFocus([review, replying, other], { groupId: "", itemKey: "", index: 1 });
  assert.equal(initial.itemKey, "req:replying");
  const shifted = resolveInboxFocus([replying, other], initial);
  assert.deepEqual(shifted, { ...initial, index: 0 });
  assert.deepEqual(resolveInboxFocus([other, review, replying], shifted), { ...initial, index: 2 });
  assert.equal(resolveInboxFocus([other], initial).itemKey, "req:other");
  assert.deepEqual(resolveInboxFocus([], shifted), { groupId: "", itemKey: "", index: 0 });
  const detail = { groupId: review.id, itemKey: review.items[1].key, index: 0 };
  assert.deepEqual(resolveInboxFocus([replying, review], detail), { ...detail, index: 1 });
});

test("one blocked request and its elicitation count once, additional dependencies stay visible", () => {
  const { snapshot, nodes } = queueSnapshot();
  snapshot.impactReviews = []; snapshot.agentDispatches = [];
  snapshot.threadItems = [{id:"r", kind:"request", nodeId:"source", body:"reply", authorMemberId:"sender",
    request:{ requestId:"r", targetMemberIds:["me"], blocking:true, acceptanceCriteria:[], status:"open" },
    createdAt:"2026-12-01", approvedByOwner:true, chainDepth:0, visibility:"public"}];
  snapshot.elicitations = [{requestId:"r",id:"el",nodeId:"source",mode:"unclaimed_request",status:"open",
    offlineHints:[],candidates:[],createdAt:"2026-12-01"}] as ProjectSnapshot["elicitations"];
  const [group] = actionGroups(snapshot, "me", selectInboxSummary(snapshot, "me"));
  assert.equal(group.items.length,2);
  assert.equal(group.primary.kind, "request");
  const branches = relatedBranches(snapshot, group);
  assert.equal(branches.filter(b => b.clear).length,1);
  assert.equal(branches[0].node.id, "source");
  assert.deepEqual(branches.find(b=>b.node.id==="api")?.dependencies, ["source"]);
  nodes[0].derivedState.status = "blocked";
  assert.equal(relatedBranches(snapshot, group).some(b => b.clear), false);
});

test("folding preserves neighboring coordinates, counts personal actions and exposes the first blocker", () => {
  const { snapshot, nodes } = queueSnapshot();
  nodes.push(node("a2",["api"]), node("a3",["a2"]), node("end",["a3","qa","doc"]));
  nodes[4].derivedState.status = "blocked";
  const before = overviewGraph(nodes,false,[]);
  const after = overviewGraph(nodes,true,[]);
  assert.deepEqual(after.size,before.size);
  for (const c of after.clusters) {
    const anchor = before.clusters.find(m=>m.id===c.id)!;
    assert.deepEqual([anchor.x,anchor.y],[c.x,c.y]);
  }
  const folded = after.clusters.find(c=>c.id==="api")!;
  const summary = branchSummary(folded.members,actionGroups(snapshot,"me",selectInboxSummary(snapshot,"me")));
  assert.equal(summary.firstBlocker?.id,"a2");
  assert.equal(summary.pending,1);
});

test("last visit reports releases and blockers without flagging geometry or heartbeat changes", () => {
  const {snapshot, nodes, current} = sample();
  const previous = visitPoints(snapshot);
  nodes[0].posX = 300;
  nodes[0].updatedAt = "2026-12-12";
  current.updatedAt = "2026-12-12";
  assert.equal(changesSince(previous,visitPoints(snapshot)).size,0);
  nodes[1].derivedState.status="blocked";
  current.version = 4;
  const changes = changesSince(previous, visitPoints(snapshot));
  assert.deepEqual(changes.get("source"),["release"]);
  assert.deepEqual(changes.get("api"),["status"]);
  assert.equal(changesSince(null,visitPoints(snapshot)).size,0);
});

test("branchSummary excludes waitingOnPredecessorsOnly nodes from firstBlocker unless manually overridden", () => {
  const waitingNode = node("wait", ["source"], "me");
  waitingNode.derivedState.status = "blocked";
  waitingNode.derivedState.waitingOnPredecessorsOnly = true;
  waitingNode.derivedState.isManualOverride = false;

  const calmBranch = branchSummary([waitingNode], []);
  assert.equal(calmBranch.firstBlocker, undefined);

  const manualBlocked = node("manual", ["source"], "me");
  manualBlocked.derivedState.status = "blocked";
  manualBlocked.derivedState.waitingOnPredecessorsOnly = true;
  manualBlocked.derivedState.isManualOverride = true;
  assert.equal(branchSummary([waitingNode, manualBlocked], []).firstBlocker?.id, "manual");

  const realBlocked = node("real", ["source"], "me");
  realBlocked.derivedState.status = "blocked";
  realBlocked.derivedState.waitingOnPredecessorsOnly = false;
  assert.equal(branchSummary([waitingNode, realBlocked], []).firstBlocker?.id, "real");
});

test("overviewData surfaces impactScoped artifacts with unresolved unknown impactReviews in versions without polluting deliveries", () => {
  const source = node("source", [], "publisher");
  const scopedArtifact: ArtifactRef = {
    id: "v6", logicalKey: "rules", title: "邀请规则说明.md", version: 6, kind: "doc", uri: "rules.md",
    updatedAt: "2026-12-29", status: "delivered", uploadedByMemberId: "publisher", impactScoped: true,
  };
  source.artifactRefs = [scopedArtifact];
  const downstreamOwned = node("downstream_owned", ["source"], "alice");
  const downstreamUnowned = node("downstream_unowned", ["source"], "publisher");
  downstreamUnowned.ownerMemberIds = [];
  const nodes = [source, downstreamOwned, downstreamUnowned];

  const snapshot = {
    nodes,
    agentDispatches: [],
    deliveryReferences: [],
    impactReviews: [
      {
        id: "ir_unknown_1", projectId: "project", nodeId: "downstream_owned", sourceNodeId: "source",
        artifactId: "v6", previousId: "v5", changedRuleIds: ["r1"], reason: "unknown",
        decision: "unknown", createdBy: "publisher", createdAt: "2026-12-29",
      },
    ],
  } as unknown as ProjectSnapshot;

  const data = overviewData(snapshot, nodes, "publisher");
  assert.equal(data.deliveries.length, 0);
  assert.equal(data.versions.length, 1);
  assert.equal(data.versions[0]?.artifact.id, "v6");
  assert.equal(data.versions[0]?.referenceOnly, true);
  assert.equal(data.versions[0]?.pendingImpactCount, 1);

  // Even when the only unresolved unknown review targets an unowned downstream node, versions stays non-empty.
  const unownedOnlySnapshot = {
    nodes: [source, downstreamUnowned],
    agentDispatches: [],
    deliveryReferences: [],
    impactReviews: [
      {
        id: "ir_unknown_2", projectId: "project", nodeId: "downstream_unowned", sourceNodeId: "source",
        artifactId: "v6", previousId: "v5", changedRuleIds: ["r1"], reason: "unknown",
        decision: "unknown", createdBy: "publisher", createdAt: "2026-12-29",
      },
    ],
  } as unknown as ProjectSnapshot;
  const unownedData = overviewData(unownedOnlySnapshot, [source, downstreamUnowned], "publisher");
  assert.equal(unownedData.deliveries.length, 0);
  assert.equal(unownedData.versions.length, 1);
  assert.equal(unownedData.versions[0]?.memberId, "publisher");
  assert.equal(unownedData.versions[0]?.pendingImpactCount, 1);

  // Once resolved, no phantom unknown row remains.
  unownedOnlySnapshot.impactReviews![0]!.resolution = "unaffected";
  const resolvedData = overviewData(unownedOnlySnapshot, [source, downstreamUnowned], "publisher");
  assert.equal(resolvedData.versions.length, 0);
});

test("firstCollaboration and classifyAgentConnection stay aligned across online, registered standby, and pending agents", () => {
  const now = Date.parse("2026-12-29T12:00:00.000Z");
  const fiveMinAgo = new Date(now - 5 * 60_000).toISOString();
  const twoHoursAgo = new Date(now - 2 * 60 * 60_000).toISOString();

  const mkAgent = (partial: Partial<AgentInfo>): AgentInfo => ({
    id: partial.id ?? "ag_1",
    name: partial.name ?? "WorkBuddy",
    ownerMemberId: "me",
    kind: "workbuddy",
    transport: "mcp_stdio",
    autonomyCap: "L3_AUTONOMOUS",
    presence: partial.presence ?? "online",
    scopes: ["read", "write_collab"],
    allowedProjectIds: [],
    ...(partial.lastHeartbeatAt ? { lastHeartbeatAt: partial.lastHeartbeatAt } : {}),
    ...(partial.revokedAt ? { revokedAt: partial.revokedAt } : {}),
  });

  const makeSnap = (agents: AgentInfo[]): ProjectSnapshot =>
    ({
      project: { id: "project", name: "团队邀请", defaultTrack: "engineering", maxAutoHops: 2, repoUrls: [], createdAt: "" },
      members: [
        { id: "me", displayName: "许遥", defaultAutonomy: "L2_SEMI_AUTO", manifest: { roles: [], keywords: [], ownedPaths: [], summary: "" } },
      ],
      agents,
      nodes: [],
      threadItems: [],
      agentDispatches: [],
    }) as unknown as ProjectSnapshot;

  // Stale heartbeat (>15m) -> registered (standby), NOT connected/online
  const staleAgent = mkAgent({ lastHeartbeatAt: twoHoursAgo, presence: "online" });
  assert.equal(classifyAgentConnection(staleAgent, now), "registered");
  const staleCollab = firstCollaboration(makeSnap([staleAgent]), "me", now);
  assert.equal(staleCollab.connected, false);
  assert.equal(staleCollab.registered.length, 1);

  // Recent heartbeat (<=15m) + online -> online AND connected
  const liveAgent = mkAgent({ lastHeartbeatAt: fiveMinAgo, presence: "online" });
  assert.equal(classifyAgentConnection(liveAgent, now), "online");
  const liveCollab = firstCollaboration(makeSnap([liveAgent]), "me", now);
  assert.equal(liveCollab.connected, true);
  assert.equal(liveCollab.online.length, 1);
  assert.equal(liveCollab.registered.length, 0);

  // Never called or revoked -> pending, NOT connected
  const pendingAgent = mkAgent({ presence: "offline" });
  const revokedAgent = mkAgent({ lastHeartbeatAt: fiveMinAgo, presence: "online", revokedAt: fiveMinAgo });
  assert.equal(classifyAgentConnection(pendingAgent, now), "pending");
  assert.equal(classifyAgentConnection(revokedAgent, now), "pending");
  const pendingCollab = firstCollaboration(makeSnap([pendingAgent, revokedAgent]), "me", now);
  assert.equal(pendingCollab.connected, false);
  assert.equal(pendingCollab.registered.length, 0);
});

test("resolveInitialWorkflowViewMode preserves returning users on map while defaulting fresh sessions to overview", () => {
  const mkStorage = (entries: Record<string, string>) => {
    const map = new Map(Object.entries(entries));
    return {
      get length() { return map.size; },
      key(i: number) { return [...map.keys()][i] ?? null; },
      getItem(k: string) { return map.get(k) ?? null; },
    };
  };

  const empty = mkStorage({});
  assert.equal(hasPriorRossyLocalState(empty), false);
  assert.deepEqual(resolveInitialWorkflowViewMode({ hasNodeDeepLink: false, storage: empty }), {
    mode: "overview", returningUserDefault: false,
  });

  // Default device settings written by main.tsx before first login must NOT mark a fresh user as returning.
  const freshBootDeviceSettings = mkStorage({ rossy_device_settings_v2: "{\"version\":2}" });
  assert.equal(hasPriorRossyLocalState(freshBootDeviceSettings), false);
  assert.deepEqual(resolveInitialWorkflowViewMode({ hasNodeDeepLink: false, storage: freshBootDeviceSettings }), {
    mode: "overview", returningUserDefault: false,
  });

  // Passing mount-time priorStateHint=false keeps fresh logins on overview even after AuthScreen writes profile keys.
  const justLoggedIn = mkStorage({
    rossy_saved_profiles_v1: "[{\"id\":\"p1\"}]",
    rossy_active_profile_id_v1: "p1",
  });
  assert.deepEqual(
    resolveInitialWorkflowViewMode({ hasNodeDeepLink: false, storage: justLoggedIn, priorStateHint: false }),
    { mode: "overview", returningUserDefault: false },
  );

  const returning = mkStorage({ rossy_saved_profiles_v1: "[{\"id\":\"p1\"}]" });
  assert.equal(hasPriorRossyLocalState(returning), true);
  assert.deepEqual(resolveInitialWorkflowViewMode({ hasNodeDeepLink: false, storage: returning }), {
    mode: "map", returningUserDefault: true,
  });

  const explicitOverview = mkStorage({
    rossy_saved_profiles_v1: "[{\"id\":\"p1\"}]",
    [WORKFLOW_VIEW_MODE_KEY]: "overview",
  });
  assert.deepEqual(resolveInitialWorkflowViewMode({ hasNodeDeepLink: false, storage: explicitOverview }), {
    mode: "overview", returningUserDefault: false,
  });

  assert.deepEqual(resolveInitialWorkflowViewMode({ hasNodeDeepLink: true, storage: empty }), {
    mode: "map", returningUserDefault: false,
  });
});
test("overview counts each affected output once and separates known reviews from unknown scope", () => {
  const { snapshot, nodes } = queueSnapshot();
  nodes[1]!.ownerMemberIds.push("other");
  snapshot.impactReviews![1]!.decision = "unknown";
  const data = overviewData(snapshot, nodes, "sender");
  assert.equal(data.reviewCount, 1);
  assert.equal(data.unknownCount, 1);
  for (const id of ["me", "other"]) {
    const row = data.versions.find(r => r.memberId === id);
    assert.equal(row?.pendingImpactCount, 1);
    assert.equal(row?.unknownImpactCount, 0);
  }
  assert.equal(data.versions.find(r => r.memberId === "test")?.unknownImpactCount, 1);
  snapshot.impactReviews![0]!.resolution = "unaffected";
  assert.equal(overviewData(snapshot, nodes, "sender").reviewCount, 0);
});

test("actionGroups coalesces Steward handoff_drift into the canonical release/scope ledger card", () => {
  const { snapshot } = queueSnapshot();
  snapshot.coordinatorProposals = [
    {
      id: "cprop_drift_1",
      workspaceId: "ws",
      projectId: "project",
      runId: "crun_1",
      scenario: "handoff_drift",
      kind: "steering_suggestion",
      severity: "warn",
      title: "运行中会话纠偏",
      rationale: "文档已更新至 v2",
      confidence: 0.9,
      engine: "rules",
      status: "pending",
      targetMemberIds: ["me"],
      relatedNodeIds: ["source", "api"],
      evidence: [],
      groupVisibility: "project",
      groupIds: [],
      actionPayload: {
        sourceNodeId: "source",
        artifactId: "v3",
        artifactVersion: 3,
        logicalKey: "doc",
        driftRole: "session_steering",
        steeringTargets: [
          {
            targetNodeId: "api",
            targetMemberId: "me",
            suggestedSteeringBody: "请同步 v3",
            priority: "normal",
            artifactId: "v3",
            artifactVersion: 3,
          },
        ],
      },
      createdAt: "2026-12-30T00:00:00.000Z",
      updatedAt: "2026-12-30T00:00:00.000Z",
      expiresAt: "2027-01-01T00:00:00.000Z",
    },
  ];
  const groups = actionGroups(snapshot, "me", selectInboxSummary(snapshot, "me"));
  const releaseGroup = groups.find((g) => g.id === "release:v3");
  assert.ok(releaseGroup, "Steward session_steering must merge into release:v3");
  assert.equal(releaseGroup.primary.kind, "impact", "Ledger impact card stays primary over advisory Steward");
  assert.ok(releaseGroup.items.some((i) => i.kind === "steward"));
  assert.equal(groups.filter((g) => g.items.some((i) => i.kind === "steward")).length, 1);
});

test("R4 + R7: unknown_scope_assist stays publisher-only in inbox/overview and outgoing handoff appears in sender waiting queue", () => {
  const { snapshot } = queueSnapshot();
  snapshot.coordinatorProposals = [
    {
      id: "cprop_scope_pub",
      workspaceId: "ws",
      projectId: "project",
      runId: "crun_scope",
      scenario: "handoff_drift",
      kind: "steering_suggestion",
      severity: "info",
      title: "范围预判",
      rationale: "仅发布人确认",
      confidence: 0.85,
      engine: "rules",
      status: "pending",
      targetMemberIds: ["sender"],
      relatedNodeIds: ["source", "api"],
      evidence: [],
      groupVisibility: "project",
      groupIds: [],
      actionPayload: {
        sourceNodeId: "source",
        artifactId: "v3",
        artifactVersion: 3,
        logicalKey: "doc",
        driftRole: "unknown_scope_assist",
      },
      createdAt: "2026-12-30T00:00:00.000Z",
      updatedAt: "2026-12-30T00:00:00.000Z",
      expiresAt: "2027-01-01T00:00:00.000Z",
    },
  ];
  // Downstream node owner ("me") MUST NOT see or review publisher's unknown_scope_assist
  const meSummary = selectInboxSummary(snapshot, "me");
  assert.equal(meSummary.pendingCoordinatorProposals.length, 0);
  assert.equal(overviewData(snapshot, snapshot.nodes, "me").proposals.length, 0);
  // Publisher ("sender") DOES see it
  const senderSummary = selectInboxSummary(snapshot, "sender");
  assert.equal(senderSummary.pendingCoordinatorProposals.length, 1);
  assert.equal(overviewData(snapshot, snapshot.nodes, "sender").proposals.length, 1);

  // R7: Outgoing pending handoff invite sent by "sender" to "me" appears in sender's waiting queue without inflating inboxCount
  const baseCount = senderSummary.inboxCount;
  snapshot.threadItems.push({
    id: "ti_handoff_out",
    nodeId: "source",
    kind: "request",
    visibility: "public",
    authorMemberId: "sender",
    approvedByOwner: true,
    body: "请接手源节点主责",
    chainDepth: 0,
    idempotencyKey: "k_handoff_out",
    createdAt: "2026-12-30T01:00:00.000Z",
    request: {
      requestId: "req_handoff_out",
      intent: "handoff",
      handoffMode: "replace_primary",
      handoffDecision: "pending",
      targetMemberIds: ["me"],
      priority: "P1",
      blocking: false,
      acceptanceCriteria: [],
      status: "assigned",
    },
  });
  const senderAfter = selectInboxSummary(snapshot, "sender");
  assert.equal(senderAfter.inboxCount, baseCount, "Outgoing waiting handoff must not inflate inboxCount");
  assert.equal(senderAfter.outgoingPendingHandoffs.length, 1);
  const senderGroups = actionGroups(snapshot, "sender", senderAfter);
  const waitingInvite = senderGroups.find((g) => g.id === "request:req_handoff_out");
  assert.ok(waitingInvite, "Sender must see outgoing handoff invite to cancel it");
  assert.equal(waitingInvite.primary.queue, "waiting");
});

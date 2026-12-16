import assert from "node:assert/strict";
import test from "node:test";
import type { EnrichedWorkNode, ProjectSnapshot, WorkflowFilterState } from "../src/types.ts";
import { isElicitationRelevantToMember, selectInboxSummary } from "../src/utils/inbox.ts";
import {
  canNavBack,
  canNavForward,
  createNavHistory,
  isEditableElement,
  pushNavEntry,
  stepNavBack,
  stepNavForward,
  type NavEntry,
} from "../src/utils/navHistory.ts";
import {
  canMemberDeleteNode,
  classifySubNodeVisibility,
  describeNodeDeleteImpact,
  extractMentionedMemberIds,
  filterSnapshotNodes,
  isWaitingOnPredecessorsOnly,
  suggestPredecessorNodes,
  wouldCreateDependencyCycleLocal,
} from "../src/utils/workflow.ts";

function makeNode(overrides: Partial<EnrichedWorkNode> & { id: string; title: string }): EnrichedWorkNode {
  return {
    projectId: "p1",
    description: "",
    track: "engineering",
    priority: "P2",
    linkedParentIds: [],
    promotedToCanvas: false,
    groundedInEventIds: [],
    dependsOn: [],
    ownerMemberIds: ["m_bob"],
    groupIds: [],
    groupVisibility: "project",
    artifactRefs: [],
    threadVersion: 1,
    posX: 100,
    posY: 100,
    derivedState: {
      status: "active",
      isManualOverride: false,
      reasons: ["推进中"],
      openRequestIds: [],
      openElicitationIds: [],
      pendingOwnerDraftCount: 0,
      completionPercent: 20,
    },
    createdAt: "2026-12-16T00:00:00.000Z",
    updatedAt: "2026-12-16T00:00:00.000Z",
    ...overrides,
  };
}

function makeSnapshot(nodes: EnrichedWorkNode[]): ProjectSnapshot {
  return {
    project: {
      id: "p1",
      name: "测试项目",
      description: "",
      defaultTrack: "engineering",
      maxAutoHops: 2,
      repoUrls: [],
      createdAt: "2026-12-16T00:00:00.000Z",
    },
    members: [
      {
        id: "m_bob",
        displayName: "后端小王",
        defaultAutonomy: "L2_SEMI_AUTO",
        manifest: { roles: ["后端"], keywords: ["接口"], ownedPaths: [], summary: "后端" },
      },
      {
        id: "m_alice",
        displayName: "前端小李",
        defaultAutonomy: "L2_SEMI_AUTO",
        manifest: { roles: ["前端"], keywords: ["界面"], ownedPaths: [], summary: "前端" },
      },
      {
        id: "m_chen",
        displayName: "产品小陈",
        defaultAutonomy: "L3_AUTONOMOUS",
        manifest: { roles: ["产品"], keywords: ["方案"], ownedPaths: [], summary: "产品" },
      },
    ],
    groups: [
      {
        id: "grp_pay",
        projectId: "p1",
        name: "支付",
        description: "",
        color: "terracotta",
        memberIds: ["m_bob", "m_alice"],
        createdByMemberId: "m_chen",
        createdAt: "2026-12-16T00:00:00.000Z",
        updatedAt: "2026-12-16T00:00:00.000Z",
      },
    ],
    agents: [],
    nodes,
    threadItems: [],
    elicitations: [],
    ownerDrafts: [],
    worktrees: [],
    conflicts: [],
    recentWebhooks: [],
    recentAuditLogs: [],
  };
}

test("B-8: orphan sub-node whose parent is hidden/deleted promotes to canvas satellite instead of vanishing", () => {
  const orphan = makeNode({
    id: "n_sub",
    title: "隐藏父节点下的子项",
    parentId: "n_deleted_parent",
    ownerMemberIds: ["m_bob"],
  });
  const res = classifySubNodeVisibility({
    node: orphan,
    allNodes: [orphan],
    viewerMemberId: "m_bob",
    expandAll: false,
  });
  assert.equal(res.displayMode, "satellite");
});

test("B-1/B-2 unified filter: member + group + priority + track compose cleanly with zero hidden state", () => {
  const n1 = makeNode({ id: "n1", title: "确认价格方案", ownerMemberIds: ["m_chen"], groupIds: ["grp_pay"], priority: "P0", track: "general" });
  const n2 = makeNode({ id: "n2", title: "支付后端接口", ownerMemberIds: ["m_bob"], groupIds: ["grp_pay"], priority: "P1", track: "engineering" });
  const n3 = makeNode({ id: "n3", title: "其他模块", ownerMemberIds: ["m_alice"], groupIds: [], priority: "P2", track: "engineering" });
  const snap = makeSnapshot([n1, n2, n3]);

  const base: WorkflowFilterState = {
    q: "",
    memberId: "all",
    groupId: "all",
    priority: "all",
    timeRange: "all",
    track: "all",
  };
  assert.equal(filterSnapshotNodes(snap, base).length, 3);
  assert.deepEqual(
    filterSnapshotNodes(snap, { ...base, groupId: "grp_pay", track: "general" }).map((n) => n.id),
    ["n1"],
  );
  assert.deepEqual(
    filterSnapshotNodes(snap, { ...base, memberId: "m_bob" }).map((n) => n.id),
    ["n2"],
  );
  assert.deepEqual(
    filterSnapshotNodes(snap, { ...base, groupId: "__ungrouped__" }).map((n) => n.id),
    ["n3"],
  );
});

test("B-11 & unified Inbox count: elicitations filter by relevance and inboxCount excludes conflicts", () => {
  const snap = makeSnapshot([makeNode({ id: "n1", title: "接口联调" })]);
  snap.threadItems.push({
    id: "ti_1",
    nodeId: "n1",
    kind: "request",
    visibility: "public",
    authorMemberId: "m_chen",
    approvedByOwner: true,
    body: "请评审",
    chainDepth: 0,
    request: {
      requestId: "req_1",
      targetMemberIds: ["m_bob"],
      blocking: true,
      acceptanceCriteria: [],
      status: "assigned",
    },
    createdAt: "2026-12-16T01:00:00.000Z",
  });
  snap.elicitations.push({
    id: "el_1",
    requestId: "req_2",
    nodeId: "n1",
    mode: "confirm_split",
    question: "谁负责？",
    candidates: [{ memberId: "m_bob", verdict: "partial", confidence: 0.7, reason: "后端" }],
    offlineHints: [],
    status: "open",
    createdAt: "2026-12-16T01:05:00.000Z",
  });
  snap.conflicts.push({
    repoName: "rossy",
    filePath: "types.ts",
    severity: "high",
    participants: [
      { memberId: "m_bob", agentId: "ag1", nodeId: "n1", branch: "b1" },
      { memberId: "m_alice", agentId: "ag2", nodeId: "n1", branch: "b2" },
    ],
  });

  // Bob is request target + elicitation candidate => inboxCount = 2 (NOT 3, conflicts separate)
  const bobInbox = selectInboxSummary(snap, "m_bob");
  assert.equal(bobInbox.inboxCount, 2);
  assert.equal(bobInbox.conflictCount, 1);
  assert.equal(bobInbox.relevantElicitations.length, 1);

  // Alice is neither request target nor elicitation candidate => inboxCount = 0
  const aliceInbox = selectInboxSummary(snap, "m_alice");
  assert.equal(aliceInbox.inboxCount, 0);
  assert.equal(aliceInbox.relevantElicitations.length, 0);
  assert.equal(isElicitationRelevantToMember(snap.elicitations[0]!, "m_alice", snap.threadItems), false);
});

test("Hand-typed @mentions resolve both member names and peer group names", () => {
  const snap = makeSnapshot([]);
  const ids = extractMentionedMemberIds("请 @前端小李 和 @支付 帮忙核对", snap.members, snap.groups);
  assert.ok(ids.includes("m_alice"));
  assert.ok(ids.includes("m_bob"));
});

test("Predecessor inference, machine-readable waitingOnPredecessorsOnly, and cycle guard", () => {
  const n1 = makeNode({
    id: "n1",
    title: "确认价格方案",
    groupIds: ["grp_pay"],
    createdAt: "2026-12-16T01:00:00.000Z",
  });
  const n2 = makeNode({
    id: "n2",
    title: "后端提供接口",
    groupIds: ["grp_pay"],
    dependsOn: ["n1"],
    derivedState: {
      status: "blocked",
      isManualOverride: false,
      reasons: ["等待前置：确认价格方案"],
      waitingOnPredecessorsOnly: true,
      openRequestIds: [],
      openElicitationIds: [],
      pendingOwnerDraftCount: 0,
      completionPercent: 0,
    },
  });
  assert.equal(isWaitingOnPredecessorsOnly(n2), true);
  assert.equal(wouldCreateDependencyCycleLocal([n1, n2], "n1", ["n2"]), true);

  const suggestions = suggestPredecessorNodes(
    [n1],
    "在确认价格方案之后，后端提供价格查询接口",
    { activeGroupId: "grp_pay" },
  );
  assert.equal(suggestions[0]?.nodeId, "n1");
  assert.equal(suggestions[0]?.autoSelect, true);
});

test("Navigation history stack: deduplicates, steps back/forward, truncates forward branch, and guards editable targets", () => {
  const e1: NavEntry = { tab: "workflow", workflowViewMode: "map", groupId: "all", nodeId: null, settingsSection: null };
  const e2: NavEntry = { tab: "workflow", workflowViewMode: "map", groupId: "grp_pay", nodeId: null, settingsSection: null };
  const e3: NavEntry = { tab: "workflow", workflowViewMode: "map", groupId: "grp_pay", nodeId: "n1", settingsSection: null };
  const e4: NavEntry = { tab: "inbox", workflowViewMode: "map", groupId: "grp_pay", nodeId: null, settingsSection: null };

  let h = createNavHistory(e1);
  assert.equal(canNavBack(h), false);
  assert.equal(canNavForward(h), false);

  h = pushNavEntry(h, e1); // duplicate ignored
  assert.equal(h.entries.length, 1);

  h = pushNavEntry(h, e2);
  h = pushNavEntry(h, e3);
  assert.equal(h.index, 2);
  assert.equal(canNavBack(h), true);

  const b1 = stepNavBack(h);
  assert.deepEqual(b1.entry, e2);
  assert.equal(canNavForward(b1.state), true);

  const f1 = stepNavForward(b1.state);
  assert.deepEqual(f1.entry, e3);

  const b2 = stepNavBack(f1.state);
  const branched = pushNavEntry(b2.state, e4);
  assert.equal(branched.entries.length, 3);
  assert.equal(canNavForward(branched), false);
  assert.deepEqual(branched.entries[2], e4);

  assert.equal(isEditableElement({ tagName: "INPUT" } as unknown as EventTarget), true);
  assert.equal(isEditableElement({ tagName: "TEXTAREA" } as unknown as EventTarget), true);
  assert.equal(isEditableElement({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget), true);
  assert.equal(isEditableElement({ tagName: "BUTTON" } as unknown as EventTarget), false);
});

test("Node delete permission and impact summary mirror backend rules", () => {
  const nOwned = makeNode({ id: "n1", title: "后端接口", ownerMemberIds: ["m_bob"] });
  const nDownstream = makeNode({ id: "n2", title: "前端联调", ownerMemberIds: ["m_alice"], dependsOn: ["n1"] });
  const nChild = makeNode({ id: "n3", title: "子项", ownerMemberIds: ["m_bob"], parentId: "n1" });
  const nUnowned = makeNode({ id: "n4", title: "空白误建", ownerMemberIds: [] });
  const snap = makeSnapshot([nOwned, nDownstream, nChild, nUnowned]);
  snap.members[2]!.workspaceRole = "admin";

  // Bob owns n1 -> allowed; Alice doesn't own n1 and isn't admin -> denied; Chen is admin -> allowed
  assert.equal(canMemberDeleteNode(snap, nOwned, "m_bob"), true);
  assert.equal(canMemberDeleteNode(snap, nOwned, "m_alice"), false);
  assert.equal(canMemberDeleteNode(snap, nOwned, "m_chen"), true);
  // Any member can delete an unassigned node
  assert.equal(canMemberDeleteNode(snap, nUnowned, "m_alice"), true);

  const impact = describeNodeDeleteImpact(snap, nOwned);
  assert.ok(impact.includes("1 条下游依赖"));
  assert.ok(impact.includes("1 个子项"));
});

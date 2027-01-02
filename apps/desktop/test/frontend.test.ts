import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createSignedAuthChallenge, verifyAuthChallengeProof } from "../../../apps/server/src/auth.ts";
import { sha256Utf8, solveAuthChallenge } from "../src/utils/authChallenge.ts";
import type {
  AgentInfo,
  EnrichedWorkNode,
  GraphChangeSet,
  ProjectSnapshot,
  WorkflowFilterState,
} from "../src/types.ts";
import {
  isAgentPluginOutdated,
  selectOutdatedPersonalAgents,
  selectPersonalAgentStatus,
} from "../src/utils/agentStatus.ts";
import {
  isStarterProjectName,
  normalizeLocale,
  translateServerMessage,
  translateStatusReason,
} from "../src/utils/i18nCore.ts";
import { computeSwimlaneLayout } from "../src/utils/swimlaneLayout.ts";
import { buildWeeklyReport } from "../src/utils/weeklyReport.ts";
import {
  buildAgentsMdFromLore,
  buildCursorMdcFromLore,
  buildEfficiencyCsv,
} from "../src/utils/exportFiles.ts";
import {
  normalizeSettingsSectionId,
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
} from "../src/components/settings/types.ts";
import {
  buildCommandPaletteItems,
  filterCommandPaletteItems,
} from "../src/utils/commandPalette.ts";
import {
  applySavedViewPreset,
  BUILTIN_SAVED_VIEWS,
  groupNodesForListView,
} from "../src/utils/listGrouping.ts";
import {
  buildRemoteMcpGuide,
  normalizeMcpEndpoint,
} from "../src/utils/mcpSnippet.ts";
import {
  isLocalServerUrl,
  isProfileSessionValid,
  listSavedProfiles,
  markProfileExpired,
  upsertSavedProfile,
} from "../src/authStorage.ts";
import {
  buildAgentReadArtifactPrompt,
  selectLatestActiveArtifacts,
  selectUpstreamHandoffArtifacts,
} from "../src/utils/handoff.ts";
import { getDesktopDeviceLabel } from "../src/utils/platform.ts";
import {
  isChangeSetActionableForMember,
  isElicitationRelevantToMember,
  selectInboxSummary,
} from "../src/utils/inbox.ts";
import {
  DRAIN_GRACE_MS,
  DRAIN_IDLE_GAP_MS,
  createMomentumDrain,
  evaluateMomentumDrain,
} from "../src/utils/swipeMomentum.ts";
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
  buildReadonlyTicketEvalPrompt,
  parseReadonlyEvalJson,
} from "../src/utils/proactiveResponderCore.ts";
import {
  canMemberApproveChangeSetOp,
  canMemberDeleteNode,
  classifySubNodeVisibility,
  computeGhostPreviewLayout,
  describeNodeDeleteImpact,
  extractMentionedMemberIds,
  filterSnapshotNodes,
  isWaitingOnPredecessorsOnly,
  parseTextToGraphOpsOffline,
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

test("Offline paragraph-to-graph parser distinguishes explicit ordering (blocks) vs parallel (related)", () => {
  const snap = makeSnapshot([
    makeNode({ id: "n_existing", title: "已有鉴权基础", ownerMemberIds: ["m_bob"] }),
  ]);
  const seqRes = parseTextToGraphOpsOffline(
    "1. 产品先确认支付价格方案\n2. 价格方案确认后，后端提供价格查询接口\n3. 接口完成后，前端设计支付弹窗界面",
    snap,
    { groupIds: ["grp_pay"] },
  );
  const addNodes = seqRes.ops.filter((o) => o.op === "add_node");
  const addEdges = seqRes.ops.filter((o) => o.op === "add_edge");
  assert.equal(addNodes.length, 3);
  assert.equal(addNodes[1]?.title, "后端提供价格查询接口");
  assert.equal(addNodes[2]?.title, "前端设计支付弹窗界面");
  assert.equal(addEdges.length, 2);
  assert.equal(addEdges[0]?.kind, "blocks");
  assert.equal(addEdges[1]?.kind, "blocks");

  const parRes = parseTextToGraphOpsOffline(
    "- 整理活动 FAQ 文档\n- 准备上线邮件模板",
    snap,
    { defaultTrack: "general" },
  );
  const parEdges = parRes.ops.filter((o) => o.op === "add_edge");
  assert.equal(parEdges.length, 1);
  assert.equal(parEdges[0]?.kind, "related");
});

test("Offline project creation keeps readiness dependencies local to the relevant step", () => {
  const snapshot = makeSnapshot([]);
  const plan = parseTextToGraphOpsOffline(
    "1. 产品先确认活动邀请规则\n2. 规则确认后，后端提供生成链接接口\n3. 接口就绪后前端完成活动页面联调\n4. 同步准备活动上线文案",
    snapshot,
  );
  const edges = plan.ops.filter(op => op.op === "add_edge");
  assert.deepEqual(edges.map(edge => edge.kind), ["blocks", "blocks", "related"]);
  assert.equal(plan.ops.filter(op => op.op === "add_node")[2]?.title, "前端完成活动页面联调");
  assert.equal(edges[1]?.quote, "接口就绪后前端完成活动页面联调");

  const parallel = parseTextToGraphOpsOffline(
    "1. 设计海报\n2. 同步准备活动文案\n3. 文案定稿后，交付给运营",
    snapshot,
  );
  assert.deepEqual(parallel.ops.filter(op => op.op === "add_edge").map(edge => edge.kind), ["related", "blocks"]);
  const paragraph = parseTextToGraphOpsOffline("完成后端接口，然后准备联调；同步准备活动文案", snapshot);
  assert.deepEqual(paragraph.ops.filter(op => op.op === "add_edge").map(edge => edge.kind), ["blocks", "related"]);
  assert.deepEqual(paragraph.ops.filter(op => op.op === "add_node").map(op => op.title),
    ["完成后端接口", "准备联调", "同步准备活动文案"]);
  const sync = parseTextToGraphOpsOffline("同步数据，完成后联调；同步完成后，检查日报", snapshot);
  assert.deepEqual(sync.ops.filter(op => op.op === "add_node").map(op => op.title),
    ["同步数据", "联调", "检查日报"]);
  assert.deepEqual(sync.ops.filter(op => op.op === "add_edge").map(edge => edge.kind), ["blocks", "blocks"]);
});

test("Ghost preview layout preserves negative x when inserting upstream of an existing node", () => {
  const existing = makeNode({ id: "n_target", title: "最终发布", posX: 100, posY: 200 });
  const cs: GraphChangeSet = {
    id: "gcs_1",
    projectId: "p1",
    source: "doc_plan_local",
    proposedByMemberId: "m_chen",
    summary: "补齐前置步骤",
    ops: [
      { op: "add_node", tempId: "tmp_1", title: "灰度演练", description: "先做演练", track: "engineering", priority: "P1" },
      { op: "add_edge", fromRef: "tmp_1", toRef: "n_target", kind: "blocks", reason: "演练后发布" },
    ],
    perOpConfidence: [0.9, 0.9],
    groundedInEventIds: [],
    groundedInArtifactIds: [],
    baseGraphVersion: 1,
    status: "pending",
    opStates: ["pending", "pending"],
    approvals: [],
    reviewerMemberIds: ["m_chen"],
    validationIssues: [],
    batches: [],
    createdAt: "2026-12-18T00:00:00.000Z",
    updatedAt: "2026-12-18T00:00:00.000Z",
  };
  const layout = computeGhostPreviewLayout([existing], cs);
  assert.ok(layout.tmp_1, "tmp_1 should receive coordinates");
  assert.ok(layout.tmp_1.posX < existing.posX, "upstream ghost node should sit left of existing node (negative x preserved)");
});

test("Unified Inbox counts pending GraphChangeSets by per-op authorization and pendingOwnerMemberIds claim invites", () => {
  const claimNode = makeNode({
    id: "n_claim",
    title: "待后端小王认领的前置接口",
    ownerMemberIds: [],
    pendingOwnerMemberIds: ["m_bob"],
  });
  const snap = makeSnapshot([claimNode]);
  snap.pendingGraphChangeSets = [
    {
      id: "gcs_2",
      projectId: "p1",
      source: "agent_proposal",
      proposedByMemberId: "m_alice",
      summary: "跨人建图提案",
      ops: [
        { op: "add_node", tempId: "tmp_a", title: "新节点", description: "描述", track: "engineering" },
      ],
      perOpConfidence: [0.9],
      groundedInEventIds: [],
      groundedInArtifactIds: [],
      baseGraphVersion: 1,
      status: "pending",
      opStates: ["pending"],
      approvals: [
        {
          opIndex: 0,
          requiredApproverGroups: [["m_bob"]],
          satisfiedGroupIndexes: [],
        },
      ],
      reviewerMemberIds: ["m_bob"],
      validationIssues: [],
      batches: [],
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    },
  ];

  assert.equal(
    canMemberApproveChangeSetOp("m_bob", snap.pendingGraphChangeSets[0]!.approvals[0], false),
    true,
  );
  assert.equal(
    canMemberApproveChangeSetOp("m_alice", snap.pendingGraphChangeSets[0]!.approvals[0], false),
    false,
  );
  assert.equal(isChangeSetActionableForMember(snap.pendingGraphChangeSets[0]!, snap, "m_bob"), true);
  assert.equal(isChangeSetActionableForMember(snap.pendingGraphChangeSets[0]!, snap, "m_alice"), false);

  const bobSummary = selectInboxSummary(snap, "m_bob");
  assert.equal(bobSummary.pendingGraphChangeSets.length, 1);
  assert.equal(bobSummary.pendingClaimNodes.length, 1);
  assert.equal(bobSummary.inboxCount, 2);

  const aliceSummary = selectInboxSummary(snap, "m_alice");
  assert.equal(aliceSummary.pendingGraphChangeSets.length, 0);
  assert.equal(aliceSummary.pendingClaimNodes.length, 0);
  assert.equal(aliceSummary.inboxCount, 0);
});

test("Sub-node with cross-parent blocks dependency promotes to satellite on canvas", () => {
  const parentA = makeNode({ id: "pA", title: "父A", ownerMemberIds: ["m_bob"] });
  const parentB = makeNode({ id: "pB", title: "父B", ownerMemberIds: ["m_bob"] });
  const subA = makeNode({
    id: "sA",
    title: "子A",
    parentId: "pA",
    ownerMemberIds: ["m_bob"],
    dependsOn: ["pB"],
  });
  const vis = classifySubNodeVisibility({
    node: subA,
    allNodes: [parentA, parentB, subA],
    viewerMemberId: "m_bob",
    expandAll: false,
  });
  assert.equal(vis.displayMode, "satellite");
  assert.ok(vis.reasons.includes("跨节点依赖"));
});

test("Swipe momentum drain absorbs trailing inertia and releases on idle gap or new gesture", () => {
  const mkWheel = (
    deltaX: number,
    deltaY = 0,
    extra: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; deltaMode: number }> = {},
  ) => ({
    deltaX,
    deltaY,
    deltaMode: extra.deltaMode ?? 0,
    ctrlKey: extra.ctrlKey ?? false,
    metaKey: extra.metaKey ?? false,
    altKey: extra.altKey ?? false,
  });

  // Back swipe committed at t=1000 with deltaX=-28
  let drain = createMomentumDrain(-1, 1000, -28);

  // Trailing decaying macOS inertia every 16ms is fully absorbed
  const inertiaSteps = [-26, -22, -17, -12, -8, -5, -3, -2, -1];
  let t = 1000;
  for (const dx of inertiaSteps) {
    t += 16;
    const r = evaluateMomentumDrain(drain, mkWheel(dx, -2), t);
    assert.equal(r.absorb, true, `expected momentum dx=${dx} at t=${t} to be absorbed`);
    assert.ok(r.nextState);
    drain = r.nextState;
  }

  // After a >=140ms quiet gap, a fresh canvas pan is released immediately
  const afterGap = evaluateMomentumDrain(drain, mkWheel(-18, 0), t + DRAIN_IDLE_GAP_MS + 10);
  assert.equal(afterGap.absorb, false);
  assert.equal(afterGap.nextState, null);

  // Pinch-to-zoom releases immediately even inside grace period
  const pinchDrain = createMomentumDrain(-1, 2000, -30);
  const pinchRes = evaluateMomentumDrain(pinchDrain, mkWheel(0, -4, { ctrlKey: true }), 2030);
  assert.equal(pinchRes.absorb, false);

  // Reversing direction after grace window releases immediately
  let revDrain = createMomentumDrain(-1, 3000, -30);
  revDrain = evaluateMomentumDrain(revDrain, mkWheel(-20, 0), 3100).nextState!;
  revDrain = evaluateMomentumDrain(revDrain, mkWheel(-12, 0), 3200).nextState!;
  const revRes = evaluateMomentumDrain(revDrain, mkWheel(14, 0), 3000 + DRAIN_GRACE_MS + 20);
  assert.equal(revRes.absorb, false);

  // Re-acceleration spike after decay releases immediately (fresh two-finger pan)
  let spikeDrain = createMomentumDrain(-1, 4000, -32);
  spikeDrain = evaluateMomentumDrain(spikeDrain, mkWheel(-20, 0), 4100).nextState!;
  spikeDrain = evaluateMomentumDrain(spikeDrain, mkWheel(-10, 0), 4200).nextState!;
  spikeDrain = evaluateMomentumDrain(spikeDrain, mkWheel(-3, 0), 4260).nextState!;
  const spikeRes = evaluateMomentumDrain(spikeDrain, mkWheel(-24, 0), 4300);
  assert.equal(spikeRes.absorb, false);
});

test("Personal Agent status prioritizes current member and distinguishes active, standby, and unconfigured", () => {
  const now = Date.parse("2026-12-18T12:00:00.000Z");
  const fiveMinAgo = new Date(now - 5 * 60_000).toISOString();
  const twoHoursAgo = new Date(now - 2 * 60 * 60_000).toISOString();

  const mkAgent = (partial: Partial<AgentInfo>): AgentInfo => ({
    id: partial.id ?? "ag_1",
    name: partial.name ?? "我的 Codex",
    ownerMemberId: partial.ownerMemberId ?? "m_me",
    kind: partial.kind ?? "codex",
    transport: "mcp_stdio",
    autonomyCap: "L3_AUTONOMOUS",
    presence: partial.presence ?? "online",
    ...(partial.lastHeartbeatAt ? { lastHeartbeatAt: partial.lastHeartbeatAt } : {}),
    ...(partial.revokedAt ? { revokedAt: partial.revokedAt } : {}),
  });

  // 1) New cloud member with 0 personal Agents must see "接入我的 Agent" even when teammates are active
  const teammatesOnly = [
    mkAgent({ id: "ag_t1", ownerMemberId: "m_other1", lastHeartbeatAt: fiveMinAgo }),
    mkAgent({ id: "ag_t2", ownerMemberId: "m_other2", lastHeartbeatAt: fiveMinAgo }),
  ];
  const unconfigured = selectPersonalAgentStatus(teammatesOnly, "m_newbie", now);
  assert.equal(unconfigured.state, "unconfigured");
  assert.equal(unconfigured.label, "接入我的 Agent");
  assert.equal(unconfigured.teamConnectedCount, 2);

  // 2) Newly generated token without first MCP call -> standby ("待接入")
  const awaitingFirstCall = selectPersonalAgentStatus(
    [...teammatesOnly, mkAgent({ id: "ag_me", ownerMemberId: "m_me", kind: "antigravity" })],
    "m_me",
    now,
  );
  assert.equal(awaitingFirstCall.state, "standby");
  assert.equal(awaitingFirstCall.label, "Antigravity 待接入");

  // 3) Personal Agent active within 15m -> active ("Antigravity 活跃")
  const active = selectPersonalAgentStatus(
    [
      ...teammatesOnly,
      mkAgent({
        id: "ag_me",
        ownerMemberId: "m_me",
        kind: "antigravity",
        lastHeartbeatAt: fiveMinAgo,
      }),
    ],
    "m_me",
    now,
  );
  assert.equal(active.state, "active");
  assert.equal(active.label, "Antigravity 活跃");

  // 4) Personal Agent last called 2 hours ago -> standby ("Antigravity 待命")
  const standby = selectPersonalAgentStatus(
    [
      mkAgent({
        id: "ag_me",
        ownerMemberId: "m_me",
        kind: "antigravity",
        lastHeartbeatAt: twoHoursAgo,
      }),
    ],
    "m_me",
    now,
  );
  assert.equal(standby.state, "standby");
  assert.equal(standby.label, "Antigravity 待命");

  // 5) Multiple personal Agents (1 active + 1 standby)
  const multi = selectPersonalAgentStatus(
    [
      mkAgent({ id: "ag_m1", ownerMemberId: "m_me", kind: "codex", lastHeartbeatAt: fiveMinAgo }),
      mkAgent({ id: "ag_m2", ownerMemberId: "m_me", kind: "antigravity", lastHeartbeatAt: twoHoursAgo }),
      mkAgent({ id: "ag_rev", ownerMemberId: "m_me", kind: "cursor", revokedAt: twoHoursAgo }),
    ],
    "m_me",
    now,
  );
  assert.equal(multi.state, "active");
  assert.equal(multi.myAgentCount, 2);
  assert.equal(multi.myActiveCount, 1);
  assert.equal(multi.label, "我的 Agent · 1/2 活跃");
});

test("buildRemoteMcpGuide generates valid Streamable HTTP configs for all supported Agents", () => {
  assert.equal(normalizeMcpEndpoint("http://203.0.113.10:4310/"), "http://203.0.113.10:4310/mcp");
  assert.equal(normalizeMcpEndpoint("https://rossy.example.com/mcp"), "https://rossy.example.com/mcp");

  // 1) Codex uses TOML with [mcp_servers.rossy.http_headers]
  const codex = buildRemoteMcpGuide({
    kind: "codex",
    serverUrl: "http://203.0.113.10:4310/",
    agentId: "ag_codex_1",
    token: "rsy_tok_abc",
  });
  assert.equal(codex.endpointUrl, "http://203.0.113.10:4310/mcp");
  assert.match(codex.snippet, /\[mcp_servers\.rossy\]/);
  assert.match(codex.snippet, /url = "http:\/\/203\.0\.113\.10:4310\/mcp"/);
  assert.match(codex.snippet, /\[mcp_servers\.rossy\.http_headers\]/);
  assert.match(codex.snippet, /Authorization = "Bearer rsy_tok_abc"/);
  assert.match(codex.configPathWin, /%USERPROFILE%\\\.codex\\config\.toml/);

  // 2) Claude Code provides both CLI quickCommand and JSON config
  const claude = buildRemoteMcpGuide({
    kind: "claude_code",
    serverUrl: "https://rossy.example.com",
    agentId: "ag_claude_1",
    token: "rsy_tok_xyz",
  });
  assert.ok(claude.quickCommand?.command.includes("claude mcp add --transport http rossy https://rossy.example.com/mcp"));
  const parsedClaude = JSON.parse(claude.snippet);
  assert.equal(parsedClaude.mcpServers.rossy.type, "http");
  assert.equal(parsedClaude.mcpServers.rossy.url, "https://rossy.example.com/mcp");
  assert.equal(parsedClaude.mcpServers.rossy.headers.Authorization, "Bearer rsy_tok_xyz");

  // 3) Cursor / Antigravity / WorkBuddy produce valid JSON with url + headers
  for (const kind of ["cursor", "antigravity", "workbuddy"] as const) {
    const g = buildRemoteMcpGuide({
      kind,
      serverUrl: "http://203.0.113.10:4310",
      agentId: `ag_${kind}`,
      token: `tok_${kind}`,
    });
    const parsed = JSON.parse(g.snippet);
    assert.equal(parsed.mcpServers.rossy.url, "http://203.0.113.10:4310/mcp");
    assert.equal(parsed.mcpServers.rossy.headers.Authorization, `Bearer tok_${kind}`);
    assert.equal(parsed.mcpServers.rossy.headers["X-Rossy-Agent-Id"], `ag_${kind}`);
  }

  // 4) OpenClaw & LangGraph
  const oc = buildRemoteMcpGuide({
    kind: "openclaw",
    serverUrl: "http://203.0.113.10:4310",
    agentId: "ag_oc",
    token: "tok_oc",
  });
  assert.match(oc.snippet, /transport: "streamable-http"/);

  const lg = buildRemoteMcpGuide({
    kind: "langgraph",
    serverUrl: "http://203.0.113.10:4310",
    agentId: "ag_lg",
    token: "tok_lg",
  });
  assert.match(lg.snippet, /ROSSY_MCP_URL=http:\/\/203\.0\.113\.10:4310\/mcp/);
});

test("isLocalServerUrl and getDesktopDeviceLabel distinguish local vs remote cloud endpoints", () => {
  assert.equal(isLocalServerUrl("http://127.0.0.1:4310"), true);
  assert.equal(isLocalServerUrl("http://localhost:4310/"), true);
  assert.equal(isLocalServerUrl("https://rossy.example.com"), false);
  assert.equal(isLocalServerUrl("http://203.0.113.10:4310"), false);
  assert.equal(getDesktopDeviceLabel(false), "Rossy Web Companion");
  assert.match(getDesktopDeviceLabel(true), /^Rossy Desktop \((macOS|Windows|Linux)\)$/);
});

test("selectUpstreamHandoffArtifacts aggregates versioned handoffs, ack states, and update flags", () => {
  const upstreamNode = makeNode({
    id: "n_spec",
    title: "确认登录错误码规范",
    ownerMemberIds: ["m_liu"],
    artifactRefs: [
      {
        id: "art_v1",
        kind: "doc",
        title: "登录错误码规范.md",
        uri: "/api/v1/artifacts/art_v1/content",
        role: "handoff",
        status: "superseded",
        logicalKey: "login-errors.md",
        version: 1,
        summary: "初版规范",
        acknowledgedBy: {
          m_willer: { version: 1, acknowledgedAt: "2026-12-19T01:00:00Z" },
        },
        updatedAt: "2026-12-19T01:00:00Z",
      },
      {
        id: "art_v2",
        kind: "doc",
        title: "登录错误码规范.md",
        uri: "/api/v1/artifacts/art_v2/content",
        role: "handoff",
        status: "delivered",
        logicalKey: "login-errors.md",
        version: 2,
        summary: "统一返回 INVALID_CREDENTIALS",
        updatedAt: "2026-12-19T02:00:00Z",
      },
      {
        id: "art_draft",
        kind: "doc",
        title: "内部草稿.md",
        uri: "/api/v1/artifacts/art_draft/content",
        role: "working_draft",
        status: "draft",
        logicalKey: "internal.md",
        version: 1,
        updatedAt: "2026-12-19T02:05:00Z",
      },
    ],
  });
  const downstreamNode = makeNode({
    id: "n_impl",
    title: "联调登录接口",
    dependsOn: ["n_spec"],
    ownerMemberIds: ["m_willer"],
  });
  const snapshot = makeSnapshot([upstreamNode, downstreamNode]);

  const active = selectLatestActiveArtifacts(upstreamNode.artifactRefs);
  assert.equal(active.length, 2);
  assert.equal(active.find((a) => a.logicalKey === "login-errors.md")?.id, "art_v2");

  const handoffs = selectUpstreamHandoffArtifacts(snapshot, downstreamNode, "m_willer");
  assert.equal(handoffs.length, 1);
  assert.equal(handoffs[0]?.artifact.id, "art_v2");
  assert.equal(handoffs[0]?.version, 2);
  assert.equal(handoffs[0]?.acknowledgedByMe, false);
  assert.equal(handoffs[0]?.priorAckVersion, 1);
  assert.equal(handoffs[0]?.hasNewerVersionSinceAck, true);

  const prompt = buildAgentReadArtifactPrompt({
    sourceNodeTitle: upstreamNode.title,
    targetNodeTitle: downstreamNode.title,
    artifact: handoffs[0]!.artifact,
  });
  assert.match(prompt, /rossy_read_artifact\(artifactId="art_v2"\)/);
  assert.match(prompt, /v2/);
});

test("isProfileSessionValid rejects expired or empty-token profiles and upsertSavedProfile prunes stale expired duplicates", () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  const prevLocal = (globalThis as Record<string, unknown>).localStorage;
  const prevSession = (globalThis as Record<string, unknown>).sessionStorage;
  (globalThis as Record<string, unknown>).localStorage = mockStorage;
  (globalThis as Record<string, unknown>).sessionStorage = mockStorage;
  try {
    const oldProfile = upsertSavedProfile(
      "https://getrossy.me",
      {
        authMode: "strict",
        workspace: { id: "ws_old", name: "111 的空间", createdAt: "2026-12-21T00:00:00Z" },
        member: {
          id: "m_old",
          displayName: "111",
          email: "test@example.com",
          workspaceRole: "owner",
          defaultAutonomy: "draft_for_owner",
          manifest: { roles: [], keywords: [], summary: "" },
        },
      },
      "tok_old_123",
    );
    assert.equal(isProfileSessionValid(oldProfile), true);

    const afterExpire = markProfileExpired(oldProfile.id, true);
    assert.equal(afterExpire.length, 1);
    assert.equal(isProfileSessionValid(afterExpire[0]), false);

    // Re-registering the same email on a brand-new workspace should automatically remove the stale expired duplicate
    const freshProfile = upsertSavedProfile(
      "https://getrossy.me",
      {
        authMode: "strict",
        workspace: { id: "ws_new", name: "新空间", createdAt: "2026-12-21T01:00:00Z" },
        member: {
          id: "m_new",
          displayName: "新用户",
          email: "TEST@example.com",
          workspaceRole: "owner",
          defaultAutonomy: "draft_for_owner",
          manifest: { roles: [], keywords: [], summary: "" },
        },
      },
      "tok_fresh_456",
    );
    assert.equal(isProfileSessionValid(freshProfile), true);
    const profiles = listSavedProfiles();
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0]?.id, freshProfile.id);
  } finally {
    if (prevLocal === undefined) delete (globalThis as Record<string, unknown>).localStorage;
    else (globalThis as Record<string, unknown>).localStorage = prevLocal;
    if (prevSession === undefined) delete (globalThis as Record<string, unknown>).sessionStorage;
    else (globalThis as Record<string, unknown>).sessionStorage = prevSession;
  }
});

test("Pure-JS sha256Utf8 matches Node crypto byte-for-byte and solveAuthChallenge passes server verification", async () => {
  const samples = [
    "",
    "hello rossy",
    "chg_abc:salt_123:42",
    "你好 Rossy 多人协作画布 — UTF-8 多字节校验测试超过六十四字节分块边界 0123456789abcdef0123456789abcdef",
  ];
  for (const s of samples) {
    const actualHex = Buffer.from(sha256Utf8(s)).toString("hex");
    const expectedHex = createHash("sha256").update(s, "utf8").digest("hex");
    assert.equal(actualHex, expectedHex);
  }

  const secret = "test-challenge-secret-key";
  const challenge = createSignedAuthChallenge(secret, 12);
  const proof = await solveAuthChallenge(challenge);
  const verified = verifyAuthChallengeProof(secret, proof, 12);
  assert.equal(verified.ok, true);
});

test("Bilingual i18n helpers normalize locales, recognize starter projects, translate server messages, and format English agent status", () => {
  assert.equal(normalizeLocale("en-US"), "en");
  assert.equal(normalizeLocale("EN"), "en");
  assert.equal(normalizeLocale("zh-CN"), "zh");
  assert.equal(normalizeLocale("fr-FR"), null);

  assert.equal(isStarterProjectName("快速上手项目"), true);
  assert.equal(isStarterProjectName("Quickstart Project"), true);
  assert.equal(isStarterProjectName("Checkout v2"), false);

  assert.equal(
    translateServerMessage("邮箱或密码错误", "en"),
    "Incorrect email or password.",
  );
  assert.equal(translateServerMessage("邮箱或密码错误", "zh"), "邮箱或密码错误");
  assert.equal(
    translateServerMessage("当前服务器未开放公开注册", "en"),
    "Public signups are disabled on this server.",
  );
  assert.equal(translateStatusReason("暂无进行中的请求", "en"), "No open requests");
  assert.equal(
    translateStatusReason("等待前置：Connect Your Personal AI", "en"),
    "Waiting on: Connect Your Personal AI",
  );
  assert.equal(
    translateStatusReason("分支 feat/auth 测试未通过", "en"),
    "Branch feat/auth tests failing",
  );

  const now = Date.parse("2026-12-22T10:00:00.000Z");
  const unconfigured = selectPersonalAgentStatus([], "m_me", now, "en");
  assert.equal(unconfigured.label, "Connect My Agent");

  const active = selectPersonalAgentStatus(
    [
      {
        id: "ag_1",
        name: "My Antigravity",
        kind: "antigravity",
        ownerMemberId: "m_me",
        presence: "online",
        scopes: ["read"],
        lastHeartbeatAt: "2026-12-22T09:58:00.000Z",
      } as AgentInfo,
    ],
    "m_me",
    now,
    "en",
  );
  assert.equal(active.state, "active");
  assert.equal(active.label, "Antigravity Live");
});

test("computeSwimlaneLayout arranges 24+ nodes into Member and Track swimlanes with zero overlap and topological ordering", () => {
  const members = [
    {
      id: "m_me",
      displayName: "Lin",
      defaultAutonomy: "L2_GUARDED" as const,
      manifest: { roles: ["Backend"], keywords: [], ownedPaths: [], summary: "" },
    },
    {
      id: "m_teammate",
      displayName: "Alex",
      defaultAutonomy: "L2_GUARDED" as const,
      manifest: { roles: ["Product"], keywords: [], ownedPaths: [], summary: "" },
    },
  ];

  // Create 24 nodes across 2 members + unassigned, spanning engineering & general tracks + dependency chains
  const nodes: EnrichedWorkNode[] = Array.from({ length: 24 }, (_, idx) => {
    const id = `n_${idx + 1}`;
    const ownerMemberIds =
      idx % 5 === 0 ? [] : idx % 2 === 0 ? ["m_me"] : ["m_teammate"];
    const track = idx % 3 === 0 ? ("general" as const) : ("engineering" as const);
    const dependsOn = idx > 0 && idx % 4 !== 0 ? [`n_${idx}`] : [];
    return {
      id,
      projectId: "proj_scale",
      title: `Task ${idx + 1}`,
      description: "",
      track,
      priority: idx % 4 === 0 ? "P0" : "P2",
      ownerMemberIds,
      dependsOn,
      artifactRefs: [],
      posX: 0,
      posY: 0,
      createdAt: `2026-12-${String(1 + (idx % 20)).padStart(2, "0")}T10:00:00.000Z`,
      updatedAt: "2026-12-22T10:00:00.000Z",
      derivedState: {
        status: idx % 3 === 0 ? "completed" : idx % 7 === 0 ? "blocked" : "active",
        completionPercent: idx % 3 === 0 ? 100 : 50,
        reasons: [],
      },
    } as EnrichedWorkNode;
  });

  const memberLayout = computeSwimlaneLayout({
    nodes,
    members,
    currentMemberId: "m_me",
    mode: "member",
    isEn: true,
    ghosts: [{ id: "ghost_1", track: "engineering", ownerMemberId: "m_me", dependsOnIds: ["n_1"] }],
  });

  // 3 lanes: current member first, teammate second, Unassigned last
  assert.equal(memberLayout.lanes.length, 3);
  assert.equal(memberLayout.lanes[0]?.memberId, "m_me");
  assert.equal(memberLayout.lanes[0]?.isCurrentMember, true);
  assert.equal(memberLayout.lanes[1]?.memberId, "m_teammate");
  assert.equal(memberLayout.lanes[2]?.isUnassigned, true);

  // Every node + ghost has a unique non-overlapping (x, y) position
  const seenCoords = new Set<string>();
  for (const n of nodes) {
    const pos = memberLayout.positions[n.id];
    assert.ok(pos, `missing pos for ${n.id}`);
    const key = `${pos.x}:${pos.y}`;
    assert.equal(seenCoords.has(key), false, `overlap detected at ${key}`);
    seenCoords.add(key);
    for (const depId of n.dependsOn) {
      const depPos = memberLayout.positions[depId];
      assert.ok(depPos && pos.x > depPos.x, `expected ${n.id}.x > ${depId}.x`);
    }
  }
  assert.ok(memberLayout.positions["ghost_1"]);
  assert.equal(seenCoords.has(`${memberLayout.positions["ghost_1"]!.x}:${memberLayout.positions["ghost_1"]!.y}`), false);

  // Track mode splits strictly into Engineering & General lanes
  const trackLayout = computeSwimlaneLayout({
    nodes,
    members,
    mode: "track",
    isEn: false,
  });
  assert.equal(trackLayout.lanes.length, 2);
  assert.equal(trackLayout.lanes[0]?.track, "engineering");
  assert.equal(trackLayout.lanes[0]?.label, "研发轨道");
  assert.equal(trackLayout.lanes[1]?.track, "general");
  assert.equal(trackLayout.lanes[1]?.label, "非研发轨道");
  assert.equal(
    (trackLayout.lanes[0]?.nodeCount ?? 0) + (trackLayout.lanes[1]?.nodeCount ?? 0),
    24,
  );
});

test("buildWeeklyReport summarizes nodes, PRs, handoff artifacts, conflicts, and personal AI activity in zh and en", () => {
  const nowIso = "2026-12-22T12:00:00.000Z";
  const snapshot = {
    workspace: { id: "ws_1", name: "Acme AI Team", createdAt: "2026-12-01T00:00:00.000Z" },
    project: {
      id: "proj_1",
      name: "Checkout v2",
      description: "",
      track: "engineering",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: nowIso,
    },
    members: [
      {
        id: "m_1",
        displayName: "Lin",
        defaultAutonomy: "L2_GUARDED",
        manifest: { roles: ["Backend"], keywords: [], ownedPaths: [], summary: "" },
      },
      {
        id: "m_2",
        displayName: "Maya",
        defaultAutonomy: "L2_GUARDED",
        manifest: { roles: ["Frontend"], keywords: [], ownedPaths: [], summary: "" },
      },
    ],
    groups: [],
    agents: [
      {
        id: "ag_1",
        name: "Lin Codex",
        ownerMemberId: "m_1",
        kind: "codex",
        transport: "mcp_http",
        autonomyCap: "L2_GUARDED",
        presence: "online",
      },
      {
        id: "ag_2",
        name: "Maya Antigravity",
        ownerMemberId: "m_2",
        kind: "antigravity",
        transport: "mcp_http",
        autonomyCap: "L2_GUARDED",
        presence: "online",
      },
    ],
    nodes: [
      {
        id: "n_done",
        projectId: "proj_1",
        title: "Payment API Schema",
        description: "",
        track: "general",
        priority: "P0",
        ownerMemberIds: ["m_1"],
        dependsOn: [],
        artifactRefs: [
          {
            id: "art_1",
            kind: "doc",
            role: "handoff",
            status: "delivered",
            version: 2,
            title: "checkout-api-v2.md",
            provider: "local",
            uri: "https://docs.example.test/checkout-api-v2",
            summary: "Finalized webhook idempotency & retry contract",
            uploadedByMemberId: "m_1",
            acknowledgedBy: { m_2: { memberId: "m_2", version: 2, acknowledgedAt: "2026-12-21T12:00:00.000Z" } },
            agentReadBy: { m_2: { agentId: "ag_2", memberId: "m_2", version: 2, readAt: "2026-12-21T12:05:00.000Z" } },
            updatedAt: "2026-12-21T10:00:00.000Z",
          },
        ],
        posX: 0,
        posY: 0,
        createdAt: "2026-12-18T10:00:00.000Z",
        updatedAt: "2026-12-21T10:00:00.000Z",
        derivedState: { status: "completed", completionPercent: 100, reasons: [] },
      },
      {
        id: "n_active",
        projectId: "proj_1",
        title: "Checkout Drawer UI",
        description: "",
        track: "engineering",
        priority: "P1",
        ownerMemberIds: ["m_2"],
        dependsOn: ["n_done"],
        artifactRefs: [],
        posX: 400,
        posY: 0,
        createdAt: "2026-12-19T10:00:00.000Z",
        updatedAt: "2026-12-22T09:00:00.000Z",
        derivedState: { status: "active", completionPercent: 70, reasons: [] },
      },
      {
        id: "n_blocked",
        projectId: "proj_1",
        title: "Stripe Webhook Retry",
        description: "",
        track: "engineering",
        priority: "P0",
        ownerMemberIds: ["m_1"],
        dependsOn: ["n_active"],
        artifactRefs: [],
        posX: 800,
        posY: 0,
        createdAt: "2026-12-18T10:00:00.000Z",
        updatedAt: "2026-12-19T08:00:00.000Z",
        derivedState: {
          status: "blocked",
          completionPercent: 20,
          reasons: ["等待前置：Checkout Drawer UI"],
        },
      },
    ],
    threadItems: [
      {
        id: "th_1",
        projectId: "proj_1",
        nodeId: "n_active",
        kind: "status_update",
        authorMemberId: "m_2",
        body: "Completed responsive checkout modal and added unit tests",
        createdAt: "2026-12-22T09:00:00.000Z",
      },
    ],
    elicitations: [],
    ownerDrafts: [],
    worktrees: [
      {
        agentId: "ag_2",
        ownerMemberId: "m_2",
        nodeId: "n_active",
        repoName: "acme/web",
        branch: "feat/checkout-drawer",
        worktreePath: "/tmp/wt",
        changedFiles: ["src/checkout.tsx"],
        testStatus: "passing",
        githubPr: {
          repo: "acme/web",
          number: 142,
          title: "feat: checkout drawer UI",
          url: "https://github.com/acme/web/pull/142",
          state: "OPEN",
          reviewDecision: "APPROVED",
          ciStatus: "passing",
        },
        updatedAt: "2026-12-22T09:30:00.000Z",
      },
    ],
    conflicts: [
      {
        repoName: "acme/web",
        filePath: "src/types/payment.ts",
        severity: "high",
        participants: [
          { memberId: "m_1", agentId: "ag_1", nodeId: "n_blocked", branch: "feat/webhook-retry" },
          { memberId: "m_2", agentId: "ag_2", nodeId: "n_active", branch: "feat/checkout-drawer" },
        ],
      },
    ],
    recentWebhooks: [],
    recentAuditLogs: [],
    agentDispatches: [
      {
        id: "disp_1",
        projectId: "proj_1",
        nodeId: "n_active",
        targetKind: "artifact",
        targetId: "art_1",
        recipientMemberId: "m_2",
        status: "consumed_by_agent",
        consumedAt: "2026-12-21T12:05:00.000Z",
        updatedAt: "2026-12-21T12:05:00.000Z",
      },
    ],
  } as unknown as ProjectSnapshot;

  const zh = buildWeeklyReport({ snapshot, rangeDays: 7, locale: "zh", nowIso });
  assert.equal(zh.summary.totalNodes, 3);
  assert.equal(zh.summary.completedInPeriod, 1);
  assert.equal(zh.summary.prTotal, 1);
  assert.equal(zh.summary.prOpen, 1);
  assert.equal(zh.summary.deliveredArtifactsInPeriod, 1);
  assert.equal(zh.summary.agentConsumedHandoffsInPeriod, 1);
  assert.equal(zh.summary.conflictCount, 1);
  assert.ok(zh.markdown.includes("Checkout v2 — 团队与 AI 进展周报"));
  assert.ok(zh.markdown.includes("acme/web#142"));
  assert.ok(zh.markdown.includes("checkout-api-v2.md v2"));
  assert.ok(zh.markdown.includes("src/types/payment.ts"));
  assert.ok(zh.markdown.includes("Antigravity"));

  const en = buildWeeklyReport({ snapshot, rangeDays: 7, locale: "en", nowIso });
  assert.ok(en.markdown.includes("Checkout v2 — Team & AI Progress Report"));
  assert.ok(en.markdown.includes("Waiting on: Checkout Drawer UI"));
  assert.ok(en.markdown.includes("OPEN · Approved"));
  assert.ok(en.fileName.startsWith("rossy-weekly-checkout-v2-2026-12-22"));
  assert.ok(en.chatBotPayload.summary.includes("PRs: 1"));
});

test("Settings 2.0: 4-group x 14-section IA, legacy deep-link aliases & Config-as-Code / CSV exporters", () => {
  assert.equal(SETTINGS_GROUPS.length, 4);
  assert.equal(SETTINGS_SECTIONS.length, 14);

  // Legacy Settings 1.0 aliases resolve cleanly
  assert.equal(normalizeSettingsSectionId("device"), "workbench");
  assert.equal(normalizeSettingsSectionId("project_governance"), "project_general");
  assert.equal(normalizeSettingsSectionId("leases_guardrails"), "leases_guardrails");
  assert.equal(normalizeSettingsSectionId("unknown_tab"), null);

  // AGENTS.md & Cursor .mdc exporters skip archived entries and include globs
  const lore = [
    {
      id: "l1",
      workspaceId: "ws1",
      projectId: "p1",
      title: "Mirror protocol types",
      body: "Always update desktop types when changing packages/protocol.",
      category: "pitfall" as const,
      scopeGlobs: ["packages/protocol/**"],
      createdByMemberId: "m1",
      pinned: true,
      status: "active" as const,
      version: 2,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    },
    {
      id: "l2",
      workspaceId: "ws1",
      projectId: "p1",
      title: "Archived rule",
      body: "Should not appear",
      category: "convention" as const,
      scopeGlobs: [],
      createdByMemberId: "m1",
      pinned: false,
      status: "archived" as const,
      version: 1,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
    },
  ];
  const agentsMd = buildAgentsMdFromLore("Rossy", lore);
  assert.ok(agentsMd.includes("Mirror protocol types"));
  assert.ok(agentsMd.includes("packages/protocol/**"));
  assert.ok(!agentsMd.includes("Archived rule"));

  const cursorMdc = buildCursorMdcFromLore("Rossy", lore);
  assert.ok(cursorMdc.startsWith("---\n"));
  assert.ok(cursorMdc.includes("globs: packages/protocol/**"));

  const csv = buildEfficiencyCsv({
    projectId: "p1",
    generatedAt: "2026-12-23T00:00:00.000Z",
    windowDays: 30,
    summary: {
      totalDrafts: 5,
      approvedUnedited: 4,
      editedAndSent: 1,
      dismissedOrStale: 0,
      firstPassApprovalRate: 0.8,
      reworkRate: 0.2,
      l3AutoPublishedCount: 2,
      l2PreflightCount: 3,
      l3AutonomousRatio: 0.4,
      medianHandoffConsentMinutes: 5,
      medianHandoffAgentReadMinutes: 2,
      totalMcpCalls: 42,
      steeringTotal: 2,
      steeringAcknowledged: 2,
      activeLeasesCount: 1,
      leaseConflictsPrevented: 3,
      activeLoreCount: 4,
    },
    byAgent: [
      {
        agentId: "ag1",
        agentName: "Alice, Antigravity",
        agentKind: "antigravity",
        ownerMemberId: "m1",
        ownerName: "Alice",
        totalDrafts: 5,
        approvedDrafts: 4,
        editedDrafts: 1,
        dismissedDrafts: 0,
        firstPassApprovalRate: 0.8,
        reworkRate: 0.2,
        autoPublishedReplies: 2,
        mcpCalls: 42,
        steeringReceived: 2,
        activeLeases: 1,
      },
    ],
    bottleneckNodes: [],
  });
  assert.ok(csv.includes('"Alice, Antigravity",antigravity,Alice,5,4,1,0,80%,20%,2,42,2,1'));
});

test("Command Palette & Calm Grouped List View: pending approvals, MCP URI, fuzzy ranking & dual-view bucketing", () => {
  const mkNode = (
    id: string,
    title: string,
    status: EnrichedWorkNode["derivedState"]["status"],
    extra: Partial<EnrichedWorkNode> = {},
  ): EnrichedWorkNode => ({
    id,
    projectId: "p_dual",
    title,
    description: "",
    track: "engineering",
    priority: "P1",
    ownerMemberIds: ["m_alice"],
    dependsOn: [],
    artifactRefs: [],
    threadVersion: 1,
    posX: 0,
    posY: 0,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-23T10:00:00.000Z",
    derivedState: {
      status,
      isManualOverride: false,
      reasons: [],
      unmetDependencyIds: [],
      openRequestIds: [],
      openElicitationIds: [],
      pendingOwnerDraftCount: 0,
      completionPercent: status === "completed" ? 100 : 40,
    },
    ...extra,
  });

  const n1 = mkNode("n_spec", "飞书 PRD 规范", "completed", {
    track: "general",
    ownerMemberIds: ["m_alice"],
  });
  const n2 = mkNode("n_api", "支付回调接口", "blocked", {
    priority: "P0",
    ownerMemberIds: ["m_bob"],
    dependsOn: ["n_spec"],
  });
  const n3 = mkNode("n_ui", "前端错误提示", "active", {
    priority: "P2",
    ownerMemberIds: ["m_alice"],
    dependsOn: ["n_api"],
  });
  const n4 = mkNode("n_unclaimed", "回归测试补齐", "unassigned", {
    ownerMemberIds: [],
  });

  const snap: ProjectSnapshot = {
    project: {
      id: "p_dual",
      name: "Dual View Project",
      description: "",
      defaultTrack: "engineering",
      maxAutoHops: 2,
      repoUrls: [],
      createdAt: "2026-12-20T00:00:00.000Z",
    },
    members: [
      {
        id: "m_alice",
        displayName: "Alice",
        defaultAutonomy: "L2_SEMI_AUTO",
        manifest: { roles: [], keywords: [], ownedPaths: [] },
      },
      {
        id: "m_bob",
        displayName: "Bob",
        defaultAutonomy: "L2_SEMI_AUTO",
        manifest: { roles: [], keywords: [], ownedPaths: [] },
      },
    ],
    groups: [
      {
        id: "g_core",
        projectId: "p_dual",
        name: "支付核心组",
        description: "",
        color: "terracotta",
        memberIds: ["m_alice", "m_bob"],
        createdByMemberId: "m_alice",
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    agents: [],
    nodes: [n1, n2, n3, n4],
    threadItems: [],
    elicitations: [],
    ownerDrafts: [],
    worktrees: [],
    conflicts: [],
    recentWebhooks: [],
    recentAuditLogs: [],
    agentDispatches: [
      {
        id: "dsp_pay_1",
        projectId: "p_dual",
        targetKind: "artifact",
        nodeId: "n_api",
        sourceNodeId: "n_spec",
        artifactId: "art_1",
        artifactVersion: 2,
        recipientMemberId: "m_bob",
        senderMemberId: "m_alice",
        title: "支付规范 v2",
        summary: "新增风控错误码",
        status: "awaiting_consent",
        createdAt: "2026-12-23T09:00:00.000Z",
        updatedAt: "2026-12-23T09:00:00.000Z",
      },
    ],
  };

  // 1. Command Palette items include pending consent dispatch for Bob + MCP URI for nodes + Settings jumps
  const paletteItems = buildCommandPaletteItems({
    snapshot: snap,
    projects: [snap.project],
    activeProjectId: "p_dual",
    currentMemberId: "m_bob",
    workflowViewMode: "map",
    hasActiveFilter: false,
  });
  const pendingDispatchItem = paletteItems.find((i) => i.id === "pending:dispatch:dsp_pay_1");
  assert.ok(pendingDispatchItem);
  assert.equal(pendingDispatchItem.category, "pending");
  assert.deepEqual(pendingDispatchItem.action, {
    type: "approve_dispatch",
    dispatchId: "dsp_pay_1",
    title: "支付规范 v2",
  });

  const apiNodeItem = paletteItems.find((i) => i.id === "node:n_api");
  assert.equal(apiNodeItem?.mcpUri, "rossy://nodes/n_api/context");

  const filteredPay = filterCommandPaletteItems(paletteItems, "支付");
  assert.ok(filteredPay.length >= 2);
  assert.ok(filteredPay.some((i) => i.id === "node:n_api"));

  const filteredFeishuSetting = filterCommandPaletteItems(paletteItems, "飞书");
  assert.ok(filteredFeishuSetting.some((i) => i.id === "settings:integrations"));

  // 2. Calm Grouped List View: status bucketing puts blocked first and completed last (defaultCollapsed)
  const statusBuckets = groupNodesForListView(snap.nodes, "status", {
    members: snap.members,
    groups: snap.groups,
    currentMemberId: "m_alice",
  });
  assert.equal(statusBuckets[0]?.id, "status:blocked");
  assert.equal(statusBuckets[statusBuckets.length - 1]?.id, "status:completed");
  assert.equal(statusBuckets[statusBuckets.length - 1]?.defaultCollapsed, true);

  // Owner bucketing places currentMemberId ("m_alice") first and unassigned last
  const ownerBuckets = groupNodesForListView(snap.nodes, "owner", {
    members: snap.members,
    groups: snap.groups,
    currentMemberId: "m_alice",
  });
  assert.equal(ownerBuckets[0]?.id, "owner:m_alice");
  assert.equal(ownerBuckets[ownerBuckets.length - 1]?.id, "owner:unassigned");

  // Built-in presets: related_to_me includes Bob's node (n_api) plus 1-hop upstream (n_spec) & downstream (n_ui)
  const relatedPreset = BUILTIN_SAVED_VIEWS.find((v) => v.presetKind === "related_to_me")!;
  const bobRelated = applySavedViewPreset(snap.nodes, snap.nodes, relatedPreset, "m_bob");
  assert.deepEqual(
    bobRelated.map((n) => n.id).sort(),
    ["n_api", "n_spec", "n_ui"],
  );

  const attentionPreset = BUILTIN_SAVED_VIEWS.find((v) => v.presetKind === "attention_needed")!;
  const attentionNodes = applySavedViewPreset(snap.nodes, snap.nodes, attentionPreset, "m_bob");
  assert.deepEqual(
    attentionNodes.map((n) => n.id),
    ["n_api"],
  );
});

test("Phases 1-3 desktop utils: parseReadonlyEvalJson, buildReadonlyTicketEvalPrompt, Inbox pendingAcceptanceBriefs & WeeklyReport acceptedDeliveriesInPeriod", () => {
  // 1. parseReadonlyEvalJson handles raw JSON, fenced JSON, Claude --output-format json wrapper, and invalid text
  const raw = parseReadonlyEvalJson(
    '{"verdict":"conflict","confidence":0.91,"summary":"字段类型不一致","negotiationAction":"counter_propose","hardConstraints":["保留旧字段"],"proposedContract":{"title":"支付契约","items":["status: number"]}}',
  );
  assert.equal(raw?.verdict, "conflict");
  assert.equal(raw?.negotiationAction, "counter_propose");
  assert.deepEqual(raw?.hardConstraints, ["保留旧字段"]);
  assert.equal(raw?.proposedContract?.title, "支付契约");

  const fenced = parseReadonlyEvalJson(
    '分析完成，结论如下：\n```json\n{"verdict":"aligned","confidence":0.95,"summary":"本地代码完全兼容","localFilesInspected":["src/api.ts"]}\n```',
  );
  assert.equal(fenced?.verdict, "aligned");
  assert.deepEqual(fenced?.localFilesInspected, ["src/api.ts"]);

  const claudeWrapped = parseReadonlyEvalJson(
    JSON.stringify({
      type: "result",
      result:
        '{"verdict":"impacted","confidence":0.88,"summary":"上游契约新增字段","acceptedContractHash":"ctr_123456"}',
    }),
  );
  assert.equal(claudeWrapped?.verdict, "impacted");
  assert.equal(claudeWrapped?.acceptedContractHash, "ctr_123456");

  assert.equal(parseReadonlyEvalJson("not json at all"), null);
  assert.equal(parseReadonlyEvalJson('{"verdict":"invalid_verdict","summary":"bad"}'), null);

  // 2. buildReadonlyTicketEvalPrompt includes round-specific instructions & roundBriefText
  const r1Prompt = buildReadonlyTicketEvalPrompt(
    {
      id: "ctkt_1",
      workspaceId: "ws_1",
      projectId: "p1",
      scenario: "plan_alignment",
      dedupeKey: "k1",
      triggerSummary: "接口字段冲突",
      involvedNodeIds: ["n1"],
      requestedMemberIds: ["m_bob"],
      groupVisibility: "project",
      groupIds: [],
      chainDossierText: "上游 PRD -> 后端接口",
      contextPayload: {},
      round: 1,
      maxRounds: 3,
      assessments: [],
      status: "open",
      deadlineAt: "2026-12-25T12:00:00.000Z",
      createdAt: "2026-12-25T11:00:00.000Z",
      updatedAt: "2026-12-25T11:00:00.000Z",
    },
    "后端接口研发",
  );
  assert.ok(r1Prompt.includes("第 1 轮独立代码核查"));

  const r3Prompt = buildReadonlyTicketEvalPrompt(
    {
      id: "ctkt_3",
      workspaceId: "ws_1",
      projectId: "p1",
      scenario: "plan_alignment",
      dedupeKey: "k3",
      triggerSummary: "最终表决",
      involvedNodeIds: ["n1"],
      requestedMemberIds: ["m_bob"],
      groupVisibility: "project",
      groupIds: [],
      chainDossierText: "上游 -> 下游",
      contextPayload: {},
      round: 3,
      maxRounds: 3,
      roundBriefText: "上一轮契约哈希 ctr_aaa vs ctr_bbb",
      assessments: [],
      status: "open",
      deadlineAt: "2026-12-25T12:00:00.000Z",
      createdAt: "2026-12-25T11:00:00.000Z",
      updatedAt: "2026-12-25T11:00:00.000Z",
    },
    "前端研发",
  );
  assert.ok(r3Prompt.includes("第 3 轮最终表决轮"));
  assert.ok(r3Prompt.includes("上一轮契约哈希 ctr_aaa vs ctr_bbb"));

  // 3. selectInboxSummary surfaces pendingAcceptanceBriefs per role (dev draft vs reviewer pending)
  const devNode = makeNode({ id: "n_dev", title: "后端核销接口", ownerMemberIds: ["m_bob"] });
  const nowIso = new Date().toISOString();
  const snap = makeSnapshot([devNode]);
  snap.acceptanceBriefs = [
    {
      id: "acb_draft",
      workspaceId: "ws_1",
      projectId: "p1",
      sourceNodeId: "n_dev",
      targetNodeIds: [],
      reviewerMemberIds: ["m_chen"],
      authorMemberId: "m_bob",
      version: 1,
      status: "draft_dev_review",
      humanSummary: "待研发确认",
      checklist: [{ id: "c1", title: "满减校验", expectedBehavior: "正常扣减", status: "pending" }],
      regressionRisks: [],
      caveats: [],
      prRefs: [],
      groupVisibility: "project",
      groupIds: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: "acb_sent",
      workspaceId: "ws_1",
      projectId: "p1",
      sourceNodeId: "n_dev",
      targetNodeIds: [],
      reviewerMemberIds: ["m_chen"],
      authorMemberId: "m_bob",
      version: 2,
      status: "awaiting_acceptance",
      humanSummary: "待产品验收",
      checklist: [{ id: "c2", title: "过期提示", expectedBehavior: "中文提示", status: "pending" }],
      regressionRisks: [],
      caveats: [],
      prRefs: [],
      groupVisibility: "project",
      groupIds: [],
      sentAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: "acb_done",
      workspaceId: "ws_1",
      projectId: "p1",
      sourceNodeId: "n_dev",
      targetNodeIds: [],
      reviewerMemberIds: ["m_chen"],
      authorMemberId: "m_bob",
      version: 3,
      status: "accepted",
      humanSummary: "已通过业务验收",
      checklist: [{ id: "c3", title: "全部通过", expectedBehavior: "通过", status: "passed" }],
      regressionRisks: [],
      caveats: [],
      prRefs: [],
      groupVisibility: "project",
      groupIds: [],
      decidedByMemberId: "m_chen",
      decidedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];

  const bobInbox = selectInboxSummary(snap, "m_bob");
  assert.deepEqual(
    bobInbox.pendingAcceptanceBriefs.map((b) => b.id),
    ["acb_draft"],
  );
  assert.equal(bobInbox.inboxCount, 1);

  const chenInbox = selectInboxSummary(snap, "m_chen");
  assert.deepEqual(
    chenInbox.pendingAcceptanceBriefs.map((b) => b.id),
    ["acb_sent"],
  );
  assert.equal(chenInbox.inboxCount, 1);

  // 4. buildWeeklyReport counts acceptedDeliveriesInPeriod
  const report = buildWeeklyReport({
    snapshot: snap,
    workspaceName: "测试空间",
    locale: "zh",
    rangeDays: 7,
  });
  assert.equal(report.summary.acceptedDeliveriesInPeriod, 1);
});

test("Plugin version detection flags legacy and semver < 0.7.0 while ignoring unconnected or revoked agents", () => {
  const agents: AgentInfo[] = [
    {
      id: "ag_unconnected",
      kind: "codex",
      name: "Unconnected Codex",
      ownerMemberId: "m_me",
      transport: "mcp_stdio",
      presence: "offline",
    },
    {
      id: "ag_legacy",
      kind: "claude_code",
      name: "Legacy Claude",
      ownerMemberId: "m_me",
      transport: "mcp_stdio",
      presence: "online",
      pluginVersion: "legacy",
    },
    {
      id: "ag_old_semver",
      kind: "codex",
      name: "Old Codex",
      ownerMemberId: "m_me",
      transport: "mcp_stdio",
      presence: "online",
      pluginVersion: "0.6.0",
    },
    {
      id: "ag_current",
      kind: "antigravity",
      name: "Current Antigravity",
      ownerMemberId: "m_me",
      transport: "mcp_stdio",
      presence: "online",
      pluginVersion: "0.7.0",
    },
    {
      id: "ag_revoked",
      kind: "codex",
      name: "Revoked Old",
      ownerMemberId: "m_me",
      transport: "mcp_stdio",
      presence: "offline",
      pluginVersion: "0.6.0",
      revokedAt: "2026-12-20T00:00:00.000Z",
    },
    {
      id: "ag_other_member",
      kind: "codex",
      name: "Teammate Old",
      ownerMemberId: "m_other",
      transport: "mcp_stdio",
      presence: "online",
      pluginVersion: "legacy",
    },
  ];

  assert.equal(isAgentPluginOutdated(agents[0]!), false);
  assert.equal(isAgentPluginOutdated(agents[1]!), true);
  assert.equal(isAgentPluginOutdated(agents[2]!), true);
  assert.equal(isAgentPluginOutdated(agents[3]!), false);
  assert.equal(isAgentPluginOutdated(agents[4]!), false);

  const outdated = selectOutdatedPersonalAgents(agents, "m_me", "0.7.0");
  assert.deepEqual(
    outdated.map((a) => a.id),
    ["ag_legacy", "ag_old_semver"],
  );
});

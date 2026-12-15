import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateOwnershipVotes,
  classifySubNodeVisibility,
  deriveNodeStatus,
  detectWorktreeConflicts,
  evaluateActionGate,
  evaluateAgentAccess,
  recommendMembersForNode,
  requiredScopeForMcpTool,
  validateSubNodeCreation,
  wouldCreateParentCycle,
  type AgentIdentity,
  type Member,
  type OwnershipVote,
  type PrivateDraft,
  type ThreadItem,
  type UnifiedElicitation,
  type WorkNode,
  type WorktreeSnapshot,
} from "../src/index.ts";

const alice: Member = {
  id: "m_alice",
  displayName: "Alice (前端)",
  defaultAutonomy: "L3_AUTONOMOUS",
  manifest: {
    roles: ["frontend", "ui"],
    keywords: ["弹窗", "样式", "React", "UI"],
    ownedPaths: ["apps/web/"],
    summary: "负责前端界面与交互体验",
  },
};

const bob: Member = {
  id: "m_bob",
  displayName: "Bob (后端)",
  defaultAutonomy: "L3_AUTONOMOUS",
  manifest: {
    roles: ["backend", "api"],
    keywords: ["token", "刷新", "鉴权", "接口"],
    ownedPaths: ["apps/server/"],
    summary: "负责服务端 API 与鉴权逻辑",
  },
};

const carol: Member = {
  id: "m_carol",
  displayName: "Carol (运营)",
  defaultAutonomy: "L3_AUTONOMOUS",
  manifest: {
    roles: ["operations", "marketing"],
    keywords: ["宣发", "文案", "排期", "客户"],
    ownedPaths: ["docs/marketing/"],
    summary: "负责宣发文案、上线节奏与用户通知",
  },
};

const agents: AgentIdentity[] = [
  {
    id: "ag_alice_agy",
    name: "Alice Antigravity",
    ownerMemberId: "m_alice",
    kind: "antigravity",
    transport: "mcp_stdio",
    autonomyCap: "L3_AUTONOMOUS",
    presence: "online",
  },
  {
    id: "ag_bob_codex",
    name: "Bob Codex",
    ownerMemberId: "m_bob",
    kind: "codex",
    transport: "mcp_stdio",
    autonomyCap: "L3_AUTONOMOUS",
    presence: "online",
  },
  {
    id: "ag_carol_openclaw",
    name: "Carol OpenClaw",
    ownerMemberId: "m_carol",
    kind: "openclaw",
    transport: "webhook",
    autonomyCap: "L3_AUTONOMOUS",
    presence: "offline",
  },
];

function baseNode(overrides: Partial<WorkNode> = {}): WorkNode {
  return {
    id: "n_1",
    projectId: "p_1",
    title: "登录超时处理",
    description: "优化登录超时与 token 刷新",
    track: "engineering",
    dependsOn: [],
    ownerMemberIds: ["m_bob"],
    artifactRefs: [],
    threadVersion: 3,
    createdAt: "2026-12-14T10:00:00.000Z",
    updatedAt: "2026-12-14T10:00:00.000Z",
    ...overrides,
  };
}

test("State inference automatically transitions without manual status selection", () => {
  const node = baseNode();
  const openReq: ThreadItem = {
    id: "t_1",
    nodeId: "n_1",
    kind: "request",
    visibility: "public",
    authorMemberId: "m_carol",
    approvedByOwner: true,
    body: "请补上 token 刷新宽限期",
    chainDepth: 0,
    idempotencyKey: "k1",
    request: {
      requestId: "req_1",
      targetMemberIds: ["m_bob"],
      blocking: true,
      acceptanceCriteria: ["单测通过"],
      status: "assigned",
    },
    createdAt: "2026-12-14T10:05:00.000Z",
  };

  // Active when assigned request is open
  const activeState = deriveNodeStatus({
    node,
    dependencyStatuses: {},
    threadItems: [openReq],
    elicitations: [],
    privateDrafts: [],
    worktrees: [],
    nowIso: "2026-12-14T10:10:00.000Z",
  });
  assert.equal(activeState.status, "active");

  // Pending owner confirmation when Agent submits a PrivateDraft
  const draft: PrivateDraft = {
    id: "d_1",
    nodeId: "n_1",
    requestId: "req_1",
    ownerMemberId: "m_bob",
    agentId: "ag_bob_codex",
    actionType: "reply",
    completionPercent: 95,
    confidence: 0.92,
    evidence: ["14/14 unit tests passing"],
    questionsForOwner: ["确认 expires_in 按秒返回？"],
    proposedReplyBody: "已完成宽限期实现",
    marksNodeComplete: true,
    proposedRequests: [],
    riskFlags: [],
    baseThreadVersion: 3,
    chainDepth: 1,
    status: "pending_owner",
    createdAt: "2026-12-14T10:20:00.000Z",
  };
  const pendingState = deriveNodeStatus({
    node,
    dependencyStatuses: {},
    threadItems: [openReq],
    elicitations: [],
    privateDrafts: [draft],
    worktrees: [],
    nowIso: "2026-12-14T10:21:00.000Z",
  });
  assert.equal(pendingState.status, "pending_owner_confirm");

  // Completed automatically once confirmed public reply resolves the request
  const reply: ThreadItem = {
    id: "t_2",
    nodeId: "n_1",
    kind: "reply",
    visibility: "public",
    authorMemberId: "m_bob",
    authorAgentId: "ag_bob_codex",
    approvedByOwner: true,
    body: "已完成宽限期实现，单测全绿。",
    chainDepth: 1,
    idempotencyKey: "k2",
    reply: {
      inReplyToRequestId: "req_1",
      completionPercent: 100,
      marksNodeComplete: true,
      evidence: ["14/14 unit tests passing"],
    },
    createdAt: "2026-12-14T10:25:00.000Z",
  };
  const doneState = deriveNodeStatus({
    node,
    dependencyStatuses: {},
    threadItems: [openReq, reply],
    elicitations: [],
    privateDrafts: [{ ...draft, status: "approved" }],
    worktrees: [],
    nowIso: "2026-12-14T10:26:00.000Z",
  });
  assert.equal(doneState.status, "completed");
  assert.equal(doneState.completionPercent, 100);
});

test("State inference prioritizes blocked and needs_clarification accurately", () => {
  const node = baseNode({ dependsOn: ["n_upstream"] });
  const elicitation: UnifiedElicitation = {
    id: "el_1",
    requestId: "req_2",
    nodeId: "n_1",
    mode: "resolve_ambiguity",
    question: "请确认负责人",
    candidates: [],
    offlineHints: [],
    status: "open",
    createdAt: "2026-12-14T10:00:00.000Z",
  };

  const blocked = deriveNodeStatus({
    node,
    dependencyStatuses: { n_upstream: "active" },
    threadItems: [],
    elicitations: [elicitation],
    privateDrafts: [],
    worktrees: [],
  });
  assert.equal(blocked.status, "blocked");

  const clarify = deriveNodeStatus({
    node,
    dependencyStatuses: { n_upstream: "completed" },
    threadItems: [],
    elicitations: [elicitation],
    privateDrafts: [],
    worktrees: [],
  });
  assert.equal(clarify.status, "needs_clarification");
});

test("Two-phase triage auto-routes clear single claim silently and coalesces multi-domain ambiguity into 1 card", () => {
  const clearVotes: OwnershipVote[] = [
    {
      requestId: "req_clear",
      agentId: "ag_bob_codex",
      ownerMemberId: "m_bob",
      verdict: "mine",
      confidence: 0.94,
      reason: "属于服务端 token 刷新逻辑",
      submittedAt: "2026-12-14T10:00:02.000Z",
    },
    {
      requestId: "req_clear",
      agentId: "ag_alice_agy",
      ownerMemberId: "m_alice",
      verdict: "not_mine",
      confidence: 0.97,
      reason: "不涉及前端页面",
      submittedAt: "2026-12-14T10:00:02.500Z",
    },
  ];

  const clearOutcome = aggregateOwnershipVotes({
    elicitationId: "el_clear",
    requestId: "req_clear",
    nodeId: "n_1",
    requestText: "把 token 刷新重试间隔改成指数退避",
    votes: clearVotes,
    members: [alice, bob, carol],
    agents,
  });
  assert.equal(clearOutcome.decision, "auto_assigned");
  if (clearOutcome.decision === "auto_assigned") {
    assert.deepEqual(clearOutcome.assignedMemberIds, ["m_bob"]);
  }

  // Cross-domain ambiguous request -> ONE unified clarification card (no spam!)
  const mixedVotes: OwnershipVote[] = [
    {
      requestId: "req_mixed",
      agentId: "ag_alice_agy",
      ownerMemberId: "m_alice",
      verdict: "partial",
      confidence: 0.72,
      suggestedScope: "超时弹窗 UI 样式",
      reason: "前半句涉及登录超时弹窗样式",
      submittedAt: "2026-12-14T10:01:02.000Z",
    },
    {
      requestId: "req_mixed",
      agentId: "ag_bob_codex",
      ownerMemberId: "m_bob",
      verdict: "mine",
      confidence: 0.91,
      suggestedScope: "token 刷新逻辑",
      reason: "后半句涉及后端 token 刷新接口",
      submittedAt: "2026-12-14T10:01:03.000Z",
    },
  ];

  const mixedOutcome = aggregateOwnershipVotes({
    elicitationId: "el_mixed",
    requestId: "req_mixed",
    nodeId: "n_1",
    requestText: "登录超时后弹窗样式有点怪，顺便把 token 刷新和宣发文案更新一下",
    votes: mixedVotes,
    members: [alice, bob, carol],
    agents,
  });
  assert.equal(mixedOutcome.decision, "needs_unified_elicitation");
  if (mixedOutcome.decision === "needs_unified_elicitation") {
    assert.equal(mixedOutcome.elicitation.mode, "confirm_split");
    assert.equal(mixedOutcome.elicitation.candidates.length, 2);
    // Offline Carol matched "宣发" / "文案" without blocking triage window
    assert.equal(mixedOutcome.elicitation.offlineHints.length, 1);
    assert.equal(mixedOutcome.elicitation.offlineHints[0]?.memberId, "m_carol");
  }
});

test("Dual-track autonomy lets non-dev auto-publish while engineering asks owner first", () => {
  const devNode = baseNode({ track: "engineering", threadVersion: 5 });
  const generalNode = baseNode({ track: "general", threadVersion: 5 });

  // Engineering final completion reply -> requires owner pre-flight (L2 default)
  const devDecision = evaluateActionGate({
    node: devNode,
    member: bob,
    agent: agents[1]!,
    actionType: "reply",
    marksNodeComplete: true,
    confidence: 0.95,
    questionsForOwner: [],
    riskFlags: [],
    baseThreadVersion: 5,
    chainDepth: 1,
  });
  assert.equal(devDecision.effectiveAutonomy, "L2_SEMI_AUTO");
  assert.equal(devDecision.outcome, "require_owner_preflight");

  // General (non-dev) high-confidence safe reply + downstream request -> auto_publish (L3 default!)
  const generalDecision = evaluateActionGate({
    node: generalNode,
    member: carol,
    agent: agents[2]!,
    actionType: "reply_and_request",
    marksNodeComplete: true,
    confidence: 0.91,
    questionsForOwner: [],
    riskFlags: [],
    baseThreadVersion: 5,
    chainDepth: 1,
  });
  assert.equal(generalDecision.effectiveAutonomy, "L3_AUTONOMOUS");
  assert.equal(generalDecision.outcome, "auto_publish");

  // Even in L3 general track, a risk red line or loop guard escalates to owner!
  const riskyGeneralDecision = evaluateActionGate({
    node: generalNode,
    member: carol,
    agent: agents[2]!,
    actionType: "reply",
    confidence: 0.96,
    questionsForOwner: [],
    riskFlags: ["external_commitment"],
    baseThreadVersion: 5,
    chainDepth: 1,
  });
  assert.equal(riskyGeneralDecision.outcome, "require_owner_preflight");

  const loopGuardDecision = evaluateActionGate({
    node: generalNode,
    member: carol,
    agent: agents[2]!,
    actionType: "request",
    confidence: 0.96,
    questionsForOwner: [],
    riskFlags: [],
    baseThreadVersion: 5,
    chainDepth: 2,
    maxAutoHops: 2,
  });
  assert.equal(loopGuardDecision.outcome, "require_owner_preflight");

  // Stale thread context guard
  const staleDecision = evaluateActionGate({
    node: generalNode,
    member: carol,
    agent: agents[2]!,
    actionType: "reply",
    confidence: 0.95,
    questionsForOwner: [],
    riskFlags: [],
    baseThreadVersion: 4,
    chainDepth: 1,
  });
  assert.equal(staleDecision.outcome, "reject_stale_context");
});

test("Worktree hotspot conflict detector flags overlapping edits across members", () => {
  const snapshots: WorktreeSnapshot[] = [
    {
      agentId: "ag_alice_agy",
      ownerMemberId: "m_alice",
      nodeId: "n_fe",
      repoName: "rossy-app",
      branch: "feat/login-modal",
      worktreePath: "/tmp/wt-fe",
      changedFiles: ["./apps/web/Modal.tsx", "packages/protocol/src/types.ts"],
      testStatus: "passing",
      updatedAt: "2026-12-14T10:00:00.000Z",
    },
    {
      agentId: "ag_bob_codex",
      ownerMemberId: "m_bob",
      nodeId: "n_be",
      repoName: "rossy-app",
      branch: "feat/token-refresh",
      worktreePath: "/tmp/wt-be",
      changedFiles: ["apps/server/auth.ts", "packages/protocol/src/types.ts"],
      testStatus: "passing",
      updatedAt: "2026-12-14T10:02:00.000Z",
    },
  ];

  const conflicts = detectWorktreeConflicts(snapshots);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0]?.filePath, "packages/protocol/src/types.ts");
  assert.equal(conflicts[0]?.severity, "high");
  assert.equal(conflicts[0]?.participants.length, 2);
});

test("Tiered visibility shows cross-owner, shared, P0, or blocking sub-nodes as satellites and keeps same-owner micro steps in micro-track", () => {
  const parent = baseNode({ id: "p_api", ownerMemberIds: ["m_bob"], priority: "P1" });
  const sharedSub = baseNode({
    id: "s_shared",
    parentId: "p_api",
    linkedParentIds: ["p_ui"],
    ownerMemberIds: ["m_bob"],
    priority: "P2",
  });
  const crossOwnerSub = baseNode({
    id: "s_cross",
    parentId: "p_api",
    ownerMemberIds: ["m_alice"],
    priority: "P2",
  });
  const microSub = baseNode({
    id: "s_micro",
    parentId: "p_api",
    ownerMemberIds: ["m_bob"],
    priority: "P2",
  });

  const sharedVis = classifySubNodeVisibility({
    node: sharedSub,
    derivedStatus: "active",
    parentNodes: [parent],
    viewerMemberId: "m_bob",
  });
  assert.equal(sharedVis.displayMode, "satellite");

  const crossVis = classifySubNodeVisibility({
    node: crossOwnerSub,
    derivedStatus: "active",
    parentNodes: [parent],
    viewerMemberId: "m_bob",
  });
  assert.equal(crossVis.displayMode, "satellite");

  const microVis = classifySubNodeVisibility({
    node: microSub,
    derivedStatus: "active",
    parentNodes: [parent],
    viewerMemberId: "m_bob",
  });
  assert.equal(microVis.displayMode, "micro_track");

  const expandedVis = classifySubNodeVisibility({
    node: microSub,
    derivedStatus: "active",
    parentNodes: [parent],
    viewerMemberId: "m_bob",
    expandAll: true,
  });
  assert.equal(expandedVis.displayMode, "satellite");
});

test("4-layer sub-request guard blocks near-duplicates, ungrounded agent sub-nodes, and DAG parent cycles", () => {
  const parent = baseNode({ id: "p_1", title: "支付回调联调" });
  const existingChild = baseNode({
    id: "c_1",
    parentId: "p_1",
    title: "统一鉴权错误码规范",
    description: "统一 401 错误码常量定义",
  });

  // Layer 1: Pre-write semantic duplicate block
  const dupCheck = validateSubNodeCreation({
    existingNodes: [parent, existingChild],
    title: "统一鉴权错误码规范",
    description: "统一 401 错误码定义",
    parentId: "p_1",
  });
  assert.equal(dupCheck.allowed, false);
  assert.ok(dupCheck.similarMatches.length >= 1);

  // Layer 2: Agent grounding enforcement
  const ungroundedAgentCheck = validateSubNodeCreation({
    existingNodes: [parent, existingChild],
    title: "补齐灰度回滚脚本",
    parentId: "p_1",
    authorAgentId: "ag_bob_codex",
    groundedInEventIds: [],
  });
  assert.equal(ungroundedAgentCheck.allowed, false);

  const groundedAgentCheck = validateSubNodeCreation({
    existingNodes: [parent, existingChild],
    title: "补齐灰度回滚脚本",
    parentId: "p_1",
    authorAgentId: "ag_bob_codex",
    groundedInEventIds: ["ti_source_1"],
  });
  assert.equal(groundedAgentCheck.allowed, true);

  // Layer 4: Cycle prevention in multi-parent DAG
  assert.equal(wouldCreateParentCycle([parent, existingChild], "p_1", "c_1"), true);
  assert.equal(wouldCreateParentCycle([parent, existingChild], "c_1", "p_1"), false);
});

test("Smart drag-to-assign recommender ranks best-matching member using manifest, adjacency, and worktrees", () => {
  const uiNode = baseNode({
    id: "n_ui_task",
    title: "修复登录超时弹窗 UI 样式",
    description: "调整 React 弹窗布局和样式细节",
    track: "engineering",
    ownerMemberIds: [],
  });
  const recs = recommendMembersForNode({
    node: uiNode,
    allNodes: [uiNode],
    members: [alice, bob, carol],
    agents,
    worktrees: [],
    threadItems: [],
  });
  assert.equal(recs[0]?.memberId, "m_alice");
  assert.ok((recs[0]?.score ?? 0) > (recs[1]?.score ?? 0));
});

test("GitHub PR CI failure or merge conflict automatically infers blocked status", () => {
  const engNode = baseNode({ id: "n_gh", track: "engineering" });
  const failingCiWt: WorktreeSnapshot = {
    agentId: "ag_bob_codex",
    ownerMemberId: "m_bob",
    nodeId: "n_gh",
    repoName: "rossy-core",
    branch: "feat/auth-refresh",
    worktreePath: "/tmp/wt-auth",
    changedFiles: ["apps/server/src/auth.ts"],
    testStatus: "passing",
    githubPr: {
      repo: "team/rossy-core",
      number: 42,
      title: "feat: auth refresh",
      url: "https://github.com/team/rossy-core/pull/42",
      state: "OPEN",
      ciStatus: "failing",
      failingChecks: ["unit-tests"],
      mergeable: "MERGEABLE",
    },
    updatedAt: "2026-12-14T10:10:00.000Z",
  };
  const derived = deriveNodeStatus({
    node: engNode,
    dependencyStatuses: {},
    threadItems: [],
    elicitations: [],
    privateDrafts: [],
    worktrees: [failingCiWt],
    nowIso: "2026-12-14T10:15:00.000Z",
  });
  assert.equal(derived.status, "blocked");
  assert.ok(derived.reasons.some((r) => r.includes("PR #42") && r.includes("unit-tests")));
});

test("Scoped token access control enforces revocation (401), capability scopes (403), and project allow-list (403)", () => {
  const readOnlyAgent: AgentIdentity = {
    ...agents[0]!,
    scopes: ["read"],
    allowedProjectIds: ["proj_alpha"],
  };
  assert.equal(requiredScopeForMcpTool("rossy_search_workspace"), "read");
  assert.equal(requiredScopeForMcpTool("rossy_submit_reply"), "write_collab");

  const okRead = evaluateAgentAccess({
    agent: readOnlyAgent,
    requiredScope: "read",
    projectId: "proj_alpha",
  });
  assert.equal(okRead.allowed, true);

  const deniedScope = evaluateAgentAccess({
    agent: readOnlyAgent,
    requiredScope: "write_collab",
    projectId: "proj_alpha",
  });
  assert.equal(deniedScope.allowed, false);
  assert.equal(deniedScope.status, "denied_scope");
  assert.equal(deniedScope.httpStatus, 403);

  const deniedProj = evaluateAgentAccess({
    agent: readOnlyAgent,
    requiredScope: "read",
    projectId: "proj_beta",
  });
  assert.equal(deniedProj.allowed, false);
  assert.equal(deniedProj.status, "denied_project");
  assert.equal(deniedProj.httpStatus, 403);

  const revoked = evaluateAgentAccess({
    agent: { ...readOnlyAgent, revokedAt: "2026-12-15T00:00:00.000Z" },
    requiredScope: "read",
    projectId: "proj_alpha",
  });
  assert.equal(revoked.allowed, false);
  assert.equal(revoked.status, "denied_revoked");
  assert.equal(revoked.httpStatus, 401);
});

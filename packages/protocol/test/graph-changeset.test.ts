import assert from "node:assert/strict";
import test from "node:test";
import {
  applyAllowedOpOverride,
  classifySubNodeVisibility,
  computeIncrementalLayout,
  computeOpApprovals,
  deriveNodeStatus,
  inferTrackForMember,
  requiredScopeForMcpTool,
  requiredScopeForRestRoute,
  validateGraphChangeSet,
  type GraphOp,
  type Member,
  type WorkNode,
} from "../src/index.ts";

function makeNode(overrides: Partial<WorkNode> & { id: string; title: string }): WorkNode {
  return {
    projectId: "proj_1",
    description: "",
    track: "engineering",
    priority: "P2",
    dependsOn: [],
    relatedTo: [],
    ownerMemberIds: [],
    artifactRefs: [],
    threadVersion: 1,
    createdAt: "2026-12-18T00:00:00.000Z",
    updatedAt: "2026-12-18T00:00:00.000Z",
    ...overrides,
  };
}

test("relatedTo soft edge never turns node blocked in deriveNodeStatus", () => {
  const node = makeNode({
    id: "n_ops",
    title: "活动页发布",
    track: "general",
    ownerMemberIds: ["m_li"],
    dependsOn: [],
    relatedTo: ["n_dev"],
  });
  const state = deriveNodeStatus({
    node,
    dependencyStatuses: { n_dev: "active" },
    threadItems: [],
    elicitations: [],
    privateDrafts: [],
    worktrees: [],
  });
  assert.notEqual(state.status, "blocked");
  assert.deepEqual(state.unmetDependencyIds, []);
});

test("validateGraphChangeSet enforces limits and unique tempId", () => {
  const tooManyNodes: GraphOp[] = Array.from({ length: 13 }, (_, i) => ({
    op: "add_node",
    tempId: `tmp_${i}`,
    title: `交付物 ${i}`,
    track: "general",
  }));
  const res1 = validateGraphChangeSet({
    ops: tooManyNodes,
    perOpConfidence: tooManyNodes.map(() => 0.9),
    source: "agent_proposal",
    existingNodes: [],
  });
  assert.ok(res1.fatal?.includes("12"));

  const dupTemp: GraphOp[] = [
    { op: "add_node", tempId: "tmp_1", title: "节点一", track: "general" },
    { op: "add_node", tempId: "tmp_1", title: "节点二", track: "general" },
  ];
  const res2 = validateGraphChangeSet({
    ops: dupTemp,
    perOpConfidence: [0.9, 0.9],
    source: "agent_proposal",
    existingNodes: [],
  });
  assert.ok(res2.fatal?.includes("重复 tempId"));
});

test("validateGraphChangeSet detects cross-existing cycle on exact offending edge only", () => {
  const existing = [
    makeNode({ id: "n_a", title: "节点 A", dependsOn: [] }),
  ];
  const ops: GraphOp[] = [
    { op: "add_node", tempId: "tmp_1", title: "中间节点 1", track: "engineering", quote: "步骤一" },
    { op: "add_node", tempId: "tmp_2", title: "中间节点 2", track: "engineering", quote: "步骤二" },
    { op: "add_edge", fromRef: "n_a", toRef: "tmp_1", kind: "blocks", reason: "A 后做 1", quote: "A 完成后做 1" },
    { op: "add_edge", fromRef: "tmp_1", toRef: "tmp_2", kind: "blocks", reason: "1 后做 2", quote: "1 完成后做 2" },
    { op: "add_edge", fromRef: "tmp_2", toRef: "n_a", kind: "blocks", reason: "反向成环", quote: "成环" },
  ];
  const res = validateGraphChangeSet({
    ops,
    perOpConfidence: [0.9, 0.9, 0.9, 0.9, 0.9],
    source: "agent_proposal",
    proposedByAgentId: "ag_1",
    groundedInEventIds: ["ti_1"],
    existingNodes: existing,
  });
  const cycleIssues = res.issues.filter((i) => i.code === "cycle_detected");
  assert.equal(cycleIssues.length, 1);
  assert.equal(cycleIssues[0]!.opIndex, 4);
});

test("validateGraphChangeSet handles duplicate warn/reuse, intra-batch error, and group_only privacy", () => {
  const visible = [makeNode({ id: "n_pay", title: "支付下单接口" })];
  const secret = makeNode({ id: "n_secret", title: "秘密并购方案", groupVisibility: "group_only" });

  const ops: GraphOp[] = [
    { op: "add_node", tempId: "tmp_1", title: "支付下单接口", track: "engineering", quote: "q1" },
    { op: "add_node", tempId: "tmp_2", title: "秘密并购方案", track: "general", quote: "q2" },
    { op: "add_node", tempId: "tmp_3", title: "支付下单接口", track: "engineering", quote: "q3" },
  ];
  const res = validateGraphChangeSet({
    ops,
    perOpConfidence: [0.9, 0.9, 0.9],
    source: "agent_proposal",
    existingNodes: [...visible, secret],
    visibleNodes: visible,
  });

  // op 0 warns against visible n_pay
  const dup0 = res.issues.find((i) => i.opIndex === 0 && i.code === "duplicate_node");
  assert.equal(dup0?.severity, "warn");
  assert.equal(dup0?.suggestedExistingNodeId, "n_pay");

  // op 1 MUST NOT leak secret group_only node!
  const dup1 = res.issues.find((i) => i.opIndex === 1 && i.code === "duplicate_node");
  assert.equal(dup1, undefined);

  // op 2 collides intra-batch with op 0 (>= 0.88 -> error)
  const dup2 = res.issues.find((i) => i.opIndex === 2 && i.severity === "error" && i.code === "duplicate_node");
  assert.ok(dup2);

  // Switching op 0 to reuseExistingNodeId clears duplicate warning
  const resReuse = validateGraphChangeSet({
    ops: [{ op: "add_node", tempId: "tmp_1", title: "支付下单接口", track: "engineering", reuseExistingNodeId: "n_pay" }],
    perOpConfidence: [0.9],
    source: "agent_proposal",
    existingNodes: visible,
  });
  assert.equal(resReuse.issues.filter((i) => i.code === "duplicate_node").length, 0);
});

test("validateGraphChangeSet auto-downgrades ungrounded or low-confidence Agent blocks edges and blocks ungrounded link_parent", () => {
  const existing = [
    makeNode({ id: "n_1", title: "前置节点" }),
    makeNode({ id: "n_2", title: "后继节点" }),
    makeNode({ id: "n_3", title: "子项节点" }),
  ];
  const ops: GraphOp[] = [
    // Missing quote and missing batch grounding -> downgraded to related
    { op: "add_edge", fromRef: "n_1", toRef: "n_2", kind: "blocks", reason: "可能先后" },
    // Has quote, but confidence 0.6 < 0.75 -> downgraded to related
    { op: "add_edge", fromRef: "n_2", toRef: "n_3", kind: "blocks", reason: "低置信", quote: "也许有关系" },
    // Agent link_parent without grounding -> error
    { op: "link_parent", childRef: "n_3", parentRef: "n_1" },
  ];
  const res = validateGraphChangeSet({
    ops,
    perOpConfidence: [0.95, 0.6, 0.9],
    source: "agent_proposal",
    proposedByAgentId: "ag_codex",
    existingNodes: existing,
  });
  assert.equal((res.ops[0] as Extract<GraphOp, { op: "add_edge" }>).kind, "related");
  assert.equal((res.ops[1] as Extract<GraphOp, { op: "add_edge" }>).kind, "related");
  assert.equal(res.issues.filter((i) => i.code === "downgraded_to_related").length, 2);
  assert.ok(res.issues.some((i) => i.opIndex === 2 && i.severity === "error" && i.code === "missing_grounding"));

  // With groundedInEventIds & high confidence -> blocks preserved
  const resGrounded = validateGraphChangeSet({
    ops: [{ op: "add_edge", fromRef: "n_1", toRef: "n_2", kind: "blocks", reason: "明确阻塞" }],
    perOpConfidence: [0.9],
    source: "agent_proposal",
    proposedByAgentId: "ag_codex",
    groundedInEventIds: ["ti_1"],
    existingNodes: existing,
  });
  assert.equal((resGrounded.ops[0] as Extract<GraphOp, { op: "add_edge" }>).kind, "blocks");
});

test("computeOpApprovals enforces per-op cross-member authorization and whitelist override downgrade", () => {
  const existing = [
    makeNode({ id: "n_a", title: "A 节点", ownerMemberIds: ["m_a"] }),
    makeNode({ id: "n_b", title: "B 节点", ownerMemberIds: ["m_b"] }),
    makeNode({ id: "n_c", title: "C 节点", ownerMemberIds: ["m_c"] }),
    makeNode({ id: "n_empty", title: "无主节点", ownerMemberIds: [] }),
  ];

  const ops: GraphOp[] = [
    // A proposes A depends on B -> requires B
    { op: "add_edge", fromRef: "n_b", toRef: "n_a", kind: "blocks", reason: "等 B" },
    // A proposes C depends on B -> requires BOTH B and C groups
    { op: "add_edge", fromRef: "n_b", toRef: "n_c", kind: "blocks", reason: "B 阻塞 C" },
    // A proposes A depends on empty -> only A
    { op: "add_edge", fromRef: "n_empty", toRef: "n_a", kind: "blocks", reason: "等无主" },
    // Downgrading edge to related -> only A
    { op: "add_edge", fromRef: "n_b", toRef: "n_c", kind: "related", reason: "软关联" },
  ];
  const approvals = computeOpApprovals({
    ops,
    existingNodes: existing,
    proposedByMemberId: "m_a",
  });
  assert.deepEqual(approvals[0]!.requiredApproverGroups, [["m_b"]]);
  assert.deepEqual(approvals[1]!.requiredApproverGroups, [["m_b"], ["m_c"]]);
  assert.deepEqual(approvals[2]!.requiredApproverGroups, [["m_a"]]);
  assert.deepEqual(approvals[3]!.requiredApproverGroups, [["m_a"]]);

  // Whitelist override: downgrade blocks -> related allowed, upgrading related -> blocks rejected, editing fromRef rejected
  const downgraded = applyAllowedOpOverride(ops[0]!, { kind: "related" });
  assert.equal(downgraded.ok, true);
  if (downgraded.ok) {
    assert.equal((downgraded.op as Extract<GraphOp, { op: "add_edge" }>).kind, "related");
    const afterApprovals = computeOpApprovals({
      ops: [downgraded.op],
      existingNodes: existing,
      proposedByMemberId: "m_a",
    });
    assert.deepEqual(afterApprovals[0]!.requiredApproverGroups, [["m_a"]]);
  }

  const badUpgrade = applyAllowedOpOverride(ops[3]!, { kind: "blocks" });
  assert.equal(badUpgrade.ok, false);
  const badRefEdit = applyAllowedOpOverride(ops[0]!, { fromRef: "n_empty" });
  assert.equal(badRefEdit.ok, false);
});

test("computeIncrementalLayout places upstream nodes left of Column-0 (negative x preserved) without moving existing nodes", () => {
  const existing = [{ id: "n_col0", posX: 36, posY: 200 }];
  const pos = computeIncrementalLayout(
    existing,
    [{ tempId: "tmp_up" }],
    [{ fromRef: "tmp_up", toRef: "n_col0", kind: "blocks" }],
  );
  // Upstream anchor left of 36 -> 36 - 380 = -344 (MUST NOT clamp to 48!)
  assert.equal(pos.tmp_up!.posX, -344);
  assert.equal(pos.tmp_up!.posY, 200);
  // Existing node untouched
  assert.equal(existing[0]!.posX, 36);
  assert.equal(existing[0]!.posY, 200);

  // Downstream anchor right of existing node
  const posDown = computeIncrementalLayout(
    existing,
    [{ tempId: "tmp_d1" }, { tempId: "tmp_d2" }],
    [
      { fromRef: "n_col0", toRef: "tmp_d1", kind: "blocks" },
      { fromRef: "tmp_d1", toRef: "tmp_d2", kind: "blocks" },
    ],
  );
  assert.equal(posDown.tmp_d1!.posX, 36 + 380);
  assert.equal(posDown.tmp_d2!.posX, 36 + 760);
});

test("inferTrackForMember prioritizes majority track, handles Chinese roles, and never classifies UI designers as engineering", () => {
  const project = { defaultTrack: "general" as const };
  const uiDesigner: Pick<Member, "manifest"> = {
    manifest: { roles: ["UI设计", "交互设计"], keywords: ["Figma", "设计稿"], ownedPaths: [], summary: "UI" },
  };
  const cnBackend: Pick<Member, "manifest"> = {
    manifest: { roles: ["后端"], keywords: ["支付", "数据库"], ownedPaths: [], summary: "后端" },
  };
  assert.equal(inferTrackForMember("m_ui", [], uiDesigner, project), "general");
  assert.equal(inferTrackForMember("m_be", [], cnBackend, project), "engineering");

  // Majority track (>= 3 nodes, >= 70%) wins over role keywords
  const nodes = [
    makeNode({ id: "1", title: "a", track: "general", ownerMemberIds: ["m_be"] }),
    makeNode({ id: "2", title: "b", track: "general", ownerMemberIds: ["m_be"] }),
    makeNode({ id: "3", title: "c", track: "general", ownerMemberIds: ["m_be"] }),
  ];
  assert.equal(inferTrackForMember("m_be", nodes, cnBackend, project), "general");
});

test("classifySubNodeVisibility promotes sub-node with cross-parent blocks dependency to satellite", () => {
  const parent = makeNode({ id: "n_parent", title: "后端父节点", ownerMemberIds: ["m_wang"] });
  const child = makeNode({
    id: "n_child",
    title: "报名去重",
    parentId: "n_parent",
    ownerMemberIds: ["m_wang"],
  });
  const other = makeNode({
    id: "n_ops",
    title: "活动页发布",
    ownerMemberIds: ["m_li"],
    dependsOn: ["n_child"],
  });

  const decision = classifySubNodeVisibility({
    node: child,
    derivedStatus: "active",
    parentNodes: [parent],
    allNodes: [parent, child, other],
    viewerMemberId: "m_wang",
  });
  assert.equal(decision.displayMode, "satellite");
  assert.ok(decision.reasons.includes("跨节点依赖"));
});

test("permissions.ts enforces write_graph and human_only including pending-owner/decline", () => {
  assert.equal(requiredScopeForMcpTool("rossy_get_graph_context"), "read");
  assert.equal(requiredScopeForMcpTool("rossy_propose_graph_changes"), "write_graph");
  assert.equal(requiredScopeForRestRoute("POST", "/api/v1/projects/p1/graph-changesets"), "write_graph");
  assert.equal(requiredScopeForRestRoute("POST", "/api/v1/graph-changesets/gcs_1/apply"), "human_only");
  assert.equal(requiredScopeForRestRoute("POST", "/api/v1/graph-changesets/gcs_1/reject"), "human_only");
  assert.equal(requiredScopeForRestRoute("POST", "/api/v1/graph-changesets/gcs_1/revert"), "human_only");
  assert.equal(requiredScopeForRestRoute("POST", "/api/v1/nodes/n1/dependencies/n2/flag"), "human_only");
  assert.equal(requiredScopeForRestRoute("POST", "/api/v1/nodes/n1/pending-owner/decline"), "human_only");
  assert.equal(requiredScopeForRestRoute("GET", "/api/v1/projects/p1/graph-metrics"), "human_only");
});

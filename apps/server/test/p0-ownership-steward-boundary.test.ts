import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  CURRENT_ROSSY_PLUGIN_VERSION,
  normalizeArtifactLogicalKey,
  resolveNodeAccountability,
} from "../../../packages/protocol/src/index.ts";
import {
  buildInjectedContext,
  ROSSY_HOOK_PLUGIN_VERSION,
} from "../../../packages/mcp-server/src/hook.ts";
import { ROSSY_PLUGIN_VERSION } from "../../../packages/mcp-server/src/index.ts";
import {
  evaluateHandoffDriftWakeup,
  evaluateHandoffDriftWakeups,
} from "../src/coordinator/rules-engine.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

function setupFixture() {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    bootstrapToken: "p0_test_token",
    coordinatorOptions: { disablePeriodicPatrol: true, debounceMsOverride: 5 },
  });
  const boot = service.bootstrapWorkspace({
    bootstrapToken: "p0_test_token",
    workspaceName: "P0 Boundary WS",
    initialProjectName: "Delivery Project",
    displayName: "Alice",
    email: "alice@p0.test",
    password: "password123",
  });
  const projectId = boot.project.id;
  const alice = { memberId: boot.user.member.id, principalKind: "user_session" as const };
  const inv = service.createWorkspaceInvite(alice.memberId, {
    role: "member",
    maxUses: 5,
    expiresInHours: 1,
  });
  const join = (displayName: string, email: string) => {
    const joined = service.joinWithInvite({
      inviteCode: inv.code,
      displayName,
      email,
      password: "password123",
    });
    return { memberId: joined.user.member.id, principalKind: "user_session" as const };
  };
  const bob = join("Bob", "bob@p0.test");
  const chen = join("Chen", "chen@p0.test");
  const bobAgent = service.registerAgent({
    name: "Bob Codex",
    kind: "codex",
    transport: "mcp_http",
    reuseExisting: false,
    ownerMemberId: bob.memberId,
  });
  const chenAgent = service.registerAgent({
    name: "Chen Antigravity",
    kind: "antigravity",
    transport: "mcp_http",
    reuseExisting: false,
    ownerMemberId: chen.memberId,
  });
  return {
    store,
    realtime,
    service,
    projectId,
    alice,
    bob,
    chen,
    bobAgent,
    chenAgent,
    close() {
      service.dispose();
      realtime.close();
    },
  };
}

test("Case 1 (5.3 fixed): ask request (blocking or non-blocking) never pollutes ownerMemberIds, preview recipients, or graph topology", () => {
  const fx = setupFixture();
  try {
    const src = fx.service.createNode({
      projectId: fx.projectId,
      title: "邀请规则文档",
      track: "general",
      ownerMemberIds: [fx.alice.memberId],
      forceCreate: true,
    });
    const dest = fx.service.createNode({
      projectId: fx.projectId,
      title: "营销报价页",
      track: "general",
      dependsOn: [src.id],
      ownerMemberIds: [fx.bob.memberId],
      forceCreate: true,
    });
    assert.equal(dest.primaryOwnerMemberId, fx.bob.memberId);

    const policy = fx.service.addNodeArtifact({
      nodeId: src.id,
      mode: "text",
      logicalKey: "Invite Policy 2026",
      title: "Invite Policy 2026",
      content: "有效时间 24 小时",
      uploadedByMemberId: fx.alice.memberId,
    }).artifact;
    const page = fx.service.addNodeArtifact({
      nodeId: dest.id,
      mode: "text",
      logicalKey: "marketing-page",
      title: "marketing-page",
      content: "24h 邀请链接",
      uploadedByMemberId: fx.bob.memberId,
    }).artifact;
    const [rule] = fx.service.delivery.setRules(fx.alice, src.id, policy.id, [{ label: "有效期" }]);
    fx.service.delivery.link(fx.bob, dest.id, {
      sourceNodeId: src.id,
      artifactId: policy.id,
      outputId: page.id,
      ruleIds: [rule!.id],
    });

    const beforeCount = fx.store.listNodes(fx.projectId).length;
    const askReq = fx.service.createRequest({
      nodeId: dest.id,
      authorMemberId: fx.bob.memberId,
      body: "请财务确认税率是 6% 还是 13%？确认后我才能继续",
      targetMemberIds: [fx.chen.memberId],
      intent: "ask",
      blocking: true,
      autoScheduleTriage: false,
    });

    // Blocking ask blocks the node while open, but NEVER mutates owners or spawns a canvas node!
    assert.equal(fx.store.listNodes(fx.projectId).length, beforeCount);
    assert.deepEqual(fx.store.getNode(dest.id)!.ownerMemberIds, [fx.bob.memberId]);
    assert.equal(fx.store.getNode(dest.id)!.primaryOwnerMemberId, fx.bob.memberId);
    assert.deepEqual(
      fx.service.delivery.preview(fx.alice, src.id, { baseId: policy.id, changedRuleIds: [rule!.id] }).rows[0]!.memberIds,
      [fx.bob.memberId],
    );

    // Chen answers & resolves the ask without needing to be a node owner
    fx.service.projects.resolveRequest({
      requestId: askReq.request!.requestId,
      actorMemberId: fx.chen.memberId,
      replyBody: "按 6% 计算",
    });

    assert.deepEqual(fx.store.getNode(dest.id)!.ownerMemberIds, [fx.bob.memberId]);
    assert.deepEqual(
      fx.service.delivery.preview(fx.alice, src.id, { baseId: policy.id, changedRuleIds: [rule!.id] }).rows[0]!.memberIds,
      [fx.bob.memberId],
    );
  } finally {
    fx.close();
  }
});

test("Case 2 (Decision 1A): handoff invite preserves owner until accepted, enforces human-only, removes previous primary by default, and never auto-authorizes Agent", () => {
  const fx = setupFixture();
  try {
    const src = fx.service.createNode({
      projectId: fx.projectId,
      title: "上游定价规则",
      track: "general",
      ownerMemberIds: [fx.alice.memberId],
      forceCreate: true,
    });
    const dest = fx.service.createNode({
      projectId: fx.projectId,
      title: "落地页文案",
      track: "general",
      dependsOn: [src.id],
      ownerMemberIds: [fx.bob.memberId],
      forceCreate: true,
    });

    const invite = fx.service.createRequest({
      nodeId: dest.id,
      authorMemberId: fx.bob.memberId,
      body: "请 Chen 接任落地页主责",
      targetMemberIds: [fx.chen.memberId],
      intent: "handoff",
      handoffMode: "replace_primary",
      blocking: false,
      autoScheduleTriage: false,
    });

    // Before acceptance: Bob remains sole primary owner
    assert.equal(fx.store.getNode(dest.id)!.primaryOwnerMemberId, fx.bob.memberId);
    assert.deepEqual(fx.store.getNode(dest.id)!.ownerMemberIds, [fx.bob.memberId]);

    // Agent cannot accept on human's behalf (403)
    assert.throws(
      () =>
        fx.service.respondHandoffRequest({
          auth: { memberId: fx.chen.memberId, agentId: fx.chenAgent.id, principalKind: "agent_token" },
          requestId: invite.request!.requestId,
          decision: "accept",
        }),
      (err: Error & { statusCode?: number }) => err.statusCode === 403,
    );

    // Ordinary resolveRequest cannot bypass handoff confirmation (409)
    assert.throws(
      () =>
        fx.service.projects.resolveRequest({
          requestId: invite.request!.requestId,
          actorMemberId: fx.chen.memberId,
          replyBody: "好的",
        }),
      (err: Error & { statusCode?: number }) => err.statusCode === 409,
    );

    // Decline keeps Bob unchanged
    fx.service.respondHandoffRequest({
      auth: fx.chen,
      requestId: invite.request!.requestId,
      decision: "decline",
      reason: "本周排期已满",
    });
    assert.equal(fx.store.getNode(dest.id)!.primaryOwnerMemberId, fx.bob.memberId);
    assert.deepEqual(fx.store.getNode(dest.id)!.ownerMemberIds, [fx.bob.memberId]);

    // Send a new handoff invite and accept (Decision 1A: Bob removed from ownerMemberIds by default)
    const invite2 = fx.service.createRequest({
      nodeId: dest.id,
      authorMemberId: fx.bob.memberId,
      body: "下周转交主责给你",
      targetMemberIds: [fx.chen.memberId],
      intent: "handoff",
      handoffMode: "replace_primary",
      blocking: false,
      autoScheduleTriage: false,
    });
    fx.service.respondHandoffRequest({
      auth: fx.chen,
      requestId: invite2.request!.requestId,
      decision: "accept",
    });
    const afterAccept = fx.store.getNode(dest.id)!;
    assert.equal(afterAccept.primaryOwnerMemberId, fx.chen.memberId);
    assert.deepEqual(afterAccept.ownerMemberIds, [fx.chen.memberId]);

    // Accepting business ownership NEVER auto-authorizes Chen's personal Agent
    const pendingForChenAgent = fx.service.handoff.getPendingAgentDispatchesForMcp(
      { memberId: fx.chen.memberId, agentId: fx.chenAgent.id, principalKind: "agent_token" },
      { projectId: fx.projectId, peek: true },
    );
    assert.equal(pendingForChenAgent.approvedItems.length, 0);

    // Co-owner invite keeps Chen as primary and adds Bob back
    const coInvite = fx.service.createRequest({
      nodeId: dest.id,
      authorMemberId: fx.chen.memberId,
      body: "请 Bob 一起共同交付",
      targetMemberIds: [fx.bob.memberId],
      intent: "handoff",
      handoffMode: "add_co_owner",
      blocking: false,
      autoScheduleTriage: false,
    });
    fx.service.respondHandoffRequest({
      auth: fx.bob,
      requestId: coInvite.request!.requestId,
      decision: "accept",
    });
    const coNode = fx.store.getNode(dest.id)!;
    assert.equal(coNode.primaryOwnerMemberId, fx.chen.memberId);
    assert.deepEqual(new Set(coNode.ownerMemberIds), new Set([fx.chen.memberId, fx.bob.memberId]));
  } finally {
    fx.close();
  }
});

test("Case 3: group_only permission boundary blocks outsider ask/handoff & multi-owner legacy nodes never guess ownerMemberIds[0]", () => {
  const fx = setupFixture();
  try {
    const privGroup = fx.service.createPeerGroup(fx.alice.memberId, {
      projectId: fx.projectId,
      name: "核心研发私密组",
      color: "plum",
      memberIds: [fx.alice.memberId, fx.bob.memberId],
    });
    const privNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "私密核心模块",
      track: "engineering",
      ownerMemberIds: [fx.alice.memberId, fx.bob.memberId],
      groupIds: [privGroup.id],
      groupVisibility: "group_only",
      forceCreate: true,
    });

    // Multi-owner without explicit primaryOwnerMemberId MUST NOT guess ownerMemberIds[0]
    const acc = resolveNodeAccountability(privNode);
    assert.equal(acc.primaryOwnerId, undefined);
    assert.equal(acc.needsPrimaryClarification, true);

    // Asking an outsider on a group_only node must return 403 (asking never escalates visibility)
    assert.throws(
      () =>
        fx.service.createRequest({
          nodeId: privNode.id,
          authorMemberId: fx.alice.memberId,
          body: "请帮我看下内部架构",
          targetMemberIds: [fx.chen.memberId],
          intent: "ask",
          blocking: false,
          autoScheduleTriage: false,
        }),
      (err: Error & { statusCode?: number }) => err.statusCode === 403,
    );

    // Explicitly setting primaryOwnerMemberId resolves ambiguity
    const clarified = fx.service.updateNode(privNode.id, { primaryOwnerMemberId: fx.bob.memberId });
    const accAfter = resolveNodeAccountability(clarified);
    assert.equal(accAfter.primaryOwnerId, fx.bob.memberId);
    assert.equal(accAfter.needsPrimaryClarification, false);
    assert.equal(accAfter.deliveryOwnerIds[0], fx.bob.memberId);
  } finally {
    fx.close();
  }
});

test("Cases 4, 5 & 6 (Decision 2A): Steward vs ImpactReview — no double cards on idle nodes, auto-continue rule ledger on non-preview publish, hard mute keep branches, and single coalesced actionGroup", async () => {
  const fx = setupFixture();
  try {
    fx.service.updateCoordinatorSettings(fx.alice, fx.projectId, {
      enabled: true,
      mode: "rules_only",
      enabledScenarios: ["handoff_drift"],
    });

    const src = fx.service.createNode({
      projectId: fx.projectId,
      title: "产品规范",
      track: "general",
      ownerMemberIds: [fx.alice.memberId],
      forceCreate: true,
    });
    const branchA = fx.service.createNode({
      projectId: fx.projectId,
      title: "接口实现 A",
      track: "engineering",
      dependsOn: [src.id],
      ownerMemberIds: [fx.bob.memberId],
      forceCreate: true,
    });
    const branchB = fx.service.createNode({
      projectId: fx.projectId,
      title: "访客权限 B",
      track: "engineering",
      dependsOn: [src.id],
      ownerMemberIds: [fx.chen.memberId],
      forceCreate: true,
    });

    // 4a) Free document without rules & NO active AgentSession -> rules_only Steward emits ZERO duplicate cards
    fx.service.addNodeArtifact({
      nodeId: src.id,
      mode: "markdown",
      title: "Free Notes 2026",
      content: "version 1 text",
      uploadedByMemberId: fx.alice.memberId,
    });
    fx.service.addNodeArtifact({
      nodeId: src.id,
      mode: "markdown",
      title: "Free Notes 2026",
      content: "version 2 changed text",
      uploadedByMemberId: fx.alice.memberId,
    });
    await new Promise((r) => setTimeout(r, 60));
    await fx.service.coordinator.waitForIdle();
    assert.equal(
      fx.service.listCoordinatorProposals(fx.projectId, fx.bob.memberId, { statuses: ["pending"] }).length,
      0,
      "Idle downstream node must NOT receive duplicate Steward card alongside AgentDispatchItem",
    );

    // 4b) Activate Bob's AgentSession on branchA -> v3 triggers session_steering, AND actionGroups merges it with handoff into 1 card!
    fx.service.upsertAgentSession({
      auth: { memberId: fx.bob.memberId, agentId: fx.bobAgent.id, principalKind: "agent_token" },
      nodeId: branchA.id,
      state: "active",
      currentStep: "implementing Free Notes v2",
      planSummary: "using Free Notes v2",
      plannedFiles: ["src/a.ts"],
    });
    const freeV3 = fx.service.addNodeArtifact({
      nodeId: src.id,
      mode: "markdown",
      title: "Free Notes 2026",
      content: "version 3 breaking change",
      uploadedByMemberId: fx.alice.memberId,
    }).artifact;
    await new Promise((r) => setTimeout(r, 60));
    await fx.service.coordinator.waitForIdle();

    const snapBob = fx.service.getProjectSnapshot(fx.projectId, fx.bob.memberId);
    const v3StewardProp = snapBob.coordinatorProposals.find(
      (p) => p.status === "pending" && p.actionPayload.artifactId === freeV3.id,
    );
    assert.ok(v3StewardProp, "Active session downstream should receive session_steering proposal");
    assert.equal(v3StewardProp.actionPayload.driftRole, "session_steering");
    assert.ok(
      snapBob.agentDispatches.some((d) => d.artifactId === freeV3.id && d.recipientMemberId === fx.bob.memberId),
      "Handoff dispatch for freeV3 should coexist with matching artifactId for frontend coalescing",
    );

    // 5a) Superseding v3 with v4 automatically expires v3 Steward proposal (no zombie cards)
    fx.service.addNodeArtifact({
      nodeId: src.id,
      mode: "markdown",
      title: "Free Notes 2026",
      content: "version 4 newest",
      uploadedByMemberId: fx.alice.memberId,
    });
    const v3PropsAfter = fx.store
      .listCoordinatorProposals(fx.projectId, { statuses: ["pending"] })
      .filter((p) => p.actionPayload.artifactId === freeV3.id);
    assert.equal(v3PropsAfter.length, 0, "Publishing v4 must supersede pending v3 Steward proposals");

    // 5b & 6) Rule-bearing document with spaces in title ("Invite Policy 2026"):
    const policyV1 = fx.service.addNodeArtifact({
      nodeId: src.id,
      mode: "markdown",
      title: "Invite Policy 2026",
      content: "expiry: 24h\nguest: readonly\n",
      uploadedByMemberId: fx.alice.memberId,
    }).artifact;
    const outA = fx.service.addNodeArtifact({
      nodeId: branchA.id,
      mode: "text",
      title: "api-out",
      content: "24h",
      uploadedByMemberId: fx.bob.memberId,
    }).artifact;
    const outB = fx.service.addNodeArtifact({
      nodeId: branchB.id,
      mode: "text",
      title: "guest-out",
      content: "readonly",
      uploadedByMemberId: fx.chen.memberId,
    }).artifact;
    const [ruleExpiry, ruleGuest] = fx.service.delivery.setRules(fx.alice, src.id, policyV1.id, [
      { label: "有效期" },
      { label: "访客权限" },
    ]);
    fx.service.delivery.link(fx.bob, branchA.id, {
      sourceNodeId: src.id,
      artifactId: policyV1.id,
      outputId: outA.id,
      ruleIds: [ruleExpiry!.id],
    });
    fx.service.delivery.link(fx.chen, branchB.id, {
      sourceNodeId: src.id,
      artifactId: policyV1.id,
      outputId: outB.id,
      ruleIds: [ruleGuest!.id],
    });

    // Publish v2 WITH rule preview changing ONLY ruleExpiry -> branchA=review (active session), branchB=keep (hard muted!)
    const prevPlan = fx.service.delivery.preview(fx.alice, src.id, {
      baseId: policyV1.id,
      changedRuleIds: [ruleExpiry!.id],
    });
    const prepared = fx.service.delivery.prepare(fx.alice, src.id, {
      baseId: policyV1.id,
      changedRuleIds: [ruleExpiry!.id],
      revision: prevPlan.revision,
    });
    const policyV2 = fx.service.handoff.addNodeArtifact({
      nodeId: src.id,
      mode: "markdown",
      title: "Invite Policy 2026",
      content: "expiry: 72h\nguest: readonly\n",
      uploadedByMemberId: fx.alice.memberId,
      publication: prepared,
    }).artifact;

    // Verify Layer 0 Steward wakeup hard-mutes keep branch B and aligns logicalKey despite spaces
    const wakeupV2 = evaluateHandoffDriftWakeup(fx.store, fx.projectId, src.id, policyV2.id);
    assert.ok(wakeupV2);
    assert.equal(wakeupV2.logicalKey, normalizeArtifactLogicalKey(policyV2.logicalKey, policyV2.title));
    assert.equal(wakeupV2.driftRole, "session_steering");
    assert.equal(wakeupV2.allowedNodeIds.has(branchB.id), false, "keep branch B must be hard muted from Steward");
    assert.deepEqual(
      wakeupV2.impactedDownstreamNodes.map((n) => n.id),
      [branchA.id],
    );

    // Decision 2A: Publishing v3 WITHOUT preview (e.g. MCP / Feishu sync) auto-continues rule ledger with publisher unknown rows!
    const policyV3 = fx.service.addNodeArtifact({
      nodeId: src.id,
      mode: "markdown",
      title: "Invite Policy 2026",
      content: "expiry: 96h\nguest: readonly\n",
      uploadedByMemberId: fx.alice.memberId,
    }).artifact;
    assert.equal(policyV3.impactScoped, true, "Rule-bearing non-preview v3 must auto-continue impactScoped ledger");
    const v3Reviews = fx.store.listImpactReviews(fx.projectId).filter((r) => r.artifactId === policyV3.id);
    assert.equal(v3Reviews.length, 2);
    assert.ok(v3Reviews.every((r) => r.decision === "unknown" && r.createdBy === fx.alice.memberId));
    // Downstream must NOT have been blindly spammed with AgentDispatchItems before Alice confirms scope
    const v3Dispatches = fx.store.listAgentDispatches({ projectId: fx.projectId, artifactId: policyV3.id });
    assert.equal(v3Dispatches.length, 0);

    // Steward wakes in publisher-only unknown_scope_assist mode
    await new Promise((r) => setTimeout(r, 60));
    await fx.service.coordinator.waitForIdle();
    const scopeProp = fx.store
      .listCoordinatorProposals(fx.projectId, { statuses: ["pending"] })
      .find((p) => p.actionPayload.artifactId === policyV3.id);
    assert.ok(scopeProp);
    assert.equal(scopeProp.actionPayload.driftRole, "unknown_scope_assist");
    assert.deepEqual(scopeProp.targetMemberIds, [fx.alice.memberId]);

    // When Alice confirms all unknown rows, the Steward scope-assist proposal auto-resolves!
    for (const r of v3Reviews) {
      fx.service.delivery.resolve(fx.alice, fx.projectId, r.id, { action: "keep", note: "仅内部备注调整" });
    }
    const scopePropAfter = fx.store.getCoordinatorProposal(scopeProp.id);
    assert.equal(scopePropAfter?.status, "dismissed");
  } finally {
    fx.close();
  }
});

test("Case 7 (Decision 3A): MCP rossy_submit_request defaults to ask with upgradeHint, and L2 draft approval can switch intent to deliver", () => {
  const fx = setupFixture();
  try {
    const devNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "前端结账页",
      track: "engineering",
      ownerMemberIds: [fx.bob.memberId],
      forceCreate: true,
    });
    const mcpResult = fx.service.executeMcpTool(
      "rossy_submit_request",
      {
        nodeId: devNode.id,
        title: "确认税率",
        body: "企业版按 6% 还是 13% 计税？",
        targetMemberIds: [fx.chen.memberId],
        blocking: true,
        confidence: 0.92,
        baseThreadVersion: devNode.threadVersion,
        idempotencyKey: "mcp_ask_default_1",
      },
      { memberId: fx.bob.memberId, agentId: fx.bobAgent.id, principalKind: "agent_token" },
    ) as { status: string; effectiveIntent: string; upgradeHint?: string; draft?: { id: string; proposedRequests: Array<{ intent?: string; title: string; body: string; targetMemberIds: string[]; blocking: boolean; acceptanceCriteria: string[] }> } };

    assert.equal(mcpResult.effectiveIntent, "ask");
    assert.ok(mcpResult.upgradeHint?.includes("v0.7.0"));
    assert.equal(mcpResult.status, "pending_owner_preflight");
    assert.ok(mcpResult.draft);

    // Bob approves the L2 draft while switching the request intent to "deliver" -> Scheme B triggers!
    const beforeNodes = fx.store.listNodes(fx.projectId).length;
    const edited = mcpResult.draft.proposedRequests.map((r) => ({ ...r, intent: "deliver" as const }));
    fx.service.decidePrivateDraft({
      draftId: mcpResult.draft.id,
      actorMemberId: fx.bob.memberId,
      decision: "approve",
      editedRequests: edited,
    });
    assert.equal(fx.store.listNodes(fx.projectId).length, beforeNodes + 1);
  } finally {
    fx.close();
  }
});

test("Case 8: Plugin v0.7.0 single-source version parity & Hook intent labels + 24h upgrade notice dedupe", () => {
  const repoRoot = resolve(import.meta.dirname, "../../..");
  assert.equal(CURRENT_ROSSY_PLUGIN_VERSION, "0.7.0");
  assert.equal(ROSSY_PLUGIN_VERSION, CURRENT_ROSSY_PLUGIN_VERSION);
  assert.equal(ROSSY_HOOK_PLUGIN_VERSION, CURRENT_ROSSY_PLUGIN_VERSION);

  const agentStatusSrc = readFileSync(resolve(repoRoot, "apps/desktop/src/utils/agentStatus.ts"), "utf8");
  assert.ok(agentStatusSrc.includes("CURRENT_ROSSY_PLUGIN_VERSION"));

  const mcpPkg = JSON.parse(readFileSync(resolve(repoRoot, "packages/mcp-server/package.json"), "utf8"));
  assert.equal(mcpPkg.version, CURRENT_ROSSY_PLUGIN_VERSION);

  const installerSrc = readFileSync(resolve(repoRoot, "packages/plugins/install-rossy-plugin.mjs"), "utf8");
  assert.ok(installerSrc.includes(`const PLUGIN_VERSION = "${CURRENT_ROSSY_PLUGIN_VERSION}"`));
  assert.ok(installerSrc.includes("--upgrade"));

  const tauriSkill = readFileSync(resolve(repoRoot, "apps/desktop/src-tauri/resources/SKILL.md"), "utf8");
  assert.ok(tauriSkill.includes("v0.7"));

  // Hook formats handoff invite label & deduplicates daily upgrade notice
  const first = buildInjectedContext(
    {
      serverPluginVersion: "0.7.0",
      pluginUpgradeNotice: "请升级至 v0.7.0",
      approvedItems: [],
      awaitingConsentItems: [
        {
          dispatchId: "dsp_h1",
          projectId: "p1",
          targetKind: "request",
          nodeId: "n1",
          nodeTitle: "报价页",
          nodePrimaryOwnerName: "Bob",
          sourceNodeId: "n1",
          sourceNodeTitle: "报价页",
          senderName: "Bob",
          title: "接手邀请",
          summary: "请接手报价页",
          requestId: "req_1",
          requestIntent: "handoff",
          handoffMode: "replace_primary",
        },
      ],
    },
    new Set(),
  );
  assert.ok(first.text.includes("邀请接手 · 需本人确认"));
  assert.ok(first.text.includes("当前主责：Bob"));
  assert.ok(first.text.includes("请升级至 v0.7.0"));

  const second = buildInjectedContext(
    {
      serverPluginVersion: "0.7.0",
      pluginUpgradeNotice: "请升级至 v0.7.0",
      approvedItems: [],
      awaitingConsentItems: [],
    },
    new Set(first.newlyRemindedIds),
  );
  assert.equal(second.text, "", "Same-day plugin upgrade notice must be deduplicated");
});

test("R2: unassigned handoff triage / manual elicitation / assignNode(triage) never mutates owners prematurely and accepts cleanly", () => {
  const fx = setupFixture();
  try {
    const node = fx.service.createNode({
      projectId: fx.projectId,
      title: "邀请规则主节点",
      description: "需要找人接手",
      track: "general",
      ownerMemberIds: [fx.alice.memberId],
      primaryOwnerMemberId: fx.alice.memberId,
    });

    // Path A: Unassigned handoff + single high-confidence vote -> finalizeTriage auto-assigns candidate ONLY
    const rAuto = fx.service.createRequest({
      nodeId: node.id,
      authorMemberId: fx.alice.memberId,
      body: "请帮我找人接手邀请规则主节点",
      targetMemberIds: [],
      intent: "handoff",
      handoffMode: "replace_primary",
      autoScheduleTriage: false,
    });
    const reqAutoId = rAuto.request!.requestId;
    fx.service.submitOwnershipVote({
      requestId: reqAutoId,
      agentId: fx.bobAgent.id,
      ownerMemberId: fx.bob.memberId,
      verdict: "mine",
      confidence: 0.96,
      reason: "Bob 负责该模块",
    });
    const autoOutcome = fx.service.finalizeTriage(reqAutoId);
    assert.equal(autoOutcome.decision, "auto_assigned");
    assert.deepEqual(fx.store.getNode(node.id)!.ownerMemberIds, [fx.alice.memberId]);
    assert.equal(fx.store.getNode(node.id)!.primaryOwnerMemberId, fx.alice.memberId);

    // Bob can now accept without 409 ownerFingerprint conflict!
    const afterAutoAccept = fx.service.respondHandoffRequest({
      auth: fx.bob,
      requestId: reqAutoId,
      decision: "accept",
    }).node;
    assert.deepEqual(afterAutoAccept.ownerMemberIds, [fx.bob.memberId]);
    assert.equal(afterAutoAccept.primaryOwnerMemberId, fx.bob.memberId);

    // Path B: Unassigned handoff -> manual elicitation -> Bob still sole owner until Chen explicitly accepts
    const rManual = fx.service.createRequest({
      nodeId: node.id,
      authorMemberId: fx.bob.memberId,
      body: "继续找下一位负责人接手",
      targetMemberIds: [],
      intent: "handoff",
      handoffMode: "replace_primary",
      autoScheduleTriage: false,
    });
    const reqManualId = rManual.request!.requestId;
    const manualOutcome = fx.service.finalizeTriage(reqManualId);
    assert.equal(manualOutcome.decision, "needs_unified_elicitation");
    fx.service.resolveElicitation({
      elicitationId: manualOutcome.elicitation.id,
      resolvedByMemberId: fx.bob.memberId,
      assignedMemberIds: [fx.chen.memberId],
    });
    assert.deepEqual(fx.store.getNode(node.id)!.ownerMemberIds, [fx.bob.memberId]);
    assert.equal(fx.store.getNode(node.id)!.primaryOwnerMemberId, fx.bob.memberId);

    // Chen accepts cleanly (no 409!)
    const afterManualAccept = fx.service.respondHandoffRequest({
      auth: fx.chen,
      requestId: reqManualId,
      decision: "accept",
    }).node;
    assert.deepEqual(afterManualAccept.ownerMemberIds, [fx.chen.memberId]);
    assert.equal(afterManualAccept.primaryOwnerMemberId, fx.chen.memberId);

    // Path C: assignNode(mode: "triage") must NOT wipe current owner Chen before someone accepts
    const triaged = fx.service.assignNode({
      nodeId: node.id,
      memberIds: [],
      actorMemberId: fx.chen.memberId,
      mode: "triage",
    });
    assert.deepEqual(triaged.node.ownerMemberIds, [fx.chen.memberId]);
    assert.equal(triaged.node.primaryOwnerMemberId, fx.chen.memberId);
  } finally {
    fx.close();
  }
});

test("R3: ordinary Agent reply or approved draft reply never closes a pending handoff invite or hides it from openRequestIds", () => {
  const fx = setupFixture();
  try {
    const node = fx.service.createNode({
      projectId: fx.projectId,
      title: "运营落地页",
      description: "非研发轨节点",
      track: "general",
      ownerMemberIds: [fx.alice.memberId],
      primaryOwnerMemberId: fx.alice.memberId,
    });
    const handoff = fx.service.createRequest({
      nodeId: node.id,
      authorMemberId: fx.alice.memberId,
      body: "请 Bob 接手运营落地页",
      targetMemberIds: [fx.bob.memberId],
      intent: "handoff",
      handoffMode: "replace_primary",
    });
    const reqId = handoff.request!.requestId;

    // General-track Agent posts an auto-published reply to the handoff request
    const res = fx.service.submitAgentAction({
      nodeId: node.id,
      agentId: fx.bobAgent.id,
      ownerMemberId: fx.bob.memberId,
      actionType: "reply",
      inReplyToRequestId: reqId,
      replyBody: "好的，稍后确认",
      confidence: 0.96,
      baseThreadVersion: fx.store.getNode(node.id)!.threadVersion,
      idempotencyKey: "r3_auto_reply",
    });
    assert.equal(res.status, "auto_published");

    // Request MUST remain open/assigned with handoffDecision=pending and stay in derivedState.openRequestIds!
    const storedReq = fx.store.findRequestThreadItem(reqId)!;
    assert.equal(storedReq.request!.status, "assigned");
    assert.equal(storedReq.request!.handoffDecision, "pending");
    const snap = fx.service.getProjectSnapshot(fx.projectId, fx.bob.memberId);
    const derived = snap.nodes.find((n) => n.id === node.id)!.derivedState;
    assert.ok(derived.openRequestIds.includes(reqId), "Pending handoff must remain in openRequestIds after normal reply");

    // Bob can still accept the handoff cleanly
    const accepted = fx.service.respondHandoffRequest({
      auth: fx.bob,
      requestId: reqId,
      decision: "accept",
    }).node;
    assert.equal(accepted.primaryOwnerMemberId, fx.bob.memberId);
    assert.equal(fx.store.findRequestThreadItem(reqId)!.request!.status, "resolved");
  } finally {
    fx.close();
  }
});

test("R4 + R5 + R6 + R7 + R8 + metadata parity regression matrix", async () => {
  const fx = setupFixture();
  try {
    // --- R6 & R7: conflicting intent + requiresBusinessAcceptance rejected; intent=accept auto-sets flag; multi-target handoff rejected ---
    const core = fx.service.createNode({
      projectId: fx.projectId,
      title: "核心接口节点",
      description: "测试多请求与验收",
      track: "engineering",
      ownerMemberIds: [fx.alice.memberId],
      primaryOwnerMemberId: fx.alice.memberId,
    });
    assert.throws(
      () =>
        fx.service.createRequest({
          nodeId: core.id,
          authorMemberId: fx.alice.memberId,
          body: "冲突组合",
          targetMemberIds: [fx.bob.memberId],
          intent: "handoff",
          requiresBusinessAcceptance: true,
        }),
      /不能与/,
    );
    assert.throws(
      () =>
        fx.service.createRequest({
          nodeId: core.id,
          authorMemberId: fx.alice.memberId,
          body: "多人共同交付单卡",
          targetMemberIds: [fx.bob.memberId, fx.chen.memberId],
          intent: "handoff",
          handoffMode: "add_co_owner",
        }),
      /只面向 1 位/,
    );
    const acceptOnly = fx.service.createRequest({
      nodeId: core.id,
      authorMemberId: fx.bob.memberId,
      body: "邀请有效期验收",
      targetMemberIds: [fx.alice.memberId],
      intent: "accept",
    });
    assert.equal(acceptOnly.request!.requiresBusinessAcceptance, true);
    assert.throws(
      () =>
        fx.service.resolveRequest({
          requestId: acceptOnly.request!.requestId,
          actorMemberId: fx.alice.memberId,
          replyBody: "口头确认",
        }),
      /业务验收/,
    );

    // --- R5: Two independent business acceptance requests on same node do not lock each other's retest ---
    const acceptSecond = fx.service.createRequest({
      nodeId: core.id,
      authorMemberId: fx.chen.memberId,
      body: "访客角色验收",
      targetMemberIds: [fx.alice.memberId],
      intent: "accept",
    });
    const b1 = fx.service.acceptance.createAcceptanceBrief(fx.alice, core.id, {
      businessRequestId: acceptOnly.request!.requestId,
      humanSummary: "邀请有效期清单 v1",
      checklist: [{ title: "72小时有效", expectedBehavior: "链接 72h 内有效" }],
    });
    fx.service.acceptance.sendAcceptanceBrief(fx.alice, b1.id, { reviewerMemberIds: [fx.bob.memberId] });
    fx.service.acceptance.updateCheckItem(fx.bob, b1.id, b1.checklist[0]!.id, {
      status: "failed",
      note: "仍然是 24h",
    });
    fx.service.acceptance.decideAcceptanceBrief(fx.bob, b1.id, {
      decision: "request_changes",
      note: "请改为 72h",
    });

    // Second independent request creates v2 on the same node
    const b2 = fx.service.acceptance.createAcceptanceBrief(fx.alice, core.id, {
      businessRequestId: acceptSecond.request!.requestId,
      humanSummary: "访客角色清单 v2",
      checklist: [{ title: "访客只读", expectedBehavior: "不能编辑" }],
    });
    assert.equal(b2.version, 2);

    // Retesting b1 MUST succeed with unique version 3!
    const b1Retest = fx.service.acceptance.createRetest(fx.alice, b1.id, {
      target: "build-72h-fix",
      itemIds: [b1.checklist[0]!.id],
    });
    assert.equal(b1Retest.version, 3);
    assert.equal(b1Retest.businessRequestId, acceptOnly.request!.requestId);
    // Retesting b1 a second time MUST still fail with 409 because b1Retest (v3) is now latest in b1's scope
    assert.throws(
      () =>
        fx.service.acceptance.createRetest(fx.alice, b1.id, {
          target: "build-dup",
          itemIds: [b1.checklist[0]!.id],
        }),
      /新版清单/,
    );

    // --- R4 & R8: publisher-only unknown_scope_assist isolation + mixed unknown/active-review + multi-output steering preservation ---
    const specNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "邀请规则说明",
      description: "上游规则文档",
      track: "general",
      ownerMemberIds: [fx.alice.memberId],
      primaryOwnerMemberId: fx.alice.memberId,
    });
    const apiNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "后端接口改造",
      description: "下游接口",
      track: "engineering",
      dependsOn: [specNode.id],
      ownerMemberIds: [fx.bob.memberId],
      primaryOwnerMemberId: fx.bob.memberId,
    });
    const mailNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "邮件文案模板",
      description: "下游邮件",
      track: "general",
      dependsOn: [specNode.id],
      ownerMemberIds: [fx.chen.memberId, fx.bob.memberId],
      primaryOwnerMemberId: fx.chen.memberId,
    });

    const v1 = fx.service.addNodeArtifact({
      nodeId: specNode.id,
      mode: "markdown",
      title: "邀请规则.md",
      content: "有效期 24 小时",
      uploadedByMemberId: fx.alice.memberId,
    }).artifact;
    const [ruleTtl] = fx.service.delivery.setRules(fx.alice, specNode.id, v1.id, [
      { label: "有效期 24 小时" },
    ]);
    // Register TWO outputs on apiNode referencing v1 + ruleTtl
    const out1 = fx.service.addNodeArtifact({
      nodeId: apiNode.id,
      mode: "markdown",
      title: "API 合约.md",
      content: "api v1",
      uploadedByMemberId: fx.bob.memberId,
    }).artifact;
    const out2 = fx.service.addNodeArtifact({
      nodeId: apiNode.id,
      mode: "markdown",
      title: "Webhook 契约.md",
      content: "hook v1",
      uploadedByMemberId: fx.bob.memberId,
    }).artifact;
    fx.service.delivery.link(fx.bob, apiNode.id, {
      outputId: out1.id,
      sourceNodeId: specNode.id,
      artifactId: v1.id,
      ruleIds: [ruleTtl!.id],
    });
    fx.service.delivery.link(fx.bob, apiNode.id, {
      outputId: out2.id,
      sourceNodeId: specNode.id,
      artifactId: v1.id,
      ruleIds: [ruleTtl!.id],
    });
    // Start active AgentSession on apiNode
    fx.service.upsertAgentSession({
      auth: { memberId: fx.bob.memberId, agentId: fx.bobAgent.id, principalKind: "agent_token" },
      nodeId: apiNode.id,
      state: "active",
      currentStep: "Implementing invite API",
    });

    // Publish v2 with rule preview changing ruleTtl -> creates 2 `review` rows on apiNode AND 1 `unknown` row on mailNode!
    const plan = fx.service.delivery.preview(fx.alice, specNode.id, {
      baseId: v1.id,
      changedRuleIds: [ruleTtl!.id],
    });
    const prepared = fx.service.delivery.prepare(fx.alice, specNode.id, {
      baseId: v1.id,
      changedRuleIds: [ruleTtl!.id],
      revision: plan.revision,
    });
    const v2 = fx.service.handoff.addNodeArtifact({
      nodeId: specNode.id,
      mode: "markdown",
      title: "邀请规则.md",
      content: "有效期改为 72 小时",
      uploadedByMemberId: fx.alice.memberId,
      publication: prepared,
    }).artifact;

    // R8a: Mixed release produces BOTH unknown_scope_assist (for Alice) AND session_steering (for Bob)!
    const wakeups = evaluateHandoffDriftWakeups(fx.store, fx.projectId, specNode.id, v2.id);
    assert.equal(wakeups.length, 2);
    assert.ok(wakeups.some((w) => w.driftRole === "unknown_scope_assist"));
    assert.ok(wakeups.some((w) => w.driftRole === "session_steering"));

    // Run Steward job in rules_only mode
    fx.service.coordinator.updateSettings(fx.alice, fx.projectId, { enabled: true, mode: "rules_only" });
    await fx.service.coordinator.triggerManualCheck(fx.alice, fx.projectId, {
      scenario: "handoff_drift",
      nodeId: specNode.id,
      artifactId: v2.id,
      bypassRateLimit: true,
    });

    // R4: unknown_scope_assist ONLY visible to publisher Alice; invisible to Bob & Chen; Bob cannot dismiss it (403)
    const aliceProposals = fx.service.coordinator.listProposals(fx.projectId, fx.alice.memberId);
    const bobProposals = fx.service.coordinator.listProposals(fx.projectId, fx.bob.memberId);
    const chenProposals = fx.service.coordinator.listProposals(fx.projectId, fx.chen.memberId);
    const scopeProp = aliceProposals.find((p) => p.actionPayload.driftRole === "unknown_scope_assist");
    const steerProp = bobProposals.find((p) => p.actionPayload.driftRole === "session_steering");
    assert.ok(scopeProp, "Publisher Alice must see unknown_scope_assist");
    assert.ok(steerProp, "Active downstream Bob must see session_steering");
    assert.equal(
      bobProposals.some((p) => p.id === scopeProp.id),
      false,
      "Downstream Bob must NOT see publisher's unknown_scope_assist",
    );
    assert.equal(
      chenProposals.some((p) => p.id === scopeProp.id),
      false,
      "Downstream/bystander Chen must NOT see publisher's unknown_scope_assist",
    );
    assert.throws(
      () =>
        fx.service.coordinator.resolveProposal(fx.bob, scopeProp.id, {
          decision: "dismiss",
        }),
      /发布人/,
    );

    // R8: the publisher adds an active branch during the same release's
    // cooldown. Update the existing card without spending a second slot.
    fx.service.upsertAgentSession({
      auth: { memberId: fx.chen.memberId, agentId: fx.chenAgent.id, principalKind: "agent_token" },
      nodeId: mailNode.id, state: "active", currentStep: "Editing mail template",
    });
    const mail = fx.store.listImpactReviews(fx.projectId)
      .find(r => r.nodeId === mailNode.id && r.artifactId === v2.id && r.decision === "unknown")!;
    fx.service.delivery.resolve(fx.alice, fx.projectId, mail.id, { action: "review", note: "邮件也依赖有效期" });
    await fx.service.coordinator.triggerManualCheck(fx.alice, fx.projectId, {
      scenario: "handoff_drift", nodeId: specNode.id, artifactId: v2.id, bypassRateLimit: true,
    });
    const steering = fx.service.coordinator.listProposals(fx.projectId, fx.chen.memberId)
      .filter(p => p.actionPayload.artifactId === v2.id && p.actionPayload.driftRole === "session_steering");
    assert.deepEqual(steering.map(p => p.id), [steerProp.id]);
    assert.deepEqual(new Set(steering[0]!.targetMemberIds), new Set([fx.bob.memberId, fx.chen.memberId]));
    assert.equal(steering[0]!.actionPayload.linkedImpactReviewIds?.length, 3);
    assert.equal(steering[0]!.actionPayload.steeringTargets?.length, 3);
    fx.service.delivery.resolve(fx.chen, fx.projectId, mail.id, { action: "unaffected", note: "改用相对时间" });
    const active = fx.store.getCoordinatorProposal(steerProp.id)!;
    assert.deepEqual(active.targetMemberIds, [fx.bob.memberId]);
    assert.deepEqual(active.actionPayload.steeringTargets?.map(t => t.targetNodeId), [apiNode.id]);
    assert.equal(active.relatedNodeIds.includes(mailNode.id), false);

    // R8b: Resolving ONLY the 1st of Bob's 2 output reviews on apiNode MUST keep steerProp alive!
    const apiReviews = fx.store
      .listImpactReviews(fx.projectId)
      .filter((r) => r.artifactId === v2.id && r.nodeId === apiNode.id && r.decision === "review");
    assert.equal(apiReviews.length, 2);
    fx.service.delivery.resolve(fx.bob, fx.projectId, apiReviews[0]!.id, {
      action: "unaffected",
      note: "API 合约无需修改",
    });
    assert.equal(
      fx.store.getCoordinatorProposal(steerProp.id)?.status,
      "pending",
      "Steering proposal must stay pending while 2nd review on same node is still open",
    );
    // Resolving the 2nd review finally auto-dismisses steerProp!
    fx.service.delivery.resolve(fx.bob, fx.projectId, apiReviews[1]!.id, {
      action: "unaffected",
      note: "Webhook 契约无需修改",
    });
    assert.equal(fx.store.getCoordinatorProposal(steerProp.id)?.status, "dismissed");

    // --- §4 Metadata parity check ---
    const repoRoot = resolve(import.meta.dirname, "../../..");
    const lockJson = JSON.parse(readFileSync(resolve(repoRoot, "package-lock.json"), "utf8"));
    assert.equal(lockJson.packages["packages/mcp-server"].version, CURRENT_ROSSY_PLUGIN_VERSION);
    const readmeZh = readFileSync(resolve(repoRoot, "README.md"), "utf8");
    const readmeEn = readFileSync(resolve(repoRoot, "README_EN.md"), "utf8");
    assert.ok(readmeZh.includes("MCP-v0.7"));
    assert.ok(readmeEn.includes("MCP-v0.7"));
    const tauriLib = readFileSync(resolve(repoRoot, "apps/desktop/src-tauri/src/lib.rs"), "utf8");
    assert.ok(tauriLib.includes(`const ROSSY_PLUGIN_VERSION: &str = "${CURRENT_ROSSY_PLUGIN_VERSION}";`));
  } finally {
    fx.close();
  }
});

test("R7: two independent co-owner invitations can be accepted in either order, but a manual edit stays guarded", t => {
  const fx = setupFixture();
  t.after(() => fx.close());
  const { service, store, projectId, alice, bob, chen } = fx;
  for (const [first, second] of [[bob, chen], [chen, bob]] as const) {
    const node = service.createNode({
      projectId, title: "Two owners " + first.memberId, ownerMemberIds: [alice.memberId],
      track: "general", forceCreate: true,
    });
    // A pre-primary schema row still has a uniquely inferable owner.
    const legacy = store.getNode(node.id)!;
    delete legacy.primaryOwnerMemberId;
    store.upsertNode(legacy);
    const invite = (target: string, handoffBatchId = "current") => service.createRequest({
      nodeId: node.id, authorMemberId: alice.memberId, body: "共同交付",
      intent: "handoff", handoffMode: "add_co_owner", handoffBatchId, targetMemberIds: [target],
    }).request!.requestId;
    const one = invite(first.memberId);
    const two = invite(second.memberId);
    const otherBatch = invite(second.memberId, "unrelated");
    const transfer = service.createRequest({
      nodeId: node.id, authorMemberId: alice.memberId, body: "移交", intent: "handoff",
      targetMemberIds: [second.memberId],
    }).request!.requestId;
    service.respondHandoffRequest({ auth: first, requestId: one, decision: "accept" });
    assert.equal(store.findRequestThreadItem(two)?.request?.handoffDecision, "pending");
    assert.throws(() => service.respondHandoffRequest({ auth: second, requestId: otherBatch, decision: "accept" }), /负责人/);
    assert.throws(() => service.respondHandoffRequest({ auth: second, requestId: transfer, decision: "accept" }), /负责人/);
    service.respondHandoffRequest({ auth: second, requestId: two, decision: "accept" });
    const final = store.getNode(node.id)!;
    assert.equal(final.primaryOwnerMemberId, alice.memberId);
    assert.deepEqual(final.ownerMemberIds, [alice.memberId, first.memberId, second.memberId]);
    assert.throws(() => service.respondHandoffRequest({ auth: second, requestId: two, decision: "accept" }));
    const stale = invite(second.memberId);
    service.updateNode(node.id, { ownerMemberIds: [first.memberId], primaryOwnerMemberId: first.memberId });
    assert.throws(() => service.respondHandoffRequest({ auth: second, requestId: stale, decision: "accept" }), /负责人/);
  }
});

test("R7: confirming the existing implicit owner does not invalidate a sibling co-owner invitation", t => {
  const fx = setupFixture();
  t.after(() => fx.close());
  const { service, store, projectId, alice, bob, chen } = fx;
  const node = service.createNode({ projectId, title: "已有交付人", ownerMemberIds: [alice.memberId], track: "general" });
  const legacy = store.getNode(node.id)!;
  delete legacy.primaryOwnerMemberId;
  store.upsertNode(legacy);
  const invite = (target: string) => service.createRequest({
    nodeId: node.id, authorMemberId: chen.memberId, body: "共同交付",
    intent: "handoff", handoffMode: "add_co_owner", handoffBatchId: "team", targetMemberIds: [target],
  }).request!.requestId;
  const one = invite(alice.memberId);
  const two = invite(bob.memberId);
  service.respondHandoffRequest({ auth: alice, requestId: one, decision: "accept" });
  const result = service.respondHandoffRequest({ auth: bob, requestId: two, decision: "accept" });
  assert.equal(result.node.primaryOwnerMemberId, alice.memberId);
  assert.deepEqual(result.node.ownerMemberIds, [alice.memberId, bob.memberId]);
});

test("R7: a withdrawn unassigned invitation closes the pending elicitation permanently", t => {
  const fx = setupFixture();
  t.after(() => fx.close());
  const { service, store, projectId, alice, bob } = fx;
  const node = service.createNode({ projectId, title: "待确认", ownerMemberIds: [alice.memberId], track: "general" });
  const requestId = service.createRequest({
    nodeId: node.id, authorMemberId: alice.memberId, body: "接手", intent: "handoff",
    targetMemberIds: [], autoScheduleTriage: false,
  }).request!.requestId;
  const result = service.finalizeTriage(requestId);
  assert.ok("elicitation" in result && result.elicitation);
  const original = result.elicitation;
  service.respondHandoffRequest({ auth: alice, requestId, decision: "cancel" });
  assert.equal(store.getElicitation(original.id)?.status, "resolved");
  const assign = () => service.resolveElicitation({
    elicitationId: original.id, resolvedByMemberId: alice.memberId, assignedMemberIds: [bob.memberId],
  });
  assert.throws(assign);
  store.upsertElicitation(original); // stale state from a previous release
  assert.equal(store.listElicitationsForProject(projectId).find(e => e.id === original.id)?.status, "resolved");
  assert.throws(assign);
  const request = store.findRequestThreadItem(requestId)!.request!;
  assert.equal(request.status, "resolved");
  assert.equal(request.handoffDecision, "cancelled");
  assert.deepEqual(store.getNode(node.id)?.ownerMemberIds, [alice.memberId]);
});

test("R5: a closed business request keeps one retest chain, even with an old unlinked draft", t => {
  const fx = setupFixture();
  t.after(() => fx.close());
  const { service, store, projectId, alice, bob } = fx;
  const node = service.createNode({ projectId, title: "已验收", ownerMemberIds: [alice.memberId], track: "engineering" });
  const businessRequestId = service.createRequest({
    nodeId: node.id, authorMemberId: alice.memberId, body: "验收", intent: "accept", targetMemberIds: [bob.memberId],
  }).request!.requestId;
  const ac = service.acceptance;
  const original = ac.createAcceptanceBrief(alice, node.id, {
    businessRequestId, reviewerMemberIds: [bob.memberId], checklist: [{ title: "有效期" }], sendImmediately: true,
  });
  const item = original.checklist[0]!.id;
  ac.updateCheckItem(bob, original.id, item, { status: "passed", note: "通过" });
  ac.decideAcceptanceBrief(bob, original.id, { decision: "accept" });
  const again = () => ac.createRetest(alice, original.id, { itemIds: [item], target: "v2" });
  const draft = again();
  assert.equal(draft.businessRequestId, businessRequestId);
  assert.throws(again, /新版清单/);
  const old = { ...draft };
  delete old.businessRequestId;
  store.upsertAcceptanceBrief(old);
  assert.throws(again, /新版清单/);
  // The upgrade must distinguish a historic retest from an unrelated,
  // stand-alone checklist created later on this same node.
  ac.createAcceptanceBrief(alice, node.id, {
    reviewerMemberIds: [bob.memberId], checklist: [{ title: "独立清单" }], sendImmediately: true,
  });
  assert.equal(store.getAcceptanceBrief(old.id)?.businessRequestId, businessRequestId);
  assert.ok(!store.getAcceptanceBrief(old.id)?.superseded);
  ac.sendAcceptanceBrief(alice, draft.id);
  ac.updateCheckItem(bob, draft.id, item, { status: "passed", note: "复验通过" });
  ac.decideAcceptanceBrief(bob, draft.id, { decision: "accept" });
  assert.equal(store.findRequestThreadItem(businessRequestId)?.request?.status, "resolved");
  const next = ac.createRetest(alice, draft.id, { itemIds: [item], target: "v4" });
  assert.equal(next.businessRequestId, businessRequestId);
  assert.equal(next.version, 4);
  assert.equal(store.listAcceptanceBriefsForNode(node.id).length, 4);
});

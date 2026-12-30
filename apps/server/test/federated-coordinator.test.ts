import assert from "node:assert/strict";
import test from "node:test";
import {
  requiredScopeForMcpTool,
  requiredScopeForRestRoute,
} from "../../../packages/protocol/src/index.ts";
import { buildTaskChainDossier } from "../src/coordinator/chain-dossier.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

function createFederatedFixture(options: {
  fetchImpl?: typeof fetch;
  federatedTimeoutMsOverride?: number;
  debounceMsOverride?: number;
  trialLlm?: { apiKey: string; apiBaseUrl: string; model: string; dailyTokenLimit: number };
} = {}) {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    bootstrapToken: "boot-fed",
    triageWindowMs: 5000,
    coordinatorOptions: {
      debounceMsOverride: options.debounceMsOverride ?? 10,
      federatedTimeoutMsOverride: options.federatedTimeoutMsOverride ?? 5000,
      disablePeriodicPatrol: true,
      allowPrivateLlmHosts: true,
      secretEncryptionKey: "test-federated-secret-key",
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.trialLlm ? { trialLlm: options.trialLlm } : {}),
    },
  });

  const boot = service.bootstrapWorkspace({
    bootstrapToken: "boot-fed",
    workspaceName: "Federated Lab",
    displayName: "Alice",
    email: "alice@fed.local",
    password: "password123",
    initialProjectName: "Payments v2",
  });
  const invite = service.createWorkspaceInvite(boot.user.member.id, {
    role: "member",
    maxUses: 5,
    expiresInHours: 168,
  });
  const bobJoin = service.joinWithInvite({
    inviteCode: invite.code,
    displayName: "Bob",
    email: "bob@fed.local",
    password: "password123",
  });
  const carolJoin = service.joinWithInvite({
    inviteCode: invite.code,
    displayName: "Carol",
    email: "carol@fed.local",
    password: "password123",
  });

  const aliceAuth = { memberId: boot.user.member.id, principalKind: "user_session" as const };
  const bobAuth = { memberId: bobJoin.user.member.id, principalKind: "user_session" as const };
  const carolAuth = { memberId: carolJoin.user.member.id, principalKind: "user_session" as const };

  const aliceAgent = service.registerAgent({
    name: "Alice Antigravity",
    ownerMemberId: aliceAuth.memberId,
    kind: "antigravity",
    transport: "mcp_http",
    autonomyCap: "L2_SEMI_AUTO",
  });
  const bobAgent = service.registerAgent({
    name: "Bob Codex",
    ownerMemberId: bobAuth.memberId,
    kind: "codex",
    transport: "mcp_http",
    autonomyCap: "L2_SEMI_AUTO",
  });
  const carolAgent = service.registerAgent({
    name: "Carol Claude",
    ownerMemberId: carolAuth.memberId,
    kind: "claude_code",
    transport: "mcp_http",
    autonomyCap: "L2_SEMI_AUTO",
  });

  return {
    store,
    realtime,
    service,
    projectId: boot.project.id,
    workspaceId: boot.user.workspace.id,
    aliceAuth,
    bobAuth,
    carolAuth,
    aliceAgentAuth: {
      memberId: aliceAuth.memberId,
      agentId: aliceAgent.id,
      principalKind: "agent_token" as const,
    },
    bobAgentAuth: {
      memberId: bobAuth.memberId,
      agentId: bobAgent.id,
      principalKind: "agent_token" as const,
    },
    carolAgentAuth: {
      memberId: carolAuth.memberId,
      agentId: carolAgent.id,
      principalKind: "agent_token" as const,
    },
    aliceAgent,
    bobAgent,
    carolAgent,
  };
}

// ---------------------------------------------------------------------------
// 1. L1 + L2 Federated User-Agent Co-Coordination (Aligned -> Silent NO_OP; Conflict -> 1 Joint Card)
// ---------------------------------------------------------------------------

test("L1 + L2 Federated Co-Coordination: MCP/Hook discovery, silent aligned convergence, and single coalesced conflict card", async () => {
  const fx = createFederatedFixture({ debounceMsOverride: 10, federatedTimeoutMsOverride: 5000 });
  try {
    // Default mode is now federated_agents with cloud_then_rules fallback
    const defaultSettings = fx.service.getCoordinatorSettings(fx.aliceAuth, fx.projectId);
    assert.equal(defaultSettings.mode, "federated_agents");
    assert.equal(defaultSettings.fallbackPolicy, "cloud_then_rules");

    const beNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "订单后端 API",
      description: "订单接口",
      track: "engineering",
      ownerMemberIds: [fx.aliceAuth.memberId],
    });
    const feNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "订单前端页面",
      description: "下单页",
      track: "engineering",
      dependsOn: [beNode.id],
      ownerMemberIds: [fx.bobAuth.memberId],
    });

    // Alice's Agent reports plan + structured contractHighlights
    fx.service.executeMcpTool(
      "rossy_update_agent_session",
      {
        nodeId: beNode.id,
        state: "active",
        currentStep: "实现 POST /api/v1/orders",
        planSummary: "实现订单创建接口，响应字段为 orderCode",
        plannedFiles: ["apps/server/src/orders.ts"],
        contractHighlights: ["POST /api/v1/orders -> { orderCode: string, totalCents: number }"],
      },
      fx.aliceAgentAuth,
    );

    // Bob's Agent reports plan + upstreamAssumptions -> triggers federated plan_alignment ticket
    fx.service.executeMcpTool(
      "rossy_update_agent_session",
      {
        nodeId: feNode.id,
        state: "active",
        currentStep: "对接下单接口",
        planSummary: "调用 POST /api/v1/orders 解析响应字段",
        plannedFiles: ["apps/web/src/checkout.ts"],
        upstreamAssumptions: ["后端 POST /api/v1/orders 返回 order_id 字段"],
      },
      fx.bobAgentAuth,
    );

    await new Promise((r) => setTimeout(r, 80));
    await fx.service.coordinator.waitForIdle();

    // Both Alice's Agent and Bob's Agent discover the open ticket via MCP & Hook!
    const bobTicketsRes = fx.service.executeMcpTool(
      "rossy_list_coordination_tickets",
      { projectId: fx.projectId, onlyMine: true },
      fx.bobAgentAuth,
    ) as { tickets: Array<{ id: string; chainDossierText: string; requestedMemberIds: string[] }> };
    assert.equal(bobTicketsRes.tickets.length, 1);
    const ticket1 = bobTicketsRes.tickets[0]!;
    assert.ok(ticket1.chainDossierText.includes("orderCode"));
    assert.ok(ticket1.chainDossierText.includes("上游假设"));

    // Hook payload also includes the open coordination ticket
    const bobHookPayload = fx.service.getPendingAgentDispatchesForMcp(fx.bobAgentAuth, {
      projectId: fx.projectId,
    }) as { coordinationTickets?: Array<{ ticketId: string }> };
    assert.equal(bobHookPayload.coordinationTickets?.length, 1);
    assert.equal(bobHookPayload.coordinationTickets?.[0]?.ticketId, ticket1.id);

    // Case 1A: Both Agents verify locally and confirm `aligned` -> silent NO_OP (0 proposals, 0 cloud tokens)
    const aliceVote1 = fx.service.executeMcpTool(
      "rossy_submit_coordination_assessment",
      {
        ticketId: ticket1.id,
        verdict: "aligned",
        confidence: 0.92,
        summary: "本地后端已兼容 orderCode 与 order_id 双字段输出",
        localFilesInspected: ["apps/server/src/orders.ts"],
      },
      fx.aliceAgentAuth,
    ) as { status: string; pendingMemberIds: string[] };
    assert.equal(aliceVote1.status, "recorded_awaiting_peers");
    assert.deepEqual(aliceVote1.pendingMemberIds, [fx.bobAuth.memberId]);

    const bobVote1 = fx.service.executeMcpTool(
      "rossy_submit_coordination_assessment",
      {
        ticketId: ticket1.id,
        verdict: "aligned",
        confidence: 0.9,
        summary: "前端已确认兼容该接口，无冲突",
        localFilesInspected: ["apps/web/src/checkout.ts"],
      },
      fx.bobAgentAuth,
    ) as { status: string };
    assert.equal(bobVote1.status, "converged_noop");
    assert.equal(fx.service.listCoordinatorProposals(fx.projectId, fx.bobAuth.memberId).length, 0);

    // Case 1B: Next plan change where Bob's Agent finds a REAL local-code conflict while Alice says aligned
    fx.service.executeMcpTool(
      "rossy_update_agent_session",
      {
        nodeId: feNode.id,
        state: "active",
        planSummary: "改用严格校验 zod schema 只接受 order_id 字符串",
        plannedFiles: ["apps/web/src/checkout.ts"],
      },
      fx.bobAgentAuth,
    );

    await new Promise((r) => setTimeout(r, 80));
    await fx.service.coordinator.waitForIdle();

    const bobTickets2 = fx.service.executeMcpTool(
      "rossy_list_coordination_tickets",
      { projectId: fx.projectId, onlyMine: true },
      fx.bobAgentAuth,
    ) as { tickets: Array<{ id: string }> };
    assert.equal(bobTickets2.tickets.length, 1);
    const ticket2Id = bobTickets2.tickets[0]!.id;

    fx.service.executeMcpTool(
      "rossy_submit_coordination_assessment",
      {
        ticketId: ticket2Id,
        verdict: "aligned",
        confidence: 0.85,
        summary: "后端按文档只返回 orderCode 字段",
        localFilesInspected: ["apps/server/src/orders.ts"],
      },
      fx.aliceAgentAuth,
    );

    const bobConflictRes = fx.service.executeMcpTool(
      "rossy_submit_coordination_assessment",
      {
        ticketId: ticket2Id,
        verdict: "conflict",
        conflictKind: "contract_mismatch",
        confidence: 0.94,
        summary: "前端 zod schema 强校验 order_id，而后端仅返回 orderCode，将导致下单页运行时报错",
        evidence: [
          {
            sourceKind: "local_code",
            sourceId: "apps/web/src/checkout.ts:42",
            label: "前端本地源码",
            quote: "const OrderResp = z.object({ order_id: z.string() });",
          },
        ],
        suggestedSteeringBody: "请将 apps/web/src/checkout.ts 中的 OrderResp 字段从 order_id 改为 orderCode。",
        suggestedTargetNodeId: feNode.id,
        suggestedPriority: "urgent",
        localFilesInspected: ["apps/web/src/checkout.ts"],
      },
      fx.bobAgentAuth,
    ) as { status: string; proposal?: { id: string; sourceTier?: string; severity: string } };

    assert.equal(bobConflictRes.status, "converged_proposed");
    assert.ok(bobConflictRes.proposal);
    assert.equal(bobConflictRes.proposal.sourceTier, "federated_agents");
    assert.equal(bobConflictRes.proposal.severity, "urgent");

    // Verify Consent-First still strictly holds on federated proposals: Alice cannot steer Bob's Agent!
    assert.throws(
      () =>
        fx.service.resolveCoordinatorProposal(fx.aliceAuth, bobConflictRes.proposal!.id, {
          decision: "accept",
          applySteerings: [
            {
              targetNodeId: feNode.id,
              targetMemberId: fx.bobAuth.memberId,
              body: "试图替 Bob 操控他的 Codex",
            },
          ],
        }),
      /Consent-First/,
    );

    // Bob approves his own steering cleanly
    const resolved = fx.service.resolveCoordinatorProposal(fx.bobAuth, bobConflictRes.proposal!.id, {
      decision: "accept",
    });
    assert.equal(resolved.createdSteerings.length, 1);
    assert.ok(resolved.createdSteerings[0]?.body.includes("orderCode"));
  } finally {
    fx.service.dispose();
    fx.realtime.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Multi-Hop Task Chain Dossier + Redacted group_only Hop + L3 Cloud Fallback + L4 Rules Fallback & In-Place Enrichment
// ---------------------------------------------------------------------------

test("Multi-hop Chain Dossier preserves topology across redacted group_only hops, cascades L1 -> L3 Cloud -> L4 Rules, and enriches in-place", async () => {
  const capturedPrompts: string[] = [];
  let publicDownstreamId = "";
  let bobMemberId = "";

  const mockCloudFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    capturedPrompts.push(JSON.stringify(body));
    // Cloud model immediately quotes directly from the pre-compiled Chain Dossier on Step 1!
    const payload = {
      id: "chatcmpl_dossier",
      object: "chat.completion",
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_dossier_1",
                type: "function",
                function: {
                  name: "propose_steering_suggestion",
                  arguments: JSON.stringify({
                    title: "多跳链路契约升级，待本地代码复核",
                    severity: "warn",
                    rationale: "通过服务端预编译多跳链路简报发现下游节点仍依赖旧版 token_v1 假设，建议本地 Agent 复核源码。",
                    confidence: 0.89,
                    needsLocalVerification: true,
                    evidence: [
                      {
                        sourceKind: "contract_snapshot",
                        sourceId: "chain_dossier",
                        label: "预编译链路简报",
                        quote: "token_v1 鉴权头",
                      },
                    ],
                    targets: [
                      {
                        targetNodeId: publicDownstreamId,
                        targetMemberId: bobMemberId,
                        suggestedSteeringBody: "请核查本地源码是否仍依赖 token_v1 鉴权头，必要时切换至 token_v2。",
                        priority: "normal",
                      },
                    ],
                  }),
                },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 450, completion_tokens: 110 },
    };
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  const fx = createFederatedFixture({
    fetchImpl: mockCloudFetch,
    debounceMsOverride: 10,
    federatedTimeoutMsOverride: 40, // fast deterministic fallback
  });

  try {
    bobMemberId = fx.bobAuth.memberId;

    // Build 4-hop chain: Public A -> Private Squad B (group_only) -> Public C -> Public D
    const secSquad = fx.service.createPeerGroup(fx.aliceAuth.memberId, {
      projectId: fx.projectId,
      name: "Security Squad",
      memberIds: [fx.aliceAuth.memberId],
    });

    const nodeA = fx.service.createNode({
      projectId: fx.projectId,
      title: "公开认证规范 A",
      description: "公共规范",
      track: "engineering",
      ownerMemberIds: [fx.aliceAuth.memberId],
    });
    const nodeBPrivate = fx.service.createNode({
      projectId: fx.projectId,
      title: "TOP_SECRET_HSM_KEY_ROTATION_B",
      description: "绝密密钥轮换内部细节 SECRET_DO_NOT_LEAK",
      track: "engineering",
      dependsOn: [nodeA.id],
      ownerMemberIds: [fx.aliceAuth.memberId],
      groupIds: [secSquad.id],
      groupVisibility: "group_only",
    });
    const nodeC = fx.service.createNode({
      projectId: fx.projectId,
      title: "公开网关服务 C",
      description: "依赖认证链路",
      track: "engineering",
      dependsOn: [nodeBPrivate.id],
      ownerMemberIds: [fx.bobAuth.memberId],
    });
    const nodeD = fx.service.createNode({
      projectId: fx.projectId,
      title: "公开前端应用 D",
      description: "消费网关",
      track: "engineering",
      dependsOn: [nodeC.id],
      ownerMemberIds: [fx.bobAuth.memberId],
    });
    publicDownstreamId = nodeC.id;

    // Also add direct downstream edge from A -> C for handoff_drift trigger while keeping A -> B(private) -> C -> D topology
    fx.service.addNodeDependency(nodeC.id, nodeA.id, fx.aliceAuth.memberId);

    // Bob's Agent previously recorded lightweight upstreamAssumptions on C
    fx.service.executeMcpTool(
      "rossy_update_agent_session",
      {
        nodeId: nodeC.id,
        state: "active",
        planSummary: "网关转发校验",
        upstreamAssumptions: ["上游维持 token_v1 鉴权头"],
      },
      fx.bobAgentAuth,
    );

    // 1) Directly verify Chain Dossier builder preserves topology across Private B WITHOUT leaking its title/body!
    const publicOnlyAllowed = new Set([nodeA.id, nodeC.id, nodeD.id]);
    const dossier = buildTaskChainDossier({
      store: fx.store,
      projectId: fx.projectId,
      workspaceId: fx.workspaceId,
      focusNodeIds: [nodeA.id],
      allowedNodeIds: publicOnlyAllowed,
    });
    assert.equal(dossier.redactedHopCount, 1);
    assert.deepEqual(dossier.redactedGroupNames, ["Security Squad"]);
    assert.ok(dossier.text.includes("受限小组节点"), "Private hop must appear as redacted placeholder");
    assert.ok(dossier.text.includes("Security Squad"));
    assert.ok(dossier.text.includes("公开网关服务 C"), "Downstream node C across redacted hop must stay connected");
    assert.ok(dossier.text.includes("公开前端应用 D"), "Multi-hop downstream node D must be included");
    assert.equal(dossier.text.includes("TOP_SECRET_HSM_KEY_ROTATION_B"), false, "Private node title must NEVER leak");
    assert.equal(dossier.text.includes("SECRET_DO_NOT_LEAK"), false, "Private node description must NEVER leak");

    // 2) Configure federated_agents + optional BYOK cloud fallback model (cloud_then_rules)
    fx.service.updateCoordinatorSettings(fx.aliceAuth, fx.projectId, {
      enabled: true,
      mode: "federated_agents",
      fallbackPolicy: "cloud_then_rules",
      apiBaseUrl: "http://127.0.0.1:11434/v1",
      model: "cloud-oncall-v1",
      apiKey: "sk-oncall",
      enabledScenarios: ["handoff_drift"],
    });

    // Publish v1 -> v2 on nodeA with contractHighlights; Bob's Agent stays OFFLINE -> triggers L1 -> L3 cloud fallback
    fx.service.addNodeArtifact({
      nodeId: nodeA.id,
      mode: "markdown",
      title: "auth.md",
      logicalKey: "auth.md",
      content: "header: token_v1\n",
      contractHighlights: ["Header: token_v1"],
      uploadedByMemberId: fx.aliceAuth.memberId,
    });
    fx.service.addNodeArtifact({
      nodeId: nodeA.id,
      mode: "markdown",
      title: "auth.md",
      logicalKey: "auth.md",
      content: "header: token_v2\n",
      contractHighlights: ["Header: token_v2 (breaking change)"],
      uploadedByMemberId: fx.aliceAuth.memberId,
    });

    // Wait for debounce (10ms) + federated timeout (40ms) + mock L3 cloud fallback
    await new Promise((r) => setTimeout(r, 200));
    await fx.service.coordinator.waitForIdle();

    // Verify L3 Cloud model received the pre-compiled Chain Dossier WITHOUT private node title!
    assert.ok(capturedPrompts.some((p) => p.includes("任务链路简报") && p.includes("token_v1 鉴权头")));
    assert.equal(capturedPrompts.some((p) => p.includes("TOP_SECRET_HSM_KEY_ROTATION_B")), false);

    const cloudProps = fx.service.listCoordinatorProposals(fx.projectId, fx.bobAuth.memberId, {
      statuses: ["pending"],
    });
    assert.equal(cloudProps.length, 1);
    const cloudProp = cloudProps[0]!;
    assert.equal(cloudProp.sourceTier, "cloud_llm");
    assert.equal(cloudProp.needsLocalVerification, true);
    assert.ok(cloudProp.ticketId, "Fallback proposal must retain ticketId for late in-place enrichment");

    // 3) Switch to `rules_only` fallbackPolicy on a fresh artifact -> L1 timeout -> L4 Rules Fallback -> Late In-Place Enrichment!
    fx.service.updateCoordinatorSettings(fx.aliceAuth, fx.projectId, {
      mode: "federated_agents",
      fallbackPolicy: "rules_only",
    });

    fx.service.addNodeArtifact({
      nodeId: nodeA.id,
      mode: "markdown",
      title: "quota.md",
      logicalKey: "quota.md",
      content: "rate_limit: 100/min\n",
      uploadedByMemberId: fx.aliceAuth.memberId,
    });
    fx.service.addNodeArtifact({
      nodeId: nodeA.id,
      mode: "markdown",
      title: "quota.md",
      logicalKey: "quota.md",
      content: "rate_limit: 20/min\n",
      uploadedByMemberId: fx.aliceAuth.memberId,
    });

    await new Promise((r) => setTimeout(r, 200));
    await fx.service.coordinator.waitForIdle();

    const allPropsAfterRules = fx.service.listCoordinatorProposals(fx.projectId, fx.bobAuth.memberId, {
      statuses: ["pending"],
    });
    const rulesProp = allPropsAfterRules.find((p) => p.sourceTier === "rules");
    assert.ok(rulesProp, "Should emit L4 rules fallback card when all user Agents time out under rules_only fallback");
    assert.equal(rulesProp.needsLocalVerification, true);
    assert.ok(rulesProp.ticketId);
    const countBeforeEnrich = allPropsAfterRules.length;

    // Late arrival: Bob's Agent comes online and assesses the ALREADY-FALLBACKED ticket -> IN-PLACE ENRICHMENT!
    const enrichRes = fx.service.executeMcpTool(
      "rossy_submit_coordination_assessment",
      {
        ticketId: rulesProp.ticketId,
        verdict: "impacted",
        confidence: 0.96,
        summary: "本地源码 apps/gateway/rateLimit.ts 硬编码了 100/min，必须同步降为 20/min",
        evidence: [
          {
            sourceKind: "local_code",
            sourceId: "apps/gateway/rateLimit.ts:18",
            quote: "const MAX_REQ_PER_MIN = 100;",
          },
        ],
        suggestedSteeringBody: "请将 apps/gateway/rateLimit.ts 中的 MAX_REQ_PER_MIN 调整为 20。",
        suggestedTargetNodeId: nodeC.id,
        suggestedPriority: "urgent",
        localFilesInspected: ["apps/gateway/rateLimit.ts"],
      },
      fx.bobAgentAuth,
    ) as { status: string; proposal?: { id: string; sourceTier?: string; needsLocalVerification?: boolean; enrichedByAgents?: Array<{ agentName: string }> } };

    assert.equal(enrichRes.status, "enriched_in_place");
    assert.equal(enrichRes.proposal?.id, rulesProp.id, "Must upgrade the EXACT same proposal ID in-place");
    assert.equal(enrichRes.proposal?.sourceTier, "federated_agents");
    assert.equal(enrichRes.proposal?.needsLocalVerification, undefined);
    assert.equal(enrichRes.proposal?.enrichedByAgents?.[0]?.agentName, "Bob Codex");

    // ZERO duplicate cards created!
    const allPropsAfterEnrich = fx.service.listCoordinatorProposals(fx.projectId, fx.bobAuth.memberId, {
      statuses: ["pending"],
    });
    assert.equal(allPropsAfterEnrich.length, countBeforeEnrich);
  } finally {
    fx.service.dispose();
    fx.realtime.close();
  }
});

// ---------------------------------------------------------------------------
// 3. 1-Click "让我的 AI 深度复核", Permissions, group_only Ticket Isolation, Restart Recovery & Cascade Delete
// ---------------------------------------------------------------------------

test("1-click manual Agent deep review, permission guards, group_only ticket isolation, restart recovery & project deletion", async () => {
  const fx = createFederatedFixture({ debounceMsOverride: 10, federatedTimeoutMsOverride: 40 });
  try {
    // 1) Verify MCP & REST permissions
    assert.equal(requiredScopeForMcpTool("rossy_list_coordination_tickets"), "read");
    assert.equal(requiredScopeForMcpTool("rossy_submit_coordination_assessment"), "triage");
    assert.equal(
      requiredScopeForRestRoute("POST", "/api/v1/coordinator/proposals/cprop_1/request-agent-review"),
      "human_only",
    );
    assert.equal(
      requiredScopeForRestRoute("POST", "/api/v1/coordinator/tickets/ctkt_1/assessments"),
      "triage",
    );
    assert.equal(
      requiredScopeForRestRoute("GET", "/api/v1/projects/proj_1/coordinator/tickets"),
      "read",
    );

    // 2) Create a pure-rules card first, then trigger 1-click "让我的 Agent 深度复核"
    fx.service.updateCoordinatorSettings(fx.aliceAuth, fx.projectId, {
      enabled: true,
      mode: "rules_only",
    });
    const up = fx.service.createNode({
      projectId: fx.projectId,
      title: "上游契约",
      description: "API",
      track: "engineering",
      ownerMemberIds: [fx.aliceAuth.memberId],
    });
    const down = fx.service.createNode({
      projectId: fx.projectId,
      title: "下游实现",
      description: "Web",
      track: "engineering",
      dependsOn: [up.id],
      ownerMemberIds: [fx.bobAuth.memberId],
    });
    // Bob has an active coding session on downstream node (triggers session_steering rules card without spamming idle nodes)
    fx.service.upsertAgentSession({
      auth: fx.bobAgentAuth,
      nodeId: down.id,
      state: "active",
      currentStep: "对接 api.md v1",
      planSummary: "实现上游契约 v1 调用",
      plannedFiles: ["apps/web/src/client.ts"],
    });
    fx.service.addNodeArtifact({
      nodeId: up.id,
      mode: "markdown",
      title: "api.md",
      logicalKey: "api.md",
      content: "v1\n",
      uploadedByMemberId: fx.aliceAuth.memberId,
    });
    fx.service.addNodeArtifact({
      nodeId: up.id,
      mode: "markdown",
      title: "api.md",
      logicalKey: "api.md",
      content: "v2\n",
      uploadedByMemberId: fx.aliceAuth.memberId,
    });

    await new Promise((r) => setTimeout(r, 80));
    await fx.service.coordinator.waitForIdle();

    const [rulesProposal] = fx.service.listCoordinatorProposals(fx.projectId, fx.bobAuth.memberId);
    assert.ok(rulesProposal);
    assert.equal(rulesProposal.sourceTier, "rules");

    // Bob clicks "让我的 AI 深度复核"
    const reqReview = fx.service.requestCoordinatorAgentReview(fx.bobAuth, rulesProposal.id);
    assert.equal(reqReview.ticket.status, "open");
    assert.equal(reqReview.ticket.proposalId, rulesProposal.id);
    assert.ok(reqReview.ticket.requestedMemberIds.includes(fx.bobAuth.memberId));

    // Bob's Agent checks local code and verifies it's actually aligned -> downgrades card cleanly in-place!
    const reviewSubmit = fx.service.submitCoordinationAssessment(fx.bobAgentAuth, reqReview.ticket.id, {
      verdict: "aligned",
      confidence: 0.95,
      summary: "已核查本地代码，本次文档仅补充注释，现有实现完全兼容",
      localFilesInspected: ["apps/web/src/client.ts"],
    });
    assert.equal(reviewSubmit.status, "enriched_in_place");
    assert.equal(reviewSubmit.proposal?.id, rulesProposal.id);
    assert.equal(reviewSubmit.proposal?.severity, "info");
    assert.ok(reviewSubmit.proposal?.title.startsWith("已复核："));

    // 3) group_only coordination ticket isolation: Carol (outsider) cannot list or assess
    const privGroup = fx.service.createPeerGroup(fx.aliceAuth.memberId, {
      projectId: fx.projectId,
      name: "Core Infra",
      memberIds: [fx.aliceAuth.memberId, fx.bobAuth.memberId],
    });
    fx.service.updateCoordinatorSettings(fx.aliceAuth, fx.projectId, {
      mode: "federated_agents",
      fallbackPolicy: "rules_only",
    });
    const privUp = fx.service.createNode({
      projectId: fx.projectId,
      title: "私密核心协议",
      description: "仅 Core Infra",
      track: "engineering",
      ownerMemberIds: [fx.aliceAuth.memberId],
      groupIds: [privGroup.id],
      groupVisibility: "group_only",
    });
    const privDown = fx.service.createNode({
      projectId: fx.projectId,
      title: "私密下游消费者",
      description: "Bob",
      track: "engineering",
      dependsOn: [privUp.id],
      ownerMemberIds: [fx.bobAuth.memberId],
      groupIds: [privGroup.id],
      groupVisibility: "group_only",
    });
    void privDown;
    fx.service.addNodeArtifact({
      nodeId: privUp.id,
      mode: "markdown",
      title: "secret.md",
      logicalKey: "secret.md",
      content: "k: 1\n",
      uploadedByMemberId: fx.aliceAuth.memberId,
    });
    fx.service.addNodeArtifact({
      nodeId: privUp.id,
      mode: "markdown",
      title: "secret.md",
      logicalKey: "secret.md",
      content: "k: 2\n",
      uploadedByMemberId: fx.aliceAuth.memberId,
    });
    await new Promise((r) => setTimeout(r, 30));

    const bobPrivTickets = fx.service.listCoordinationTickets(fx.bobAuth, fx.projectId);
    const privTicket = bobPrivTickets.find((t) => t.groupVisibility === "group_only");
    assert.ok(privTicket, "Group member Bob should see the private ticket");

    const carolPrivTickets = fx.service.listCoordinationTickets(fx.carolAuth, fx.projectId);
    assert.equal(
      carolPrivTickets.some((t) => t.id === privTicket.id),
      false,
      "Outsider Carol must NOT see group_only ticket",
    );
    assert.throws(
      () =>
        fx.service.submitCoordinationAssessment(fx.carolAgentAuth, privTicket.id, {
          verdict: "aligned",
          confidence: 0.9,
          summary: "试图越权评估私密工单",
        }),
      /无权/,
    );

    // 4) Restart recovery of open expired ticket + project deletion cascade
    const overdueTicketId = "ctkt_restart_recover_1";
    fx.store.upsertCoordinationTicket({
      id: overdueTicketId,
      workspaceId: fx.workspaceId,
      projectId: fx.projectId,
      scenario: "handoff_drift",
      dedupeKey: "restart:ticket:1",
      triggerSummary: "重启恢复工单测试",
      involvedNodeIds: [up.id, down.id],
      requestedMemberIds: [fx.bobAuth.memberId],
      groupVisibility: "project",
      groupIds: [],
      chainDossierText: "[任务链路简报]",
      contextPayload: { allowedNodeIds: [up.id, down.id] },
      assessments: [],
      status: "open",
      deadlineAt: new Date(Date.now() - 500).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const recovered = fx.service.coordinator.recoverPendingJobs();
    assert.ok(recovered >= 1);
    await new Promise((r) => setTimeout(r, 80));
    await fx.service.coordinator.waitForIdle();
    const afterRecover = fx.store.getCoordinationTicket(overdueTicketId);
    assert.equal(afterRecover?.status, "fallback_rules");

    // Delete project cascades cleanly with ZERO orphan coordination_tickets rows
    fx.service.createProject({
      name: "Keep Workspace Alive",
      description: "Sibling project",
      defaultTrack: "engineering",
      workspaceId: fx.workspaceId,
      adminMemberIds: [fx.aliceAuth.memberId],
    });
    fx.service.deleteProject(fx.aliceAuth.memberId, fx.projectId);
    assert.equal(fx.store.listCoordinationTicketsForProject(fx.projectId).length, 0);
  } finally {
    fx.service.dispose();
    fx.realtime.close();
  }
});

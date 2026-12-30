import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import {
  requiredScopeForMcpTool,
  requiredScopeForRestRoute,
} from "../../../packages/protocol/src/index.ts";
import {
  computeFeishuSignature,
  encryptFeishuPayload,
} from "../src/channels/index.ts";
import { computeContractHash } from "../src/coordinator/federated-aggregator.ts";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

interface MockImCall {
  url: string;
  method: string;
  body: string;
}

function createMockFeishuFetch(calls: MockImCall[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url, method, body });

    const jsonRes = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "content-type": "application/json; charset=utf-8" },
      });

    if (url.includes("/open-apis/auth/v3/tenant_access_token/internal")) {
      return jsonRes({ code: 0, tenant_access_token: "t_mock_evo_token", expire: 7200 });
    }
    if (url.includes("/open-apis/im/v1/messages")) {
      return jsonRes({
        code: 0,
        data: { message_id: `om_evo_${calls.length}` },
      });
    }
    return jsonRes({ code: 0, data: {} });
  }) as typeof fetch;
}

async function startEvolutionServer(imCalls: MockImCall[] = []) {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const mockFetch = createMockFeishuFetch(imCalls);
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    bootstrapToken: "boot-evo",
    triageWindowMs: 5000,
    coordinatorOptions: {
      debounceMsOverride: 10,
      federatedTimeoutMsOverride: 30_000,
      disablePeriodicPatrol: true,
      allowPrivateLlmHosts: true,
      secretEncryptionKey: "test-evo-secret-key",
    },
    imChannelOptions: {
      fetchImpl: mockFetch,
      secretEncryptionKey: "test-evo-secret-key",
      allowPrivateApiHosts: true,
    },
  });

  const boot = service.bootstrapWorkspace({
    bootstrapToken: "boot-evo",
    workspaceName: "Evolution Lab",
    displayName: "Alice",
    email: "alice@evo.local",
    password: "password123",
    initialProjectName: "Coupon Launch",
  });
  const invite = service.createWorkspaceInvite(boot.user.member.id, {
    role: "member",
    maxUses: 5,
    expiresInHours: 168,
  });
  const bobJoin = service.joinWithInvite({
    inviteCode: invite.code,
    displayName: "Bob",
    email: "bob@evo.local",
    password: "password123",
  });
  const carolJoin = service.joinWithInvite({
    inviteCode: invite.code,
    displayName: "Carol",
    email: "carol@evo.local",
    password: "password123",
  });

  const aliceAuth = { memberId: boot.user.member.id, principalKind: "user_session" as const };
  const bobAuth = { memberId: bobJoin.user.member.id, principalKind: "user_session" as const };
  const carolAuth = { memberId: carolJoin.user.member.id, principalKind: "user_session" as const };

  const aliceAgent = service.registerAgent({
    name: "Alice Codex",
    ownerMemberId: aliceAuth.memberId,
    kind: "codex",
    transport: "mcp_http",
    autonomyCap: "L2_SEMI_AUTO",
  });
  const bobAgent = service.registerAgent({
    name: "Bob Claude",
    ownerMemberId: bobAuth.memberId,
    kind: "claude_code",
    transport: "mcp_http",
    autonomyCap: "L2_SEMI_AUTO",
  });

  const server = createRossyHttpServer(service);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    store,
    realtime,
    service,
    server,
    baseUrl,
    projectId: boot.project.id,
    workspaceId: boot.user.workspace.id,
    aliceToken: boot.sessionToken,
    bobToken: bobJoin.sessionToken,
    carolToken: carolJoin.sessionToken,
    aliceAgentToken: aliceAgent.token ?? "",
    bobAgentToken: bobAgent.token ?? "",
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
    aliceAgent,
    bobAgent,
    close: () =>
      new Promise<void>((resolve) => {
        service.dispose();
        server.close(() => resolve());
      }),
  };
}

async function apiJson(
  baseUrl: string,
  method: string,
  path: string,
  token: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

async function waitForImAsync(ms = 40) {
  await new Promise((r) => setTimeout(r, ms));
}

// ---------------------------------------------------------------------------
// 1. Permission Scopes & Phase 1 Acceptance Brief Full Loop (PR -> Dev Pre-flight -> IM Card -> Reject -> MCP v2 -> Approve)
// ---------------------------------------------------------------------------

test("Phase 1: PR merge auto-drafts L2-isolated AcceptanceBrief, routes to non-dev IM card, rejects with blocking request, MCP v2, and IM approve", async () => {
  // Scope contract verification
  assert.equal(requiredScopeForMcpTool("rossy_publish_acceptance_brief"), "write_progress");
  assert.equal(
    requiredScopeForRestRoute("POST", "/api/v1/nodes/node_1/acceptance-briefs"),
    "write_progress",
  );
  assert.equal(
    requiredScopeForRestRoute("POST", "/api/v1/acceptance-briefs/acb_1/send"),
    "human_only",
  );
  assert.equal(
    requiredScopeForRestRoute("POST", "/api/v1/acceptance-briefs/acb_1/decision"),
    "human_only",
  );
  assert.equal(
    requiredScopeForRestRoute("POST", "/api/v1/acceptance-briefs/acb_1/items/chk_1"),
    "human_only",
  );

  const imCalls: MockImCall[] = [];
  const fx = await startEvolutionServer(imCalls);
  try {
    const encryptKey = `enc_${randomBytes(12).toString("hex")}`;
    const verifyToken = `vt_${randomBytes(8).toString("hex")}`;
    const feishuInt = fx.service.imChannels.createProjectImIntegration(fx.aliceAuth, fx.projectId, {
      platform: "feishu",
      name: "飞书研发验收机器人",
      appId: "cli_evo_001",
      appSecret: "sec_evo_001",
      encryptKey,
      verificationToken: verifyToken,
      enableInteractiveCards: true,
      enableInboundIntake: true,
      enableCloudDocSync: false,
    });
    fx.service.imChannels.upsertWorkspaceImBinding(fx.aliceAuth, {
      memberId: fx.aliceAuth.memberId,
      platform: "feishu",
      externalUserId: "ou_alice_evo",
    });
    fx.service.imChannels.upsertWorkspaceImBinding(fx.aliceAuth, {
      memberId: fx.bobAuth.memberId,
      platform: "feishu",
      externalUserId: "ou_bob_evo",
    });

    // Upstream general-track PRD node owned by Bob (non-dev PM/QA)
    const prdNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "PRD：满减优惠券核销规则",
      description: "定义满100减20自动核销与过期券中文提示",
      track: "general",
      priority: "P1",
      ownerMemberIds: [fx.bobAuth.memberId],
    });
    // Downstream engineering node owned by Alice depending on PRD node, with acceptanceCriteria
    const devNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "后端：优惠券核销接口",
      description: "实现优惠券校验与核销扣减 API",
      track: "engineering",
      priority: "P1",
      dependsOn: [prdNode.id],
      ownerMemberIds: [fx.aliceAuth.memberId],
    });
    fx.service.createRequest({
      nodeId: devNode.id,
      authorMemberId: fx.bobAuth.memberId,
      body: "请按 PRD 实现满100减20核销与过期提示",
      targetMemberIds: [fx.aliceAuth.memberId],
      blocking: true,
      acceptanceCriteria: ["支持满100减20自动核销", "过期券返回明确中文提示"],
      autoScheduleTriage: false,
    });

    // Simulate PR MERGED -> automatically drafts AcceptanceBrief v1 in draft_dev_review
    fx.service.syncGitHubPr({
      nodeId: devNode.id,
      branch: "feat/coupon-redeem",
      agentId: fx.aliceAgent.id,
      ownerMemberId: fx.aliceAuth.memberId,
      githubPr: {
        repo: "acme/payments",
        number: 42,
        title: "feat: coupon redemption endpoint",
        url: "https://github.com/acme/payments/pull/42",
        state: "MERGED",
        ciStatus: "passing",
        updatedAt: new Date().toISOString(),
      },
    });
    await waitForImAsync();

    // L2 Dev Pre-flight visibility isolation: Alice sees draft_dev_review, Bob does NOT!
    const aliceSnapRes = await apiJson(
      fx.baseUrl,
      "GET",
      `/api/v1/projects/${fx.projectId}/snapshot`,
      fx.aliceToken,
    );
    assert.equal(aliceSnapRes.status, 200);
    const aliceBriefs = (aliceSnapRes.data.acceptanceBriefs as Array<Record<string, unknown>>) ?? [];
    assert.equal(aliceBriefs.length, 1);
    const briefV1 = aliceBriefs[0]!;
    assert.equal(briefV1.status, "draft_dev_review");
    assert.equal(briefV1.version, 1);
    assert.deepEqual(briefV1.reviewerMemberIds, [fx.bobAuth.memberId]);
    const v1Checklist = briefV1.checklist as Array<{ id: string; title: string; status: string }>;
    assert.ok(v1Checklist.some((c) => c.title.includes("支持满100减20自动核销")));
    assert.ok(v1Checklist.some((c) => c.title.includes("过期券返回明确中文提示")));

    const bobSnapBefore = await apiJson(
      fx.baseUrl,
      "GET",
      `/api/v1/projects/${fx.projectId}/snapshot`,
      fx.bobToken,
    );
    assert.equal(bobSnapBefore.status, 200);
    assert.equal(
      ((bobSnapBefore.data.acceptanceBriefs as unknown[]) ?? []).length,
      0,
      "Non-dev Bob must NOT see draft_dev_review before developer confirms send",
    );

    // IM pre-flight card sent ONLY to Alice, not Bob
    const dmCallsBeforeSend = imCalls.filter((c) => c.url.includes("/open-apis/im/v1/messages"));
    assert.ok(dmCallsBeforeSend.some((c) => c.body.includes("ou_alice_evo")));
    assert.ok(!dmCallsBeforeSend.some((c) => c.body.includes("ou_bob_evo")));

    // RBAC human_only: Agent token cannot send or decide acceptance briefs
    const agentSendAttempt = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/acceptance-briefs/${briefV1.id}/send`,
      fx.aliceAgentToken,
      {},
    );
    assert.equal(agentSendAttempt.status, 403);

    // Alice confirms & sends v1 with staging preview URL
    const sendRes = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/acceptance-briefs/${briefV1.id}/send`,
      fx.aliceToken,
      {
        testEntryUrl: "https://staging.evo.local/coupon-check",
        testCredentialsHint: "测试账号 qa_01 / 优惠券码 TEST100",
      },
    );
    assert.equal(sendRes.status, 200);
    assert.equal((sendRes.data.brief as Record<string, unknown>).status, "awaiting_acceptance");
    await waitForImAsync();

    // Now Bob sees v1 AND received a Feishu DM interactive acceptance card!
    const bobSnapAfterSend = await apiJson(
      fx.baseUrl,
      "GET",
      `/api/v1/projects/${fx.projectId}/snapshot`,
      fx.bobToken,
    );
    assert.equal(((bobSnapAfterSend.data.acceptanceBriefs as unknown[]) ?? []).length, 1);
    const dmCallsAfterSend = imCalls.filter((c) => c.url.includes("/open-apis/im/v1/messages"));
    assert.ok(dmCallsAfterSend.some((c) => c.body.includes("ou_bob_evo")));

    // Bob toggles item 0 passed & item 1 failed, then rejects with note
    const toggle0 = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/acceptance-briefs/${briefV1.id}/items/${v1Checklist[0]!.id}`,
      fx.bobToken,
      { status: "passed", note: "满100减20生效" },
    );
    assert.equal(toggle0.status, 200);

    const rejectRes = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/acceptance-briefs/${briefV1.id}/decision`,
      fx.bobToken,
      {
        decision: "request_changes",
        note: "过期券返回的是英文 400 错误码而非中文提示",
        failedItemIds: [v1Checklist[1]!.id],
      },
    );
    assert.equal(rejectRes.status, 200);
    assert.equal((rejectRes.data.brief as Record<string, unknown>).status, "changes_requested");
    const followUpRequestId = String(rejectRes.data.followUpRequestId ?? "");
    assert.ok(followUpRequestId.startsWith("req_"));

    // Verify blocking rework Request was automatically created on Alice's dev node
    const devThread = fx.store.listThreadItemsForNode(devNode.id);
    const reworkReq = devThread.find((t) => t.request?.requestId === followUpRequestId);
    assert.ok(reworkReq);
    assert.equal(reworkReq.request?.blocking, true);
    assert.ok(reworkReq.request?.targetMemberIds.includes(fx.aliceAuth.memberId));

    // Alice's Agent uses MCP Tool #27 `rossy_publish_acceptance_brief` to draft v2
    const mcpResult = fx.service.mcp.executeMcpTool(
      "rossy_publish_acceptance_brief",
      {
        nodeId: devNode.id,
        humanSummary: "已修复过期优惠券报错文案，现统一展示中文提示“该优惠券已过期，无法核销”。",
        testEntryUrl: "https://staging.evo.local/coupon-check",
        checklist: [
          {
            title: "过期券中文提示核验",
            expectedBehavior: "输入过期券码后页面展示“该优惠券已过期，无法核销”",
            evidence: "unit test coupon.test.ts passed",
          },
        ],
      },
      fx.aliceAgentAuth,
    ) as { brief: { id: string; version: number; status: string } };
    assert.equal(mcpResult.brief.version, 2);
    assert.equal(
      mcpResult.brief.status,
      "draft_dev_review",
      "MCP Agent tool must ALWAYS create draft_dev_review (L2 isolation)",
    );

    // Helper to send signed+encrypted Feishu interactive card callbacks
    const sendFeishuCardAction = async (openId: string, actionValue: Record<string, string>) => {
      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = randomBytes(6).toString("hex");
      const inner = {
        schema: "2.0",
        header: {
          event_id: `ev_${randomBytes(6).toString("hex")}`,
          event_type: "card.action.trigger",
          token: verifyToken,
        },
        event: {
          operator: { open_id: openId },
          action: { value: actionValue },
        },
      };
      const rawBody = JSON.stringify({
        encrypt: encryptFeishuPayload(JSON.stringify(inner), encryptKey),
      });
      const sig = computeFeishuSignature(ts, nonce, encryptKey, rawBody);
      const res = await fetch(
        `${fx.baseUrl}${feishuInt.callbackPath}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-lark-request-timestamp": ts,
            "x-lark-request-nonce": nonce,
            "x-lark-signature": sig,
          },
          body: rawBody,
        },
      );
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };

    // Alice confirms v2 directly from Feishu card button (`send_acceptance_brief`)
    const feishuSendRes = await sendFeishuCardAction("ou_alice_evo", {
      rossyAction: "send_acceptance_brief",
      targetId: mcpResult.brief.id,
      dispatchCardId: "",
      projectId: fx.projectId,
    });
    assert.equal(feishuSendRes.status, 200);
    assert.equal(fx.store.getAcceptanceBrief(mcpResult.brief.id)?.status, "awaiting_acceptance");

    // Bob approves v2 directly from Feishu card button (`approve_acceptance`)
    const feishuApproveRes = await sendFeishuCardAction("ou_bob_evo", {
      rossyAction: "approve_acceptance",
      targetId: mcpResult.brief.id,
      dispatchCardId: "",
      projectId: fx.projectId,
    });
    assert.equal(feishuApproveRes.status, 200);
    const v2Final = fx.store.getAcceptanceBrief(mcpResult.brief.id);
    assert.equal(v2Final?.status, "accepted");
    // A Feishu whole-brief decision never fabricates checks the reviewer did not perform.
    assert.equal(v2Final?.decisionMode, "overall");
    assert.equal(v2Final?.checklist.every((i) => i.status === "pending" && !i.reviewedAt), true);

    // Group-Only privacy isolation: Alice creates a private group + private node + brief -> Bob cannot see or decide it
    const secretGroup = fx.service.createPeerGroup(fx.aliceAuth.memberId, {
      projectId: fx.projectId,
      name: "私密风控组",
      memberIds: [fx.aliceAuth.memberId],
    });
    const secretNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "风控私密规则",
      description: "仅私密组可见",
      track: "engineering",
      ownerMemberIds: [fx.aliceAuth.memberId],
      groupIds: [secretGroup.id],
      groupVisibility: "group_only",
    });
    const secretBrief = fx.service.acceptance.createAcceptanceBrief(fx.aliceAuth, secretNode.id, {
      humanSummary: "私密风控规则验收",
      sendImmediately: true,
      reviewerMemberIds: [fx.aliceAuth.memberId],
    });
    assert.equal(
      fx.service.acceptance
        .listProjectAcceptanceBriefs(fx.projectId, fx.bobAuth.memberId)
        .some((b) => b.id === secretBrief.id),
      false,
      "group_only AcceptanceBrief must never leak to non-member Bob",
    );
    const bobForbidden = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/acceptance-briefs/${secretBrief.id}/decision`,
      fx.bobToken,
      { decision: "accept" },
    );
    assert.equal(bobForbidden.status, 403);
  } finally {
    await fx.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Phase 2: Bounded 3-Round Multi-Agent Negotiation State Machine
// ---------------------------------------------------------------------------

test("Phase 2: R1 fast-path, R1->R2 unanimous consensus + Team Lore, R2 stagnation breaker, R3 halting guard & Consent-First Decision Matrix, and cross-group_only privacy escalation", async () => {
  const fx = await startEvolutionServer();
  try {
    // Enable federated_agents with maxNegotiationRounds = 3
    const settings = fx.service.updateCoordinatorSettings(fx.aliceAuth, fx.projectId, {
      enabled: true,
      mode: "federated_agents",
      fallbackPolicy: "rules_only",
      maxNegotiationRounds: 3,
      maxProactiveCardsPerDay: 20,
    });
    assert.equal(settings.maxNegotiationRounds, 3);

    const apiNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "支付网关 API",
      description: "支付状态枚举接口",
      track: "engineering",
      ownerMemberIds: [fx.aliceAuth.memberId],
    });
    const feNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "收银台前端",
      description: "依赖支付网关状态码展示",
      track: "engineering",
      dependsOn: [apiNode.id],
      ownerMemberIds: [fx.bobAuth.memberId],
    });

    // Helper to open a clean two-party ticket directly in store via coordinator
    const openTestTicket = (idSuffix: string, involvedNodeIds: string[], groupVisibility: "project" | "group_only" = "project", groupIds: string[] = []) => {
      const nowIso = new Date().toISOString();
      const ticket = {
        id: `ctkt_evo_${idSuffix}`,
        workspaceId: fx.workspaceId,
        projectId: fx.projectId,
        scenario: "plan_alignment" as const,
        dedupeKey: `plan_alignment:${fx.projectId}:${idSuffix}`,
        triggerSummary: `联调契约对齐 (${idSuffix})`,
        involvedNodeIds,
        requestedMemberIds: [fx.aliceAuth.memberId, fx.bobAuth.memberId],
        groupVisibility,
        groupIds,
        chainDossierText: `节点链路：${involvedNodeIds.join(" -> ")}`,
        contextPayload: { allowedNodeIds: involvedNodeIds },
        round: 1,
        maxRounds: 3,
        assessments: [],
        status: "open" as const,
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      fx.store.upsertCoordinationTicket(ticket);
      return ticket;
    };

    // --- (a) R1 Fast-Path: single-sided impact converges in 1 round (no unnecessary R2) ---
    const tFast = openTestTicket("fast", [apiNode.id, feNode.id]);
    const rFast1 = fx.service.submitCoordinationAssessment(fx.aliceAgentAuth, tFast.id, {
      verdict: "aligned",
      confidence: 0.9,
      summary: "服务端已保持兼容字段",
    });
    assert.equal(rFast1.status, "recorded_awaiting_peers");
    const rFast2 = fx.service.submitCoordinationAssessment(fx.bobAgentAuth, tFast.id, {
      verdict: "impacted",
      confidence: 0.92,
      summary: "前端需要补充一个新错误码文案映射",
      suggestedSteeringBody: "在 src/errors.ts 补充 ERR_COUPON_EXPIRED 映射",
      suggestedTargetNodeId: feNode.id,
    });
    assert.equal(rFast2.status, "converged_proposed");
    assert.equal(rFast2.ticket.round, 1);

    // --- (b) R1 opposing contracts -> auto-advance R2 -> unanimous acceptedContractHash -> Consensus + Team Lore ---
    const roundEvents: Array<Record<string, unknown>> = [];
    const unsubscribe = fx.realtime.onBroadcast((msg) => {
      if (msg.event === "coordinator.round_advanced") {
        roundEvents.push(msg.data);
      }
    });

    const tConsensus = openTestTicket("consensus", [apiNode.id, feNode.id]);
    const contractA = {
      title: "支付状态返回格式",
      items: ["status: number (1|2|3)"],
    };
    const contractB = {
      title: "支付状态返回格式",
      items: ["status: string (PAID|PENDING|FAILED)"],
    };
    fx.service.submitCoordinationAssessment(fx.aliceAgentAuth, tConsensus.id, {
      verdict: "conflict",
      confidence: 0.92,
      summary: "网关层数据库存的是数字枚举 status",
      hardConstraints: ["网关下游账务强依赖数字枚举 status"],
      flexibilities: ["可新增辅助字段 statusText"],
      proposedContract: contractA,
      negotiationAction: "position",
      localFilesInspected: ["src/gateway/status.ts"],
    });
    const r1Advance = fx.service.submitCoordinationAssessment(fx.bobAgentAuth, tConsensus.id, {
      verdict: "conflict",
      confidence: 0.91,
      summary: "老版本客户端解析字符串状态码",
      hardConstraints: ["App v3.2 强依赖字符串状态文案"],
      flexibilities: ["新版本可同时读取数字 status"],
      proposedContract: contractB,
      negotiationAction: "position",
      localFilesInspected: ["src/checkout/statusMapper.ts"],
    });
    unsubscribe();

    assert.equal(r1Advance.status, "advanced_to_next_round");
    assert.equal(r1Advance.ticket.round, 2);
    assert.ok(r1Advance.ticket.roundBriefText?.includes("第 2/3 轮"));
    assert.ok(r1Advance.ticket.roundBriefText?.includes(computeContractHash(contractA)));
    assert.ok(r1Advance.ticket.roundBriefText?.includes(computeContractHash(contractB)));
    assert.equal(roundEvents.length, 1);

    // Hook payload surfaces round 2 & roundBriefText
    const hookPending = fx.service.coordinator.listPendingTicketsForMemberHook(
      fx.aliceAgentAuth,
      fx.projectId,
    );
    const hookedConsensus = hookPending.find((h) => h.ticketId === tConsensus.id);
    assert.equal(hookedConsensus?.round, 2);
    assert.equal(hookedConsensus?.maxRounds, 3);
    assert.ok(hookedConsensus?.roundBriefText?.includes("第 2/3 轮"));

    // R2: Alice proposes dual-field compromise, Bob accepts by exact contractHash -> Consensus!
    const compromiseContract = {
      title: "支付状态双字段兼容契约",
      items: ["status: number (1|2|3)", "statusText: string (PAID|PENDING|FAILED)"],
      compatibilityNote: "保留双字段过渡 2 个发版周期",
    };
    const compromiseHash = computeContractHash(compromiseContract);
    fx.service.submitCoordinationAssessment(fx.aliceAgentAuth, tConsensus.id, {
      verdict: "conflict",
      confidence: 0.95,
      summary: "采纳双字段过渡方案，兼容网关数字与前端字符串",
      negotiationAction: "counter_propose",
      proposedContract: compromiseContract,
    });
    const r2Converge = fx.service.submitCoordinationAssessment(fx.bobAgentAuth, tConsensus.id, {
      verdict: "aligned",
      confidence: 0.96,
      summary: "同意双字段兼容契约",
      negotiationAction: "accept_counter",
      acceptedContractHash: compromiseHash,
    });
    assert.equal(r2Converge.status, "converged_consensus");
    assert.equal(r2Converge.proposal?.kind, "negotiation_consensus");
    assert.equal(
      r2Converge.proposal?.actionPayload.consensusContract?.contractHash,
      compromiseHash,
    );

    // Resolve consensus with saveConsensusToLore: true -> persists pinned Team Lore
    const resolvedConsensus = fx.service.resolveCoordinatorProposal(
      fx.aliceAuth,
      r2Converge.proposal!.id,
      {
        decision: "accept",
        saveConsensusToLore: true,
      },
    );
    assert.ok(resolvedConsensus.createdLoreId);
    const loreList = fx.store.listProjectLore(fx.projectId);
    assert.ok(loreList.some((l) => l.id === resolvedConsensus.createdLoreId));

    // --- (c) R2 Stagnation Circuit Breaker (re-proposing seen R1 hashes immediately escalates without wasting R3) ---
    const tStag = openTestTicket("stagnation", [apiNode.id, feNode.id]);
    fx.service.submitCoordinationAssessment(fx.aliceAgentAuth, tStag.id, {
      verdict: "conflict",
      confidence: 0.9,
      summary: "坚持数字 status",
      proposedContract: contractA,
      negotiationAction: "position",
    });
    const stagR1 = fx.service.submitCoordinationAssessment(fx.bobAgentAuth, tStag.id, {
      verdict: "conflict",
      confidence: 0.9,
      summary: "坚持字符串 status",
      proposedContract: contractB,
      negotiationAction: "position",
    });
    assert.equal(stagR1.status, "advanced_to_next_round");

    // R2: both repeat exact R1 contracts -> immediate stagnation circuit breaker -> escalated_matrix!
    fx.service.submitCoordinationAssessment(fx.aliceAgentAuth, tStag.id, {
      verdict: "conflict",
      confidence: 0.9,
      summary: "仍然只能返回数字 status",
      proposedContract: contractA,
      negotiationAction: "counter_propose",
    });
    const stagR2 = fx.service.submitCoordinationAssessment(fx.bobAgentAuth, tStag.id, {
      verdict: "conflict",
      confidence: 0.9,
      summary: "仍然只能消费字符串 status",
      proposedContract: contractB,
      negotiationAction: "counter_propose",
    });
    assert.equal(stagR2.status, "escalated_matrix");
    assert.equal(stagR2.ticket.round, 2, "Stagnation breaker must halt in R2 without entering R3");
    assert.equal(stagR2.proposal?.kind, "negotiation_decision_matrix");
    assert.ok((stagR2.proposal?.actionPayload.decisionOptions?.length ?? 0) >= 2);

    // --- (d) R3 Mathematical Halting Guard (reject counter_propose with 400) + Consent-First Option Selection ---
    const tR3 = openTestTicket("round3", [apiNode.id, feNode.id]);
    fx.service.submitCoordinationAssessment(fx.aliceAgentAuth, tR3.id, {
      verdict: "conflict",
      confidence: 0.9,
      summary: "R1 方案 A",
      proposedContract: contractA,
    });
    fx.service.submitCoordinationAssessment(fx.bobAgentAuth, tR3.id, {
      verdict: "conflict",
      confidence: 0.9,
      summary: "R1 方案 B",
      proposedContract: contractB,
    });
    // R2: both propose genuinely new unseen contracts -> advances to R3
    fx.service.submitCoordinationAssessment(fx.aliceAgentAuth, tR3.id, {
      verdict: "conflict",
      confidence: 0.9,
      summary: "R2 新方案 C",
      proposedContract: { title: "方案 C", items: ["code: int32", "label: string"] },
      negotiationAction: "counter_propose",
    });
    const r2ToR3 = fx.service.submitCoordinationAssessment(fx.bobAgentAuth, tR3.id, {
      verdict: "conflict",
      confidence: 0.9,
      summary: "R2 新方案 D",
      proposedContract: { title: "方案 D", items: ["state: enum", "msg: string"] },
      negotiationAction: "counter_propose",
    });
    assert.equal(r2ToR3.status, "advanced_to_next_round");
    assert.equal(r2ToR3.ticket.round, 3);

    // R3 forbids counter_propose via HTTP 400!
    const r3CounterAttempt = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/coordinator/tickets/${tR3.id}/assessments`,
      fx.aliceAgentToken,
      {
        verdict: "conflict",
        confidence: 0.9,
        summary: "企图在 R3 提出新方案 E",
        negotiationAction: "counter_propose",
        proposedContract: { title: "方案 E", items: ["x: 1"] },
      },
    );
    assert.equal(r3CounterAttempt.status, 400);

    // R3 deadlock escalates to Option A vs Option B Decision Matrix
    fx.service.submitCoordinationAssessment(fx.aliceAgentAuth, tR3.id, {
      verdict: "conflict",
      confidence: 0.9,
      summary: "无法接受方案 D，申请人工拍板",
      negotiationAction: "deadlock_escalate",
    });
    const r3Final = fx.service.submitCoordinationAssessment(fx.bobAgentAuth, tR3.id, {
      verdict: "conflict",
      confidence: 0.9,
      summary: "无法接受方案 C，申请人工拍板",
      negotiationAction: "deadlock_escalate",
    });
    assert.equal(r3Final.status, "escalated_matrix");
    const matrixProposal = r3Final.proposal!;
    assert.equal(matrixProposal.kind, "negotiation_decision_matrix");
    const optA = matrixProposal.actionPayload.decisionOptions![0]!;
    assert.equal(optA.optionId, "opt_a");

    // Alice chooses opt_a: STRICT Consent-First — steering ONLY for Alice's own node, public comment for Bob!
    const resolvedMatrix = fx.service.resolveCoordinatorProposal(
      fx.aliceAuth,
      matrixProposal.id,
      {
        decision: "accept",
        chosenOptionId: "opt_a",
        note: "后端先按方案 A 推进",
      },
    );
    assert.equal(resolvedMatrix.proposal.status, "accepted");
    assert.ok(resolvedMatrix.createdSteerings.length >= 1);
    assert.ok(
      resolvedMatrix.createdSteerings.every(
        (s) => s.targetMemberId === fx.aliceAuth.memberId && s.nodeId === apiNode.id,
      ),
      "Consent-First: Alice choosing opt_a must NEVER inject a SteeringDirective into Bob's Agent",
    );
    assert.ok(resolvedMatrix.createdComment?.body.includes("多轮协商拍板"));

    // --- (e) Cross-`group_only` privacy boundary escalates immediately in R1 without advancing to R2 ---
    const privGroup = fx.service.createPeerGroup(fx.aliceAuth.memberId, {
      projectId: fx.projectId,
      name: "清算私密组",
      memberIds: [fx.aliceAuth.memberId],
    });
    const privNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "私密清算核心逻辑",
      description: "仅清算私密组可见",
      track: "engineering",
      ownerMemberIds: [fx.aliceAuth.memberId],
      groupIds: [privGroup.id],
      groupVisibility: "group_only",
    });
    const tCrossPriv = openTestTicket("crosspriv", [privNode.id, feNode.id], "project", []);
    fx.service.submitCoordinationAssessment(fx.aliceAgentAuth, tCrossPriv.id, {
      verdict: "conflict",
      confidence: 0.9,
      summary: "涉及私密清算规则约束",
      proposedContract: contractA,
      localFilesInspected: ["src/secret/settlement.ts"],
    });
    const crossPrivRes = fx.service.submitCoordinationAssessment(fx.bobAgentAuth, tCrossPriv.id, {
      verdict: "conflict",
      confidence: 0.9,
      summary: "前端期望字符串字段",
      proposedContract: contractB,
    });
    assert.equal(
      crossPrivRes.status,
      "escalated_matrix",
      "Cross-group_only privacy split must halt in R1 and escalate without compiling cross-boundary R2 brief",
    );
    assert.equal(crossPrivRes.ticket.round, 1);
  } finally {
    await fx.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Phase 3: Multi-Device Atomic Local Read-Only Eval Lease & RBAC
// ---------------------------------------------------------------------------

test("Phase 3: Multi-device claim-local-eval enforces atomic 200/409 lease, release-local-eval frees lock, and Agent tokens receive 403", async () => {
  assert.equal(
    requiredScopeForRestRoute("POST", "/api/v1/coordinator/tickets/ctkt_1/claim-local-eval"),
    "human_only",
  );
  assert.equal(
    requiredScopeForRestRoute("POST", "/api/v1/coordinator/tickets/ctkt_1/release-local-eval"),
    "human_only",
  );

  const fx = await startEvolutionServer();
  try {
    const devNode = fx.service.createNode({
      projectId: fx.projectId,
      title: "本地只读评估目标节点",
      description: "",
      track: "engineering",
      ownerMemberIds: [fx.aliceAuth.memberId],
    });
    const nowIso = new Date().toISOString();
    const ticketId = "ctkt_evo_lease_1";
    fx.store.upsertCoordinationTicket({
      id: ticketId,
      workspaceId: fx.workspaceId,
      projectId: fx.projectId,
      scenario: "handoff_drift",
      dedupeKey: `handoff_drift:${fx.projectId}:lease_test`,
      triggerSummary: "上游规范更新 v2",
      involvedNodeIds: [devNode.id],
      requestedMemberIds: [fx.aliceAuth.memberId, fx.bobAuth.memberId],
      groupVisibility: "project",
      groupIds: [],
      chainDossierText: "上游 -> 本节点",
      contextPayload: { allowedNodeIds: [devNode.id] },
      round: 1,
      maxRounds: 2,
      assessments: [],
      status: "open",
      deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    // Agent token is strictly rejected (403 human_only)
    const agentClaim = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/coordinator/tickets/${ticketId}/claim-local-eval`,
      fx.aliceAgentToken,
      { deviceId: "dev_agent" },
    );
    assert.equal(agentClaim.status, 403);

    // Alice Device A claims lease -> 200 granted: true
    const claimA = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/coordinator/tickets/${ticketId}/claim-local-eval`,
      fx.aliceToken,
      { deviceId: "dev_macbook_pro", leaseSeconds: 90 },
    );
    assert.equal(claimA.status, 200);
    assert.equal(claimA.data.granted, true);
    assert.equal(claimA.data.holderDeviceId, "dev_macbook_pro");

    // Same Device A re-claiming is idempotent -> 200 granted: true
    const claimARe = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/coordinator/tickets/${ticketId}/claim-local-eval`,
      fx.aliceToken,
      { deviceId: "dev_macbook_pro", leaseSeconds: 90 },
    );
    assert.equal(claimARe.status, 200);
    assert.equal(claimARe.data.granted, true);

    // Alice Device B trying to claim same ticket/round -> 409 conflict with holderDeviceId
    const claimB = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/coordinator/tickets/${ticketId}/claim-local-eval`,
      fx.aliceToken,
      { deviceId: "dev_studio_display", leaseSeconds: 90 },
    );
    assert.equal(claimB.status, 409);
    assert.equal(claimB.data.granted, false);
    assert.equal(claimB.data.holderDeviceId, "dev_macbook_pro");

    // Bob (another member on the same ticket) can independently claim his own lease -> 200
    const claimBob = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/coordinator/tickets/${ticketId}/claim-local-eval`,
      fx.bobToken,
      { deviceId: "dev_bob_laptop", leaseSeconds: 90 },
    );
    assert.equal(claimBob.status, 200);
    assert.equal(claimBob.data.granted, true);

    // Alice Device A releases lease -> Device B can now claim it -> 200
    const releaseA = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/coordinator/tickets/${ticketId}/release-local-eval`,
      fx.aliceToken,
      { deviceId: "dev_macbook_pro" },
    );
    assert.equal(releaseA.status, 200);
    assert.equal(releaseA.data.released, true);

    const claimBAfterRelease = await apiJson(
      fx.baseUrl,
      "POST",
      `/api/v1/coordinator/tickets/${ticketId}/claim-local-eval`,
      fx.aliceToken,
      { deviceId: "dev_studio_display", leaseSeconds: 90 },
    );
    assert.equal(claimBAfterRelease.status, 200);
    assert.equal(claimBAfterRelease.data.granted, true);
    assert.equal(claimBAfterRelease.data.holderDeviceId, "dev_studio_display");
  } finally {
    await fx.close();
  }
});

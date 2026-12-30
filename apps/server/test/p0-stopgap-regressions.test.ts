import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { CURRENT_ROSSY_PLUGIN_VERSION } from "../../../packages/protocol/src/index.ts";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

interface MockImCall {
  url: string;
  body: string;
}

function encryptFeishuPayload(plaintext: string, encryptKey: string): string {
  const key = createHash("sha256").update(encryptKey, "utf8").digest();
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, encrypted]).toString("base64");
}

function computeFeishuSignature(
  timestamp: string,
  nonce: string,
  encryptKey: string,
  rawBody: string,
): string {
  return createHash("sha256")
    .update(`${timestamp}${nonce}${encryptKey}${rawBody}`, "utf8")
    .digest("hex");
}

function createMockFeishuFetch(calls: MockImCall[]): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url, body });

    if (url.includes("/open-apis/auth/v3/tenant_access_token/internal")) {
      return new Response(
        JSON.stringify({ code: 0, msg: "ok", tenant_access_token: "t_mock_feishu_p0", expire: 7200 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/open-apis/im/v1/messages")) {
      return new Response(
        JSON.stringify({ code: 0, msg: "ok", data: { message_id: `om_p0_${calls.length}` } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ code: 0, msg: "ok" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

async function startP0Server(mockCalls?: MockImCall[]) {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    bootstrapToken: "p0_boot_tok",
    coordinatorOptions: { disablePeriodicPatrol: true },
    ...(mockCalls
      ? {
          imChannelOptions: {
            fetchImpl: createMockFeishuFetch(mockCalls),
            allowPrivateApiHosts: true,
          },
        }
      : {}),
  });
  const server = createRossyHttpServer(service, { webDistDir: null, disableRateLimit: true });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const owner = service.bootstrapWorkspace({
    bootstrapToken: "p0_boot_tok",
    workspaceName: "P0 Stopgap Lab",
    displayName: "Alice",
    email: "alice@p0.test",
    password: "Password123!",
    initialProjectName: "Release Gate",
  });
  const invite = service.createWorkspaceInvite(owner.user.member.id, {
    role: "member",
    maxUses: 5,
    expiresInHours: 2,
  });
  const bobJoin = service.joinWithInvite({
    inviteCode: invite.code,
    displayName: "Bob",
    email: "bob@p0.test",
    password: "Password123!",
  });
  const carolJoin = service.joinWithInvite({
    inviteCode: invite.code,
    displayName: "Carol",
    email: "carol@p0.test",
    password: "Password123!",
  });

  const close = async () => {
    service.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  };

  return {
    baseUrl,
    store,
    service,
    projectId: owner.project.id,
    alice: owner.user.member,
    aliceToken: owner.sessionToken,
    aliceAuth: { memberId: owner.user.member.id, principalKind: "user_session" as const },
    bob: bobJoin.user.member,
    bobToken: bobJoin.sessionToken,
    bobAuth: { memberId: bobJoin.user.member.id, principalKind: "user_session" as const },
    carol: carolJoin.user.member,
    carolToken: carolJoin.sessionToken,
    carolAuth: { memberId: carolJoin.user.member.id, principalKind: "user_session" as const },
    close,
  };
}

test("P0 #0 & #1: /health version, read-only /api/v1/mcp/heartbeat, ?peek=1, MCP inbox non-destruction & consume batch resilience", async () => {
  const env = await startP0Server();
  try {
    // 1. /health reports canonical CURRENT_ROSSY_PLUGIN_VERSION
    const healthRes = await fetch(`${env.baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { ok: boolean; version: string };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.version, CURRENT_ROSSY_PLUGIN_VERSION);

    // Setup upstream -> downstream + Bob's agent + approved dispatch + continuation + steering
    const upNode = env.service.createNode({
      projectId: env.projectId,
      title: "上游规范节点",
      track: "general",
      ownerMemberIds: [env.alice.id],
      forceCreate: true,
    });
    const downNode = env.service.createNode({
      projectId: env.projectId,
      title: "下游接入节点",
      track: "engineering",
      dependsOn: [upNode.id],
      ownerMemberIds: [env.bob.id],
      forceCreate: true,
    });
    const bobAgent = env.service.registerAgent({
      name: "Bob Codex",
      ownerMemberId: env.bob.id,
      kind: "codex",
      transport: "mcp_stdio",
      reuseExisting: false,
    });
    const bobAgentAuth = {
      memberId: env.bob.id,
      agentId: bobAgent.id,
      principalKind: "agent_token" as const,
    };

    const { artifact } = env.service.addNodeArtifact({
      nodeId: upNode.id,
      mode: "markdown",
      title: "callback-spec.md",
      content: "# Secret Callback Spec\nHMAC_SECRET_HEADER=X-Rossy-256",
      uploadedByMemberId: env.alice.id,
    });
    const dispatch = env.store.listAgentDispatches({
      recipientMemberId: env.bob.id,
      artifactId: artifact.id,
    })[0]!;
    env.service.handoff.approveAgentDispatch(env.bobAuth, dispatch.id, {
      agentId: bobAgent.id,
      purpose: "collaboration",
    });

    // Delegate a one-shot SessionContinuation to bobAgent
    const { session } = env.service.intel.upsertAgentSession({
      auth: bobAgentAuth,
      nodeId: downNode.id,
      state: "error",
      currentStep: "wrote migration file",
    });
    const contView = env.service.delivery.continuation(env.bobAuth, session.id);
    const delegated = env.service.delivery.continuation(env.bobAuth, session.id, {
      revision: contView.revision,
      status: "delegated",
      lastConfirmed: "Migration SQL created",
      note: "Run integration suite next without re-running seed",
      externalResult: "verified",
      versionsChecked: true,
      targetAgentId: bobAgent.id,
    });
    assert.ok(delegated.record?.directiveId);

    // Create a pending Mid-Flight Steering directive for Bob
    const steering = env.service.createSteeringDirective({
      auth: env.aliceAuth,
      nodeId: downNode.id,
      targetMemberId: env.bob.id,
      body: "切勿修改旧版 v1 回调签名头，保持向后兼容",
      priority: "urgent",
    });
    assert.equal(steering.status, "pending");

    // 2. GET /api/v1/mcp/heartbeat updates heartbeat & pluginVersion with ZERO side effects
    const hbRes = await fetch(`${env.baseUrl}/api/v1/mcp/heartbeat`, {
      headers: {
        authorization: `Bearer ${bobAgent.token}`,
        "x-rossy-plugin-version": CURRENT_ROSSY_PLUGIN_VERSION,
      },
    });
    assert.equal(hbRes.status, 200);
    const hbJson = (await hbRes.json()) as {
      ok: boolean;
      agentId: string;
      serverVersion: string;
    };
    assert.deepEqual(hbJson, {
      ok: true,
      agentId: bobAgent.id,
      serverVersion: CURRENT_ROSSY_PLUGIN_VERSION,
    });
    const agentAfterHb = env.store.getAgent(bobAgent.id)!;
    assert.ok(agentAfterHb.lastHeartbeatAt);
    assert.equal(agentAfterHb.pluginVersion, CURRENT_ROSSY_PLUGIN_VERSION);
    assert.equal(env.store.getAgentDispatch(dispatch.id)?.releasedAt, undefined);
    assert.equal(env.store.getSessionContinuation(session.id, env.bob.id)?.releasedAt, undefined);
    assert.equal(env.store.getSteeringDirective(steering.id)?.status, "pending");

    // 3. GET /api/v1/mcp/agent-dispatches/pending?peek=1 is completely read-only
    const peekRes = await fetch(
      `${env.baseUrl}/api/v1/mcp/agent-dispatches/pending?peek=1&projectId=${env.projectId}`,
      { headers: { authorization: `Bearer ${bobAgent.token}` } },
    );
    assert.equal(peekRes.status, 200);
    const peekData = (await peekRes.json()) as {
      approvedItems: Array<{ dispatchId: string; content?: unknown }>;
      steeringDirectives: Array<{ directiveId: string }>;
    };
    assert.equal(peekData.approvedItems.length, 1);
    assert.equal(peekData.approvedItems[0]?.dispatchId, dispatch.id);
    assert.equal(peekData.approvedItems[0]?.content, undefined, "peek=1 must not inline content without setting releasedAt");
    assert.equal(peekData.steeringDirectives.length, 1);
    assert.equal(peekData.steeringDirectives[0]?.directiveId, steering.id);
    assert.equal(env.store.getAgentDispatch(dispatch.id)?.releasedAt, undefined);
    assert.equal(env.store.getSessionContinuation(session.id, env.bob.id)?.releasedAt, undefined);
    assert.equal(env.store.getSteeringDirective(steering.id)?.status, "pending");

    // 4. Reading MCP resource rossy://me/inbox has ZERO destructive side effects
    const inboxResourceRes = await fetch(`${env.baseUrl}/api/v1/mcp/resources/read`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bobAgent.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ uri: "rossy://me/inbox" }),
    });
    assert.equal(inboxResourceRes.status, 200);
    const inboxResourceData = (await inboxResourceRes.json()) as {
      pendingHandoffs: { approvedForAgent: Array<{ dispatchId: string; content?: unknown }> };
    };
    assert.equal(inboxResourceData.pendingHandoffs.approvedForAgent.length, 1);
    assert.equal(inboxResourceData.pendingHandoffs.approvedForAgent[0]?.content, undefined);
    assert.equal(env.store.getAgentDispatch(dispatch.id)?.releasedAt, undefined);
    assert.equal(env.store.getSessionContinuation(session.id, env.bob.id)?.releasedAt, undefined);
    assert.equal(env.store.getSteeringDirective(steering.id)?.status, "pending");

    // 5. Calling MCP tool rossy_get_my_inbox does NOT swallow continuations, steering, or dispatch revocation
    const inboxToolRes = await fetch(`${env.baseUrl}/api/v1/mcp/tools/rossy_get_my_inbox`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bobAgent.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ projectId: env.projectId }),
    });
    assert.equal(inboxToolRes.status, 200);
    const inboxToolData = (await inboxToolRes.json()) as {
      pendingHandoffs: { approvedForAgent: Array<{ dispatchId: string }> };
      pendingSteeringDirectives?: Array<{ id: string; body: string }>;
    };
    assert.equal(inboxToolData.pendingHandoffs.approvedForAgent.length, 1);
    // Steering directive was NOT swallowed inside getPendingAgentDispatchesForMcp — it is delivered via piggyback!
    assert.equal(inboxToolData.pendingSteeringDirectives?.length, 1);
    assert.equal(inboxToolData.pendingSteeringDirectives?.[0]?.id, steering.id);
    // Dispatch is STILL revocable (releasedAt unset) & continuation is STILL unconsumed!
    assert.equal(env.store.getAgentDispatch(dispatch.id)?.releasedAt, undefined);
    assert.equal(env.store.getSessionContinuation(session.id, env.bob.id)?.releasedAt, undefined);

    // 6. Real non-peek hook poll now delivers full artifact content AND the one-shot continuation
    const livePollRes = await fetch(
      `${env.baseUrl}/api/v1/mcp/agent-dispatches/pending?projectId=${env.projectId}`,
      { headers: { authorization: `Bearer ${bobAgent.token}` } },
    );
    assert.equal(livePollRes.status, 200);
    const livePoll = (await livePollRes.json()) as {
      approvedItems: Array<{ dispatchId: string; targetKind: string; content?: string; requestBody?: string }>;
    };
    const artItem = livePoll.approvedItems.find((i) => i.dispatchId === dispatch.id);
    const contItem = livePoll.approvedItems.find((i) => i.targetKind === "continuation");
    assert.match(artItem?.content ?? "", /HMAC_SECRET_HEADER=X-Rossy-256/);
    assert.match(contItem?.requestBody ?? "", /Migration SQL created/);
    assert.ok(env.store.getAgentDispatch(dispatch.id)?.releasedAt);
    assert.ok(env.store.getSessionContinuation(session.id, env.bob.id)?.releasedAt);

    // 7. Batch resilience in consumeAgentDispatchesForMcp: an inaccessible continuation must NOT abort later IDs
    const tempNode = env.service.createNode({
      projectId: env.projectId,
      title: "临时会话节点",
      track: "engineering",
      ownerMemberIds: [env.bob.id],
      forceCreate: true,
    });
    const { session: doomedSession } = env.service.intel.upsertAgentSession({
      auth: bobAgentAuth,
      nodeId: tempNode.id,
      state: "error",
      currentStep: "step before delete",
    });
    const doomedView = env.service.delivery.continuation(env.bobAuth, doomedSession.id);
    const doomedCont = env.service.delivery.continuation(env.bobAuth, doomedSession.id, {
      revision: doomedView.revision,
      status: "delegated",
      lastConfirmed: "temp step",
      note: "finish temp",
      externalResult: "verified",
      versionsChecked: true,
      targetAgentId: bobAgent.id,
    });
    // Release the doomed continuation, then soft-delete its node so sessionContext throws 404
    const takenDoomed = env.service.delivery.takeContinuations(bobAgentAuth, env.projectId);
    assert.equal(takenDoomed.length, 1);
    env.service.deleteNode(env.aliceAuth, tempNode.id);

    const consumeRes = await fetch(`${env.baseUrl}/api/v1/mcp/agent-dispatches/consume`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bobAgent.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        dispatchIds: [doomedCont.record!.directiveId!, dispatch.id, delegated.record!.directiveId!],
      }),
    });
    assert.equal(consumeRes.status, 200);
    const consumed = (await consumeRes.json()) as { consumedIds: string[] };
    assert.deepEqual(consumed.consumedIds, [dispatch.id, delegated.record!.directiveId!]);

    // 8. Revoked agent token is rejected on /api/v1/mcp/heartbeat
    env.service.revokeAgentToken(bobAgent.id);
    const revokedHb = await fetch(`${env.baseUrl}/api/v1/mcp/heartbeat`, {
      headers: { authorization: `Bearer ${bobAgent.token}` },
    });
    assert.equal(revokedHb.status, 401);
  } finally {
    await env.close();
  }
});

test("P0 #2: normalized logicalKey across impact-scoped publishing, rule preservation & legacy delivery_references", async () => {
  const env = await startP0Server();
  try {
    const sourceNode = env.service.createNode({
      projectId: env.projectId,
      title: "邀请规则说明",
      track: "general",
      ownerMemberIds: [env.alice.id],
      forceCreate: true,
    });
    const apiNode = env.service.createNode({
      projectId: env.projectId,
      title: "邀请接口实现",
      track: "engineering",
      dependsOn: [sourceNode.id],
      ownerMemberIds: [env.bob.id],
      forceCreate: true,
    });

    // Simulate a legacy/seeded artifact with uppercase + spaces + missing logicalKey
    const legacyArtId = "art_legacy_unnorm";
    const now = new Date().toISOString();
    env.store.upsertNode({
      ...sourceNode,
      artifactRefs: [
        {
          id: legacyArtId,
          kind: "doc",
          title: "Invite Policy Spec.md",
          uri: `/api/v1/artifacts/${legacyArtId}/content`,
          mimeType: "text/markdown; charset=utf-8",
          provider: "local",
          role: "handoff",
          status: "delivered",
          version: 1,
          previewText: "# Invite Policy\nValid for 24 hours.",
          uploadedByMemberId: env.alice.id,
          updatedAt: now,
        },
      ],
      updatedAt: now,
    });
    const [ruleExpiry, ruleLimit] = env.service.delivery.setRules(env.aliceAuth, sourceNode.id, legacyArtId, [
      { label: "Expiry Window" },
      { label: "Max Invites" },
    ]);

    const { artifact: apiOut } = env.service.addNodeArtifact({
      nodeId: apiNode.id,
      mode: "text",
      title: "api-handler.txt",
      content: "handles invites",
      uploadedByMemberId: env.bob.id,
    });

    // Seed a legacy unnormalized delivery_references row directly (pre-fix PK source_key)
    env.store.setDeliveryReference("Invite Policy Spec.md", {
      projectId: env.projectId,
      sourceNodeId: sourceNode.id,
      nodeId: apiNode.id,
      outputId: apiOut.id,
      artifactId: legacyArtId,
      ruleIds: [ruleExpiry!.id],
      confirmedBy: env.bob.id,
      confirmedAt: now,
    });

    // 1. Impact preview resolves legacy unnormalized reference cleanly
    const previewRes = await fetch(`${env.baseUrl}/api/v1/nodes/${sourceNode.id}/impact-preview`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.aliceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ baseId: legacyArtId, changedRuleIds: [ruleExpiry!.id] }),
    });
    assert.equal(previewRes.status, 200);
    const preview = (await previewRes.json()) as {
      baseId: string;
      revision: string;
      rows: Array<{ nodeId: string; decision: string }>;
    };
    assert.equal(preview.rows.find((r) => r.nodeId === apiNode.id)?.decision, "review");

    // 2. Impact-scoped publish with raw unnormalized title/logicalKey (spaces + uppercase) succeeds & preserves rules!
    const pubV2Res = await fetch(`${env.baseUrl}/api/v1/nodes/${sourceNode.id}/artifacts`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.aliceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        mode: "markdown",
        title: "Invite Policy Spec.md",
        logicalKey: "Invite Policy Spec.md",
        content: "# Invite Policy\nValid for 72 hours.",
        role: "handoff",
        impact: {
          baseId: legacyArtId,
          changedRuleIds: [ruleExpiry!.id],
          revision: preview.revision,
        },
      }),
    });
    assert.equal(pubV2Res.status, 201);
    const { artifact: v2 } = (await pubV2Res.json()) as {
      artifact: { id: string; version: number; logicalKey: string; rules?: Array<{ id: string; label: string }> };
    };
    assert.equal(v2.version, 2);
    assert.equal(v2.logicalKey, "invite-policy-spec.md");
    assert.deepEqual(
      v2.rules?.map((r) => r.id),
      [ruleExpiry!.id, ruleLimit!.id],
    );

    // 3. Impact-scoped publish with OMITTED logicalKey also succeeds cleanly!
    const previewV2 = env.service.delivery.preview(env.aliceAuth, sourceNode.id, {
      baseId: v2.id,
      changedRuleIds: [ruleLimit!.id],
    });
    const pubV3Res = await fetch(`${env.baseUrl}/api/v1/nodes/${sourceNode.id}/artifacts`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.aliceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        mode: "markdown",
        title: "Invite Policy Spec.md",
        content: "# Invite Policy\nValid for 72 hours. Max 10 invites.",
        role: "handoff",
        impact: {
          baseId: v2.id,
          changedRuleIds: [ruleLimit!.id],
          revision: previewV2.revision,
        },
      }),
    });
    assert.equal(pubV3Res.status, 201);
    const { artifact: v3 } = (await pubV3Res.json()) as {
      artifact: { id: string; version: number; rules?: Array<{ id: string }> };
    };
    assert.equal(v3.version, 3);
    assert.deepEqual(
      v3.rules?.map((r) => r.id),
      [ruleExpiry!.id, ruleLimit!.id],
    );

    // 4. Updating delivery reference cleans up the legacy unnormalized PK row (no duplicates!)
    env.service.delivery.link(env.bobAuth, apiNode.id, {
      outputId: apiOut.id,
      sourceNodeId: sourceNode.id,
      artifactId: v3.id,
      ruleIds: [ruleExpiry!.id, ruleLimit!.id],
    });
    const refsAfterLink = env.store
      .listDeliveryReferences(env.projectId)
      .filter((r) => r.outputId === apiOut.id && r.sourceNodeId === sourceNode.id);
    assert.equal(refsAfterLink.length, 1, "Legacy unnormalized row must be replaced, not duplicated");
    assert.equal(refsAfterLink[0]?.artifactId, v3.id);

    // Removing the reference leaves 0 rows
    env.service.delivery.link(env.bobAuth, apiNode.id, {
      outputId: apiOut.id,
      sourceNodeId: sourceNode.id,
      artifactId: v3.id,
      ruleIds: [],
      remove: true,
    });
    assert.equal(
      env.store.listDeliveryReferences(env.projectId).filter((r) => r.outputId === apiOut.id).length,
      0,
    );

    // 5. Normal re-upload (without publication) on an unnormalized legacy artifact preserves rules
    const normalNode = env.service.createNode({
      projectId: env.projectId,
      title: "常规规则文档",
      track: "general",
      ownerMemberIds: [env.alice.id],
      forceCreate: true,
    });
    const rawArtId = "art_raw_rules";
    env.store.upsertNode({
      ...normalNode,
      artifactRefs: [
        {
          id: rawArtId,
          kind: "doc",
          title: "Billing Rules.md",
          uri: `/api/v1/artifacts/${rawArtId}/content`,
          mimeType: "text/markdown; charset=utf-8",
          provider: "local",
          role: "handoff",
          status: "delivered",
          version: 1,
          uploadedByMemberId: env.alice.id,
          updatedAt: now,
        },
      ],
      updatedAt: now,
    });
    const [billingRule] = env.service.delivery.setRules(env.aliceAuth, normalNode.id, rawArtId, [
      { label: "Tax Rounding" },
    ]);
    const reuploaded = env.service.addNodeArtifact({
      nodeId: normalNode.id,
      mode: "markdown",
      title: "Billing Rules.md",
      content: "# Billing v2\nRound half up.",
      uploadedByMemberId: env.alice.id,
    }).artifact;
    assert.equal(reuploaded.version, 2);
    assert.deepEqual(reuploaded.rules?.map((r) => r.id), [billingRule!.id]);
  } finally {
    await env.close();
  }
});

test("P0 #3 & #5: working_draft & impactScoped 403 enforcement, decoupled human acknowledgedBy at all 4 sites & updated MCP hint", async () => {
  const env = await startP0Server();
  try {
    const upNode = env.service.createNode({
      projectId: env.projectId,
      title: "产品规则节点",
      track: "general",
      ownerMemberIds: [env.alice.id],
      forceCreate: true,
    });
    const bobNode = env.service.createNode({
      projectId: env.projectId,
      title: "Bob 后端节点",
      track: "engineering",
      dependsOn: [upNode.id],
      ownerMemberIds: [env.bob.id],
      forceCreate: true,
    });
    const carolNode = env.service.createNode({
      projectId: env.projectId,
      title: "Carol 邮件节点",
      track: "general",
      dependsOn: [upNode.id],
      ownerMemberIds: [env.carol.id],
      forceCreate: true,
    });

    const aliceAgent = env.service.registerAgent({
      name: "Alice Agent",
      ownerMemberId: env.alice.id,
      kind: "codex",
      transport: "mcp_http",
      reuseExisting: false,
    });
    const bobAgent1 = env.service.registerAgent({
      name: "Bob Agent 1",
      ownerMemberId: env.bob.id,
      kind: "codex",
      transport: "mcp_http",
      reuseExisting: false,
    });
    const bobAgent2 = env.service.registerAgent({
      name: "Bob Agent 2",
      ownerMemberId: env.bob.id,
      kind: "claude_code",
      transport: "mcp_http",
      reuseExisting: false,
    });
    const carolAgent = env.service.registerAgent({
      name: "Carol Agent",
      ownerMemberId: env.carol.id,
      kind: "workbuddy",
      transport: "mcp_http",
      reuseExisting: false,
    });

    // (a) working_draft isolation: only author (Alice) may access; Bob human & Bob's Agent get 403
    const { artifact: draftArt } = env.service.addNodeArtifact({
      nodeId: upNode.id,
      mode: "markdown",
      title: "internal-draft.md",
      content: "# Secret Unfinished Draft\nDO NOT LEAK",
      role: "working_draft",
      uploadedByMemberId: env.alice.id,
    });

    const bobAgentDraftRest = await fetch(`${env.baseUrl}/api/v1/artifacts/${draftArt.id}/content`, {
      headers: { authorization: `Bearer ${bobAgent1.token}` },
    });
    assert.equal(bobAgentDraftRest.status, 403);

    const bobHumanDraftRest = await fetch(`${env.baseUrl}/api/v1/artifacts/${draftArt.id}/content`, {
      headers: { authorization: `Bearer ${env.bobToken}` },
    });
    assert.equal(bobHumanDraftRest.status, 403);

    const bobAgentDraftMcp = await fetch(`${env.baseUrl}/api/v1/mcp/tools/rossy_read_artifact`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bobAgent1.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ artifactId: draftArt.id }),
    });
    assert.equal(bobAgentDraftMcp.status, 403);

    // Alice (author) & Alice's Agent CAN read her own draft
    const aliceOwnDraftRest = await fetch(`${env.baseUrl}/api/v1/artifacts/${draftArt.id}/content`, {
      headers: { authorization: `Bearer ${aliceAgent.token}` },
    });
    assert.equal(aliceOwnDraftRest.status, 200);

    // (b) impactScoped consent guard: publish v1 -> link Bob to r2 (keep) -> leave Carol unlinked (unknown)
    //     -> publish impactScoped v2 changing r1 -> neither Bob nor Carol gets a dispatch -> BOTH Agents get 403!
    const pubToolRes = await fetch(`${env.baseUrl}/api/v1/mcp/tools/rossy_publish_artifact`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${aliceAgent.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        nodeId: upNode.id,
        mode: "markdown",
        title: "scope-rules.md",
        logicalKey: "scope-rules",
        content: "# Scope Rules v1\nRule1: A\nRule2: B",
        role: "handoff",
      }),
    });
    assert.equal(pubToolRes.status, 200);
    const pubToolJson = (await pubToolRes.json()) as { artifact: { id: string }; hint: string };
    // P0 #5: stale MCP hint text updated to reflect human consent requirement
    assert.doesNotMatch(pubToolJson.hint, /个人 Agent 可直接读取/);
    assert.match(pubToolJson.hint, /本人同意|授权/);

    const baseV1Id = pubToolJson.artifact.id;
    const [r1, r2] = env.service.delivery.setRules(env.aliceAuth, upNode.id, baseV1Id, [
      { label: "Rule 1" },
      { label: "Rule 2" },
    ]);
    const bobOut = env.service.addNodeArtifact({
      nodeId: bobNode.id,
      mode: "text",
      title: "bob-out.txt",
      content: "uses r2",
      uploadedByMemberId: env.bob.id,
    }).artifact;
    env.service.delivery.link(env.bobAuth, bobNode.id, {
      outputId: bobOut.id,
      sourceNodeId: upNode.id,
      artifactId: baseV1Id,
      ruleIds: [r2!.id],
    });
    const prev = env.service.delivery.preview(env.aliceAuth, upNode.id, {
      baseId: baseV1Id,
      changedRuleIds: [r1!.id],
    });
    assert.equal(prev.rows.find((r) => r.nodeId === bobNode.id)?.decision, "keep");
    assert.equal(prev.rows.find((r) => r.nodeId === carolNode.id)?.decision, "unknown");
    const plan = env.service.delivery.prepare(env.aliceAuth, upNode.id, {
      baseId: baseV1Id,
      changedRuleIds: [r1!.id],
      revision: prev.revision,
    });
    const { artifact: scopedV2 } = env.service.handoff.addNodeArtifact({
      nodeId: upNode.id,
      mode: "markdown",
      title: "scope-rules.md",
      logicalKey: "scope-rules",
      content: "# Scope Rules v2\nRule1: A-updated\nRule2: B",
      uploadedByMemberId: env.alice.id,
      publication: plan,
    });
    assert.equal(scopedV2.impactScoped, true);
    assert.equal(env.store.listAgentDispatches({ artifactId: scopedV2.id }).length, 0);

    // Bob's Agent (keep, 0 dispatches) and Carol's Agent (unknown, 0 dispatches) MUST get 403!
    const bobScopedMcp = await fetch(`${env.baseUrl}/api/v1/mcp/tools/rossy_read_artifact`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bobAgent1.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ artifactId: scopedV2.id }),
    });
    assert.equal(bobScopedMcp.status, 403);
    const bobScopedRest = await fetch(`${env.baseUrl}/api/v1/artifacts/${scopedV2.id}/content`, {
      headers: { authorization: `Bearer ${bobAgent1.token}` },
    });
    assert.equal(bobScopedRest.status, 403);
    const carolScopedRest = await fetch(`${env.baseUrl}/api/v1/artifacts/${scopedV2.id}/content`, {
      headers: { authorization: `Bearer ${carolAgent.token}` },
    });
    assert.equal(carolScopedRest.status, 403);

    // Alice's own Agent (author) CAN read it
    const aliceScopedRest = await fetch(`${env.baseUrl}/api/v1/artifacts/${scopedV2.id}/content`, {
      headers: { authorization: `Bearer ${aliceAgent.token}` },
    });
    assert.equal(aliceScopedRest.status, 200);

    // Once Bob explicitly authorizes bobAgent1 via approveArtifactForAgent:
    // - bobAgent1 CAN read it
    // - bobAgent2 STILL gets 403
    // - Bob's human acknowledgedBy MUST STILL BE UNDEFINED!
    const bobApproveScoped = env.service.handoff.approveArtifactForAgent(
      env.bobAuth,
      upNode.id,
      scopedV2.id,
      bobNode.id,
      { agentId: bobAgent1.id, purpose: "collaboration" },
    );
    assert.equal(
      env.store.getNode(upNode.id)?.artifactRefs.find((a) => a.id === scopedV2.id)?.acknowledgedBy?.[env.bob.id],
      undefined,
      "approveArtifactForAgent must NOT write human acknowledgedBy",
    );

    const bobAgent1Read = await fetch(`${env.baseUrl}/api/v1/mcp/tools/rossy_read_artifact`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bobAgent1.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ artifactId: scopedV2.id }),
    });
    assert.equal(bobAgent1Read.status, 200);
    const bobAgent2Blocked = await fetch(`${env.baseUrl}/api/v1/mcp/tools/rossy_read_artifact`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bobAgent2.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ artifactId: scopedV2.id }),
    });
    assert.equal(bobAgent2Blocked.status, 403);

    const afterMcpRead = env.store.getNode(upNode.id)?.artifactRefs.find((a) => a.id === scopedV2.id);
    assert.equal(afterMcpRead?.agentReadBy?.[env.bob.id]?.agentId, bobAgent1.id);
    assert.equal(
      afterMcpRead?.acknowledgedBy?.[env.bob.id],
      undefined,
      "readArtifactForMcp must NOT forge human acknowledgedBy",
    );
    assert.equal(env.store.getAgentDispatch(bobApproveScoped.dispatch.id)?.status, "consumed_by_agent");

    // Verify approveAgentDispatch + consumeAgentDispatchesForMcp ALSO keep acknowledgedBy undefined
    const { artifact: normalArt } = env.service.addNodeArtifact({
      nodeId: upNode.id,
      mode: "markdown",
      title: "decouple-ack.md",
      content: "# Decoupled Ack Test",
      uploadedByMemberId: env.alice.id,
    });
    const bobDsp = env.store.listAgentDispatches({
      recipientMemberId: env.bob.id,
      artifactId: normalArt.id,
    })[0]!;
    env.service.handoff.approveAgentDispatch(env.bobAuth, bobDsp.id, {
      agentId: bobAgent1.id,
      purpose: "collaboration",
    });
    assert.equal(
      env.store.getNode(upNode.id)?.artifactRefs.find((a) => a.id === normalArt.id)?.acknowledgedBy?.[env.bob.id],
      undefined,
      "approveAgentDispatch must NOT write human acknowledgedBy",
    );
    env.service.handoff.consumeAgentDispatchesForMcp(
      { memberId: env.bob.id, agentId: bobAgent1.id, principalKind: "agent_token" },
      { dispatchIds: [bobDsp.id] },
    );
    const afterConsume = env.store.getNode(upNode.id)?.artifactRefs.find((a) => a.id === normalArt.id);
    assert.equal(afterConsume?.agentReadBy?.[env.bob.id]?.agentId, bobAgent1.id);
    assert.equal(
      afterConsume?.acknowledgedBy?.[env.bob.id],
      undefined,
      "consumeAgentDispatchesForMcp must NOT forge human acknowledgedBy",
    );

    // Agent token calling /ack directly is rejected with 403
    const agentAckRes = await fetch(
      `${env.baseUrl}/api/v1/nodes/${upNode.id}/artifacts/${normalArt.id}/ack`,
      { method: "POST", headers: { authorization: `Bearer ${bobAgent1.token}` } },
    );
    assert.equal(agentAckRes.status, 403);

    // Only explicit human /ack writes acknowledgedBy
    const humanAckRes = await fetch(
      `${env.baseUrl}/api/v1/nodes/${upNode.id}/artifacts/${normalArt.id}/ack`,
      { method: "POST", headers: { authorization: `Bearer ${env.bobToken}` } },
    );
    assert.equal(humanAckRes.status, 200);
    assert.equal(
      env.store.getNode(upNode.id)?.artifactRefs.find((a) => a.id === normalArt.id)?.acknowledgedBy?.[env.bob.id]?.version,
      1,
    );
  } finally {
    await env.close();
  }
});

test("P0 #4: IM cards gracefully guide multi/zero-agent dispatch consent & itemized business/retest acceptance without 409 crashes", async () => {
  const mockCalls: MockImCall[] = [];
  const env = await startP0Server(mockCalls);
  try {
    const encryptKey = "feishu_p0_aes_key";
    const verifyToken = "vtok_p0_123";
    const createIntRes = await fetch(
      `${env.baseUrl}/api/v1/projects/${env.projectId}/im-integrations`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.aliceToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          platform: "feishu",
          name: "飞书 P0 回归测试应用",
          appId: "cli_p0_test",
          appSecret: "sec_p0_test",
          verificationToken: verifyToken,
          encryptKey,
          apiBaseUrl: "https://open.feishu.cn",
          enableInteractiveCards: true,
        }),
      },
    );
    assert.equal(createIntRes.status, 201);
    const { integration } = (await createIntRes.json()) as {
      integration: { id: string; callbackPath: string };
    };

    // Bind Bob & Carol to Feishu open_ids
    for (const [memberId, openId] of [
      [env.bob.id, "ou_bob_p0"],
      [env.carol.id, "ou_carol_p0"],
    ] as const) {
      await fetch(`${env.baseUrl}/api/v1/workspace/im-bindings`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.aliceToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ memberId, platform: "feishu", externalUserId: openId }),
      });
    }

    const sendFeishuAction = async (openId: string, rossyAction: string, targetId: string) => {
      const inner = {
        schema: "2.0",
        header: { event_type: "card.action.trigger", token: verifyToken },
        event: {
          operator: { open_id: openId },
          action: { value: { rossyAction, targetId, projectId: env.projectId } },
        },
      };
      const raw = JSON.stringify({
        encrypt: encryptFeishuPayload(JSON.stringify(inner), encryptKey),
      });
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = computeFeishuSignature(ts, "nc_p0", encryptKey, raw);
      const res = await fetch(`${env.baseUrl}${integration.callbackPath}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-lark-request-timestamp": ts,
          "x-lark-request-nonce": "nc_p0",
          "x-lark-signature": sig,
        },
        body: raw,
      });
      return {
        status: res.status,
        data: (await res.json()) as { toast?: { type: string; content: string }; card?: unknown },
      };
    };

    const upNode = env.service.createNode({
      projectId: env.projectId,
      title: "支付规格",
      track: "general",
      ownerMemberIds: [env.alice.id],
      forceCreate: true,
    });
    const bobNode = env.service.createNode({
      projectId: env.projectId,
      title: "支付开发",
      track: "engineering",
      dependsOn: [upNode.id],
      ownerMemberIds: [env.bob.id],
      forceCreate: true,
    });

    // ---- Case 1: 0 eligible agents -> card degrades to deep-link guidance, click returns friendly guidance ----
    const callsBeforeZero = mockCalls.length;
    env.service.addNodeArtifact({
      nodeId: upNode.id,
      mode: "markdown",
      title: "pay-v1.md",
      content: "# Pay v1",
      uploadedByMemberId: env.alice.id,
    });
    await env.service.imChannels.flushOutboundForTests();
    const zeroCardCall = mockCalls
      .slice(callsBeforeZero)
      .find((c) => c.url.includes("/open-apis/im/v1/messages") && c.body.includes("ou_bob_p0"));
    assert.ok(zeroCardCall, "Expected Feishu DM card for 0-agent user");
    assert.match(zeroCardCall.body, /前往 Rossy 选择 Agent 授权/);
    assert.doesNotMatch(zeroCardCall.body, /approve_dispatch/);

    const dspZero = env.store.listAgentDispatches({
      recipientMemberId: env.bob.id,
      statuses: ["awaiting_consent"],
    })[0]!;
    const clickZero = await sendFeishuAction("ou_bob_p0", "approve_dispatch", dspZero.id);
    assert.equal(clickZero.status, 200);
    assert.equal(clickZero.data.toast?.type, "error");
    assert.match(clickZero.data.toast?.content ?? "", /前往 Rossy 选择 Agent 授权/);
    assert.equal(env.store.getAgentDispatch(dspZero.id)?.status, "awaiting_consent");

    // ---- Case 2: 2 eligible agents -> card degrades to deep-link guidance, click returns friendly guidance ----
    const bobAgentA = env.service.registerAgent({
      name: "Bob Codex",
      ownerMemberId: env.bob.id,
      kind: "codex",
      transport: "mcp_stdio",
      reuseExisting: false,
    });
    const bobAgentB = env.service.registerAgent({
      name: "Bob Claude",
      ownerMemberId: env.bob.id,
      kind: "claude_code",
      transport: "mcp_stdio",
      reuseExisting: false,
    });

    const callsBeforeMulti = mockCalls.length;
    env.service.addNodeArtifact({
      nodeId: upNode.id,
      mode: "markdown",
      title: "pay-v2.md",
      content: "# Pay v2",
      uploadedByMemberId: env.alice.id,
    });
    await env.service.imChannels.flushOutboundForTests();
    const multiCardCall = mockCalls
      .slice(callsBeforeMulti)
      .find((c) => c.url.includes("/open-apis/im/v1/messages") && c.body.includes("ou_bob_p0"));
    assert.ok(multiCardCall, "Expected Feishu DM card for multi-agent user");
    assert.match(multiCardCall.body, /前往 Rossy 选择 Agent 授权/);
    assert.doesNotMatch(multiCardCall.body, /approve_dispatch/);

    const dspMulti = env.store
      .listAgentDispatches({ recipientMemberId: env.bob.id, statuses: ["awaiting_consent"] })
      .find((d) => d.title === "pay-v2.md")!;
    const clickMulti = await sendFeishuAction("ou_bob_p0", "approve_dispatch", dspMulti.id);
    assert.equal(clickMulti.status, 200);
    assert.equal(clickMulti.data.toast?.type, "error");
    assert.match(clickMulti.data.toast?.content ?? "", /前往 Rossy 选择 Agent 授权/);
    assert.equal(env.store.getAgentDispatch(dspMulti.id)?.status, "awaiting_consent");

    // ---- Case 3: Revoke second agent so exactly 1 eligible agent remains -> card has approve_dispatch & click approves cleanly ----
    env.service.revokeAgentToken(bobAgentB.id);
    const callsBeforeSingle = mockCalls.length;
    env.service.addNodeArtifact({
      nodeId: upNode.id,
      mode: "markdown",
      title: "pay-v3.md",
      content: "# Pay v3",
      uploadedByMemberId: env.alice.id,
    });
    await env.service.imChannels.flushOutboundForTests();
    const singleCardCall = mockCalls
      .slice(callsBeforeSingle)
      .find((c) => c.url.includes("/open-apis/im/v1/messages") && c.body.includes("ou_bob_p0"));
    assert.ok(singleCardCall);
    assert.match(singleCardCall.body, /approve_dispatch/);

    const dspSingle = env.store
      .listAgentDispatches({ recipientMemberId: env.bob.id, statuses: ["awaiting_consent"] })
      .find((d) => d.title === "pay-v3.md")!;
    const clickSingle = await sendFeishuAction("ou_bob_p0", "approve_dispatch", dspSingle.id);
    assert.equal(clickSingle.status, 200);
    assert.equal(clickSingle.data.toast?.type, "success");
    assert.equal(env.store.getAgentDispatch(dspSingle.id)?.status, "approved_for_agent");
    assert.equal(env.store.getAgentDispatch(dspSingle.id)?.grant?.agentId, bobAgentA.id);

    // ---- Case 4: Business-gated AcceptanceBrief (pending items) -> card guides to Rossy itemized verification & click doesn't crash ----
    const bizReq = env.service.createRequest({
      nodeId: bobNode.id,
      authorMemberId: env.carol.id,
      body: "需要业务核验支付退款流程",
      targetMemberIds: [env.bob.id],
      requiresBusinessAcceptance: true,
      autoScheduleTriage: false,
    });
    const callsBeforeBizBrief = mockCalls.length;
    const bizBrief = env.service.acceptance.createAcceptanceBrief(env.bobAuth, bobNode.id, {
      businessRequestId: bizReq.request!.requestId,
      humanSummary: "支付退款流程已部署测试环境",
      reviewerMemberIds: [env.carol.id],
      checklist: [
        { title: "全额退款到账", expectedBehavior: "状态变为已退款" },
        { title: "部分退款幂等", expectedBehavior: "重复提交不扣两次" },
      ],
      sendImmediately: true,
    });
    await env.service.imChannels.flushOutboundForTests();

    const bizCardCall = mockCalls
      .slice(callsBeforeBizBrief)
      .find((c) => c.url.includes("/open-apis/im/v1/messages") && c.body.includes("ou_carol_p0"));
    assert.ok(bizCardCall, "Expected acceptance card sent to Carol");
    assert.match(bizCardCall.body, /前往 Rossy 逐项核验/);
    assert.doesNotMatch(bizCardCall.body, /approve_acceptance/);

    // Even if Carol submits an approve_acceptance action callback, server returns friendly guidance instead of 409 error text
    const clickBizPending = await sendFeishuAction("ou_carol_p0", "approve_acceptance", bizBrief.id);
    assert.equal(clickBizPending.status, 200);
    assert.equal(clickBizPending.data.toast?.type, "error");
    assert.match(clickBizPending.data.toast?.content ?? "", /前往 Rossy 逐项核验/);
    assert.equal(env.store.getAcceptanceBrief(bizBrief.id)?.status, "awaiting_acceptance");

    // Once Carol verifies all items, approve_acceptance succeeds cleanly with decisionMode="verified"
    for (const item of bizBrief.checklist) {
      env.service.acceptance.updateCheckItem(env.carolAuth, bizBrief.id, item.id, {
        status: "passed",
        verification: { target: "staging-build-101" },
      });
    }
    const clickBizVerified = await sendFeishuAction("ou_carol_p0", "approve_acceptance", bizBrief.id);
    assert.equal(clickBizVerified.status, 200);
    assert.equal(clickBizVerified.data.toast?.type, "success");
    assert.equal(env.store.getAcceptanceBrief(bizBrief.id)?.status, "accepted");
    assert.equal(env.store.getAcceptanceBrief(bizBrief.id)?.decisionMode, "verified");

    // ---- Case 5: Retest AcceptanceBrief (previous items with pending status) -> card also guides to itemized verification ----
    const retestDraft = env.service.acceptance.createRetest(env.bobAuth, bizBrief.id, {
      target: "staging-build-102",
      itemIds: [bizBrief.checklist[0]!.id],
    });
    const callsBeforeRetest = mockCalls.length;
    env.service.acceptance.sendAcceptanceBrief(env.bobAuth, retestDraft.id);
    await env.service.imChannels.flushOutboundForTests();

    const retestCardCall = mockCalls
      .slice(callsBeforeRetest)
      .find((c) => c.url.includes("/open-apis/im/v1/messages") && c.body.includes("ou_carol_p0"));
    assert.ok(retestCardCall, "Expected retest acceptance card sent to Carol");
    assert.match(retestCardCall.body, /前往 Rossy 逐项核验/);
    assert.doesNotMatch(retestCardCall.body, /approve_acceptance/);

    const clickRetestPending = await sendFeishuAction("ou_carol_p0", "approve_acceptance", retestDraft.id);
    assert.equal(clickRetestPending.status, 200);
    assert.equal(clickRetestPending.data.toast?.type, "error");
    assert.match(clickRetestPending.data.toast?.content ?? "", /前往 Rossy 逐项核验/);
    assert.equal(env.store.getAcceptanceBrief(retestDraft.id)?.status, "awaiting_acceptance");
  } finally {
    await env.close();
  }
});

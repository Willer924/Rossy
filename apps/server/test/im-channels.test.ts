import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { requiredScopeForRestRoute } from "../../../packages/protocol/src/index.ts";
import {
  DingTalkChannelAdapter,
  FeishuChannelAdapter,
  computeDingTalkCallbackSignature,
  computeFeishuSignature,
  computeWeComMsgSignature,
  decryptFeishuPayload,
  decryptWeComPayload,
  encryptFeishuPayload,
  encryptWeComPayload,
  parseFeishuDocUrl,
  parseWeComTopLevelXml,
  verifyDingTalkCallbackSignature,
  verifyFeishuSignature,
  verifyWeComMsgSignature,
} from "../src/channels/index.ts";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

interface MockHttpCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

function createMockPlatformFetch(state: {
  calls: MockHttpCall[];
  feishuDocRevision: number;
  feishuDocHeadline: string;
}): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : "";
    const headers: Record<string, string> = {};
    if (init?.headers && typeof init.headers === "object" && !Array.isArray(init.headers)) {
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
        headers[k.toLowerCase()] = String(v);
      }
    }
    state.calls.push({ url, method, headers, body });

    const jsonRes = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "content-type": "application/json; charset=utf-8" },
      });

    // Feishu Open API mocks
    if (url.includes("/open-apis/auth/v3/tenant_access_token/internal")) {
      return jsonRes({ code: 0, tenant_access_token: "t_feishu_mock_token", expire: 7200 });
    }
    if (url.includes("/open-apis/contact/v3/users/batch_get_id")) {
      const parsed = JSON.parse(body || "{}") as { emails?: string[] };
      const email = parsed.emails?.[0] ?? "";
      const map: Record<string, string> = {
        "alice@acme.local": "ou_alice_feishu",
        "bob@acme.local": "ou_bob_feishu",
      };
      return jsonRes({
        code: 0,
        data: {
          user_list: map[email] ? [{ email, user_id: map[email] }] : [],
        },
      });
    }
    if (url.includes("/open-apis/wiki/v2/spaces/get_node")) {
      return jsonRes({
        code: 0,
        data: {
          node: {
            obj_token: "doxcnSpec999",
            obj_type: "docx",
            title: "登录接口错误码 PRD",
          },
        },
      });
    }
    if (url.includes("/open-apis/docx/v1/documents/doxcnSpec999/blocks")) {
      return jsonRes({
        code: 0,
        data: {
          has_more: false,
          items: [
            {
              block_id: "b1",
              block_type: 1,
              page: { elements: [{ text_run: { content: "登录接口错误码 PRD" } }] },
            },
            {
              block_id: "b2",
              block_type: 3,
              heading1: { elements: [{ text_run: { content: state.feishuDocHeadline } }] },
            },
            {
              block_id: "b3",
              block_type: 14,
              code: {
                style: { language: 28 },
                elements: [
                  {
                    text_run: {
                      content: `{"code": "AUTH_OTP_EXPIRED", "rev": ${state.feishuDocRevision}}`,
                    },
                  },
                ],
              },
            },
            {
              block_id: "b4",
              block_type: 31,
              table: {
                property: { row_size: 2, column_size: 2 },
                cells: ["c1", "c2", "c3", "c4"],
              },
            },
            { block_id: "c1", block_type: 32, children: ["ct1"] },
            { block_id: "ct1", block_type: 2, text: { elements: [{ text_run: { content: "错误码" } }] } },
            { block_id: "c2", block_type: 32, children: ["ct2"] },
            { block_id: "ct2", block_type: 2, text: { elements: [{ text_run: { content: "含义" } }] } },
            { block_id: "c3", block_type: 32, children: ["ct3"] },
            { block_id: "ct3", block_type: 2, text: { elements: [{ text_run: { content: "AUTH_401" } }] } },
            { block_id: "c4", block_type: 32, children: ["ct4"] },
            { block_id: "ct4", block_type: 2, text: { elements: [{ text_run: { content: "令牌过期" } }] } },
          ],
        },
      });
    }
    if (url.includes("/open-apis/docx/v1/documents/doxcnSpec999")) {
      return jsonRes({
        code: 0,
        data: {
          document: {
            document_id: "doxcnSpec999",
            revision_id: state.feishuDocRevision,
            title: "登录接口错误码 PRD",
          },
        },
      });
    }
    if (url.includes("/open-apis/im/v1/messages")) {
      return jsonRes({ code: 0, data: { message_id: `om_mock_${state.calls.length}` } });
    }

    // DingTalk Open API mocks
    if (url.includes("/v1.0/oauth2/accessToken")) {
      return jsonRes({ accessToken: "dt_mock_access_token", expireIn: 7200 });
    }
    if (url.includes("/v1.0/robot/oToMessages/batchSend") || url.includes("/v1.0/robot/groupMessages/send")) {
      return jsonRes({ processQueryKey: `dt_pqk_${state.calls.length}` });
    }
    if (url.includes("dingtalk-session.local/reply")) {
      return jsonRes({ errcode: 0, errmsg: "ok" });
    }

    // WeCom Open API mocks
    if (url.includes("/cgi-bin/gettoken")) {
      return jsonRes({ errcode: 0, errmsg: "ok", access_token: "wc_mock_access_token", expires_in: 7200 });
    }
    if (url.includes("/cgi-bin/message/send")) {
      return jsonRes({ errcode: 0, errmsg: "ok", msgid: `wc_msg_${state.calls.length}` });
    }
    if (url.includes("/cgi-bin/message/update_template_card")) {
      return jsonRes({ errcode: 0, errmsg: "ok" });
    }

    return jsonRes({ error: `Unhandled mock URL: ${url}` }, 404);
  }) as typeof fetch;
}

async function startTestServer(mockState: {
  calls: MockHttpCall[];
  feishuDocRevision: number;
  feishuDocHeadline: string;
}) {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    bootstrapToken: "boot-im",
    triageWindowMs: 5000,
    coordinatorOptions: {
      debounceMsOverride: 20,
      federatedTimeoutMsOverride: 60_000,
      disablePeriodicPatrol: true,
      allowPrivateLlmHosts: true,
      secretEncryptionKey: "test-im-secret-key",
    },
    imChannelOptions: {
      fetchImpl: createMockPlatformFetch(mockState),
      secretEncryptionKey: "test-im-secret-key",
      allowPrivateApiHosts: true,
    },
  });
  const server = createRossyHttpServer(service, { webDistDir: null, disableRateLimit: true });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const boot = service.bootstrapWorkspace({
    bootstrapToken: "boot-im",
    workspaceName: "Rossy IM Lab",
    displayName: "Alice",
    email: "alice@acme.local",
    password: "password123",
    initialProjectName: "Dual Track Launch",
  });
  const invite = service.createWorkspaceInvite(boot.user.member.id, {
    role: "member",
    maxUses: 5,
    expiresInHours: 168,
  });
  const bobJoin = service.joinWithInvite({
    inviteCode: invite.code,
    displayName: "Bob",
    email: "bob@acme.local",
    password: "password123",
  });

  return {
    store,
    realtime,
    service,
    baseUrl,
    projectId: boot.project.id,
    alice: boot.user.member,
    aliceToken: boot.sessionToken,
    bob: bobJoin.user.member,
    bobToken: bobJoin.sessionToken,
    close: async () => {
      service.dispose();
      realtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

test("IM Channel Crypto: Feishu AES-CBC, DingTalk HMAC+replay window, and WeCom 32-byte PKCS#7 WXBizMsgCrypt", () => {
  // 1. Feishu signature + AES-256-CBC roundtrip
  const feishuKey = "feishu-encrypt-key-secret";
  const plainJson = JSON.stringify({ type: "url_verification", challenge: "chal_9988" });
  const encFeishu = encryptFeishuPayload(plainJson, feishuKey);
  const rawBody = JSON.stringify({ encrypt: encFeishu });
  const sig = computeFeishuSignature("1735000000", "nonce_123", feishuKey, rawBody);
  assert.equal(verifyFeishuSignature("1735000000", "nonce_123", feishuKey, rawBody, sig), true);
  assert.equal(verifyFeishuSignature("1735000000", "nonce_123", feishuKey, rawBody, "deadbeef"), false);
  assert.equal(decryptFeishuPayload(encFeishu, feishuKey), plainJson);

  // 2. DingTalk HMAC-SHA256 signature & 1h replay guard
  const nowMs = Date.now();
  const dtSecret = "SEC_dingtalk_app_secret";
  const validSign = computeDingTalkCallbackSignature(String(nowMs), dtSecret);
  assert.equal(verifyDingTalkCallbackSignature(String(nowMs), validSign, dtSecret, nowMs).ok, true);
  const staleTs = String(nowMs - 3700 * 1000);
  const staleSign = computeDingTalkCallbackSignature(staleTs, dtSecret);
  assert.equal(verifyDingTalkCallbackSignature(staleTs, staleSign, dtSecret, nowMs).ok, false);

  // 3. WeCom WXBizMsgCrypt 32-byte PKCS#7 padding across lengths that trigger padLen in 17..32!
  const encodingAesKey = randomBytes(32).toString("base64").replace(/=+$/, "");
  assert.equal(encodingAesKey.length, 43);
  const corpId = "ww_rossy_corp_01";
  const wcToken = "wc_callback_token_abc";
  for (let len = 1; len <= 40; len += 1) {
    const msg = "x".repeat(len);
    const enc = encryptWeComPayload(msg, encodingAesKey, corpId);
    const msgSig = computeWeComMsgSignature(wcToken, "1735000001", "n99", enc);
    assert.equal(verifyWeComMsgSignature(wcToken, "1735000001", "n99", enc, msgSig), true);
    const dec = decryptWeComPayload(enc, encodingAesKey, corpId);
    assert.equal(dec.message, msg);
    assert.equal(dec.receiveId, corpId);
  }
  const wrongCorpEnc = encryptWeComPayload("hello", encodingAesKey, "ww_other_corp");
  assert.throws(
    () => decryptWeComPayload(wrongCorpEnc, encodingAesKey, corpId),
    /CorpID 校验失败/,
  );

  // 4. Route scope rules
  assert.equal(
    requiredScopeForRestRoute("POST", "/api/v1/integrations/im/feishu/im_123/callback"),
    null,
  );
  assert.equal(
    requiredScopeForRestRoute("GET", "/api/v1/integrations/im/wecom/im_456/callback"),
    null,
  );
  assert.equal(
    requiredScopeForRestRoute("POST", "/api/v1/projects/p1/im-integrations"),
    "human_only",
  );
  assert.equal(
    requiredScopeForRestRoute("POST", "/api/v1/workspace/im-bindings"),
    "human_only",
  );
  assert.equal(
    requiredScopeForRestRoute("POST", "/api/v1/nodes/n1/artifacts/sync-feishu-doc"),
    "human_only",
  );
  assert.equal(
    requiredScopeForRestRoute("POST", "/api/v1/nodes/n1/artifacts/a1/resync-doc"),
    "write_progress",
  );
});

test("Feishu End-to-End: encrypted secret storage, email auto-match, Wiki->Markdown snapshot, DM consent 403 guard, private draft & group_only isolation", async () => {
  const mockState = {
    calls: [] as MockHttpCall[],
    feishuDocRevision: 1,
    feishuDocHeadline: "v1 认证错误码规范",
  };
  const env = await startTestServer(mockState);
  try {
    // 1. Admin creates Feishu integration -> secrets encrypted at rest in SQLite, masked for non-admins
    const createRes = await fetch(`${env.baseUrl}/api/v1/projects/${env.projectId}/im-integrations`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.aliceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        platform: "feishu",
        name: "飞书研发协同应用",
        appId: "cli_rossy_test",
        appSecret: "super-secret-feishu-key-999",
        defaultChatId: "oc_project_group_1",
        verificationToken: "vtok_feishu_123",
        encryptKey: "feishu_aes_key_456",
        enableInteractiveCards: true,
        enableInboundIntake: true,
        enableCloudDocSync: true,
      }),
    });
    assert.equal(createRes.status, 201);
    const { integration } = (await createRes.json()) as {
      integration: { id: string; callbackPath: string; hasAppSecret: boolean };
    };
    assert.equal(integration.hasAppSecret, true);

    // Check raw SQLite row: AES-256-GCM ciphertext stored, zero plaintext secret
    const rawRow = env.store.db
      .prepare("SELECT app_secret_enc, encrypt_key_enc FROM project_im_integrations WHERE id = ?")
      .get(integration.id) as { app_secret_enc: string; encrypt_key_enc: string };
    assert.ok(rawRow.app_secret_enc.startsWith("enc:v1:"));
    assert.ok(!rawRow.app_secret_enc.includes("super-secret-feishu-key-999"));
    assert.ok(rawRow.encrypt_key_enc.startsWith("enc:v1:"));

    // Non-admin snapshot masks callback token
    const bobSnapRes = await fetch(`${env.baseUrl}/api/v1/projects/${env.projectId}/snapshot`, {
      headers: { authorization: `Bearer ${env.bobToken}` },
    });
    const bobSnap = (await bobSnapRes.json()) as {
      imIntegrations: Array<{ callbackPath: string }>;
    };
    assert.ok(bobSnap.imIntegrations[0]?.callbackPath.includes("token=••••••"));

    // 2. Auto-match member bindings by email (Alice -> ou_alice_feishu, Bob -> ou_bob_feishu)
    const matchRes = await fetch(`${env.baseUrl}/api/v1/workspace/im-bindings/auto-match`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.aliceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ projectId: env.projectId }),
    });
    assert.equal(matchRes.status, 200);
    const matchJson = (await matchRes.json()) as { matchedCount: number };
    assert.equal(matchJson.matchedCount, 2);

    // 3. Encrypted url_verification challenge
    const challengeRaw = JSON.stringify({
      encrypt: encryptFeishuPayload(
        JSON.stringify({
          type: "url_verification",
          token: "vtok_feishu_123",
          challenge: "chal_feishu_ok",
        }),
        "feishu_aes_key_456",
      ),
    });
    const chalRes = await fetch(`${env.baseUrl}${integration.callbackPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: challengeRaw,
    });
    assert.equal(chalRes.status, 200);
    const chalJson = (await chalRes.json()) as { challenge: string };
    assert.equal(chalJson.challenge, "chal_feishu_ok");

    // 4. Inbound @Rossy message with Feishu Wiki URL -> creates node + v1 Markdown snapshot in artifact_blobs!
    const intakeEvent = {
      schema: "2.0",
      header: { event_type: "im.message.receive_v1", token: "vtok_feishu_123" },
      event: {
        sender: { sender_id: { open_id: "ou_alice_feishu" } },
        message: {
          message_id: "om_intake_1",
          chat_id: "oc_project_group_1",
          chat_type: "group",
          content: JSON.stringify({
            text: "@_user_1 请前端按新规范联调登录错误码 https://team.feishu.cn/wiki/wikcn123",
          }),
        },
      },
    };
    const intakeRaw = JSON.stringify({
      encrypt: encryptFeishuPayload(JSON.stringify(intakeEvent), "feishu_aes_key_456"),
    });
    const intakeTs = String(Math.floor(Date.now() / 1000));
    const intakeSig = computeFeishuSignature(intakeTs, "nc1", "feishu_aes_key_456", intakeRaw);
    const intakeRes = await fetch(`${env.baseUrl}${integration.callbackPath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-lark-request-timestamp": intakeTs,
        "x-lark-request-nonce": "nc1",
        "x-lark-signature": intakeSig,
      },
      body: intakeRaw,
    });
    assert.equal(intakeRes.status, 200);
    const intakeJson = (await intakeRes.json()) as {
      nodeId: string;
      syncedArtifactIds: string[];
    };
    assert.ok(intakeJson.nodeId);
    assert.equal(intakeJson.syncedArtifactIds.length, 1);

    const upstreamNode = env.store.getNode(intakeJson.nodeId)!;
    const v1Art = upstreamNode.artifactRefs.find((a) => a.id === intakeJson.syncedArtifactIds[0])!;
    assert.equal(v1Art.provider, "feishu");
    assert.equal(v1Art.version, 1);
    assert.equal(v1Art.sourceUrl, "https://team.feishu.cn/wiki/wikcn123");
    assert.ok(v1Art.uri.startsWith("/api/v1/artifacts/"));
    assert.ok((v1Art.previewText ?? "").includes("v1 认证错误码规范"));
    assert.ok((v1Art.previewText ?? "").includes("AUTH_OTP_EXPIRED"));
    assert.ok((v1Art.previewText ?? "").includes("| 错误码 | 含义 |"));

    // 5. Create Bob's downstream node depending on Alice's node, resync Feishu doc -> v2 + DM consent card to Bob
    const bobNode = env.service.createNode({
      projectId: env.projectId,
      title: "前端登录错误提示改造",
      track: "engineering",
      ownerMemberIds: [env.bob.id],
      dependsOn: [upstreamNode.id],
    });
    mockState.feishuDocRevision = 2;
    mockState.feishuDocHeadline = "v2 新增风控限流错误码";
    const callsBeforeResync = mockState.calls.length;
    const resyncRes = await fetch(
      `${env.baseUrl}/api/v1/nodes/${upstreamNode.id}/artifacts/${v1Art.id}/resync-doc`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.aliceToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(resyncRes.status, 201);
    const resyncJson = (await resyncRes.json()) as { artifact: { id: string; version: number } };
    assert.equal(resyncJson.artifact.version, 2);

    await env.service.imChannels.flushOutboundForTests();
    const dmCall = mockState.calls
      .slice(callsBeforeResync)
      .find(
        (c) =>
          c.url.includes("/open-apis/im/v1/messages?receive_id_type=open_id") &&
          c.body.includes("ou_bob_feishu"),
      );
    assert.ok(dmCall, "Expected 1-on-1 DM consent card delivered to Bob's Feishu open_id");

    const bobDispatches = env.store.listAgentDispatches({
      projectId: env.projectId,
      recipientMemberId: env.bob.id,
      statuses: ["awaiting_consent"],
    });
    assert.equal(bobDispatches.length, 1);
    const targetDispatchId = bobDispatches[0]!.id;

    // 6. Consent-First Guard: Alice clicking Bob's approve_dispatch button MUST be rejected!
    const sendFeishuCardAction = async (openId: string, rossyAction: string, targetId: string) => {
      const payload = {
        schema: "2.0",
        header: { event_type: "card.action.trigger", token: "vtok_feishu_123" },
        event: {
          operator: { open_id: openId },
          action: {
            value: { rossyAction, targetId, projectId: env.projectId },
          },
        },
      };
      const raw = JSON.stringify({
        encrypt: encryptFeishuPayload(JSON.stringify(payload), "feishu_aes_key_456"),
      });
      const cardTs = String(Math.floor(Date.now() / 1000));
      const s = computeFeishuSignature(cardTs, "nc2", "feishu_aes_key_456", raw);
      const r = await fetch(`${env.baseUrl}${integration.callbackPath}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-lark-request-timestamp": cardTs,
          "x-lark-request-nonce": "nc2",
          "x-lark-signature": s,
        },
        body: raw,
      });
      return r.json() as Promise<{ toast?: { type: string; content: string }; card?: unknown }>;
    };

    const wrongActorRes = await sendFeishuCardAction(
      "ou_alice_feishu",
      "approve_dispatch",
      targetDispatchId,
    );
    assert.equal(wrongActorRes.toast?.type, "error");
    assert.equal(env.store.getAgentDispatch(targetDispatchId)?.status, "awaiting_consent");

    // A card cannot delegate to an unknown future client. Register a single eligible receiver first.
    const missingAgent = await sendFeishuCardAction("ou_bob_feishu", "approve_dispatch", targetDispatchId);
    assert.equal(missingAgent.toast?.type,"error");
    assert.equal(env.store.getAgentDispatch(targetDispatchId)?.status, "awaiting_consent");
    const bobAgent = env.service.registerAgent({
      ownerMemberId: env.bob.id,
      name: "Bob Codex",
      kind: "codex",
      transport: "mcp_stdio",
      autonomyCap: "L2_SEMI_AUTO",
    });

    const bobActorRes = await sendFeishuCardAction(
      "ou_bob_feishu",
      "approve_dispatch",
      targetDispatchId,
    );
    assert.equal(bobActorRes.toast?.type, "success");
    assert.ok(bobActorRes.card);
    assert.equal(env.store.getAgentDispatch(targetDispatchId)?.grant?.agentId, bobAgent.id);
    assert.equal(env.store.getAgentDispatch(targetDispatchId)?.status, "approved_for_agent");

    // 7. owner_private draft approval via DM card
    const draftSubmit = env.service.submitAgentAction({
      nodeId: bobNode.id,
      agentId: bobAgent.id,
      ownerMemberId: env.bob.id,
      actionType: "reply",
      replyBody: "前端错误码映射已按 v2 完成并自测通过",
      completionPercent: 100,
      marksNodeComplete: true,
      confidence: 0.96,
      questionsForOwner: [],
      riskFlags: [],
      baseThreadVersion: bobNode.threadVersion,
      idempotencyKey: "im_draft_approve_1",
    });
    assert.equal(draftSubmit.status, "pending_owner_preflight");
    const draftId = draftSubmit.draft!.id;
    await env.service.imChannels.flushOutboundForTests();

    const approveDraftRes = await sendFeishuCardAction("ou_bob_feishu", "approve_draft", draftId);
    assert.equal(approveDraftRes.toast?.type, "success");
    assert.equal(env.store.getDraft(draftId)?.status, "approved");

    // 8. Group elicitation card + group_only privacy boundary
    const pubReq = env.service.createRequest({
      nodeId: upstreamNode.id,
      authorMemberId: env.alice.id,
      body: "需要确认谁负责写回归用例",
      autoScheduleTriage: false,
    });
    const pubEl = env.service.finalizeTriage(pubReq.request!.requestId);
    assert.equal(pubEl.decision, "needs_unified_elicitation");
    if (pubEl.decision !== "needs_unified_elicitation") throw new Error("expected elicitation");
    await env.service.imChannels.flushOutboundForTests();

    const groupCardCall = mockState.calls.find(
      (c) =>
        c.url.includes("receive_id_type=chat_id") &&
        c.body.includes("oc_project_group_1") &&
        c.body.includes("claim_elicitation"),
    );
    assert.ok(groupCardCall, "Public node elicitation should post interactive card to defaultChatId");

    const claimRes = await sendFeishuCardAction(
      "ou_bob_feishu",
      "claim_elicitation",
      pubEl.elicitation.id,
    );
    assert.equal(claimRes.toast?.type, "success");
    assert.equal(env.store.getElicitation(pubEl.elicitation.id)?.status, "resolved");

    // Private group_only node elicitation must NEVER be pushed to public group chat!
    const grp = env.service.createPeerGroup(env.alice.id, {
      projectId: env.projectId,
      name: "核心机密组",
      color: "plum",
      memberIds: [env.alice.id],
    });
    const privNode = env.service.createNode({
      projectId: env.projectId,
      title: "机密定价策略",
      track: "general",
      groupIds: [grp.id],
      groupVisibility: "group_only",
    });
    const callsBeforePriv = mockState.calls.length;
    const privReq = env.service.createRequest({
      nodeId: privNode.id,
      authorMemberId: env.alice.id,
      body: "机密报价归谁评审",
      autoScheduleTriage: false,
    });
    env.service.finalizeTriage(privReq.request!.requestId);
    await env.service.imChannels.flushOutboundForTests();
    const leakedGroupCall = mockState.calls
      .slice(callsBeforePriv)
      .find((c) => c.url.includes("receive_id_type=chat_id"));
    assert.equal(leakedGroupCall, undefined, "group_only elicitation must never leak to group chat");
  } finally {
    await env.close();
  }
});

test("DingTalk & WeCom End-to-End: signed intake, DM interactive/template cards, and callback resolution", async () => {
  const mockState = {
    calls: [] as MockHttpCall[],
    feishuDocRevision: 1,
    feishuDocHeadline: "v1",
  };
  const env = await startTestServer(mockState);
  try {
    env.service.registerAgent({
      ownerMemberId: env.bob.id,
      name: "Bob Codex",
      kind: "codex",
      transport: "mcp_stdio",
      autonomyCap: "L2_SEMI_AUTO",
    });

    // ---- DingTalk Integration ----
    const dtCreate = await fetch(`${env.baseUrl}/api/v1/projects/${env.projectId}/im-integrations`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.aliceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        platform: "dingtalk",
        name: "钉钉项目协作机器人",
        appId: "ding_app_01",
        appSecret: "dt_secret_xyz",
        agentId: "ding_robot_01",
        defaultChatId: "cid_dt_group_1",
      }),
    });
    assert.equal(dtCreate.status, 201);
    const { integration: dtInt } = (await dtCreate.json()) as {
      integration: { id: string; callbackPath: string };
    };

    // Bind Bob's DingTalk staffId
    await fetch(`${env.baseUrl}/api/v1/workspace/im-bindings`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.aliceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        memberId: env.bob.id,
        platform: "dingtalk",
        externalUserId: "dt_staff_bob",
      }),
    });

    // Inbound signed Outgoing @Rossy message from DingTalk
    const dtTs = String(Date.now());
    const dtSign = computeDingTalkCallbackSignature(dtTs, "dt_secret_xyz");
    const dtIntakeRes = await fetch(`${env.baseUrl}${dtInt.callbackPath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        timestamp: dtTs,
        sign: dtSign,
      },
      body: JSON.stringify({
        msgId: "dt_m1",
        conversationId: "cid_dt_group_1",
        conversationType: "2",
        senderStaffId: "dt_staff_bob",
        senderNick: "Bob",
        sessionWebhook: "https://dingtalk-session.local/reply",
        text: { content: "请补充支付超时兜底方案" },
      }),
    });
    assert.equal(dtIntakeRes.status, 200);
    const dtIntakeJson = (await dtIntakeRes.json()) as { nodeId: string };
    assert.ok(dtIntakeJson.nodeId);

    // ---- WeCom Integration ----
    const wcAesKey = randomBytes(32).toString("base64").replace(/=+$/, "");
    const wcToken = "wc_verify_tok_99";
    const wcCorpId = "ww_acme_corp_88";
    const wcCreate = await fetch(`${env.baseUrl}/api/v1/projects/${env.projectId}/im-integrations`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.aliceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        platform: "wecom",
        name: "企业微信自建协同应用",
        appId: wcCorpId,
        appSecret: "wc_corp_secret_777",
        agentId: "1000008",
        verificationToken: wcToken,
        encryptKey: wcAesKey,
      }),
    });
    assert.equal(wcCreate.status, 201);
    const { integration: wcInt } = (await wcCreate.json()) as {
      integration: { id: string; callbackPath: string };
    };

    // Bind Bob's WeCom UserID
    await fetch(`${env.baseUrl}/api/v1/workspace/im-bindings`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.aliceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        memberId: env.bob.id,
        platform: "wecom",
        externalUserId: "bob_wecom_uid",
      }),
    });

    // WeCom GET echostr verification returns raw text/plain
    const echoPlain = "echostr_verified_2026";
    const echoEnc = encryptWeComPayload(echoPlain, wcAesKey, wcCorpId);
    const wcEchoTs = String(Math.floor(Date.now() / 1000));
    const echoSig = computeWeComMsgSignature(wcToken, wcEchoTs, "nonce_wc", echoEnc);
    const wcVerifyRes = await fetch(
      `${env.baseUrl}${wcInt.callbackPath}&msg_signature=${encodeURIComponent(echoSig)}&timestamp=${wcEchoTs}&nonce=nonce_wc&echostr=${encodeURIComponent(echoEnc)}`,
    );
    assert.equal(wcVerifyRes.status, 200);
    assert.equal(await wcVerifyRes.text(), echoPlain);

    // Trigger handoff artifact -> both DingTalk oToMessages/batchSend and WeCom template_card are sent to Bob!
    const upNode = env.service.createNode({
      projectId: env.projectId,
      title: "上游架构规范",
      track: "general",
      ownerMemberIds: [env.alice.id],
    });
    env.service.createNode({
      projectId: env.projectId,
      title: "下游接口实现",
      track: "engineering",
      ownerMemberIds: [env.bob.id],
      dependsOn: [upNode.id],
    });
    env.service.addNodeArtifact({
      nodeId: upNode.id,
      mode: "markdown",
      title: "gateway-spec.md",
      content: "# 网关鉴权规范\n必须使用 Bearer Token。",
      uploadedByMemberId: env.alice.id,
    });
    await env.service.imChannels.flushOutboundForTests();

    assert.ok(
      mockState.calls.some((c) => c.url.includes("/v1.0/robot/oToMessages/batchSend")),
      "Expected DingTalk DM interactive card delivery",
    );
    assert.ok(
      mockState.calls.some(
        (c) => c.url.includes("/cgi-bin/message/send") && c.body.includes("button_interaction"),
      ),
      "Expected WeCom button_interaction template_card delivery",
    );

    const bobDispatch = env.store.listAgentDispatches({
      projectId: env.projectId,
      recipientMemberId: env.bob.id,
      statuses: ["awaiting_consent"],
    })[0]!;
    assert.ok(bobDispatch);

    // WeCom encrypted XML template_card_event approves dispatch & calls update_template_card!
    const innerXml = `<xml><ToUserName><![CDATA[${wcCorpId}]]></ToUserName><FromUserName><![CDATA[bob_wecom_uid]]></FromUserName><MsgType><![CDATA[event]]></MsgType><Event><![CDATA[template_card_event]]></Event><EventKey><![CDATA[approve_dispatch:${bobDispatch.id}]]></EventKey><ResponseCode><![CDATA[rc_wecom_999]]></ResponseCode></xml>`;
    const xmlEnc = encryptWeComPayload(innerXml, wcAesKey, wcCorpId);
    const wcCbTs = String(Math.floor(Date.now() / 1000));
    const xmlSig = computeWeComMsgSignature(wcToken, wcCbTs, "nonce_wc2", xmlEnc);
    const outerXml = `<xml><ToUserName><![CDATA[${wcCorpId}]]></ToUserName><Encrypt><![CDATA[${xmlEnc}]]></Encrypt></xml>`;
    const wcCbRes = await fetch(
      `${env.baseUrl}${wcInt.callbackPath}&msg_signature=${encodeURIComponent(xmlSig)}&timestamp=${wcCbTs}&nonce=nonce_wc2`,
      {
        method: "POST",
        headers: { "content-type": "application/xml" },
        body: outerXml,
      },
    );
    assert.equal(wcCbRes.status, 200);
    assert.equal(env.store.getAgentDispatch(bobDispatch.id)?.status, "approved_for_agent");
    assert.ok(
      mockState.calls.some(
        (c) =>
          c.url.includes("/cgi-bin/message/update_template_card") &&
          c.body.includes("rc_wecom_999"),
      ),
      "Expected WeCom update_template_card called with response_code",
    );
  } finally {
    await env.close();
  }
});

test("IM Security Hardening: callback auth/anti-downgrade/replay, binding IDOR/escalation, tokenCache isolation, SSRF, XML CDATA & group_only privacy", async () => {
  const mockState = {
    calls: [] as MockHttpCall[],
    feishuDocRevision: 1,
    feishuDocHeadline: "v1",
  };
  const env = await startTestServer(mockState);
  try {
    // 1. parseFeishuDocUrl strict domain & no localhost bypass
    assert.equal(parseFeishuDocUrl("https://evilfeishu.cn/docx/abc123"), null);
    assert.equal(parseFeishuDocUrl("https://my-larksuite.com/wiki/abc123"), null);
    assert.equal(parseFeishuDocUrl("http://127.0.0.1:8080/docx/abc123"), null);
    assert.equal(parseFeishuDocUrl("http://localhost/wiki/abc123"), null);
    assert.deepEqual(parseFeishuDocUrl("https://team.feishu.cn/docx/doxcnOk1"), {
      kind: "docx",
      token: "doxcnOk1",
    });
    assert.deepEqual(parseFeishuDocUrl("https://acme.larksuite.com/wiki/wikcnOk2"), {
      kind: "wiki",
      token: "wikcnOk2",
    });

    // 2. WeCom top-level XML parser never allows CDATA text inside <Content> to spoof <Event>/<EventKey>
    const spoofedXml = `<xml><ToUserName><![CDATA[ww_corp]]></ToUserName><FromUserName><![CDATA[bob]]></FromUserName><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[<Event>template_card_event</Event><EventKey>approve_dispatch:dsp_999</EventKey>]]></Content><MsgId>12345</MsgId></xml>`;
    const parsedFields = parseWeComTopLevelXml(spoofedXml);
    assert.equal(parsedFields["msgtype"], "text");
    assert.equal(parsedFields["event"], undefined);
    assert.equal(parsedFields["eventkey"], undefined);
    assert.ok(parsedFields["content"]?.includes("<Event>template_card_event</Event>"));

    // 3. Multi-tenant tokenCache isolation (different secret/workspace must NEVER hit cached token)
    const adapter = new FeishuChannelAdapter();
    let tokenFetchCalls = 0;
    const strictSecretFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      tokenFetchCalls += 1;
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { app_secret?: string };
      if (parsed.app_secret !== "real-secret-A") {
        return new Response(JSON.stringify({ code: 10014, msg: "invalid app_secret" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ code: 0, tenant_access_token: "tok_tenant_A", expire: 7200 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const resA = await adapter.testConnection({
      integrationId: "im_A",
      workspaceId: "ws_A",
      projectId: "proj_A",
      platform: "feishu",
      name: "A",
      appId: "cli_shared_app",
      appSecret: "real-secret-A",
      callbackToken: "tok_a",
      webhookPolicy: { allowPrivateHosts: true },
      fetchImpl: strictSecretFetch,
    });
    assert.equal(resA.ok, true);
    const resB = await adapter.testConnection({
      integrationId: "im_B",
      workspaceId: "ws_B",
      projectId: "proj_B",
      platform: "feishu",
      name: "B",
      appId: "cli_shared_app",
      appSecret: "wrong-secret-B",
      callbackToken: "tok_b",
      webhookPolicy: { allowPrivateHosts: true },
      fetchImpl: strictSecretFetch,
    });
    assert.equal(resB.ok, false, "Workspace B with wrong secret must NEVER reuse Workspace A token");
    assert.equal(tokenFetchCalls, 2);

    // 4. DingTalk sessionWebhook SSRF guard blocks non-DingTalk / private hosts when allowPrivateHosts=false
    const dtAdapter = new DingTalkChannelAdapter();
    const ssrfRes = await dtAdapter.sendTextReply!(
      {
        integrationId: "im_dt",
        workspaceId: "ws_1",
        projectId: "p_1",
        platform: "dingtalk",
        name: "DT",
        appId: "ding_1",
        appSecret: "sec",
        callbackToken: "tok",
        webhookPolicy: { allowPrivateHosts: false },
        fetchImpl: strictSecretFetch,
      },
      {
        targetType: "group",
        externalTargetId: "cid_1",
        text: "hello",
        sessionWebhook: "http://169.254.169.254/latest/meta-data/",
      },
    );
    assert.equal(ssrfRes.ok, false);
    assert.match(ssrfRes.error ?? "", /安全拦截/);

    // 5. Setup Feishu integration + Alice binding
    const createRes = await fetch(`${env.baseUrl}/api/v1/projects/${env.projectId}/im-integrations`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.aliceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        platform: "feishu",
        name: "安全测试飞书",
        appId: "cli_sec_1",
        appSecret: "sec_feishu_1",
        defaultChatId: "oc_sec_group",
        verificationToken: "vtok_sec_1",
        encryptKey: "enc_sec_1",
      }),
    });
    assert.equal(createRes.status, 201);
    const { integration } = (await createRes.json()) as {
      integration: { id: string; callbackPath: string };
    };
    const callbackNoTokenPath = integration.callbackPath.split("?")[0]!;

    // Bind Alice
    const bindAlice = await fetch(`${env.baseUrl}/api/v1/workspace/im-bindings`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.aliceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        memberId: env.alice.id,
        platform: "feishu",
        externalUserId: "ou_alice_feishu",
      }),
    });
    assert.equal(bindAlice.status, 201);
    const { binding: aliceBinding } = (await bindAlice.json()) as { binding: { id: string } };

    // 6. P0 Binding IDOR & Self-Created Project Privilege Escalation Guards
    // (a) Non-admin Bob's snapshot must NOT leak Alice's externalUserId
    const bobSnapRes = await fetch(`${env.baseUrl}/api/v1/projects/${env.projectId}/snapshot`, {
      headers: { authorization: `Bearer ${env.bobToken}` },
    });
    const bobSnap = (await bobSnapRes.json()) as {
      imIdentityBindings: Array<{ memberId: string; externalUserId: string }>;
    };
    assert.equal(
      bobSnap.imIdentityBindings.some((b) => b.memberId === env.alice.id),
      false,
      "Non-workspace-admin must not see other members' external IM IDs",
    );

    // (b) Bob cannot steal Alice's externalUserId by binding it to himself
    const stealRes = await fetch(`${env.baseUrl}/api/v1/workspace/im-bindings`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.bobToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        memberId: env.bob.id,
        platform: "feishu",
        externalUserId: "ou_alice_feishu",
      }),
    });
    assert.equal(stealRes.status, 409);

    // (c) Bob creates his own toy project (becoming Project Admin of that project) -> STILL cannot overwrite or delete Alice's workspace binding!
    const bobProjRes = await fetch(`${env.baseUrl}/api/v1/projects`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.bobToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Bob Side Project" }),
    });
    assert.equal(bobProjRes.status, 201);
    const hijackAliceRes = await fetch(`${env.baseUrl}/api/v1/workspace/im-bindings`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.bobToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        memberId: env.alice.id,
        platform: "feishu",
        externalUserId: "ou_bob_attacker",
      }),
    });
    assert.equal(hijackAliceRes.status, 403);
    const delAliceRes = await fetch(
      `${env.baseUrl}/api/v1/workspace/im-bindings/${aliceBinding.id}`,
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${env.bobToken}` },
      },
    );
    assert.equal(delAliceRes.status, 403);

    // 7. P0 Callback Auth Bypass Guards
    // (a) Omitting ?token= MUST fail with 403
    const noTokenRes = await fetch(`${env.baseUrl}${callbackNoTokenPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "url_verification", challenge: "x" }),
    });
    assert.equal(noTokenRes.status, 403);

    // (b) Plaintext downgrade when encryptKey is configured MUST fail with 401
    const downgradeRes = await fetch(`${env.baseUrl}${integration.callbackPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        schema: "2.0",
        header: { event_type: "card.action.trigger", token: "vtok_sec_1" },
        event: {
          operator: { open_id: "ou_alice_feishu" },
          action: { value: { rossyAction: "post_align_comment", targetId: "node_x" } },
        },
      }),
    });
    assert.equal(downgradeRes.status, 401);

    // (c) Encrypted event WITHOUT X-Lark-Signature headers MUST fail with 401
    const encEventNoSig = JSON.stringify({
      encrypt: encryptFeishuPayload(
        JSON.stringify({
          schema: "2.0",
          header: { event_type: "im.message.receive_v1", token: "vtok_sec_1" },
          event: {
            sender: { sender_id: { open_id: "ou_alice_feishu" } },
            message: { message_id: "om_nosig", chat_type: "group", content: JSON.stringify({ text: "hi" }) },
          },
        }),
        "enc_sec_1",
      ),
    });
    const noSigRes = await fetch(`${env.baseUrl}${integration.callbackPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: encEventNoSig,
    });
    assert.equal(noSigRes.status, 401);

    // (d) Encrypted event WITH valid signature but MISSING verificationToken MUST fail with 401
    const nowSec = String(Math.floor(Date.now() / 1000));
    const encNoVtok = JSON.stringify({
      encrypt: encryptFeishuPayload(
        JSON.stringify({
          schema: "2.0",
          header: { event_type: "im.message.receive_v1" },
          event: {
            sender: { sender_id: { open_id: "ou_alice_feishu" } },
            message: { message_id: "om_novtok", chat_type: "group", content: JSON.stringify({ text: "hi" }) },
          },
        }),
        "enc_sec_1",
      ),
    });
    const noVtokRes = await fetch(`${env.baseUrl}${integration.callbackPath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-lark-request-timestamp": nowSec,
        "x-lark-request-nonce": "n_novtok",
        "x-lark-signature": computeFeishuSignature(nowSec, "n_novtok", "enc_sec_1", encNoVtok),
      },
      body: encNoVtok,
    });
    assert.equal(noVtokRes.status, 401);

    // (e) Stale timestamp replay (>5 min old) MUST fail with 401
    const staleSec = String(Math.floor(Date.now() / 1000) - 600);
    const staleRes = await fetch(`${env.baseUrl}${integration.callbackPath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-lark-request-timestamp": staleSec,
        "x-lark-request-nonce": "n_stale",
        "x-lark-signature": computeFeishuSignature(staleSec, "n_stale", "enc_sec_1", encEventNoSig),
      },
      body: encEventNoSig,
    });
    assert.equal(staleRes.status, 401);

    // 8. P1 Group-Only Isolation on #node_xxx Intake & post_align_comment + Atomic Message Idempotency
    const secretGrp = env.service.createPeerGroup(env.alice.id, {
      projectId: env.projectId,
      name: "绝对保密小组",
      color: "plum",
      memberIds: [env.alice.id],
    });
    const secretNode = env.service.createNode({
      projectId: env.projectId,
      title: "机密并购预算方案",
      track: "general",
      groupIds: [secretGrp.id],
      groupVisibility: "group_only",
    });

    // Unbound outsider sends #node_<secretId> in group chat -> must NOT attach to secretNode and must NOT leak its title!
    const probePayload = {
      schema: "2.0",
      header: { event_type: "im.message.receive_v1", token: "vtok_sec_1" },
      event: {
        sender: { sender_id: { open_id: "ou_outsider_999" } },
        message: {
          message_id: "om_probe_secret_1",
          chat_id: "oc_sec_group",
          chat_type: "group",
          content: JSON.stringify({ text: `查看一下 #${secretNode.id} 进展` }),
        },
      },
    };
    const probeRaw = JSON.stringify({
      encrypt: encryptFeishuPayload(JSON.stringify(probePayload), "enc_sec_1"),
    });
    const callsBeforeProbe = mockState.calls.length;
    const probeRes = await fetch(`${env.baseUrl}${integration.callbackPath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-lark-request-timestamp": nowSec,
        "x-lark-request-nonce": "n_probe",
        "x-lark-signature": computeFeishuSignature(nowSec, "n_probe", "enc_sec_1", probeRaw),
      },
      body: probeRaw,
    });
    assert.equal(probeRes.status, 200);
    const probeJson = (await probeRes.json()) as { nodeId: string };
    assert.notEqual(probeJson.nodeId, secretNode.id, "Must not attach to group_only node from group chat");
    const replyCall = mockState.calls
      .slice(callsBeforeProbe)
      .find((c) => c.url.includes("/open-apis/im/v1/messages/om_probe_secret_1/reply"));
    assert.ok(replyCall);
    assert.equal(
      replyCall.body.includes("机密并购预算方案"),
      false,
      "Group reply must NEVER leak group_only node title",
    );

    // Re-delivering the exact same message_id (simulating Feishu 3s retry) MUST be deduplicated!
    const nodesBeforeRetry = env.store.listNodes(env.projectId).length;
    const retryRes = await fetch(`${env.baseUrl}${integration.callbackPath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-lark-request-timestamp": nowSec,
        "x-lark-request-nonce": "n_probe_retry",
        "x-lark-signature": computeFeishuSignature(nowSec, "n_probe_retry", "enc_sec_1", probeRaw),
      },
      body: probeRaw,
    });
    assert.equal(retryRes.status, 200);
    const retryJson = (await retryRes.json()) as { deduplicated?: boolean; nodeId?: string };
    assert.equal(retryJson.deduplicated, true);
    assert.equal(retryJson.nodeId, probeJson.nodeId);
    assert.equal(env.store.listNodes(env.projectId).length, nodesBeforeRetry);

    // Bob bound to ou_bob_feishu trying post_align_comment on Alice's group_only node MUST be denied
    await fetch(`${env.baseUrl}/api/v1/workspace/im-bindings`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.bobToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        memberId: env.bob.id,
        platform: "feishu",
        externalUserId: "ou_bob_feishu",
      }),
    });
    const alignPayload = {
      schema: "2.0",
      header: { event_type: "card.action.trigger", token: "vtok_sec_1" },
      event: {
        operator: { open_id: "ou_bob_feishu" },
        action: { value: { rossyAction: "post_align_comment", targetId: secretNode.id } },
      },
    };
    const alignRaw = JSON.stringify({
      encrypt: encryptFeishuPayload(JSON.stringify(alignPayload), "enc_sec_1"),
    });
    const alignRes = await fetch(`${env.baseUrl}${integration.callbackPath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-lark-request-timestamp": nowSec,
        "x-lark-request-nonce": "n_align",
        "x-lark-signature": computeFeishuSignature(nowSec, "n_align", "enc_sec_1", alignRaw),
      },
      body: alignRaw,
    });
    const alignJson = (await alignRes.json()) as { toast?: { type: string } };
    assert.equal(alignJson.toast?.type, "error");

    // 9. P1 Confused Deputy Guard: Agent token CANNOT call sync-feishu-doc (403) and does NOT trigger auto-sync on /artifacts
    const bobAgent = env.service.registerAgent({
      ownerMemberId: env.bob.id,
      name: "Bob Agent",
      kind: "codex",
      transport: "mcp_stdio",
      autonomyCap: "L2_SEMI_AUTO",
    });
    const pubNode = env.service.createNode({
      projectId: env.projectId,
      title: "公开联调节点",
      track: "engineering",
      ownerMemberIds: [env.bob.id],
    });
    const agentSyncRes = await fetch(
      `${env.baseUrl}/api/v1/nodes/${pubNode.id}/artifacts/sync-feishu-doc`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bobAgent.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ docUrl: "https://team.feishu.cn/wiki/wikcn123" }),
      },
    );
    assert.equal(agentSyncRes.status, 403);

    const agentLinkRes = await fetch(`${env.baseUrl}/api/v1/nodes/${pubNode.id}/artifacts`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bobAgent.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        mode: "link",
        title: "外部飞书文档",
        uri: "https://team.feishu.cn/wiki/wikcn123",
        summary: "摘要",
      }),
    });
    assert.equal(agentLinkRes.status, 201);
    const agentLinkJson = (await agentLinkRes.json()) as {
      cloudDocSynced?: boolean;
      artifact: { uri: string };
    };
    assert.notEqual(agentLinkJson.cloudDocSynced, true);
    assert.equal(agentLinkJson.artifact.uri, "https://team.feishu.cn/wiki/wikcn123");

    // 10. P2 Feishu auto-resolve & bind open_id during DM delivery so card clicks succeed immediately
    // Delete Bob's binding first, then trigger handoff from Alice -> Bob
    const bobBinding = env.store.findMemberImBindingForMember(
      env.alice.workspaceId ?? "ws_default",
      env.bob.id,
      "feishu",
    );
    if (bobBinding) env.store.deleteMemberImBinding(bobBinding.id);
    const up2 = env.service.createNode({
      projectId: env.projectId,
      title: "上游文档",
      track: "general",
      ownerMemberIds: [env.alice.id],
    });
    env.service.createNode({
      projectId: env.projectId,
      title: "下游消费",
      track: "engineering",
      ownerMemberIds: [env.bob.id],
      dependsOn: [up2.id],
    });
    env.service.addNodeArtifact({
      nodeId: up2.id,
      mode: "markdown",
      title: "spec.md",
      content: "# Spec\nHello",
      uploadedByMemberId: env.alice.id,
    });
    await env.service.imChannels.flushOutboundForTests();
    const autoBoundBob = env.store.findMemberImBindingForMember(
      env.alice.workspaceId ?? "ws_default",
      env.bob.id,
      "feishu",
    );
    assert.equal(autoBoundBob?.externalUserId, "ou_bob_feishu");
  } finally {
    await env.close();
  }
});

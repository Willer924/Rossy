import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import {
  buildChatBotRequest,
  signDingTalkBot,
  signFeishuBot,
} from "../src/chatBots.ts";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

async function startTestServer(opts: { allowPrivateWebhooks?: boolean } = {}) {
  const prevAllowPrivate = process.env.ROSSY_WEBHOOK_ALLOW_PRIVATE_HOSTS;
  if (opts.allowPrivateWebhooks) {
    process.env.ROSSY_WEBHOOK_ALLOW_PRIVATE_HOSTS = "1";
  } else {
    delete process.env.ROSSY_WEBHOOK_ALLOW_PRIVATE_HOSTS;
  }

  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    publicSignupEnabled: true,
  });
  const server = createRossyHttpServer(service, { disableRateLimit: true, webDistDir: null });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    service,
    store,
    close: async () => {
      service.dispose();
      realtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
      if (prevAllowPrivate === undefined) {
        delete process.env.ROSSY_WEBHOOK_ALLOW_PRIVATE_HOSTS;
      } else {
        process.env.ROSSY_WEBHOOK_ALLOW_PRIVATE_HOSTS = prevAllowPrivate;
      }
    },
  };
}

async function startMockBotReceiver() {
  const received: Array<{ url: string; body: Record<string, unknown> }> = [];
  let nextResponse: { status: number; body: unknown } = { status: 200, body: { code: 0, errcode: 0, ok: true } };

  const srv = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.from(c)));
    req.on("end", () => {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      } catch {
        // ignore
      }
      received.push({ url: req.url || "/", body: parsed });
      res.statusCode = nextResponse.status;
      res.setHeader("content-type", "application/json");
      res.end(
        typeof nextResponse.body === "string"
          ? nextResponse.body
          : JSON.stringify(nextResponse.body),
      );
    });
  });

  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const { port } = srv.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/hook`,
    received,
    setNextResponse: (status: number, body: unknown) => {
      nextResponse = { status, body };
    },
    close: async () => {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    },
  };
}

test("buildChatBotRequest formats Feishu, DingTalk, WeCom, and Slack payloads with signatures", () => {
  const nowMs = 1766000000000;
  const msg = {
    eventType: "artifact.handoff_delivered" as const,
    projectName: "双端联调实战",
    title: "收到新 AI 交接文档",
    headline: "登录错误码规范.md (v1) → 交接给 Willer",
    summary: "统一返回 INVALID_CREDENTIALS 与 RATE_LIMITED。",
    actorName: "产品小刘",
    nodeTitle: "确认登录页文案",
    linkUrl: "https://rossy.example.com/?project=p1&node=n1",
  };

  const feishu = buildChatBotRequest("feishu", "https://open.feishu.cn/open-apis/bot/v2/hook/abc", msg, {
    secret: "feishu-sec",
    nowMs,
  });
  assert.equal(feishu.body.msg_type, "interactive");
  assert.equal(feishu.body.timestamp, String(Math.floor(nowMs / 1000)));
  assert.equal(feishu.body.sign, signFeishuBot(String(Math.floor(nowMs / 1000)), "feishu-sec"));

  const ding = buildChatBotRequest(
    "dingtalk",
    "https://oapi.dingtalk.com/robot/send?access_token=xyz",
    msg,
    { secret: "SECding", nowMs },
  );
  assert.equal(ding.body.msgtype, "markdown");
  assert.ok(ding.url.includes(`timestamp=${nowMs}`));
  assert.ok(ding.url.includes(`sign=${encodeURIComponent(signDingTalkBot(String(nowMs), "SECding"))}`));

  const wecom = buildChatBotRequest("wecom", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k1", msg);
  assert.equal(wecom.body.msgtype, "markdown");
  assert.ok(String((wecom.body.markdown as { content: string }).content).includes("登录错误码规范.md"));

  const slack = buildChatBotRequest("slack", "https://hooks.slack.com/services/T1/B1/X1", msg);
  assert.ok(Array.isArray(slack.body.blocks));
  assert.ok(String(slack.body.text).includes("登录错误码规范.md"));
});

test("Chat bot CRUD, test delivery, platform error detection, event dispatch, privacy, and human_only guard", async () => {
  const srv = await startTestServer({ allowPrivateWebhooks: true });
  const botReceiver = await startMockBotReceiver();
  try {
    // 1. Register admin user via public signup
    const regRes = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: "Admin Willer",
        email: "willer@example.com",
        password: "password1234",
        workspaceName: "Launch WS",
        includeStarterWorkflow: true,
      }),
    });
    assert.equal(regRes.status, 201);
    const regData = (await regRes.json()) as {
      sessionToken: string;
      user: { member: { id: string } };
      project: { id: string };
    };
    const memberId = regData.user.member.id;
    const adminHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${regData.sessionToken}`,
    };
    const projectId = regData.project.id;

    // Register a personal agent token to verify human_only guard on chat-bots & simulate-handoff
    const agRes = await fetch(`${srv.baseUrl}/api/v1/agents`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        name: "Willer Codex",
        ownerMemberId: memberId,
        kind: "codex",
        transport: "mcp_http",
        autonomyCap: "L3_AUTONOMOUS",
        presence: "online",
      }),
    });
    assert.equal(agRes.status, 201);
    const agData = (await agRes.json()) as { agent: { id: string; token: string } };
    const agentHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${agData.agent.token}`,
      "X-Rossy-Agent-Id": agData.agent.id,
    };

    // Agent cannot create chat bots or trigger simulation (403 human_only)
    const agentBotAttempt = await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/chat-bots`, {
      method: "POST",
      headers: agentHeaders,
      body: JSON.stringify({
        platform: "feishu",
        name: "Rogue Bot",
        webhookUrl: botReceiver.url,
      }),
    });
    assert.equal(agentBotAttempt.status, 403);

    const agentSimAttempt = await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/simulate-handoff`, {
      method: "POST",
      headers: agentHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(agentSimAttempt.status, 403);

    // 2. Admin creates Feishu bot channel with signing secret
    const createBotRes = await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/chat-bots`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        platform: "feishu",
        name: "研发飞书群",
        webhookUrl: botReceiver.url,
        secret: "top-secret-feishu",
        events: ["request.created", "artifact.handoff_delivered", "graph_changeset.proposed"],
      }),
    });
    assert.equal(createBotRes.status, 201);
    const createdBot = (await createBotRes.json()) as {
      channel: { id: string; hasSecret: boolean; webhookUrl: string };
    };
    assert.equal(createdBot.channel.hasSecret, true);
    assert.equal("secret" in createdBot.channel, false);

    // 3. Test delivery succeeds and sends signed Feishu card
    const testOkRes = await fetch(
      `${srv.baseUrl}/api/v1/projects/${projectId}/chat-bots/${createdBot.channel.id}/test`,
      { method: "POST", headers: adminHeaders, body: JSON.stringify({}) },
    );
    assert.equal(testOkRes.status, 200);
    const testOkBody = (await testOkRes.json()) as { ok: boolean };
    assert.equal(testOkBody.ok, true);
    assert.equal(botReceiver.received.length, 1);
    assert.equal(botReceiver.received[0]?.body.msg_type, "interactive");
    assert.ok(typeof botReceiver.received[0]?.body.sign === "string");

    // 4. Platform fake-200 error (Feishu code !== 0) is caught as 502 error
    botReceiver.setNextResponse(200, { code: 19021, msg: "sign match fail" });
    const testErrRes = await fetch(
      `${srv.baseUrl}/api/v1/projects/${projectId}/chat-bots/${createdBot.channel.id}/test`,
      { method: "POST", headers: adminHeaders, body: JSON.stringify({}) },
    );
    assert.equal(testErrRes.status, 502);
    const testErrBody = (await testErrRes.json()) as { ok: boolean; error: string };
    assert.equal(testErrBody.ok, false);
    assert.ok(testErrBody.error.includes("19021"));

    // Reset mock receiver to healthy
    botReceiver.setNextResponse(200, { code: 0, msg: "success" });

    // 5. Real project request triggers chat bot notification automatically
    const snapRes = await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/snapshot`, {
      headers: adminHeaders,
    });
    const snap = (await snapRes.json()) as { nodes: Array<{ id: string }> };
    const realNodeId = snap.nodes[0]!.id;

    const prevCount = botReceiver.received.length;
    const reqRes = await fetch(`${srv.baseUrl}/api/v1/nodes/${realNodeId}/requests`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        body: "请协助确认支付回调幂等字段",
        blocking: true,
        targetMemberIds: [memberId],
      }),
    });
    assert.equal(reqRes.status, 201);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(botReceiver.received.length, prevCount + 1);

    // 6. Delete bot channel cleanly
    const delRes = await fetch(
      `${srv.baseUrl}/api/v1/projects/${projectId}/chat-bots/${createdBot.channel.id}`,
      { method: "DELETE", headers: adminHeaders },
    );
    assert.equal(delRes.status, 200);
  } finally {
    await botReceiver.close();
    await srv.close();
  }
});

test("Solo simulated teammate handoff creates consent dispatch + ghost changeset without spamming bots, and wipes cleanly", async () => {
  const srv = await startTestServer({ allowPrivateWebhooks: true });
  const botReceiver = await startMockBotReceiver();
  try {
    const regRes = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: "Solo Founder",
        email: "solo@example.com",
        password: "password1234",
        workspaceName: "Solo WS",
        includeStarterWorkflow: true,
      }),
    });
    assert.equal(regRes.status, 201);
    const regData = (await regRes.json()) as {
      sessionToken: string;
      user: { member: { id: string } };
      project: { id: string };
    };
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${regData.sessionToken}`,
    };
    const projectId = regData.project.id;

    // Configure a real chat bot to verify simulation does NOT spam team chat!
    const botRes = await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/chat-bots`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        platform: "slack",
        name: "Team Slack",
        webhookUrl: botReceiver.url,
      }),
    });
    assert.equal(botRes.status, 201);

    // Trigger simulation
    const simRes = await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/simulate-handoff`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(simRes.status, 201);
    const sim = (await simRes.json()) as {
      upstreamNodeId: string;
      downstreamNodeId: string;
      artifactId: string;
      dispatchId?: string;
      changeSetId?: string;
      demoMemberId: string;
    };
    assert.ok(sim.upstreamNodeId.startsWith("node_sim_up_"));
    assert.ok(sim.downstreamNodeId.startsWith("node_sim_down_"));
    assert.ok(sim.dispatchId, "simulation should enqueue awaiting_consent dispatch");
    assert.ok(sim.changeSetId, "simulation should propose pending Ghost GraphChangeSet");

    // Ensure simulation did NOT spam real Slack channel
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(botReceiver.received.length, 0);

    // Snapshot reflects demo nodes, dispatch, pending changeset, and virtual teammate
    const snap1 = (await (
      await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/snapshot`, { headers })
    ).json()) as {
      nodes: Array<{ id: string }>;
      members: Array<{ id: string }>;
      agentDispatches: Array<{ id: string; status: string }>;
      pendingGraphChangeSets: Array<{ id: string }>;
    };
    assert.ok(snap1.nodes.some((n) => n.id === sim.upstreamNodeId));
    assert.ok(snap1.nodes.some((n) => n.id === sim.downstreamNodeId));
    assert.ok(snap1.members.some((m) => m.id === sim.demoMemberId));
    assert.ok(
      snap1.agentDispatches.some(
        (d) => d.id === sim.dispatchId && d.status === "awaiting_consent",
      ),
    );
    assert.ok(snap1.pendingGraphChangeSets.some((cs) => cs.id === sim.changeSetId));

    // Re-running simulation cleans old sim nodes first (no duplicates!)
    const sim2Res = await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/simulate-handoff`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(sim2Res.status, 201);
    const sim2 = (await sim2Res.json()) as { upstreamNodeId: string; downstreamNodeId: string };
    assert.ok(sim2.upstreamNodeId.startsWith("node_sim_up_"));
    assert.notEqual(sim2.upstreamNodeId, sim.upstreamNodeId);

    const snap2 = (await (
      await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/snapshot`, { headers })
    ).json()) as { nodes: Array<{ id: string }> };
    const simNodeCount = snap2.nodes.filter((n) => n.id.startsWith("node_sim_")).length;
    assert.equal(simNodeCount, 2);

    // One-click clear wipes all trace (nodes, dispatches, changesets, virtual teammate)
    const clearRes = await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/simulate-handoff`, {
      method: "DELETE",
      headers,
    });
    assert.equal(clearRes.status, 200);

    const snap3 = (await (
      await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/snapshot`, { headers })
    ).json()) as {
      nodes: Array<{ id: string }>;
      members: Array<{ id: string }>;
      agentDispatches: Array<{ id: string }>;
      pendingGraphChangeSets: Array<{ id: string }>;
    };
    assert.equal(snap3.nodes.filter((n) => n.id.startsWith("node_sim_")).length, 0);
    assert.equal(snap3.members.filter((m) => m.id.startsWith("m_sim_")).length, 0);
    assert.equal(snap3.pendingGraphChangeSets.length, 0);
  } finally {
    await botReceiver.close();
    await srv.close();
  }
});

test("Public invite preview validates code, reveals target workspace name, and flags revoked/missing codes", async () => {
  const srv = await startTestServer();
  try {
    const regRes = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: "林晨",
        email: "linchen@example.com",
        password: "password1234",
        workspaceName: "产品研发协作空间",
      }),
    });
    assert.equal(regRes.status, 201);
    const reg = (await regRes.json()) as {
      sessionToken: string;
      project: { id: string };
    };
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${reg.sessionToken}`,
    };

    const invRes = await fetch(`${srv.baseUrl}/api/v1/workspace/invites`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        role: "member",
        projectIds: [reg.project.id],
        maxUses: 5,
      }),
    });
    assert.equal(invRes.status, 201);
    const { invite } = (await invRes.json()) as { invite: { code: string } };

    // 1. Valid invite preview works unauthenticated
    const okRes = await fetch(
      `${srv.baseUrl}/api/v1/auth/invite-preview?code=${encodeURIComponent(invite.code)}`,
    );
    assert.equal(okRes.status, 200);
    const okData = (await okRes.json()) as {
      valid: boolean;
      code: string;
      workspaceName?: string;
      role?: string;
      projectCount?: number;
    };
    assert.equal(okData.valid, true);
    assert.equal(okData.code, invite.code);
    assert.equal(okData.workspaceName, "产品研发协作空间");
    assert.equal(okData.role, "member");
    assert.equal(okData.projectCount, 1);

    // 2. Unknown code returns valid=false
    const missRes = await fetch(`${srv.baseUrl}/api/v1/auth/invite-preview?code=INV-DOES-NOT-EXIST`);
    assert.equal(missRes.status, 200);
    const missData = (await missRes.json()) as { valid: boolean; reason?: string };
    assert.equal(missData.valid, false);
    assert.ok(missData.reason?.includes("未找到"));

    // 3. Revoked invite returns valid=false with revoked reason
    const revRes = await fetch(
      `${srv.baseUrl}/api/v1/workspace/invites/${encodeURIComponent(invite.code)}/revoke`,
      { method: "POST", headers },
    );
    assert.equal(revRes.status, 200);

    const afterRevRes = await fetch(
      `${srv.baseUrl}/api/v1/auth/invite-preview?code=${encodeURIComponent(invite.code)}`,
    );
    assert.equal(afterRevRes.status, 200);
    const afterRevData = (await afterRevRes.json()) as { valid: boolean; reason?: string };
    assert.equal(afterRevData.valid, false);
    assert.ok(afterRevData.reason?.includes("作废"));
  } finally {
    await srv.close();
  }
});

test("Project archive, unarchive, and hard delete clean simulated teammate data and enforce guards", async () => {
  const srv = await startTestServer();
  try {
    // 1. Public signup creates starter project
    const regRes = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: "测试者",
        email: "lifecycle@example.com",
        password: "password1234",
        workspaceName: "项目生命周期空间",
        includeStarterWorkflow: true,
      }),
    });
    assert.equal(regRes.status, 201);
    const reg = (await regRes.json()) as {
      sessionToken: string;
      user: { member: { id: string } };
      project: { id: string; name: string };
    };
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${reg.sessionToken}`,
    };
    const starterId = reg.project.id;

    // 2. Register an agent token to confirm human_only guard on archive & delete
    const agRes = await fetch(`${srv.baseUrl}/api/v1/agents`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "My Codex",
        ownerMemberId: reg.user.member.id,
        kind: "codex",
        transport: "mcp_http",
        autonomyCap: "L3_AUTONOMOUS",
        presence: "online",
      }),
    });
    assert.equal(agRes.status, 201);
    const { agent } = (await agRes.json()) as { agent: { id: string; token: string } };
    const agentHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${agent.token}`,
      "X-Rossy-Agent-Id": agent.id,
    };

    const agentArchiveAttempt = await fetch(
      `${srv.baseUrl}/api/v1/projects/${starterId}/archive`,
      { method: "POST", headers: agentHeaders, body: JSON.stringify({ archived: true }) },
    );
    assert.equal(agentArchiveAttempt.status, 403);

    const agentDeleteAttempt = await fetch(
      `${srv.baseUrl}/api/v1/projects/${starterId}`,
      { method: "DELETE", headers: agentHeaders },
    );
    assert.equal(agentDeleteAttempt.status, 403);

    // 3. Cannot archive or delete the only active project in workspace (400)
    const soloArchive = await fetch(
      `${srv.baseUrl}/api/v1/projects/${starterId}/archive`,
      { method: "POST", headers, body: JSON.stringify({ archived: true }) },
    );
    assert.equal(soloArchive.status, 400);

    const soloDelete = await fetch(
      `${srv.baseUrl}/api/v1/projects/${starterId}`,
      { method: "DELETE", headers },
    );
    assert.equal(soloDelete.status, 400);

    // 4. Run simulation drill inside starter project (creates virtual teammate + sim nodes)
    const simRes = await fetch(
      `${srv.baseUrl}/api/v1/projects/${starterId}/simulate-handoff`,
      { method: "POST", headers, body: JSON.stringify({}) },
    );
    assert.equal(simRes.status, 201);

    // 5. Create a real formal project
    const newProjRes = await fetch(`${srv.baseUrl}/api/v1/projects`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "正式研发项目",
        description: "新手毕业后创建的第一个正式项目",
        defaultTrack: "engineering",
      }),
    });
    assert.equal(newProjRes.status, 201);
    const { project: formalProject } = (await newProjRes.json()) as {
      project: { id: string; name: string };
    };

    // 6. Archive starter project: hidden from default list, visible with includeArchived=true, and demo teammate removed
    const archRes = await fetch(
      `${srv.baseUrl}/api/v1/projects/${starterId}/archive`,
      { method: "POST", headers, body: JSON.stringify({ archived: true }) },
    );
    assert.equal(archRes.status, 200);
    const { project: archivedStarter } = (await archRes.json()) as {
      project: { id: string; archivedAt?: string };
    };
    assert.ok(archivedStarter.archivedAt);

    const activeListRes = await fetch(`${srv.baseUrl}/api/v1/projects`, { headers });
    const activeList = (await activeListRes.json()) as { projects: Array<{ id: string }> };
    assert.deepEqual(
      activeList.projects.map((p) => p.id),
      [formalProject.id],
    );

    const allListRes = await fetch(
      `${srv.baseUrl}/api/v1/projects?includeArchived=true`,
      { headers },
    );
    const allList = (await allListRes.json()) as {
      projects: Array<{ id: string; archivedAt?: string }>;
    };
    assert.equal(allList.projects.length, 2);
    assert.ok(allList.projects.find((p) => p.id === starterId)?.archivedAt);

    // Demo teammate was automatically swept when archiving starter project
    const wsRes = await fetch(`${srv.baseUrl}/api/v1/workspace`, { headers });
    const wsData = (await wsRes.json()) as { members: Array<{ id: string }> };
    assert.equal(wsData.members.some((m) => m.id.startsWith("m_sim_")), false);

    // 7. Restore (unarchive) starter project
    const restoreRes = await fetch(
      `${srv.baseUrl}/api/v1/projects/${starterId}/archive`,
      { method: "POST", headers, body: JSON.stringify({ archived: false }) },
    );
    assert.equal(restoreRes.status, 200);
    const restoredListRes = await fetch(`${srv.baseUrl}/api/v1/projects`, { headers });
    const restoredList = (await restoredListRes.json()) as { projects: Array<{ id: string }> };
    assert.equal(restoredList.projects.length, 2);

    // 8. Hard-delete starter project cleanly cascades all nodes and disappears from includeArchived=true
    const delRes = await fetch(`${srv.baseUrl}/api/v1/projects/${starterId}`, {
      method: "DELETE",
      headers,
    });
    assert.equal(delRes.status, 200);
    const delBody = (await delRes.json()) as { deletedProjectId: string; removedNodeIds: string[] };
    assert.equal(delBody.deletedProjectId, starterId);
    assert.ok(delBody.removedNodeIds.length >= 1);

    const finalListRes = await fetch(
      `${srv.baseUrl}/api/v1/projects?includeArchived=true`,
      { headers },
    );
    const finalList = (await finalListRes.json()) as { projects: Array<{ id: string }> };
    assert.deepEqual(
      finalList.projects.map((p) => p.id),
      [formalProject.id],
    );
  } finally {
    await srv.close();
  }
});

test("simulate-handoff preserves workspace-open visibility (memberIds: []) and explicit allowlists for all teammates", async () => {
  const srv = await startTestServer();
  try {
    // 1. Alice registers workspace (initial project is workspace-open: memberIds = [])
    const regRes = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: "Alice",
        email: "alice-sim@example.com",
        password: "password1234",
        workspaceName: "多人演练空间",
      }),
    });
    assert.equal(regRes.status, 201);
    const aliceReg = (await regRes.json()) as {
      sessionToken: string;
      user: { member: { id: string } };
      project: { id: string };
    };
    const aliceHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${aliceReg.sessionToken}`,
    };

    // Invite Bob & Carol
    const invRes = await fetch(`${srv.baseUrl}/api/v1/workspace/invites`, {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({ role: "member", maxUses: 5, expiresInHours: 24 }),
    });
    assert.equal(invRes.status, 201);
    const invCode = ((await invRes.json()) as { invite: { code: string } }).invite.code;

    const bobJoin = (await (
      await fetch(`${srv.baseUrl}/api/v1/auth/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inviteCode: invCode,
          displayName: "Bob",
          email: "bob-sim@example.com",
          password: "password1234",
        }),
      })
    ).json()) as { sessionToken: string; user: { member: { id: string } } };
    const carolJoin = (await (
      await fetch(`${srv.baseUrl}/api/v1/auth/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inviteCode: invCode,
          displayName: "Carol",
          email: "carol-sim@example.com",
          password: "password1234",
        }),
      })
    ).json()) as { sessionToken: string; user: { member: { id: string } } };

    const bobHeaders = { Authorization: `Bearer ${bobJoin.sessionToken}` };
    const carolHeaders = { Authorization: `Bearer ${carolJoin.sessionToken}` };

    // 2. Workspace-open project (memberIds: []): Alice runs & clears simulate-handoff -> Bob & Carol NEVER get 403!
    const openProjId = aliceReg.project.id;
    const simOpen = await fetch(`${srv.baseUrl}/api/v1/projects/${openProjId}/simulate-handoff`, {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(simOpen.status, 201);

    const bobDuringOpen = await fetch(`${srv.baseUrl}/api/v1/projects/${openProjId}/snapshot`, {
      headers: bobHeaders,
    });
    assert.equal(bobDuringOpen.status, 200);
    const carolDuringOpen = await fetch(`${srv.baseUrl}/api/v1/projects/${openProjId}/snapshot`, {
      headers: carolHeaders,
    });
    assert.equal(carolDuringOpen.status, 200);

    const clearOpen = await fetch(`${srv.baseUrl}/api/v1/projects/${openProjId}/simulate-handoff`, {
      method: "DELETE",
      headers: aliceHeaders,
    });
    assert.equal(clearOpen.status, 200);

    const bobAfterOpen = await fetch(`${srv.baseUrl}/api/v1/projects/${openProjId}/snapshot`, {
      headers: bobHeaders,
    });
    assert.equal(bobAfterOpen.status, 200);
    const carolAfterOpen = await fetch(`${srv.baseUrl}/api/v1/projects/${openProjId}/snapshot`, {
      headers: carolHeaders,
    });
    assert.equal(carolAfterOpen.status, 200);

    // 3. Explicit allowlist project (memberIds: [alice, bob]): Bob keeps access, Carol stays 403, demoMember cleaned on clear
    const privProjRes = await fetch(`${srv.baseUrl}/api/v1/projects`, {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({
        name: "白名单专属项目",
        memberIds: [aliceReg.user.member.id, bobJoin.user.member.id],
      }),
    });
    assert.equal(privProjRes.status, 201);
    const privProjId = ((await privProjRes.json()) as { project: { id: string } }).project.id;

    const simPriv = await fetch(`${srv.baseUrl}/api/v1/projects/${privProjId}/simulate-handoff`, {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(simPriv.status, 201);
    assert.equal(
      (await fetch(`${srv.baseUrl}/api/v1/projects/${privProjId}/snapshot`, { headers: bobHeaders })).status,
      200,
    );
    assert.equal(
      (await fetch(`${srv.baseUrl}/api/v1/projects/${privProjId}/snapshot`, { headers: carolHeaders })).status,
      403,
    );

    const clearPriv = await fetch(`${srv.baseUrl}/api/v1/projects/${privProjId}/simulate-handoff`, {
      method: "DELETE",
      headers: aliceHeaders,
    });
    assert.equal(clearPriv.status, 200);
    assert.equal(
      (await fetch(`${srv.baseUrl}/api/v1/projects/${privProjId}/snapshot`, { headers: bobHeaders })).status,
      200,
    );
    assert.equal(
      (await fetch(`${srv.baseUrl}/api/v1/projects/${privProjId}/snapshot`, { headers: carolHeaders })).status,
      403,
    );
  } finally {
    await srv.close();
  }
});

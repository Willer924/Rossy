import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { DEMO_DEFAULT_PASSWORD, seedDemoDataIfEmpty } from "../src/seed.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

async function startStrictServer(options?: { publicSignupEnabled?: boolean; seedDemo?: boolean }) {
  const store = new RossyStore(":memory:");
  if (options?.seedDemo !== false) {
    seedDemoDataIfEmpty(store);
  }
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    ...(options?.publicSignupEnabled ? { publicSignupEnabled: true } : {}),
  });
  const server = createRossyHttpServer(service, { disableRateLimit: true, webDistDir: null });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const close = async () => {
    service.dispose();
    realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  };
  return { baseUrl, store, service, close };
}

async function login(baseUrl: string, email: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: DEMO_DEFAULT_PASSWORD }),
  });
  assert.equal(res.status, 200);
  const data = (await res.json()) as { sessionToken: string };
  return data.sessionToken;
}

test("F16: POST /api/v1/nodes with initialRequest creates node + request atomically", async () => {
  const { baseUrl, store, close } = await startStrictServer();
  try {
    const bobToken = await login(baseUrl, "bob@rossy.local");
    const res = await fetch(`${baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bobToken}`,
      },
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "原子创建测试节点",
        description: "附带首条请求",
        track: "general",
        priority: "P1",
        dependsOn: [],
        ownerMemberIds: ["m_alice"],
        initialRequest: {
          body: "请确认新版原子创建请求生效",
          targetMemberIds: ["m_alice"],
          blocking: true,
        },
      }),
    });
    assert.equal(res.status, 201);
    const data = (await res.json()) as {
      node: { id: string; title: string };
      initialRequest?: { id: string; body: string; request?: { blocking: boolean } };
    };
    assert.ok(data.node.id);
    assert.equal(data.initialRequest?.body, "请确认新版原子创建请求生效");
    assert.equal(data.initialRequest?.request?.blocking, true);

    const items = store.listThreadItemsForNode(data.node.id);
    assert.equal(items.length, 1);
    assert.equal(items[0]?.kind, "request");
  } finally {
    await close();
  }
});

test("F20: worktree.conflict_detected SSE event carries structured conflict details", async () => {
  const { baseUrl, close } = await startStrictServer();
  try {
    const bobToken = await login(baseUrl, "bob@rossy.local");
    const aliceToken = await login(baseUrl, "alice@rossy.local");

    const ticketRes = await fetch(`${baseUrl}/api/v1/events/ticket`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bobToken}`,
      },
      body: JSON.stringify({ projectId: "proj_rossy_q1" }),
    });
    assert.equal(ticketRes.status, 200);
    const { ticket } = (await ticketRes.json()) as { ticket: string };

    const controller = new AbortController();
    const sseRes = await fetch(
      `${baseUrl}/api/v1/events?projectId=proj_rossy_q1&ticket=${encodeURIComponent(ticket)}`,
      { signal: controller.signal },
    );
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    // Trigger a fresh conflict on a new shared file
    const wtRes = await fetch(`${baseUrl}/api/v1/worktrees`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({
        nodeId: "n_ui",
        repoName: "rossy-core",
        branch: "feat/timeout-modal",
        worktreePath: "/tmp/wt-alice",
        changedFiles: ["packages/protocol/src/types.ts", "apps/desktop/src/App.tsx"],
        testStatus: "passing",
      }),
    });
    assert.equal(wtRes.status, 200);

    let buffer = "";
    let foundConflictPayload: Record<string, unknown> | null = null;
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !foundConflictPayload) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const blk of blocks) {
        if (blk.includes("event: worktree.conflict_detected")) {
          const dataLine = blk.split("\n").find((l) => l.startsWith("data: "));
          if (dataLine) {
            foundConflictPayload = JSON.parse(dataLine.slice(6)) as Record<string, unknown>;
          }
        }
      }
    }
    controller.abort();

    assert.ok(foundConflictPayload, "expected worktree.conflict_detected SSE payload");
    const conflicts = foundConflictPayload!.conflicts as Array<{
      repoName: string;
      filePath: string;
      participants: Array<{ memberId: string }>;
    }>;
    assert.ok(Array.isArray(conflicts) && conflicts.length >= 1);
    assert.equal(conflicts[0]?.filePath, "packages/protocol/src/types.ts");
    assert.ok(conflicts[0]!.participants.length >= 2);
  } finally {
    await close();
  }
});

test("P1 Artifacts: cloud links, file uploads, XSS guard, group_only isolation & delete", async () => {
  const { baseUrl, close } = await startStrictServer();
  try {
    const bobToken = await login(baseUrl, "bob@rossy.local"); // admin + in grp_auth_sync
    const zhouToken = await login(baseUrl, "zhou@rossy.local"); // member NOT in grp_auth_sync

    // 1. Cloud doc link auto-detects provider
    const linkRes = await fetch(`${baseUrl}/api/v1/nodes/n_prd/artifacts`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bobToken}`,
      },
      body: JSON.stringify({
        mode: "link",
        title: "飞书评审纪要",
        uri: "https://myteam.feishu.cn/docx/abc123",
      }),
    });
    assert.equal(linkRes.status, 201);
    const linkData = (await linkRes.json()) as {
      artifact: { id: string; provider: string; uri: string };
    };
    assert.equal(linkData.artifact.provider, "feishu");

    // 2. Reject dangerous HTML / SVG uploads & javascript: links (XSS guard)
    const badFileRes = await fetch(`${baseUrl}/api/v1/nodes/n_prd/artifacts`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bobToken}`,
      },
      body: JSON.stringify({
        mode: "file",
        title: "evil.svg",
        fileName: "evil.svg",
        contentBase64: Buffer.from("<svg onload=alert(1)></svg>").toString("base64"),
      }),
    });
    assert.equal(badFileRes.status, 400);

    const badLinkRes = await fetch(`${baseUrl}/api/v1/nodes/n_prd/artifacts`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bobToken}`,
      },
      body: JSON.stringify({
        mode: "link",
        title: "bad",
        uri: "javascript:alert(1)",
      }),
    });
    assert.equal(badLinkRes.status, 400);

    // 3. Create a group_only node (grp_auth_sync) and attach a CSV deliverable
    const privateNodeRes = await fetch(`${baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bobToken}`,
      },
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "鉴权组内部压测表",
        description: "仅组内可见",
        track: "general",
        dependsOn: [],
        ownerMemberIds: ["m_bob"],
        groupIds: ["grp_auth_sync"],
        groupVisibility: "group_only",
      }),
    });
    assert.equal(privateNodeRes.status, 201);
    const { node: privNode } = (await privateNodeRes.json()) as { node: { id: string } };

    const csvText = "接口,P99延迟\n/auth/refresh,18ms\n/auth/login,42ms";
    const uploadRes = await fetch(`${baseUrl}/api/v1/nodes/${privNode.id}/artifacts`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bobToken}`,
      },
      body: JSON.stringify({
        mode: "file",
        title: "压测指标.csv",
        fileName: "metrics.csv",
        contentBase64: Buffer.from(csvText, "utf8").toString("base64"),
      }),
    });
    assert.equal(uploadRes.status, 201);
    const { artifact: csvArt } = (await uploadRes.json()) as {
      artifact: { id: string; uri: string; previewText?: string; kind: string };
    };
    assert.equal(csvArt.kind, "sheet");
    assert.ok(csvArt.previewText?.includes("/auth/refresh"));

    // 4. Bob (authorized) reads binary content with nosniff; Zhou (outside group) gets 403!
    const bobGet = await fetch(`${baseUrl}${csvArt.uri}`, {
      headers: { authorization: `Bearer ${bobToken}` },
    });
    assert.equal(bobGet.status, 200);
    assert.equal(bobGet.headers.get("x-content-type-options"), "nosniff");
    assert.equal(await bobGet.text(), csvText);

    const zhouGet = await fetch(`${baseUrl}${csvArt.uri}`, {
      headers: { authorization: `Bearer ${zhouToken}` },
    });
    assert.equal(zhouGet.status, 403);

    // 5. Delete artifact cleans up metadata and stored blob
    const delRes = await fetch(`${baseUrl}/api/v1/nodes/${privNode.id}/artifacts/${csvArt.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${bobToken}` },
    });
    assert.equal(delRes.status, 200);

    const afterDel = await fetch(`${baseUrl}${csvArt.uri}`, {
      headers: { authorization: `Bearer ${bobToken}` },
    });
    assert.equal(afterDel.status, 404);
  } finally {
    await close();
  }
});

test("AI Document Handoff Loop: MCP publish -> version bump -> upstream routing -> paginated read -> ack -> group_only guard", async () => {
  const { baseUrl, close } = await startStrictServer();
  try {
    const aliceToken = await login(baseUrl, "alice@rossy.local");
    const bobToken = await login(baseUrl, "bob@rossy.local");
    const zhouToken = await login(baseUrl, "zhou@rossy.local");

    // 1. Create upstream (Alice) and downstream (Bob depends on upstream)
    const upRes = await fetch(`${baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "确认登录错误码规范",
        description: "上游文档输出",
        track: "general",
        priority: "P1",
        dependsOn: [],
        ownerMemberIds: ["m_alice"],
      }),
    });
    assert.equal(upRes.status, 201);
    const { node: upNode } = (await upRes.json()) as { node: { id: string } };

    const downRes = await fetch(`${baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "联调登录接口与错误码处理",
        description: "承接上游规范",
        track: "engineering",
        priority: "P1",
        dependsOn: [upNode.id],
        ownerMemberIds: ["m_bob"],
      }),
    });
    assert.equal(downRes.status, 201);
    const { node: downNode } = (await downRes.json()) as { node: { id: string } };

    // 2. Register personal agents for Alice (upstream) and Bob (downstream)
    const regAliceAgent = await fetch(`${baseUrl}/api/v1/agents`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ kind: "workbuddy", name: "Alice WorkBuddy", transport: "mcp_http" }),
    });
    assert.equal(regAliceAgent.status, 201);
    const aliceAgent = (await regAliceAgent.json()) as {
      agent: { id: string; token: string };
    };

    const regBobAgent = await fetch(`${baseUrl}/api/v1/agents`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({ kind: "codex", name: "Bob Codex", transport: "mcp_http" }),
    });
    assert.equal(regBobAgent.status, 201);
    const bobAgent = (await regBobAgent.json()) as {
      agent: { id: string; token: string };
    };

    async function callMcp(token: string, agentId: string, method: string, params: Record<string, unknown>) {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: `Bearer ${token}`,
          "x-rossy-agent-id": agentId,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const json = (await res.json()) as {
        result?: { content?: Array<{ text: string }>; contents?: Array<{ text: string }>; isError?: boolean };
        error?: { message: string };
      };
      return { status: res.status, json };
    }

    // 3. Alice's Agent publishes v1 Markdown handoff doc via rossy_publish_artifact
    const v1Markdown = [
      "# 登录错误码规范 v1",
      "",
      "| 错误码 | 文案 |",
      "| --- | --- |",
      "| INVALID_CREDENTIALS | 账号或密码错误 |",
      "",
      "详见后续补充。",
    ].join("\n");
    const pubV1 = await callMcp(aliceAgent.agent.token, aliceAgent.agent.id, "tools/call", {
      name: "rossy_publish_artifact",
      arguments: {
        nodeId: upNode.id,
        mode: "markdown",
        title: "登录错误码规范.md",
        logicalKey: "login-errors.md",
        summary: "约定统一返回 INVALID_CREDENTIALS 错误码。",
        content: v1Markdown,
        role: "handoff",
      },
    });
    assert.equal(pubV1.status, 200);
    assert.notEqual(pubV1.json.result?.isError, true);
    const pubV1Data = JSON.parse(pubV1.json.result!.content![0]!.text) as {
      status: string;
      artifact: { id: string; version: number; logicalKey: string };
      downstreamNodeIds: string[];
    };
    assert.equal(pubV1Data.status, "delivered");
    assert.equal(pubV1Data.artifact.version, 1);
    assert.ok(pubV1Data.downstreamNodeIds.includes(downNode.id));

    // 4. Bob's Agent sees upstreamHandoffArtifacts automatically in graph context & node context resource
    const ctxCall = await callMcp(bobAgent.agent.token, bobAgent.agent.id, "tools/call", {
      name: "rossy_get_graph_context",
      arguments: { projectId: "proj_rossy_q1", focusNodeId: downNode.id },
    });
    const ctxData = JSON.parse(ctxCall.json.result!.content![0]!.text) as {
      nodes: Array<{
        id: string;
        upstreamHandoffArtifacts: Array<{
          artifactId: string;
          version: number;
          readableViaMcp: boolean;
          summary: string;
        }>;
      }>;
    };
    const downCtx = ctxData.nodes.find((n) => n.id === downNode.id);
    assert.ok(downCtx);
    assert.equal(downCtx.upstreamHandoffArtifacts.length, 1);
    assert.equal(downCtx.upstreamHandoffArtifacts[0]?.artifactId, pubV1Data.artifact.id);
    assert.equal(downCtx.upstreamHandoffArtifacts[0]?.readableViaMcp, true);

    const resRead = await callMcp(bobAgent.agent.token, bobAgent.agent.id, "resources/read", {
      uri: `rossy://nodes/${downNode.id}/context`,
    });
    const nodeResData = JSON.parse(resRead.json.result!.contents![0]!.text) as {
      upstreamHandoffArtifacts: Array<{ artifactId: string }>;
    };
    assert.equal(nodeResData.upstreamHandoffArtifacts[0]?.artifactId, pubV1Data.artifact.id);

    // 5. Consent-First 403 gate: BEFORE Bob approves, Bob's Agent is blocked from reading full content via MCP or REST
    const blockedRead = await callMcp(bobAgent.agent.token, bobAgent.agent.id, "tools/call", {
      name: "rossy_read_artifact",
      arguments: { artifactId: pubV1Data.artifact.id, offsetChars: 0, maxChars: 256 },
    });
    assert.equal(blockedRead.json.result?.isError, true);
    assert.match(blockedRead.json.result?.content?.[0]?.text ?? "", /403|同意/);

    const blockedRawBlob = await fetch(
      `${baseUrl}/api/v1/artifacts/${pubV1Data.artifact.id}/content`,
      {
        headers: {
          authorization: `Bearer ${bobAgent.agent.token}`,
          "x-rossy-agent-id": bobAgent.agent.id,
        },
      },
    );
    assert.equal(blockedRawBlob.status, 403);

    // Bob approves handoff to his Agent -> now Bob's Agent reads full Markdown content via rossy_read_artifact
    const approveArtRes = await fetch(
      `${baseUrl}/api/v1/nodes/${upNode.id}/artifacts/${pubV1Data.artifact.id}/dispatch-agent`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${bobToken}` },
        body: JSON.stringify({ targetNodeId: downNode.id, grant: {agentId: bobAgent.agent.id, purpose: "collaboration"} }),
      },
    );
    assert.equal(approveArtRes.status, 200);

    const readFull = await callMcp(bobAgent.agent.token, bobAgent.agent.id, "tools/call", {
      name: "rossy_read_artifact",
      arguments: { artifactId: pubV1Data.artifact.id, offsetChars: 0, maxChars: 256 },
    });
    assert.notEqual(readFull.json.result?.isError, true);
    const readData = JSON.parse(readFull.json.result!.content![0]!.text) as {
      readable: boolean;
      version: number;
      content: string;
      hasMore: boolean;
    };
    assert.equal(readData.readable, true);
    assert.equal(readData.version, 1);
    assert.equal(readData.hasMore, false);
    assert.ok(readData.content.includes("INVALID_CREDENTIALS"));

    // 6. Bob acknowledges v1 -> Alice publishes v2 -> Bob sees v2 unacked with priorAcknowledgedVersion = 1
    const ackRes = await fetch(
      `${baseUrl}/api/v1/nodes/${upNode.id}/artifacts/${pubV1Data.artifact.id}/ack`,
      { method: "POST", headers: { authorization: `Bearer ${bobToken}` } },
    );
    assert.equal(ackRes.status, 200);

    const pubV2 = await callMcp(aliceAgent.agent.token, aliceAgent.agent.id, "tools/call", {
      name: "rossy_publish_artifact",
      arguments: {
        nodeId: upNode.id,
        mode: "markdown",
        title: "登录错误码规范.md",
        logicalKey: "login-errors.md",
        summary: "v2 新增 RATE_LIMITED 限流提示。",
        content: `${v1Markdown}\n| RATE_LIMITED | 请求过于频繁 |\n`,
        role: "handoff",
      },
    });
    const pubV2Data = JSON.parse(pubV2.json.result!.content![0]!.text) as {
      artifact: { id: string; version: number };
    };
    assert.equal(pubV2Data.artifact.version, 2);

    const feedRes = await callMcp(bobAgent.agent.token, bobAgent.agent.id, "tools/call", {
      name: "rossy_read_feed",
      arguments: { projectId: "proj_rossy_q1", nodeId: downNode.id },
    });
    const feedData = JSON.parse(feedRes.json.result!.content![0]!.text) as {
      upstreamHandoffArtifacts: Array<{
        artifactId: string;
        version: number;
        acknowledgedByViewer: boolean;
        priorAcknowledgedVersion: number | null;
      }>;
    };
    assert.equal(feedData.upstreamHandoffArtifacts.length, 1);
    assert.equal(feedData.upstreamHandoffArtifacts[0]?.artifactId, pubV2Data.artifact.id);
    assert.equal(feedData.upstreamHandoffArtifacts[0]?.version, 2);
    assert.equal(feedData.upstreamHandoffArtifacts[0]?.acknowledgedByViewer, false);
    assert.equal(feedData.upstreamHandoffArtifacts[0]?.priorAcknowledgedVersion, 1);

    // 7. group_only privacy guard: Zhou cannot read private group artifact via rossy_read_artifact
    const privRes = await fetch(`${baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "仅小组可见内部方案",
        description: "保密",
        track: "general",
        dependsOn: [],
        ownerMemberIds: ["m_bob"],
        groupIds: ["grp_auth_sync"],
        groupVisibility: "group_only",
      }),
    });
    const { node: privNode } = (await privRes.json()) as { node: { id: string } };
    const pubPriv = await callMcp(bobAgent.agent.token, bobAgent.agent.id, "tools/call", {
      name: "rossy_publish_artifact",
      arguments: {
        nodeId: privNode.id,
        mode: "markdown",
        title: "机密交接.md",
        content: "# 机密正文\n禁止组外读取",
      },
    });
    const privArtId = (JSON.parse(pubPriv.json.result!.content![0]!.text) as { artifact: { id: string } }).artifact.id;

    const regZhouAgent = await fetch(`${baseUrl}/api/v1/agents`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${zhouToken}` },
      body: JSON.stringify({ kind: "workbuddy", name: "Zhou Agent", transport: "mcp_http" }),
    });
    const zhouAgent = (await regZhouAgent.json()) as { agent: { id: string; token: string } };
    const zhouRead = await callMcp(zhouAgent.agent.token, zhouAgent.agent.id, "tools/call", {
      name: "rossy_read_artifact",
      arguments: { artifactId: privArtId },
    });
    assert.equal(zhouRead.json.result?.isError, true);

    // 8. Clean deliverable-request auto-materialized node title strips @mention & trailing punctuation
    const blockReqRes = await fetch(`${baseUrl}/api/v1/nodes/${downNode.id}/requests`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({
        authorMemberId: "m_bob",
        body: "@周敏 请确认灰度发布时间窗口，",
        targetMemberIds: ["m_zhou"],
        intent: "deliver",
        blocking: true,
        priority: "P1",
      }),
    });
    assert.equal(blockReqRes.status, 201);
    const snapRes = await fetch(`${baseUrl}/api/v1/projects/proj_rossy_q1/snapshot?viewerMemberId=m_bob`, {
      headers: { authorization: `Bearer ${bobToken}` },
    });
    const snap = (await snapRes.json()) as { nodes: Array<{ title: string; pendingOwnerMemberIds?: string[] }> };
    const createdMat = snap.nodes.find((n) => (n.pendingOwnerMemberIds ?? []).includes("m_zhou"));
    assert.ok(createdMat);
    assert.equal(createdMat.title, "请确认灰度发布时间窗口");
  } finally {
    await close();
  }
});

test("Consent-first handoff dispatch: awaiting_consent hides body, approval delivers via Antigravity/Codex/WorkBuddy hook, and marks read receipt", async () => {
  const { baseUrl, close } = await startStrictServer();
  try {
    const aliceToken = await login(baseUrl, "alice@rossy.local"); // sender (User A)
    const bobToken = await login(baseUrl, "bob@rossy.local"); // recipient (User B)

    const regBobAgent = await fetch(`${baseUrl}/api/v1/agents`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({ kind: "workbuddy", name: "Bob WorkBuddy", transport: "mcp_http" }),
    });
    const bobAgent = (await regBobAgent.json()) as { agent: { id: string; token: string } };

    // Create upstream (Alice) -> downstream (Bob)
    const upRes = await fetch(`${baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "上游契约文档节点",
        description: "Alice 写规范",
        track: "general",
        dependsOn: [],
        ownerMemberIds: ["m_alice"],
      }),
    });
    const { node: upNode } = (await upRes.json()) as { node: { id: string } };

    const downRes = await fetch(`${baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "下游开发节点",
        description: "Bob 消费规范",
        track: "engineering",
        dependsOn: [upNode.id],
        ownerMemberIds: ["m_bob"],
      }),
    });
    const { node: downNode } = (await downRes.json()) as { node: { id: string } };

    // 1. Alice publishes handoff document -> automatically creates awaiting_consent dispatch for Bob
    const secretBody = "# 支付回调验签规范\nSECRET_HEADER: X-Rossy-Sig-256";
    const pubRes = await fetch(`${baseUrl}/api/v1/nodes/${upNode.id}/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({
        mode: "markdown",
        title: "支付回调验签规范.md",
        summary: "定义了回调验签 Header",
        content: secretBody,
        role: "handoff",
      }),
    });
    assert.equal(pubRes.status, 201);
    const { artifact } = (await pubRes.json()) as { artifact: { id: string } };

    // 2. BEFORE Bob consents: Agent hook poll MUST NOT receive full body!
    const prePoll = await fetch(`${baseUrl}/api/v1/mcp/agent-dispatches/pending`, {
      headers: {
        authorization: `Bearer ${bobAgent.agent.token}`,
        "x-rossy-agent-id": bobAgent.agent.id,
      },
    });
    assert.equal(prePoll.status, 200);
    const preData = (await prePoll.json()) as {
      approvedItems: Array<Record<string, unknown>>;
      awaitingConsentItems: Array<{ dispatchId: string; title: string; content?: unknown }>;
    };
    assert.equal(preData.approvedItems.length, 0);
    const awaiting = preData.awaitingConsentItems.find((i) => i.title === "支付回调验签规范.md");
    assert.ok(awaiting, "Expected awaiting_consent item for Bob");
    assert.equal(awaiting.content, undefined, "Must NEVER leak full document body before consent");

    // 3. Security: Agent token CANNOT self-approve (human_only -> 403)
    const selfApprove = await fetch(
      `${baseUrl}/api/v1/agent-dispatches/${awaiting.dispatchId}/approve`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bobAgent.agent.token}`,
          "x-rossy-agent-id": bobAgent.agent.id,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(selfApprove.status, 403);

    // 4. Security: Alice CANNOT approve Bob's dispatch (403)
    const crossApprove = await fetch(
      `${baseUrl}/api/v1/agent-dispatches/${awaiting.dispatchId}/approve`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({}),
      },
    );
    assert.equal(crossApprove.status, 403);

    // Bob has several Agents. A legacy card must not fan out a single consent to all of them.
    const ambiguous = await fetch(
      `${baseUrl}/api/v1/agent-dispatches/${awaiting.dispatchId}/approve`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${bobToken}` },
        body: JSON.stringify({}),
      },
    );
    assert.equal(ambiguous.status, 409);
    // 5. Bob consents in Rossy -> dispatch transitions to approved_for_agent (human acknowledgedBy remains decoupled!)
    const bobApprove = await fetch(
      `${baseUrl}/api/v1/agent-dispatches/${awaiting.dispatchId}/approve`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${bobToken}` },
        body: JSON.stringify({ grant: {agentId:bobAgent.agent.id, purpose:"collaboration"} }),
      },
    );
    assert.equal(bobApprove.status, 200);

    // 6. Real bundled rossy-hook.mjs subprocess for WorkBuddy pulls approved body AND writes read receipt!
    const repoRoot = new URL("../../../", import.meta.url);
    const bundledHookUrl = new URL("packages/mcp-server/dist/rossy-hook.mjs", repoRoot);
    const hookEntry = existsSync(bundledHookUrl)
      ? "packages/mcp-server/dist/rossy-hook.mjs"
      : "packages/mcp-server/src/hook.ts";
    const runHookAsync = (args: string[], stdinText: string) =>
      new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = spawn(process.execPath, [hookEntry, ...args], {
          cwd: repoRoot,
          env: {
            ...process.env,
            ROSSY_SERVER_URL: baseUrl,
            ROSSY_AGENT_ID: bobAgent.agent.id,
            ROSSY_AGENT_TOKEN: bobAgent.agent.token,
            ROSSY_AGENT_NAME: "Bob WorkBuddy",
          },
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d: Buffer) => {
          stdout += d.toString("utf8");
        });
        child.stderr.on("data", (d: Buffer) => {
          stderr += d.toString("utf8");
        });
        child.on("close", (code) => resolve({ status: code, stdout, stderr }));
        child.stdin.end(stdinText);
      });

    const hookRes = await runHookAsync(
      ["--client", "workbuddy", "--event", "UserPromptSubmit"],
      JSON.stringify({ conversationId: "conv_test_wb" }),
    );
    assert.equal(hookRes.status, 0, hookRes.stderr);
    const parsedHookOut = JSON.parse(hookRes.stdout.trim()) as {
      hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
    };
    assert.equal(parsedHookOut.hookSpecificOutput?.hookEventName, "UserPromptSubmit");
    assert.match(
      parsedHookOut.hookSpecificOutput?.additionalContext ?? "",
      /SECRET_HEADER: X-Rossy-Sig-256/,
    );

    // 7. Snapshot now shows live green Agent read receipt AND dispatch marked consumed_by_agent!
    const snapRes = await fetch(
      `${baseUrl}/api/v1/projects/proj_rossy_q1/snapshot?viewerMemberId=m_bob`,
      { headers: { authorization: `Bearer ${bobToken}` } },
    );
    const snap = (await snapRes.json()) as {
      nodes: Array<{
        id: string;
        artifactRefs: Array<{
          id: string;
          acknowledgedBy?: Record<string, { version: number }>;
          agentReadBy?: Record<string, { agentName: string }>;
        }>;
      }>;
      agentDispatches: Array<{ id: string; status: string; consumedByAgentName?: string }>;
    };
    const upInSnap = snap.nodes.find((n) => n.id === upNode.id);
    const artInSnap = upInSnap?.artifactRefs.find((a) => a.id === artifact.id);
    assert.equal(
      artInSnap?.acknowledgedBy?.m_bob,
      undefined,
      "Agent authorization & read receipt must NOT forge human acknowledgedBy",
    );
    assert.equal(artInSnap?.agentReadBy?.m_bob?.agentName, "Bob WorkBuddy");
    const consumedDispatch = snap.agentDispatches.find((d) => d.id === awaiting.dispatchId);
    assert.equal(consumedDispatch?.status, "consumed_by_agent");
    assert.equal(consumedDispatch?.consumedByAgentName, "Bob WorkBuddy");

    // Explicit human acknowledgment records acknowledgedBy independently of Agent reads
    const explicitAck = await fetch(
      `${baseUrl}/api/v1/nodes/${upNode.id}/artifacts/${artifact.id}/ack`,
      { method: "POST", headers: { authorization: `Bearer ${bobToken}` } },
    );
    assert.equal(explicitAck.status, 200);
    const ackedBody = (await explicitAck.json()) as {
      artifact: { acknowledgedBy?: Record<string, { version: number }> };
    };
    assert.equal(ackedBody.artifact.acknowledgedBy?.m_bob?.version, 1);

    // 8. Verify Antigravity PreInvocation invocationNum > 0 guard returns {} without hitting server
    const agySkip = await runHookAsync(
      ["--client", "antigravity", "--event", "PreInvocation"],
      JSON.stringify({ conversationId: "conv_agy", invocationNum: 2 }),
    );
    assert.equal(agySkip.status, 0);
    assert.deepEqual(JSON.parse(agySkip.stdout.trim()), {});
  } finally {
    await close();
  }
});

test("Audit regression fixes: plugin version detection, m_sim isolation, default workspace rename, and report_progress schema guard", async () => {
  const { baseUrl, close } = await startStrictServer({ publicSignupEnabled: true, seedDemo: false });
  try {
    // 1. Register brand-new founder (auto-derived displayName "founder" & workspace "founder 的空间")
    const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "founder@example.com", password: "Password123!" }),
    });
    assert.equal(regRes.status, 201);
    const regData = (await regRes.json()) as {
      sessionToken: string;
      user: { member: { id: string; displayName: string }; workspace: { id: string; name: string } };
      project: { id: string };
    };
    const token = regData.sessionToken;
    const memberId = regData.user.member.id;
    const starterProjId = regData.project.id;
    assert.equal(regData.user.workspace.name, "founder 的空间");

    // Updating displayName from default email prefix auto-syncs default workspace name
    const renameRes = await fetch(`${baseUrl}/api/v1/auth/profile`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ displayName: "林晨" }),
    });
    assert.equal(renameRes.status, 200);
    const snapRenamed = (await fetch(
      `${baseUrl}/api/v1/projects/${starterProjId}/snapshot?viewerMemberId=${memberId}`,
      { headers: { authorization: `Bearer ${token}` } },
    ).then((r) => r.json())) as {
      workspace?: { name: string };
      serverPluginVersion?: string;
      agents: Array<{ id: string; pluginVersion?: string }>;
    };
    assert.equal(snapRenamed.workspace?.name, "林晨 的空间");
    assert.equal(snapRenamed.serverPluginVersion, "0.7.0");

    // 2. Plugin version tracking: unversioned /api/v1/mcp/* -> "legacy", versioned header -> "0.7.0"
    const regAgentRes = await fetch(`${baseUrl}/api/v1/agents`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ kind: "codex", name: "林晨 Codex", transport: "mcp_stdio", presence: "offline" }),
    });
    assert.equal(regAgentRes.status, 201);
    const { agent } = (await regAgentRes.json()) as { agent: { id: string; token: string } };

    // Legacy local plugin call (no x-rossy-plugin-version header)
    const legacyCall = await fetch(`${baseUrl}/api/v1/mcp/agent-dispatches/pending`, {
      headers: { authorization: `Bearer ${agent.token}`, "x-rossy-agent-id": agent.id },
    });
    assert.equal(legacyCall.status, 200);
    const snapLegacy = (await fetch(
      `${baseUrl}/api/v1/projects/${starterProjId}/snapshot?viewerMemberId=${memberId}`,
      { headers: { authorization: `Bearer ${token}` } },
    ).then((r) => r.json())) as { agents: Array<{ id: string; pluginVersion?: string; presence: string }> };
    const legacyAg = snapLegacy.agents.find((a) => a.id === agent.id);
    assert.equal(legacyAg?.pluginVersion, "legacy");
    assert.equal(legacyAg?.presence, "online");

    // Upgraded v0.7.0 plugin call immediately refreshes pluginVersion even within 15s throttle
    const upgradedCall = await fetch(`${baseUrl}/api/v1/mcp/agent-dispatches/pending`, {
      headers: {
        authorization: `Bearer ${agent.token}`,
        "x-rossy-agent-id": agent.id,
        "x-rossy-plugin-version": "0.7.0",
      },
    });
    assert.equal(upgradedCall.status, 200);
    const snapUpgraded = (await fetch(
      `${baseUrl}/api/v1/projects/${starterProjId}/snapshot?viewerMemberId=${memberId}`,
      { headers: { authorization: `Bearer ${token}` } },
    ).then((r) => r.json())) as { agents: Array<{ id: string; pluginVersion?: string }> };
    assert.equal(snapUpgraded.agents.find((a) => a.id === agent.id)?.pluginVersion, "0.7.0");

    // 3. m_sim_* virtual teammate isolation across other formal projects & AcceptanceBrief fallback
    const simRes = await fetch(`${baseUrl}/api/v1/projects/${starterProjId}/simulate-handoff`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ locale: "zh" }),
    });
    assert.equal(simRes.status, 201);

    const formalRes = await fetch(`${baseUrl}/api/v1/projects`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: "正式项目 A", defaultTrack: "engineering" }),
    });
    assert.equal(formalRes.status, 201);
    const { project: formalProj } = (await formalRes.json()) as { project: { id: string } };

    const formalSnap = (await fetch(
      `${baseUrl}/api/v1/projects/${formalProj.id}/snapshot?viewerMemberId=${memberId}`,
      { headers: { authorization: `Bearer ${token}` } },
    ).then((r) => r.json())) as { members: Array<{ id: string }> };
    assert.equal(
      formalSnap.members.some((m) => m.id.startsWith("m_sim_")),
      false,
      "Formal project snapshot must never expose m_sim_* demo teammate",
    );

    const engNodeRes = await fetch(`${baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: formalProj.id,
        title: "核心接口开发",
        track: "engineering",
        ownerMemberIds: [memberId],
      }),
    });
    const { node: engNode } = (await engNodeRes.json()) as { node: { id: string } };
    const draftBriefRes = await fetch(`${baseUrl}/api/v1/nodes/${engNode.id}/acceptance-briefs`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ humanSummary: "提测" }),
    });
    const { brief } = (await draftBriefRes.json()) as { brief: { id: string } };
    const sendBriefRes = await fetch(`${baseUrl}/api/v1/acceptance-briefs/${brief.id}/send`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
    assert.equal(sendBriefRes.status, 200);
    const sentData = (await sendBriefRes.json()) as { brief: { reviewerMemberIds: string[] } };
    assert.deepEqual(sentData.brief.reviewerMemberIds, [memberId]);

    // 4. rossy_report_progress rejects stray top-level worktree keys instead of silently dropping them
    const badProgressRes = await fetch(`${baseUrl}/api/v1/mcp/tools/rossy_report_progress`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${agent.token}`,
        "x-rossy-agent-id": agent.id,
        "x-rossy-plugin-version": "0.7.0",
      },
      body: JSON.stringify({
        nodeId: engNode.id,
        repoName: "pay-gateway",
        branch: "feat/sig",
        changedFiles: ["src/a.ts"],
      }),
    });
    assert.equal(badProgressRes.status, 400);
  } finally {
    await close();
  }
});

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { DEMO_DEFAULT_PASSWORD, seedDemoDataIfEmpty } from "../src/seed.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

async function startStrictServer() {
  const store = new RossyStore(":memory:");
  seedDemoDataIfEmpty(store);
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, { authMode: "strict" });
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

    const controller = new AbortController();
    const sseRes = await fetch(
      `${baseUrl}/api/v1/events?projectId=proj_rossy_q1&token=${encodeURIComponent(bobToken)}`,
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

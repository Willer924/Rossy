import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { wouldCreateDependencyCycle } from "../../../packages/protocol/src/index.ts";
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

test("Protocol: wouldCreateDependencyCycle blocks self, direct, and transitive cycles while allowing diamonds", () => {
  const nodes = [
    { id: "a", dependsOn: [] },
    { id: "b", dependsOn: ["a"] },
    { id: "c", dependsOn: ["a"] },
    { id: "d", dependsOn: ["b", "c"] },
  ];

  // Diamond (a -> b, a -> c, b -> d, c -> d) is valid
  assert.equal(wouldCreateDependencyCycle(nodes, "d", ["b", "c"]), false);
  // Self cycle
  assert.equal(wouldCreateDependencyCycle(nodes, "a", ["a"]), true);
  // Direct 2-node cycle: a depends on b when b depends on a
  assert.equal(wouldCreateDependencyCycle(nodes, "a", ["b"]), true);
  // Transitive 3-hop cycle: a depends on d when d -> b -> a
  assert.equal(wouldCreateDependencyCycle(nodes, "a", ["d"]), true);
  // Adding extra valid upstream edge: c depends on b (a -> b -> c -> d) is still a DAG
  assert.equal(wouldCreateDependencyCycle(nodes, "c", ["a", "b"]), false);
});

test("Server: createNode auto-positions dependent nodes to the right and stacks parallel siblings cleanly", async () => {
  const { baseUrl, close } = await startStrictServer();
  try {
    const token = await login(baseUrl, "bob@rossy.local");
    const headers = {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    };

    const upRes = await fetch(`${baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "确认支付价格方案",
        description: "后端、产品、调研确认价格方案",
        track: "engineering",
        priority: "P1",
        dependsOn: [],
        posX: 1400,
        posY: 1200,
      }),
    });
    assert.equal(upRes.status, 201);
    const { node: upstream } = (await upRes.json()) as {
      node: { id: string; posX: number; posY: number };
    };

    const down1Res = await fetch(`${baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "后端提供价格接口",
        track: "engineering",
        dependsOn: [upstream.id],
      }),
    });
    assert.equal(down1Res.status, 201);
    const { node: down1 } = (await down1Res.json()) as {
      node: { id: string; posX: number; posY: number; dependsOn: string[] };
    };
    assert.deepEqual(down1.dependsOn, [upstream.id]);
    assert.equal(down1.posX, upstream.posX + 360);
    assert.equal(down1.posY, upstream.posY);

    const down2Res = await fetch(`${baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "前端确认价格页面",
        track: "engineering",
        dependsOn: [upstream.id],
      }),
    });
    assert.equal(down2Res.status, 201);
    const { node: down2 } = (await down2Res.json()) as {
      node: { id: string; posX: number; posY: number };
    };
    assert.equal(down2.posX, upstream.posX + 360);
    assert.ok(
      Math.abs(down2.posY - down1.posY) >= 180,
      `second downstream node should offset vertically (got ${down1.posY} and ${down2.posY})`,
    );
  } finally {
    await close();
  }
});

test("Server: PATCH /api/v1/nodes/:id rejects self/circular dependsOn with 400 and allows valid wiring & removal", async () => {
  const { baseUrl, close } = await startStrictServer();
  try {
    const token = await login(baseUrl, "bob@rossy.local");
    const headers = {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    };

    const createOne = async (title: string, dependsOn: string[] = []) => {
      const r = await fetch(`${baseUrl}/api/v1/nodes`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          projectId: "proj_rossy_q1",
          title,
          track: "engineering",
          dependsOn,
        }),
      });
      assert.equal(r.status, 201);
      const data = (await r.json()) as { node: { id: string; dependsOn: string[] } };
      return data.node;
    };

    const n1 = await createOne("步骤一：确认价格方案");
    const n2 = await createOne("步骤二：后端接口开发", [n1.id]);
    const n3 = await createOne("步骤三：前端联调验收", [n2.id]);

    // 1. Self dependency -> 400
    const selfRes = await fetch(`${baseUrl}/api/v1/nodes/${n1.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ dependsOn: [n1.id] }),
    });
    assert.equal(selfRes.status, 400);

    // 2. Transitive cycle n1 -> n3 -> n2 -> n1 -> 400
    const cycleRes = await fetch(`${baseUrl}/api/v1/nodes/${n1.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ dependsOn: [n3.id] }),
    });
    assert.equal(cycleRes.status, 400);
    const cycleBody = (await cycleRes.json()) as { error: string };
    assert.match(cycleBody.error, /循环依赖/);

    // 3. Valid extra edge n3 depends on [n2, n1] -> 200
    const validRes = await fetch(`${baseUrl}/api/v1/nodes/${n3.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ dependsOn: [n2.id, n1.id] }),
    });
    assert.equal(validRes.status, 200);
    const { node: updated3 } = (await validRes.json()) as { node: { dependsOn: string[] } };
    assert.deepEqual(updated3.dependsOn, [n2.id, n1.id]);

    // 4. Remove dependency -> 200
    const clearRes = await fetch(`${baseUrl}/api/v1/nodes/${n3.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ dependsOn: [] }),
    });
    assert.equal(clearRes.status, 200);
    const { node: cleared3 } = (await clearRes.json()) as { node: { dependsOn: string[] } };
    assert.deepEqual(cleared3.dependsOn, []);
  } finally {
    await close();
  }
});

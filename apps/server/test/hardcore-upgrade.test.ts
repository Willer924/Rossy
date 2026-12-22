import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

async function startStrictTestServer(opts?: {
  dbPath?: string;
  webDistDir?: string | null;
  triageWindowMs?: number;
}) {
  const store = new RossyStore(opts?.dbPath ?? ":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    bootstrapToken: "boot-hardcore",
    triageWindowMs: opts?.triageWindowMs ?? 5000,
  });
  const server = createRossyHttpServer(service, {
    webDistDir: opts?.webDistDir ?? null,
    disableRateLimit: true,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const boot = service.bootstrapWorkspace({
    bootstrapToken: "boot-hardcore",
    workspaceName: "Hardcore Team",
    displayName: "Alice",
    email: "alice@hardcore.local",
    password: "password123",
    initialProjectName: "Core Platform",
  });
  return {
    baseUrl,
    store,
    realtime,
    service,
    token: boot.sessionToken,
    memberId: boot.user.member.id,
    projectId: boot.project.id,
    close: async () => {
      service.dispose();
      realtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

test("Security: agent tokens are hashed at rest and legacy plaintext SQLite databases migrate seamlessly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rossy-tok-mig-"));
  const dbPath = join(dir, "legacy.sqlite");
  try {
    // 1. Create a legacy database containing a plaintext agent token (no token_hash)
    const store1 = new RossyStore(dbPath);
    const rt1 = new RealtimeHub();
    const svc1 = new RossyService(store1, rt1, { authMode: "strict", bootstrapToken: "b1" });
    const boot = svc1.bootstrapWorkspace({
      bootstrapToken: "b1",
      workspaceName: "Legacy WS",
      displayName: "Alice",
      email: "alice@legacy.local",
      password: "password123",
    });
    const minted = svc1.registerAgent({
      name: "Alice Codex",
      ownerMemberId: boot.user.member.id,
      kind: "codex",
      transport: "mcp_http",
    });
    assert.ok(minted.token && minted.token.startsWith("rossy_tok_"));

    // Verify new writes NEVER store plaintext token in SQLite
    const rawRow = store1.db
      .prepare("SELECT token, token_hash FROM agents WHERE id = ?")
      .get(minted.id) as { token: string; token_hash: string };
    assert.equal(rawRow.token, "", "plaintext token column must be empty");
    assert.ok(rawRow.token_hash.length === 64, "token_hash must be 64-char SHA-256 hex");
    assert.equal(store1.getAgentByToken(minted.token)?.id, minted.id);

    // Simulate an old pre-upgrade row with plaintext token and NULL token_hash
    store1.db
      .prepare("UPDATE agents SET token = ?, token_hash = NULL WHERE id = ?")
      .run("rossy_tok_legacy_plain_12345", minted.id);
    svc1.dispose();
    rt1.close();
    store1.close();

    // 2. Re-open with RossyStore -> migration must hash & scrub plaintext automatically
    const store2 = new RossyStore(dbPath);
    const afterMig = store2.db
      .prepare("SELECT token, token_hash FROM agents WHERE id = ?")
      .get(minted.id) as { token: string; token_hash: string };
    assert.equal(afterMig.token, "", "legacy plaintext token must be scrubbed during migrate()");
    assert.ok(afterMig.token_hash.length === 64);
    assert.equal(
      store2.getAgentByToken("rossy_tok_legacy_plain_12345")?.id,
      minted.id,
      "legacy agent token must keep authenticating seamlessly after hash migration",
    );
    store2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Security: strict CORS rejects arbitrary untrusted origins while allowing same-origin and Tauri desktop", async () => {
  const prevCors = process.env.ROSSY_CORS_ORIGINS;
  delete process.env.ROSSY_CORS_ORIGINS;
  const env = await startStrictTestServer();
  try {
    const evilRes = await fetch(`${env.baseUrl}/health`, {
      headers: { origin: "https://evil.example.com" },
    });
    assert.equal(evilRes.status, 200);
    assert.equal(
      evilRes.headers.get("access-control-allow-origin"),
      null,
      "strict mode must NOT emit wildcard or reflect arbitrary origins",
    );

    const tauriRes = await fetch(`${env.baseUrl}/health`, {
      headers: { origin: "tauri://localhost" },
    });
    assert.equal(tauriRes.headers.get("access-control-allow-origin"), "tauri://localhost");

    const sameOriginRes = await fetch(`${env.baseUrl}/health`, {
      headers: { origin: env.baseUrl },
    });
    assert.equal(sameOriginRes.headers.get("access-control-allow-origin"), env.baseUrl);

    // Explicit SSE query ?token= must be rejected with 401 in strict mode
    const sseQueryRes = await fetch(`${env.baseUrl}/api/v1/events?token=${env.token}`);
    assert.equal(sseQueryRes.status, 401);
    await sseQueryRes.body?.cancel();
  } finally {
    await env.close();
    if (prevCors !== undefined) process.env.ROSSY_CORS_ORIGINS = prevCors;
  }
});

test("Reliability: pending triage schedule persists in SQLite and automatically recovers after server restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rossy-triage-rec-"));
  const dbPath = join(dir, "triage.sqlite");
  try {
    // Server instance 1 creates an unassigned request with 120ms triage window, then shuts down early
    const store1 = new RossyStore(dbPath);
    const rt1 = new RealtimeHub();
    const svc1 = new RossyService(store1, rt1, {
      authMode: "strict",
      bootstrapToken: "b2",
      triageWindowMs: 120,
    });
    const boot = svc1.bootstrapWorkspace({
      bootstrapToken: "b2",
      workspaceName: "Restart WS",
      displayName: "Alice",
      email: "alice@restart.local",
      password: "password123",
    });
    const node = svc1.createNode({
      projectId: boot.project.id,
      title: "Unassigned Incident",
      description: "",
      track: "engineering",
      ownerMemberIds: [],
    });
    const req = svc1.createRequest({
      nodeId: node.id,
      authorMemberId: boot.user.member.id,
      body: "Who can investigate Redis timeout?",
      targetMemberIds: [],
    });
    const reqId = req.request!.requestId;
    assert.equal(store1.listPendingTriageSchedules().length, 1);

    // Crash / restart before the 120ms window expires
    svc1.dispose();
    rt1.close();
    store1.close();

    // Wait past due time while server is down
    await new Promise((r) => setTimeout(r, 170));

    // Server instance 2 boots from same SQLite DB -> recoverPendingTriages() must finalize overdue request!
    const store2 = new RossyStore(dbPath);
    const rt2 = new RealtimeHub();
    const svc2 = new RossyService(store2, rt2, {
      authMode: "strict",
      triageWindowMs: 120,
    });
    await new Promise((r) => setTimeout(r, 60));

    const elicitations = store2.listElicitationsForProject(boot.project.id);
    assert.equal(elicitations.length, 1, "overdue triage must finalize into UnifiedElicitation after restart");
    assert.equal(elicitations[0]?.requestId, reqId);
    assert.equal(
      store2.listPendingTriageSchedules().length,
      0,
      "triage schedule row must be cleaned up once finalized",
    );

    svc2.dispose();
    rt2.close();
    store2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Performance & Sync: snapshot ETag/304 negotiation, incremental /changes feed, gzipped static cache & SQLite indexes", async () => {
  const webDir = mkdtempSync(join(tmpdir(), "rossy-web-cache-"));
  const assetsDir = join(webDir, "assets");
  const env = await startStrictTestServer({ webDistDir: webDir });
  try {
    // Verify critical SQLite secondary indexes exist
    const indexes = (
      env.store.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    for (const required of [
      "uq_agents_token_hash",
      "idx_work_nodes_project_deleted",
      "idx_thread_items_node_created",
      "idx_thread_items_request_id",
      "idx_private_drafts_owner_status",
      "idx_triage_schedules_due",
    ]) {
      assert.ok(indexes.includes(required), `missing required SQLite index: ${required}`);
    }

    // 1. Initial snapshot returns ETag & X-Rossy-Revision
    const snap1 = await fetch(`${env.baseUrl}/api/v1/projects/${env.projectId}/snapshot`, {
      headers: { authorization: `Bearer ${env.token}` },
    });
    assert.equal(snap1.status, 200);
    const etag1 = snap1.headers.get("etag");
    const rev1 = Number(snap1.headers.get("x-rossy-revision"));
    assert.ok(etag1, "snapshot response must include ETag");
    assert.ok(Number.isFinite(rev1) && rev1 >= 1);
    await snap1.json();

    // 2. Conditional revalidation returns 304 Not Modified with 0 bytes
    const snap304 = await fetch(`${env.baseUrl}/api/v1/projects/${env.projectId}/snapshot`, {
      headers: {
        authorization: `Bearer ${env.token}`,
        "if-none-match": etag1,
      },
    });
    assert.equal(snap304.status, 304);
    assert.equal((await snap304.text()).length, 0);

    // 3. Incremental /changes reports changed=false when nothing changed
    const chIdleRes = await fetch(
      `${env.baseUrl}/api/v1/projects/${env.projectId}/changes?sinceRevision=${rev1}`,
      { headers: { authorization: `Bearer ${env.token}` } },
    );
    assert.equal(chIdleRes.status, 200);
    const chIdle = (await chIdleRes.json()) as { changed: boolean; revision: number; events: unknown[] };
    assert.equal(chIdle.changed, false);
    assert.equal(chIdle.events.length, 0);

    // 4. Mutation bumps revision -> old ETag returns 200 with fresh ETag & /changes lists the event
    const createRes = await fetch(`${env.baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        projectId: env.projectId,
        title: "Delta Sync Test Node",
        description: "",
        track: "engineering",
      }),
    });
    assert.equal(createRes.status, 201);

    const chAfterRes = await fetch(
      `${env.baseUrl}/api/v1/projects/${env.projectId}/changes?sinceRevision=${rev1}`,
      { headers: { authorization: `Bearer ${env.token}` } },
    );
    const chAfter = (await chAfterRes.json()) as {
      changed: boolean;
      revision: number;
      events: Array<{ event: string; revision: number }>;
    };
    assert.equal(chAfter.changed, true);
    assert.ok(chAfter.revision > rev1);
    assert.ok(chAfter.events.length >= 1);

    const snap2 = await fetch(`${env.baseUrl}/api/v1/projects/${env.projectId}/snapshot`, {
      headers: {
        authorization: `Bearer ${env.token}`,
        "if-none-match": etag1,
      },
    });
    assert.equal(snap2.status, 200, "mutated project must invalidate previous ETag");
    assert.notEqual(snap2.headers.get("etag"), etag1);
    await snap2.json();

    // 5. Static asset cache serves ETag, gzip, 304, and safely rejects malformed percent-encoding
    new DatabaseSync(":memory:").close(); // sanity check node:sqlite import
    const { mkdirSync } = await import("node:fs");
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(join(webDir, "index.html"), "<!doctype html><html><body>Rossy</body></html>");
    writeFileSync(join(assetsDir, "app.js"), "console.log('rossy');\n".repeat(200));

    const js1 = await fetch(`${env.baseUrl}/assets/app.js`, {
      headers: { "accept-encoding": "gzip" },
    });
    assert.equal(js1.status, 200);
    assert.equal(js1.headers.get("content-encoding"), "gzip");
    const jsEtag = js1.headers.get("etag");
    assert.ok(jsEtag);
    await js1.arrayBuffer();

    const js304 = await fetch(`${env.baseUrl}/assets/app.js`, {
      headers: { "if-none-match": jsEtag },
    });
    assert.equal(js304.status, 304);

    const malformed = await fetch(`${env.baseUrl}/%E0%A4%A`);
    assert.equal(malformed.status, 404);
  } finally {
    await env.close();
    rmSync(webDir, { recursive: true, force: true });
  }
});

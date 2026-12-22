#!/usr/bin/env node
/**
 * Reproducible Performance & Reliability Benchmark for Rossy Sync Server
 *
 * Workload:
 * - Multi-tenant SQLite database: 5 workspaces, 10 projects, 1,000 total nodes (200 in target project),
 *   3,600 total thread items (1,200 in target project), 25 members, 20 agents.
 * - Measures P50/P95/P99 latency, throughput, response payload bytes, SQLite busy errors,
 *   memory footprint, and static asset serving / bundle size.
 *
 * Usage:
 *   node scripts/benchmark-rossy.mjs [--label baseline|after] [--json /path/to/out.json]
 */

import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { generateUserSessionToken } from "../apps/server/src/auth.ts";
import { createRossyHttpServer } from "../apps/server/src/http.ts";
import { RealtimeHub } from "../apps/server/src/realtime.ts";
import { RossyService } from "../apps/server/src/service.ts";
import { RossyStore } from "../apps/server/src/store.ts";

function parseArgs(argv) {
  const out = { label: "current", jsonPath: "" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--label" && argv[i + 1]) out.label = argv[++i];
    else if (argv[i] === "--json" && argv[i + 1]) out.jsonPath = argv[++i];
  }
  return out;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function summarizeLatencies(samplesMs) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    minMs: Number((sorted[0] ?? 0).toFixed(2)),
    avgMs: Number((sorted.length ? sum / sorted.length : 0).toFixed(2)),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
  };
}

function inspectWebBundle(distDir) {
  const assetsDir = join(distDir, "assets");
  let files = [];
  try {
    files = readdirSync(assetsDir)
      .filter((f) => f.endsWith(".js") || f.endsWith(".css"))
      .map((name) => ({
        name,
        sizeBytes: statSync(join(assetsDir, name)).size,
      }))
      .sort((a, b) => b.sizeBytes - a.sizeBytes);
  } catch {
    return { available: false, files: [], entryJsFile: null, entryJsBytes: 0, totalJsBytes: 0, jsChunkCount: 0 };
  }
  const jsFiles = files.filter((f) => f.name.endsWith(".js"));
  const entryJs = jsFiles.find((f) => f.name.startsWith("index-")) ?? jsFiles[0] ?? null;
  return {
    available: true,
    entryJsFile: entryJs?.name ?? null,
    entryJsBytes: entryJs?.sizeBytes ?? 0,
    totalJsBytes: jsFiles.reduce((acc, f) => acc + f.sizeBytes, 0),
    jsChunkCount: jsFiles.length,
    files,
  };
}

async function runPool(items, concurrency, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

async function seedDataset(store, service) {
  const now = new Date().toISOString();
  const targetWorkspaceId = "ws_bench_0";
  const targetProjectId = "proj_bench_0";
  let targetMemberToken = "";
  let targetMemberId = "";
  let targetAgentToken = "";
  let targetAgentId = "";
  const targetNodeIds = [];

  for (let w = 0; w < 5; w += 1) {
    const wsId = `ws_bench_${w}`;
    store.upsertWorkspace({
      id: wsId,
      name: `Bench Workspace ${w}`,
      slug: `bench-ws-${w}`,
      description: "Benchmark workspace",
      createdAt: now,
    });

    const wsMembers = [];
    for (let m = 0; m < 5; m += 1) {
      const memberId = `m_bench_${w}_${m}`;
      wsMembers.push(memberId);
      store.upsertMember({
        id: memberId,
        workspaceId: wsId,
        displayName: `Member ${w}-${m}`,
        email: `m${w}_${m}@bench.local`,
        workspaceRole: m === 0 ? "admin" : "member",
        defaultAutonomy: "L2_SEMI_AUTO",
        manifest: {
          roles: ["backend", "frontend"],
          keywords: ["api", "sync", "graph", `ws${w}`],
          ownedPaths: [`src/mod${m}/`],
          summary: "Benchmark member",
        },
        createdAt: now,
      });

      if (m < 4) {
        const reg = service.registerAgent({
          id: `ag_bench_${w}_${m}`,
          name: `Agent ${w}-${m}`,
          ownerMemberId: memberId,
          kind: m % 2 === 0 ? "codex" : "antigravity",
          transport: "mcp_http",
          autonomyCap: "L2_SEMI_AUTO",
        });
        if (w === 0 && m === 0) {
          targetAgentId = reg.id;
          targetAgentToken = reg.token ?? "";
        }
      }
    }

    if (w === 0) {
      targetMemberId = wsMembers[0];
      const { rawToken, tokenHash } = generateUserSessionToken();
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      store.insertUserSession({
        id: "sess_bench_0",
        memberId: targetMemberId,
        workspaceId: wsId,
        tokenHash,
        deviceLabel: "bench-client",
        expiresAt,
        createdAt: now,
        lastUsedAt: now,
      });
      targetMemberToken = rawToken;
    }

    // 2 projects per workspace (10 total)
    for (let p = 0; p < 2; p += 1) {
      const projectId = `proj_bench_${w * 2 + p}`;
      store.upsertProject({
        id: projectId,
        workspaceId: wsId,
        name: `Bench Project ${w * 2 + p}`,
        description: "Benchmark project",
        defaultTrack: "engineering",
        maxAutoHops: 2,
        repoUrls: [],
        adminMemberIds: [wsMembers[0]],
        memberIds: [],
        createdAt: now,
      });

      const isTarget = projectId === targetProjectId;
      const nodeCount = isTarget ? 200 : 88;
      const threadsPerNode = isTarget ? 6 : 3;

      store.transaction(() => {
        for (let n = 0; n < nodeCount; n += 1) {
          const nodeId = `node_${projectId}_${n}`;
          if (isTarget) targetNodeIds.push(nodeId);
          const ownerId = wsMembers[n % wsMembers.length];
          const prevId = n > 0 && n % 5 !== 0 ? `node_${projectId}_${n - 1}` : undefined;
          store.upsertNode({
            id: nodeId,
            projectId,
            title: `Task #${n} — Implement subsystem ${n % 12}`,
            description: `Detailed benchmark task specification for node ${n} in ${projectId}.`,
            track: n % 4 === 0 ? "general" : "engineering",
            priority: n % 10 === 0 ? "P0" : n % 3 === 0 ? "P1" : "P2",
            linkedParentIds: [],
            promotedToCanvas: false,
            groundedInEventIds: [],
            dependsOn: prevId ? [prevId] : [],
            relatedTo: [],
            ownerMemberIds: [ownerId],
            groupIds: [],
            groupVisibility: "project",
            artifactRefs: [],
            threadVersion: threadsPerNode + 1,
            posX: (n % 10) * 320,
            posY: Math.floor(n / 10) * 180,
            createdAt: now,
            updatedAt: now,
          });

          for (let t = 0; t < threadsPerNode; t += 1) {
            const itemId = `ti_${nodeId}_${t}`;
            const isReq = t === 0;
            const isReply = t === threadsPerNode - 1 && n % 2 === 0;
            const reqId = `req_${nodeId}_0`;
            store.insertThreadItem({
              id: itemId,
              nodeId,
              kind: isReq ? "request" : isReply ? "reply" : "comment",
              visibility: "public",
              authorMemberId: ownerId,
              approvedByOwner: true,
              body: `Thread message #${t} on ${nodeId}: verifying sync and status inference performance.`,
              chainDepth: 0,
              idempotencyKey: `idem_${itemId}`,
              ...(isReq
                ? {
                    request: {
                      requestId: reqId,
                      targetMemberIds: [ownerId],
                      blocking: false,
                      acceptanceCriteria: ["Tests pass"],
                      status: isReply ? "resolved" : "assigned",
                    },
                  }
                : {}),
              ...(isReply
                ? {
                    reply: {
                      inReplyToRequestId: reqId,
                      completionPercent: 100,
                      evidence: ["bench-ok"],
                      marksNodeComplete: true,
                    },
                  }
                : {}),
              createdAt: now,
            });
          }
        }
      });
    }
  }

  return {
    targetWorkspaceId,
    targetProjectId,
    targetMemberId,
    targetMemberToken,
    targetAgentId,
    targetAgentToken,
    targetNodeIds,
  };
}

async function openSseClient(baseUrl, userToken, projectId) {
  const ticketRes = await fetch(`${baseUrl}/api/v1/events/ticket`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${userToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ projectId }),
  });
  if (!ticketRes.ok) {
    throw new Error(`SSE ticket failed: ${ticketRes.status}`);
  }
  const { ticket } = await ticketRes.json();
  const controller = new AbortController();
  const res = await fetch(
    `${baseUrl}/api/v1/events?projectId=${encodeURIComponent(projectId)}&ticket=${encodeURIComponent(ticket)}`,
    { signal: controller.signal },
  );
  if (!res.ok || !res.body) {
    throw new Error(`SSE stream failed: ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let eventCount = 0;

  // Wait for initial `connected` chunk
  const first = await reader.read();
  if (first.done) throw new Error("SSE stream closed prematurely");

  // Keep draining stream in background
  const drainPromise = (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        const matches = text.match(/event: /g);
        if (matches) eventCount += matches.length;
      }
    } catch {
      // Expected on abort
    }
  })();

  return {
    getEventCount: () => eventCount,
    close: async () => {
      controller.abort();
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      await drainPromise;
    },
  };
}

async function checkTriageRestartSurvival(tempDir) {
  const dbPath = join(tempDir, "triage-restart.sqlite");
  const store1 = new RossyStore(dbPath);
  const rt1 = new RealtimeHub();
  const service1 = new RossyService(store1, rt1, {
    authMode: "strict",
    triageWindowMs: 120,
  });
  const now = new Date().toISOString();
  store1.upsertWorkspace({ id: "ws_r", name: "R", slug: "r", description: "", createdAt: now });
  store1.upsertMember({
    id: "m_r1",
    workspaceId: "ws_r",
    displayName: "Alice",
    workspaceRole: "admin",
    defaultAutonomy: "L2_SEMI_AUTO",
    manifest: { roles: ["backend"], keywords: ["auth"], ownedPaths: [], summary: "" },
    createdAt: now,
  });
  store1.upsertProject({
    id: "proj_r",
    workspaceId: "ws_r",
    name: "Restart Test",
    description: "",
    defaultTrack: "engineering",
    maxAutoHops: 2,
    repoUrls: [],
    adminMemberIds: ["m_r1"],
    memberIds: [],
    createdAt: now,
  });
  const node = service1.createNode({
    projectId: "proj_r",
    title: "Triage Restart Node",
    description: "",
    track: "engineering",
    ownerMemberIds: [],
  });
  service1.createRequest({
    nodeId: node.id,
    authorMemberId: "m_r1",
    body: "Who owns this unassigned request?",
    targetMemberIds: [],
  });
  // Simulate crash / restart before the 120ms triage timer fires
  service1.dispose();
  rt1.close();
  store1.close();

  await new Promise((r) => setTimeout(r, 180));

  const store2 = new RossyStore(dbPath);
  const rt2 = new RealtimeHub();
  const service2 = new RossyService(store2, rt2, {
    authMode: "strict",
    triageWindowMs: 120,
  });
  // Give recovered timer (if any) a brief moment to run
  await new Promise((r) => setTimeout(r, 80));
  const elicitations = store2.listElicitationsForProject("proj_r");
  service2.dispose();
  rt2.close();
  store2.close();
  return elicitations.length > 0;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const tempDir = mkdtempSync(join(tmpdir(), "rossy-bench-"));
  const dbPath = join(tempDir, "bench.sqlite");
  const webDistDir = resolve(process.cwd(), "apps/desktop/dist");
  const prevWebDist = process.env.ROSSY_WEB_DIST_DIR;
  const prevServeWeb = process.env.ROSSY_SERVE_WEB;
  process.env.ROSSY_WEB_DIST_DIR = webDistDir;
  process.env.ROSSY_SERVE_WEB = "true";

  const store = new RossyStore(dbPath);
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    triageWindowMs: 5000,
  });

  const seedStart = performance.now();
  const ctx = await seedDataset(store, service);
  const seedMs = Number((performance.now() - seedStart).toFixed(1));

  const server = createRossyHttpServer(service);
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Workload A: Agent Bearer Auth + MCP Inbox Read (200 reqs, concurrency 10)
    const authSamples = [];
    let authErrors = 0;
    const authStart = performance.now();
    await runPool(Array.from({ length: 200 }, (_, i) => i), 10, async () => {
      const t0 = performance.now();
      const res = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${ctx.targetAgentToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "rossy_get_my_inbox", arguments: { projectId: ctx.targetProjectId } },
        }),
      });
      await res.text();
      if (!res.ok) authErrors += 1;
      authSamples.push(performance.now() - t0);
    });
    const authElapsedSec = (performance.now() - authStart) / 1000;

    // 2. Workload B: Full Snapshot Cold Reads (40 reqs, concurrency 4)
    const snapColdSamples = [];
    let snapColdBytes = 0;
    let firstEtag = null;
    const snapColdStart = performance.now();
    await runPool(Array.from({ length: 40 }, (_, i) => i), 4, async () => {
      const t0 = performance.now();
      const res = await fetch(`${baseUrl}/api/v1/projects/${ctx.targetProjectId}/snapshot`, {
        headers: { authorization: `Bearer ${ctx.targetMemberToken}` },
      });
      const buf = Buffer.from(await res.arrayBuffer());
      snapColdBytes += buf.length;
      if (!firstEtag) firstEtag = res.headers.get("etag");
      snapColdSamples.push(performance.now() - t0);
    });
    const snapColdElapsedSec = (performance.now() - snapColdStart) / 1000;

    // 3. Workload C: Snapshot Revalidation with If-None-Match (100 reqs, concurrency 10)
    const snapRevalSamples = [];
    let snapReval304 = 0;
    let snapRevalBytes = 0;
    const snapRevalStart = performance.now();
    await runPool(Array.from({ length: 100 }, (_, i) => i), 10, async () => {
      const t0 = performance.now();
      const res = await fetch(`${baseUrl}/api/v1/projects/${ctx.targetProjectId}/snapshot`, {
        headers: {
          authorization: `Bearer ${ctx.targetMemberToken}`,
          ...(firstEtag ? { "if-none-match": firstEtag } : {}),
        },
      });
      const buf = Buffer.from(await res.arrayBuffer());
      snapRevalBytes += buf.length;
      if (res.status === 304) snapReval304 += 1;
      snapRevalSamples.push(performance.now() - t0);
    });
    const snapRevalElapsedSec = (performance.now() - snapRevalStart) / 1000;

    // 4. Workload D: 50 Concurrent SSE Streams + 100 Concurrent Writes (50 REST comments + 50 MCP progress)
    const sseClients = [];
    for (let i = 0; i < 50; i += 1) {
      sseClients.push(await openSseClient(baseUrl, ctx.targetMemberToken, ctx.targetProjectId));
    }

    const writeSamples = [];
    let writeErrors = 0;
    const writeStart = performance.now();
    await runPool(Array.from({ length: 100 }, (_, i) => i), 10, async (idx) => {
      const nodeId = ctx.targetNodeIds[idx % ctx.targetNodeIds.length];
      const t0 = performance.now();
      if (idx % 2 === 0) {
        const res = await fetch(`${baseUrl}/api/v1/nodes/${nodeId}/comments`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${ctx.targetMemberToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ body: `Concurrent bench comment #${idx}` }),
        });
        await res.text();
        if (!res.ok) writeErrors += 1;
      } else {
        const res = await fetch(`${baseUrl}/mcp`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${ctx.targetAgentToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: idx,
            method: "tools/call",
            params: {
              name: "rossy_report_progress",
              arguments: {
                nodeId,
                completionPercent: 50 + (idx % 45),
                summary: `Concurrent MCP progress #${idx}`,
              },
            },
          }),
        });
        await res.text();
        if (!res.ok) writeErrors += 1;
      }
      writeSamples.push(performance.now() - t0);
    });
    const writeElapsedSec = (performance.now() - writeStart) / 1000;
    await new Promise((r) => setTimeout(r, 100));
    const totalSseDelivered = sseClients.reduce((acc, c) => acc + c.getEventCount(), 0);
    await Promise.all(sseClients.map((c) => c.close()));

    // 5. Workload E: Built-In Web Companion Static Entry JS Serving (200 reqs, concurrency 20)
    const bundleInfo = inspectWebBundle(webDistDir);
    const staticSamples = [];
    let staticBytes = 0;
    let staticGzipCount = 0;
    let static304Count = 0;
    if (bundleInfo.available && bundleInfo.entryJsFile) {
      const assetUrl = `${baseUrl}/assets/${bundleInfo.entryJsFile}`;
      // First fetch to inspect ETag & gzip
      const probe = await fetch(assetUrl, {
        headers: { "accept-encoding": "gzip" },
      });
      const staticEtag = probe.headers.get("etag");
      await probe.arrayBuffer();

      await runPool(Array.from({ length: 200 }, (_, i) => i), 20, async (idx) => {
        const t0 = performance.now();
        // Half cold (gzip), half conditional revalidation if ETag exists
        const useConditional = idx >= 100 && Boolean(staticEtag);
        const res = await fetch(assetUrl, {
          headers: {
            "accept-encoding": "gzip",
            ...(useConditional ? { "if-none-match": staticEtag } : {}),
          },
        });
        const buf = Buffer.from(await res.arrayBuffer());
        staticBytes += buf.length;
        if (res.headers.get("content-encoding") === "gzip") staticGzipCount += 1;
        if (res.status === 304) static304Count += 1;
        staticSamples.push(performance.now() - t0);
      });
    }

    // 6. Reliability check: does pending triage survive restart?
    const triageSurvivesRestart = await checkTriageRestartSurvival(tempDir);

    const mem = process.memoryUsage();
    const report = {
      label: args.label,
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      dataset: {
        workspaces: 5,
        projects: 10,
        totalNodes: 200 + 9 * 88,
        targetProjectNodes: 200,
        targetProjectThreadItems: 1200,
        members: 25,
        agents: 20,
        seedDurationMs: seedMs,
      },
      workloads: {
        mcpAuthAndInbox: {
          ...summarizeLatencies(authSamples),
          rps: Number((authSamples.length / authElapsedSec).toFixed(1)),
          errors: authErrors,
        },
        snapshotCold: {
          ...summarizeLatencies(snapColdSamples),
          rps: Number((snapColdSamples.length / snapColdElapsedSec).toFixed(1)),
          avgPayloadBytes: Math.round(snapColdBytes / snapColdSamples.length),
          etagSupported: Boolean(firstEtag),
        },
        snapshotRevalidate: {
          ...summarizeLatencies(snapRevalSamples),
          rps: Number((snapRevalSamples.length / snapRevalElapsedSec).toFixed(1)),
          status304Count: snapReval304,
          totalPayloadBytes: snapRevalBytes,
        },
        concurrentWritesWith50Sse: {
          ...summarizeLatencies(writeSamples),
          rps: Number((writeSamples.length / writeElapsedSec).toFixed(1)),
          errors: writeErrors,
          sseClients: 50,
          totalSseEventsReceived: totalSseDelivered,
        },
        staticEntryServing: {
          available: bundleInfo.available,
          entryJsFile: bundleInfo.entryJsFile,
          entryJsRawBytes: bundleInfo.entryJsBytes,
          totalJsBytes: bundleInfo.totalJsBytes,
          jsChunkCount: bundleInfo.jsChunkCount,
          ...summarizeLatencies(staticSamples),
          totalTransferredBytes: staticBytes,
          gzipResponses: staticGzipCount,
          status304Count: static304Count,
        },
      },
      reliability: {
        triageSurvivesRestart,
      },
      memory: {
        rssMb: Number((mem.rss / 1024 / 1024).toFixed(1)),
        heapUsedMb: Number((mem.heapUsed / 1024 / 1024).toFixed(1)),
      },
    };

    console.log(JSON.stringify(report, null, 2));
    if (args.jsonPath) {
      writeFileSync(args.jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    }
  } finally {
    await new Promise((resolveClose) => server.close(() => resolveClose()));
    service.dispose();
    realtime.close();
    store.close();
    if (prevWebDist === undefined) delete process.env.ROSSY_WEB_DIST_DIR;
    else process.env.ROSSY_WEB_DIST_DIR = prevWebDist;
    if (prevServeWeb === undefined) delete process.env.ROSSY_SERVE_WEB;
    else process.env.ROSSY_SERVE_WEB = prevServeWeb;
    rmSync(tempDir, { recursive: true, force: true });
  }
}

await main();

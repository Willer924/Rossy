#!/usr/bin/env node
import { resolve } from "node:path";
import { createRossyHttpServer } from "./http.ts";
import { RealtimeHub } from "./realtime.ts";
import { seedDemoDataIfEmpty } from "./seed.ts";
import { RossyService } from "./service.ts";
import { RossyStore } from "./store.ts";

const port = Number(process.env.PORT ?? 4310);
const host = process.env.HOST ?? "127.0.0.1";
const dbPath =
  process.env.ROSSY_DB_PATH ?? resolve(process.cwd(), "data", "rossy.sqlite");
const authMode = process.env.ROSSY_AUTH_MODE === "strict" ? "strict" : "demo";
const publicSignupEnabled = /^(1|true|yes|on)$/i.test(process.env.ROSSY_PUBLIC_SIGNUP ?? "");
const shouldSeedDemo =
  process.env.ROSSY_SEED_DEMO !== undefined
    ? process.env.ROSSY_SEED_DEMO === "true"
    : authMode !== "strict";

const store = new RossyStore(dbPath);
if (shouldSeedDemo) {
  seedDemoDataIfEmpty(store);
}

const realtime = new RealtimeHub();
const service = new RossyService(store, realtime, { authMode, publicSignupEnabled });
const server = createRossyHttpServer(service);

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost", "[::1]"]);
if (authMode === "demo" && !LOOPBACK_HOSTS.has(host.trim().toLowerCase())) {
  // S26: demo mode trusts spoofable X-Rossy-Member-Id headers and falls back to the first
  // member (usually the admin) for unauthenticated requests. Never expose it to a network.
  const bar = "!".repeat(78);
  console.warn(
    [
      "",
      bar,
      "!! [Rossy Sync Server] SECURITY WARNING: ROSSY_AUTH_MODE=demo on a non-loopback host",
      `!! HOST=${host} -> anyone who can reach this port can act as ANY member (incl. admin)`,
      "!! without logging in. Use ROSSY_AUTH_MODE=strict for shared / cloud deployments,",
      "!! or bind demo mode to HOST=127.0.0.1.",
      bar,
      "",
    ].join("\n"),
  );
}
if (authMode === "strict" && !process.env.ROSSY_GITHUB_WEBHOOK_SECRET) {
  console.log(
    "[Rossy Sync Server] GitHub webhook disabled (503) until ROSSY_GITHUB_WEBHOOK_SECRET is set.",
  );
}

server.listen(port, host, () => {
  console.log(`[Rossy Sync Server] listening on http://${host}:${port}`);
  console.log(
    `[Rossy Sync Server] Auth mode: ${authMode} (seedDemo=${shouldSeedDemo}, publicSignup=${publicSignupEnabled})`,
  );
  console.log(`[Rossy Sync Server] SQLite database: ${dbPath}`);
  console.log(`[Rossy Sync Server] Streamable HTTP MCP: http://${host}:${port}/mcp`);
});

function shutdown(): void {
  service.dispose();
  realtime.close();
  server.close(() => {
    store.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

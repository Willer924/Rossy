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
const shouldSeedDemo =
  process.env.ROSSY_SEED_DEMO !== undefined
    ? process.env.ROSSY_SEED_DEMO === "true"
    : authMode !== "strict";

const store = new RossyStore(dbPath);
if (shouldSeedDemo) {
  seedDemoDataIfEmpty(store);
}

const realtime = new RealtimeHub();
const service = new RossyService(store, realtime, { authMode });
const server = createRossyHttpServer(service);

server.listen(port, host, () => {
  console.log(`[Rossy Sync Server] listening on http://${host}:${port}`);
  console.log(`[Rossy Sync Server] Auth mode: ${authMode} (seedDemo=${shouldSeedDemo})`);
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

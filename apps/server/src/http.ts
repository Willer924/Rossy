import { randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import {
  CURRENT_ROSSY_PLUGIN_VERSION,
  canViewProject,
  evaluateAgentAccess,
  isWorkspaceAdmin,
  requiredScopeForRestRoute,
  type AcceptanceBriefPrRef,
  type AcceptanceCheckItemStatus,
  type AgentExecutionMode,
  type AgentExecutionStatus,
  type AgentIdentity,
  type AgentKind,
  type AgentScope,
  type AgentSessionState,
  type AutonomyLevel,
  type ChatBotEventType,
  type ChatBotPlatform,
  type CoordinatorCompatMode,
  type CoordinatorMode,
  type CoordinatorProposalStatus,
  type CoordinatorQuietHours,
  type CoordinatorScenario,
  type GitHubPrInfo,
  type GroupColor,
  type HandoffTransferMode,
  type ImChannelPlatform,
  type InferredNodeStatus,
  type McpAuditStatus,
  type Member,
  type NegotiationActionKind,
  type NodeGroupVisibility,
  type OwnershipVerdict,
  type PresenceActivityMode,
  type PriorityLevel,
  type ProjectCollabPolicy,
  type ProjectLoreCategory,
  type ProjectTrack,
  type ProposedDownstreamRequest,
  type RequestIntent,
  type RiskFlag,
  type StructuredContractSpec,
  type WorkspaceRole,
  type WorktreeSnapshot,
} from "../../../packages/protocol/src/index.ts";
import { SlidingWindowRateLimiter } from "./auth.ts";
import { parseFeishuDocUrl } from "./channels/index.ts";
import { normalizeLocale } from "./email.ts";
import { resolveSafeReturnOrigin } from "./githubOAuth.ts";
import type { AgentAuthContext, RossyService } from "./service.ts";
import { dispatchAgentWebhooks } from "./webhooks.ts";

const SERVER_SRC_DIR = dirname(fileURLToPath(import.meta.url));

function resolveSkillFilePath(): string | null {
  const candidates = [
    resolve(SERVER_SRC_DIR, "../../../packages/skill/rossy-collab/SKILL.md"),
    resolve(process.cwd(), "packages/skill/rossy-collab/SKILL.md"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolveMcpCliFilePath(): string | null {
  const candidates = [
    resolve(SERVER_SRC_DIR, "../../../packages/mcp-server/dist/rossy-mcp.mjs"),
    resolve(process.cwd(), "packages/mcp-server/dist/rossy-mcp.mjs"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolveHookCliFilePath(): string | null {
  const candidates = [
    resolve(SERVER_SRC_DIR, "../../../packages/mcp-server/dist/rossy-hook.mjs"),
    resolve(process.cwd(), "packages/mcp-server/dist/rossy-hook.mjs"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolvePluginInstallerFilePath(): string | null {
  const candidates = [
    resolve(SERVER_SRC_DIR, "../../../packages/mcp-server/dist/install-rossy-plugin.mjs"),
    resolve(process.cwd(), "packages/mcp-server/dist/install-rossy-plugin.mjs"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

function resolveWebDistDir(): string | null {
  if (process.env.ROSSY_SERVE_WEB === "false") return null;
  const candidates = [
    process.env.ROSSY_WEB_DIST_DIR,
    resolve(process.cwd(), "apps/desktop/dist"),
    resolve(process.cwd(), "web"),
  ].filter((p): p is string => Boolean(p));
  for (const dir of candidates) {
    if (existsSync(resolve(dir, "index.html"))) {
      return resolve(dir);
    }
  }
  return null;
}

interface CachedStaticAsset {
  mtimeMs: number;
  size: number;
  contentType: string;
  etag: string;
  raw: Buffer;
  gzip?: Buffer;
}

const COMPRESSIBLE_EXTS = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg"]);
const STATIC_ASSET_CACHE = new Map<string, CachedStaticAsset>();

function loadCachedStaticAsset(target: string): CachedStaticAsset | null {
  if (!existsSync(target)) return null;
  const st = statSync(target);
  if (!st.isFile()) return null;
  const existing = STATIC_ASSET_CACHE.get(target);
  if (existing && existing.mtimeMs === st.mtimeMs && existing.size === st.size) {
    return existing;
  }
  const ext = extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const raw = readFileSync(target);
  const etag = `"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`;
  const gzip = COMPRESSIBLE_EXTS.has(ext) && raw.length >= 1024 ? gzipSync(raw, { level: 6 }) : undefined;
  const entry: CachedStaticAsset = {
    mtimeMs: st.mtimeMs,
    size: st.size,
    contentType,
    etag,
    raw,
    ...(gzip ? { gzip } : {}),
  };
  if (STATIC_ASSET_CACHE.size >= 128) {
    const oldest = STATIC_ASSET_CACHE.keys().next().value;
    if (oldest) STATIC_ASSET_CACHE.delete(oldest);
  }
  STATIC_ASSET_CACHE.set(target, entry);
  return entry;
}

function tryServeWebStatic(
  webRoot: string | null,
  req: IncomingMessage,
  reqPath: string,
  res: ServerResponse,
): boolean {
  if (!webRoot) return false;
  if (reqPath.startsWith("/api/") || reqPath === "/mcp" || reqPath === "/health") {
    return false;
  }
  let safePath: string;
  try {
    safePath = decodeURIComponent(reqPath.split("?")[0] ?? "/");
  } catch {
    return false;
  }
  const relative = safePath === "/" ? "index.html" : safePath.replace(/^\/+/, "");
  let target = resolve(webRoot, relative);
  if (!target.startsWith(webRoot + sep) && target !== resolve(webRoot, "index.html")) {
    return false;
  }
  let asset = loadCachedStaticAsset(target);
  if (!asset) {
    // SPA fallback for client routes (avoid falling back for missing asset files like .js/.css)
    if (extname(relative)) return false;
    target = resolve(webRoot, "index.html");
    asset = loadCachedStaticAsset(target);
    if (!asset) return false;
  }

  res.setHeader("etag", asset.etag);
  if (relative.startsWith("assets/")) {
    res.setHeader("cache-control", "public, max-age=31536000, immutable");
  } else {
    res.setHeader("cache-control", "no-cache");
  }
  const inm = req.headers["if-none-match"];
  if (typeof inm === "string" && inm.trim() === asset.etag) {
    res.statusCode = 304;
    res.end();
    return true;
  }

  const acceptEnc = String(req.headers["accept-encoding"] ?? "");
  const sendGzip = Boolean(asset.gzip && /\bgzip\b/i.test(acceptEnc));
  res.statusCode = 200;
  res.setHeader("content-type", asset.contentType);
  if (sendGzip && asset.gzip) {
    res.setHeader("content-encoding", "gzip");
    res.setHeader("vary", "Accept-Encoding");
    res.setHeader("content-length", String(asset.gzip.length));
    res.end(asset.gzip);
  } else {
    res.setHeader("content-length", String(asset.raw.length));
    res.end(asset.raw);
  }
  return true;
}

const TAURI_ORIGINS = new Set([
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
]);

function isSafeDefaultStrictOrigin(origin: string, req: IncomingMessage): boolean {
  if (TAURI_ORIGINS.has(origin)) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  const hostHeader = (req.headers.host ?? "").trim().toLowerCase();
  if (hostHeader && parsed.host.toLowerCase() === hostHeader) {
    return true;
  }
  const pubUrl = (process.env.ROSSY_PUBLIC_URL ?? "").trim();
  if (pubUrl) {
    try {
      if (new URL(pubUrl).origin === parsed.origin) return true;
    } catch {
      // ignore invalid env
    }
  }
  const domain = (process.env.ROSSY_DOMAIN ?? "").trim().toLowerCase();
  if (domain && parsed.hostname.toLowerCase() === domain) {
    return true;
  }
  const isLoopbackReq =
    hostHeader.startsWith("127.0.0.1") ||
    hostHeader.startsWith("localhost") ||
    hostHeader.startsWith("[::1]");
  const isLoopbackOrigin =
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]");
  return isLoopbackReq && isLoopbackOrigin;
}

function setCors(
  req: IncomingMessage,
  res: ServerResponse,
  authMode: "strict" | "demo" = "demo",
): void {
  const configured = process.env.ROSSY_CORS_ORIGINS?.trim();
  const origin = req.headers.origin;
  if (configured === "*") {
    res.setHeader("access-control-allow-origin", "*");
  } else if (configured) {
    const allowed = configured
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (origin && allowed.includes(origin)) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "Origin");
    }
  } else if (authMode === "strict") {
    if (origin && isSafeDefaultStrictOrigin(origin, req)) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "Origin");
    }
  } else {
    res.setHeader("access-control-allow-origin", "*");
  }
  res.setHeader("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader(
    "access-control-allow-headers",
    "content-type,authorization,if-none-match,x-rossy-member-id,x-rossy-agent-id,x-rossy-plugin-version,mcp-session-id,last-event-id",
  );
  res.setHeader("access-control-expose-headers", "mcp-session-id,etag,x-rossy-revision");
}

function sendJson(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  data: unknown,
  authMode: "strict" | "demo" = "demo",
): void {
  setCors(req, res, authMode);
  res.statusCode = statusCode;
  if (statusCode === 413) {
    res.setHeader("connection", "close");
  }
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(data));
}

/** S18: hard cap on request bodies (also protects unauthenticated login / join routes). */
export const MAX_BODY_BYTES = 1024 * 1024;

function payloadTooLarge(): Error & { statusCode: number } {
  const err = new Error(`Payload Too Large: 请求体超过 ${MAX_BODY_BYTES} 字节上限`) as Error & {
    statusCode: number;
  };
  err.statusCode = 413;
  return err;
}

function readRawBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<string> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > limit) {
    if (declared <= limit * 4) {
      return new Promise((_resolve, rejectPromise) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          rejectPromise(payloadTooLarge());
        };
        const timer = setTimeout(finish, 250);
        req.once("end", finish);
        req.once("error", finish);
        req.resume();
      });
    }
    return Promise.reject(payloadTooLarge());
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
    };
    const onData = (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > limit) {
        settled = true;
        cleanup();
        req.pause();
        rejectPromise(payloadTooLarge());
        return;
      }
      chunks.push(buf);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(Buffer.concat(chunks).toString("utf8"));
    };
    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(err);
    };
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

async function readJsonBody(
  req: IncomingMessage,
  limit = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const raw = (await readRawBody(req, limit)).trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function resolveAuth(
  req: IncomingMessage,
  service: RossyService,
  options: { queryToken?: string | null } = {},
): AgentAuthContext {
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader?.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : options.queryToken?.trim() || undefined;

  if (bearerToken) {
    if (bearerToken.startsWith("rsy_usr_")) {
      const authedUser = service.authenticateSessionToken(bearerToken);
      if (authedUser) {
        return {
          memberId: authedUser.member.id,
          sessionId: authedUser.sessionId,
          principalKind: "user_session",
        };
      }
      const err = new Error("Unauthorized: 用户会话已过期或已登出，请重新登录") as Error & {
        statusCode?: number;
      };
      err.statusCode = 401;
      throw err;
    }

    const agent = service.store.getAgentByToken(bearerToken);
    if (agent) {
      const routePath = new URL(req.url ?? "/", "http://localhost").pathname;
      // S3: a revoked token is rejected on EVERY route (audited).
      if (agent.revokedAt) {
        service.rejectRevokedAgent(agent, routePath);
      }
      // S3: on plain REST routes the token must hold the scope the route needs.
      const required = requiredScopeForRestRoute(req.method ?? "GET", routePath);
      if (required === "human_only") {
        const err = new Error(
          `权限不足：Agent 令牌不能调用该接口（${req.method ?? "GET"} ${routePath}），请使用成员账号登录`,
        ) as Error & { statusCode?: number };
        err.statusCode = 403;
        throw err;
      }
      if (required) {
        const decision = evaluateAgentAccess({ agent, requiredScope: required });
        if (!decision.allowed) {
          const err = new Error(decision.reason) as Error & { statusCode?: number };
          err.statusCode = decision.httpStatus;
          throw err;
        }
      }
      const rawPluginVer =
        typeof req.headers["x-rossy-plugin-version"] === "string"
          ? req.headers["x-rossy-plugin-version"].trim().slice(0, 32)
          : "";
      const detectedPluginVersion =
        rawPluginVer || (routePath.startsWith("/api/v1/mcp/") ? "legacy" : undefined);
      service.recordAgentHeartbeat(agent, detectedPluginVersion);
      return {
        memberId: agent.ownerMemberId,
        agentId: agent.id,
        principalKind: "agent_token",
      };
    }
    const err = new Error("Unauthorized: invalid, expired, or rotated Rossy token") as Error & {
      statusCode?: number;
    };
    err.statusCode = 401;
    throw err;
  }

  // In strict production mode, NEVER trust spoofable X-Rossy-Member-Id headers!
  if (service.authMode === "strict") {
    const err = new Error("Unauthorized: 当前服务器处于严格鉴权模式，请先登录后再访问") as Error & {
      statusCode?: number;
    };
    err.statusCode = 401;
    throw err;
  }

  const explicitAgentId =
    typeof req.headers["x-rossy-agent-id"] === "string"
      ? req.headers["x-rossy-agent-id"]
      : undefined;
  if (explicitAgentId) {
    const agent = service.store.getAgent(explicitAgentId);
    if (agent) {
      if (agent.revokedAt) {
        service.rejectRevokedAgent(agent, new URL(req.url ?? "/", "http://localhost").pathname);
      }
      return { memberId: agent.ownerMemberId, agentId: agent.id, principalKind: "demo_fallback" };
    }
  }
  const headerMember =
    typeof req.headers["x-rossy-member-id"] === "string"
      ? req.headers["x-rossy-member-id"]
      : undefined;
  if (headerMember) {
    return { memberId: headerMember, principalKind: "demo_fallback" };
  }
  // S26: no hard-coded seed member id. Demo mode falls back to the first member (see the
  // startup warning in index.ts); with no members at all the request is unauthenticated.
  const fallback = service.store.listMembers()[0]?.id;
  if (!fallback) {
    const err = new Error("Unauthorized: 工作空间尚无任何成员，请先完成初始化") as Error & {
      statusCode?: number;
    };
    err.statusCode = 401;
    throw err;
  }
  return { memberId: fallback, principalKind: "demo_fallback" };
}

function effectiveActorMemberId(
  auth: AgentAuthContext,
  service: RossyService,
  bodyMemberId?: unknown,
): string {
  if (service.authMode === "strict" || auth.principalKind === "user_session") {
    return auth.memberId;
  }
  if (typeof bodyMemberId === "string" && bodyMemberId.trim()) {
    return bodyMemberId;
  }
  return auth.memberId;
}

/**
 * Extract the real client IP for per-IP rate limiting.
 * Only trusts proxy headers when `trustProxy` is enabled (and origin is firewalled/loopback-only):
 * 1. `CF-Connecting-IP` (Cloudflare Tunnel / CDN authoritative edge header)
 * 2. Right-most `X-Forwarded-For` entry (appended by Nginx / Caddy)
 * 3. Direct TCP `socket.remoteAddress`
 */
export function extractClientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const cfIp =
      typeof req.headers["cf-connecting-ip"] === "string"
        ? req.headers["cf-connecting-ip"].trim()
        : "";
    if (cfIp && /^[0-9a-fA-F:.]{2,64}$/.test(cfIp)) {
      return cfIp;
    }
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string") {
      const rightMost = xff
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean)
        .pop();
      if (rightMost) return rightMost;
    }
  }
  return req.socket.remoteAddress || "local";
}

export function createRossyHttpServer(
  service: RossyService,
  options: { webDistDir?: string | null; disableRateLimit?: boolean; trustProxy?: boolean } = {},
): Server {
  const webRoot =
    options.webDistDir !== undefined ? options.webDistDir : resolveWebDistDir();
  // S19: X-Forwarded-For is client-controlled unless a trusted reverse proxy overwrites/appends it.
  const trustProxy =
    options.trustProxy ?? /^(1|true|yes|on)$/i.test(process.env.ROSSY_TRUST_PROXY ?? "");
  const authRateLimiter = new SlidingWindowRateLimiter({
    maxAttempts: options.disableRateLimit ? 10000 : 30,
    windowMs: 5 * 60 * 1000,
  });
  const signupRateLimiter = new SlidingWindowRateLimiter({
    maxAttempts: options.disableRateLimit ? 10000 : 10,
    windowMs: 60 * 60 * 1000,
  });
  const emailCodeRateLimiter = new SlidingWindowRateLimiter({
    maxAttempts: options.disableRateLimit ? 10000 : 8,
    windowMs: 60 * 60 * 1000,
  });
  const imCallbackRateLimiter = new SlidingWindowRateLimiter({
    maxAttempts: options.disableRateLimit ? 10000 : 120,
    windowMs: 60 * 1000,
  });

  return createServer(async (req, res) => {
    setCors(req, res, service.authMode);
    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const path = url.pathname;
    const method = req.method ?? "GET";
    const remoteIp = extractClientIp(req, trustProxy);

    const reply = (statusCode: number, data: unknown) =>
      sendJson(req, res, statusCode, data, service.authMode);
    const inferRequestOrigin = (): string | undefined => {
      const originHdr = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
      if (originHdr && /^https?:\/\//i.test(originHdr)) return originHdr;
      const hostHdr = typeof req.headers.host === "string" ? req.headers.host.trim() : "";
      if (hostHdr) {
        const xfProto =
          typeof req.headers["x-forwarded-proto"] === "string"
            ? req.headers["x-forwarded-proto"].split(",")[0]?.trim()
            : "";
        const proto = xfProto === "https" || xfProto === "http" ? xfProto : "http";
        return `${proto}://${hostHdr}`;
      }
      return undefined;
    };
    const reqOriginHint = inferRequestOrigin();
    if (reqOriginHint && !reqOriginHint.includes("tauri.localhost")) {
      service.setPublicBaseUrlHint(reqOriginHint);
    }
    const canAccessProjectQuiet = (auth: AgentAuthContext, projectId: string): boolean => {
      try {
        service.assertCanAccessProject(auth, projectId);
        return true;
      } catch {
        return false;
      }
    };
    const assertCanAccessGroup = (auth: AgentAuthContext, groupId: string) => {
      const group = service.store.getGroup(groupId);
      if (!group) {
        const err = new Error("协作小组不存在") as Error & { statusCode?: number };
        err.statusCode = 404;
        throw err;
      }
      service.assertCanAccessProject(auth, group.projectId);
    };

    try {
      // ---- Health ----
      if (method === "GET" && path === "/health") {
        reply(200, {
          ok: true,
          service: "rossy-sync-server",
          version: CURRENT_ROSSY_PLUGIN_VERSION,
          authMode: service.authMode,
          initialized: service.store.countUserAccounts() > 0,
          webEnabled: Boolean(webRoot),
        });
        return;
      }

      // ---- Public Collaboration Skill Document (for Web / Windows / CLI Agent setup) ----
      if (method === "GET" && path === "/api/v1/skills/rossy-collab") {
        const skillPath = resolveSkillFilePath();
        if (!skillPath) {
          reply(404, { error: "SKILL.md 未找到" });
          return;
        }
        const markdown = readFileSync(skillPath, "utf8");
        const download = url.searchParams.get("download") === "1";
        res.statusCode = 200;
        res.setHeader("content-type", "text/markdown; charset=utf-8");
        res.setHeader("cache-control", "public, max-age=300");
        res.setHeader(
          "content-disposition",
          download ? 'attachment; filename="SKILL.md"' : 'inline; filename="SKILL.md"',
        );
        res.end(markdown);
        return;
      }

      if (method === "GET" && path === "/api/v1/plugins/rossy-mcp.mjs") {
        const mcpPath = resolveMcpCliFilePath();
        if (!mcpPath) {
          reply(404, { error: "rossy-mcp.mjs 未构建" });
          return;
        }
        const script = readFileSync(mcpPath, "utf8");
        const download = url.searchParams.get("download") === "1";
        res.statusCode = 200;
        res.setHeader("content-type", "application/javascript; charset=utf-8");
        res.setHeader("cache-control", "public, max-age=300");
        res.setHeader(
          "content-disposition",
          download ? 'attachment; filename="rossy-mcp.mjs"' : 'inline; filename="rossy-mcp.mjs"',
        );
        res.end(script);
        return;
      }

      if (method === "GET" && path === "/api/v1/plugins/rossy-hook.mjs") {
        const hookPath = resolveHookCliFilePath();
        if (!hookPath) {
          reply(404, { error: "rossy-hook.mjs 未构建" });
          return;
        }
        const script = readFileSync(hookPath, "utf8");
        const download = url.searchParams.get("download") === "1";
        res.statusCode = 200;
        res.setHeader("content-type", "application/javascript; charset=utf-8");
        res.setHeader("cache-control", "public, max-age=300");
        res.setHeader(
          "content-disposition",
          download ? 'attachment; filename="rossy-hook.mjs"' : 'inline; filename="rossy-hook.mjs"',
        );
        res.end(script);
        return;
      }

      if (method === "GET" && path === "/api/v1/plugins/install-rossy-plugin.mjs") {
        const instPath = resolvePluginInstallerFilePath();
        if (!instPath) {
          reply(404, { error: "安装器未构建，请在服务端运行 npm run mcp:build" });
          return;
        }
        const script = readFileSync(instPath, "utf8");
        const download = url.searchParams.get("download") === "1";
        res.statusCode = 200;
        res.setHeader("content-type", "application/javascript; charset=utf-8");
        res.setHeader("cache-control", "public, max-age=300");
        res.setHeader(
          "content-disposition",
          download
            ? 'attachment; filename="install-rossy-plugin.mjs"'
            : 'inline; filename="install-rossy-plugin.mjs"',
        );
        res.end(script);
        return;
      }

      // ---- Public Auth & Workspace Onboarding Routes ----
      if (method === "GET" && path === "/api/v1/auth/status") {
        reply(200, service.getAuthStatus());
        return;
      }

      if (method === "GET" && path === "/api/v1/auth/challenge") {
        authRateLimiter.checkAndRecord(`auth-challenge:${remoteIp}`);
        res.setHeader("Cache-Control", "no-store");
        reply(200, { challenge: service.issueAuthChallenge() });
        return;
      }

      if (method === "GET" && path === "/api/v1/auth/invite-preview") {
        authRateLimiter.checkAndRecord(`invite-preview:${remoteIp}`);
        const code = (url.searchParams.get("code") ?? "").trim();
        reply(200, service.previewInvite(code));
        return;
      }

      if (method === "GET" && path === "/api/v1/auth/github/start") {
        authRateLimiter.checkAndRecord(`github-start:${remoteIp}`);
        if (!service.isGitHubOAuthEnabled()) {
          reply(503, { error: "GitHub OAuth is not configured on this server" });
          return;
        }
        const inviteCode = (url.searchParams.get("inviteCode") ?? "").trim() || undefined;
        const locale = normalizeLocale(url.searchParams.get("locale"));
        const rawReturnOrigin = url.searchParams.get("returnOrigin");
        const allowedOrigins = service.getAllowedReturnOrigins(reqOriginHint);
        const safeOrigin = resolveSafeReturnOrigin(rawReturnOrigin, allowedOrigins);
        if (!safeOrigin.ok) {
          reply(400, { error: safeOrigin.error });
          return;
        }
        const redirectUri = service.resolveGitHubCallbackUrl(reqOriginHint);
        const { authorizeUrl } = service.startGitHubOAuth({
          ...(inviteCode ? { inviteCode } : {}),
          locale,
          returnOrigin: safeOrigin.origin,
          redirectUri,
        });
        res.statusCode = 302;
        res.setHeader("location", authorizeUrl);
        res.setHeader("cache-control", "no-store");
        res.end();
        return;
      }

      if (method === "GET" && path === "/api/v1/auth/github/callback") {
        authRateLimiter.checkAndRecord(`github-callback:${remoteIp}`);
        const fallbackOrigin =
          service.getAllowedReturnOrigins(reqOriginHint)[0] ??
          reqOriginHint ??
          "http://127.0.0.1:4310";
        const redirectError = (origin: string, msg: string) => {
          res.statusCode = 302;
          res.setHeader("location", `${origin}/#github_auth_error=${encodeURIComponent(msg)}`);
          res.setHeader("cache-control", "no-store");
          res.end();
        };
        if (!service.isGitHubOAuthEnabled()) {
          redirectError(fallbackOrigin, "GitHub OAuth is not configured on this server");
          return;
        }
        const rawState = url.searchParams.get("state");
        const stateCheck = service.verifyGitHubOAuthState(rawState);
        if (!stateCheck.ok) {
          redirectError(fallbackOrigin, "Invalid, expired, or replayed GitHub OAuth state");
          return;
        }
        const safeReturnOrigin = stateCheck.payload.returnOrigin;
        const oauthError = url.searchParams.get("error");
        if (oauthError) {
          const desc = url.searchParams.get("error_description") || oauthError;
          redirectError(safeReturnOrigin, desc);
          return;
        }
        const code = (url.searchParams.get("code") ?? "").trim();
        if (!code) {
          redirectError(safeReturnOrigin, "Missing GitHub authorization code");
          return;
        }
        try {
          const { exchangeCode } = await service.completeGitHubOAuthCallback({
            code,
            statePayload: stateCheck.payload,
            remoteIp,
          });
          res.statusCode = 302;
          res.setHeader(
            "location",
            `${safeReturnOrigin}/#github_auth=${encodeURIComponent(exchangeCode)}`,
          );
          res.setHeader("cache-control", "no-store");
          res.end();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          redirectError(safeReturnOrigin, msg);
        }
        return;
      }

      if (method === "POST" && path === "/api/v1/auth/github/exchange") {
        authRateLimiter.checkAndRecord(`github-exchange:${remoteIp}`);
        const body = await readJsonBody(req);
        const result = service.exchangeGitHubAuthCode(String(body.code ?? ""));
        res.setHeader("cache-control", "no-store");
        reply(200, result);
        return;
      }

      if (
        (method === "GET" && path === "/api/v1/admin/metrics") ||
        (method === "POST" && path === "/api/v1/admin/metrics/test-alert")
      ) {
        const expectedToken = (process.env.ROSSY_ADMIN_METRICS_TOKEN ?? "").trim();
        if (!expectedToken) {
          reply(404, { error: `Route not found: ${method} ${path}` });
          return;
        }
        const authHeader =
          typeof req.headers.authorization === "string" ? req.headers.authorization : "";
        const provided = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
        const expectedBuf = Buffer.from(expectedToken, "utf8");
        const providedBuf = Buffer.from(provided, "utf8");
        const valid =
          expectedBuf.length > 0 &&
          providedBuf.length === expectedBuf.length &&
          timingSafeEqual(expectedBuf, providedBuf);
        if (!valid) {
          reply(401, { error: "Unauthorized: invalid admin metrics token" });
          return;
        }
        res.setHeader("cache-control", "no-store");
        if (method === "POST" && path === "/api/v1/admin/metrics/test-alert") {
          const result = await service.sendTestEmailQuotaAlert();
          reply(200, result);
          return;
        }
        reply(200, service.getAdminMetrics());
        return;
      }

      if (method === "POST" && path === "/api/v1/auth/bootstrap") {
        authRateLimiter.checkAndRecord(`bootstrap:${remoteIp}`);
        const body = await readJsonBody(req);
        const result = await service.bootstrapWorkspaceAsync({
          workspaceName: String(body.workspaceName ?? "Rossy 协作空间"),
          ...(typeof body.workspaceDescription === "string"
            ? { workspaceDescription: body.workspaceDescription }
            : {}),
          displayName: String(body.displayName ?? ""),
          email: String(body.email ?? ""),
          password: String(body.password ?? ""),
          ...(typeof body.bootstrapToken === "string"
            ? { bootstrapToken: body.bootstrapToken }
            : {}),
          ...(typeof body.initialProjectName === "string"
            ? { initialProjectName: body.initialProjectName }
            : {}),
          ...(typeof body.deviceLabel === "string" ? { deviceLabel: body.deviceLabel } : {}),
        });
        reply(201, result);
        return;
      }

      if (method === "POST" && path === "/api/v1/auth/send-code") {
        emailCodeRateLimiter.checkAndRecord(`send-code:${remoteIp}`);
        const body = await readJsonBody(req);
        const result = await service.sendEmailVerificationCode({
          email: String(body.email ?? ""),
          purpose: String(body.purpose ?? "") as "register" | "reset_password",
          ...(typeof body.locale === "string" ? { locale: normalizeLocale(body.locale) } : {}),
          ...(typeof body.turnstileToken === "string"
            ? { turnstileToken: body.turnstileToken }
            : {}),
          ...(body.challengeProof && typeof body.challengeProof === "object"
            ? { challengeProof: body.challengeProof as Record<string, unknown> }
            : {}),
          ...(typeof body.honeypot === "string" ? { honeypot: body.honeypot } : {}),
          remoteIp,
        });
        reply(200, result);
        return;
      }

      if (method === "POST" && path === "/api/v1/auth/reset-password") {
        authRateLimiter.checkAndRecord(`reset-password:${remoteIp}`);
        const body = await readJsonBody(req);
        const result = await service.resetPasswordWithCodeAsync({
          email: String(body.email ?? ""),
          code: String(body.code ?? ""),
          newPassword: String(body.newPassword ?? ""),
        });
        reply(200, result);
        return;
      }

      if (method === "POST" && path === "/api/v1/auth/register") {
        signupRateLimiter.checkAndRecord(`register:${remoteIp}`);
        const body = await readJsonBody(req);
        const result = await service.registerPublicWorkspaceAsync({
          ...(typeof body.workspaceName === "string" ? { workspaceName: body.workspaceName } : {}),
          ...(typeof body.workspaceDescription === "string"
            ? { workspaceDescription: body.workspaceDescription }
            : {}),
          ...(typeof body.displayName === "string" && body.displayName.trim()
            ? { displayName: body.displayName }
            : {}),
          email: String(body.email ?? ""),
          password: String(body.password ?? ""),
          ...(typeof body.initialProjectName === "string"
            ? { initialProjectName: body.initialProjectName }
            : {}),
          ...(typeof body.seedStarterNodes === "boolean"
            ? { seedStarterNodes: body.seedStarterNodes }
            : {}),
          ...(typeof body.deviceLabel === "string" ? { deviceLabel: body.deviceLabel } : {}),
          ...(typeof body.verificationCode === "string"
            ? { verificationCode: body.verificationCode }
            : {}),
          ...(typeof body.turnstileToken === "string"
            ? { turnstileToken: body.turnstileToken }
            : {}),
          ...(typeof body.honeypot === "string" ? { honeypot: body.honeypot } : {}),
          ...(typeof body.locale === "string" ? { locale: normalizeLocale(body.locale) } : {}),
          remoteIp,
        });
        reply(201, result);
        return;
      }

      if (method === "POST" && path === "/api/v1/auth/login") {
        const body = await readJsonBody(req);
        authRateLimiter.checkAndRecord(`login:${remoteIp}:${String(body.email ?? "").toLowerCase()}`);
        const result = await service.loginWithPasswordAsync({
          email: String(body.email ?? ""),
          password: String(body.password ?? ""),
          ...(typeof body.deviceLabel === "string" ? { deviceLabel: body.deviceLabel } : {}),
        });
        reply(200, result);
        return;
      }

      if (method === "POST" && path === "/api/v1/auth/join") {
        const body = await readJsonBody(req);
        authRateLimiter.checkAndRecord(`join:${remoteIp}`);
        const result = await service.joinWithInviteAsync({
          inviteCode: String(body.inviteCode ?? ""),
          email: String(body.email ?? ""),
          password: String(body.password ?? ""),
          displayName: String(body.displayName ?? ""),
          ...(Array.isArray(body.roles) ? { roles: body.roles.map(String) } : {}),
          ...(Array.isArray(body.keywords) ? { keywords: body.keywords.map(String) } : {}),
          ...(typeof body.summary === "string" ? { summary: body.summary } : {}),
          ...(typeof body.defaultAutonomy === "string"
            ? { defaultAutonomy: body.defaultAutonomy as AutonomyLevel }
            : {}),
          ...(typeof body.deviceLabel === "string" ? { deviceLabel: body.deviceLabel } : {}),
        });
        reply(201, result);
        return;
      }

      if (method === "GET" && path === "/api/v1/auth/me") {
        const auth = resolveAuth(req, service);
        const member = service.store.getMember(auth.memberId);
        const workspace = service.resolveWorkspaceForMember(auth.memberId);
        if (!member || !workspace) {
          reply(404, { error: "Account or workspace not found" });
          return;
        }
        reply(200, {
          user: {
            member,
            workspace,
            authMode: service.authMode,
            sessionId: auth.sessionId ?? "demo_session",
          },
          activeSessionsCount: service.store.countActiveSessionsForMember(member.id),
        });
        return;
      }

      if (method === "POST" && path === "/api/v1/auth/logout") {
        const auth = resolveAuth(req, service);
        service.logoutSession(auth.sessionId);
        reply(200, { ok: true });
        return;
      }

      if (method === "POST" && path === "/api/v1/auth/change-password") {
        const auth = resolveAuth(req, service);
        authRateLimiter.checkAndRecord(`change-password:${remoteIp}:${auth.memberId}`);
        const body = await readJsonBody(req);
        const result = await service.changePasswordAsync({
          memberId: auth.memberId,
          ...(auth.sessionId ? { currentSessionId: auth.sessionId } : {}),
          currentPassword: String(body.currentPassword ?? ""),
          newPassword: String(body.newPassword ?? ""),
        });
        reply(200, result);
        return;
      }

      if (method === "PATCH" && path === "/api/v1/auth/profile") {
        const auth = resolveAuth(req, service);
        const body = await readJsonBody(req);
        const member = service.updateMyProfile(auth.memberId, {
          ...(typeof body.displayName === "string" ? { displayName: body.displayName } : {}),
          ...(body.githubLogin === null
            ? { githubLogin: null }
            : typeof body.githubLogin === "string"
              ? { githubLogin: body.githubLogin }
              : {}),
          ...(typeof body.defaultAutonomy === "string"
            ? { defaultAutonomy: body.defaultAutonomy as AutonomyLevel }
            : {}),
          ...(body.manifest && typeof body.manifest === "object"
            ? { manifest: body.manifest as Partial<Member["manifest"]> }
            : {}),
        });
        reply(200, { member });
        return;
      }

      if (method === "GET" && path === "/api/v1/auth/sessions") {
        const auth = resolveAuth(req, service);
        const sessions = service.listMyUserSessions(auth.memberId, auth.sessionId);
        reply(200, { sessions });
        return;
      }

      if (method === "POST" && path === "/api/v1/auth/sessions/revoke-others") {
        const auth = resolveAuth(req, service);
        const result = service.revokeOtherUserSessions(auth.memberId, auth.sessionId);
        reply(200, result);
        return;
      }

      const revokeUserSessionMatch = /^\/api\/v1\/auth\/sessions\/([^/]+)$/.exec(path);
      if (method === "DELETE" && revokeUserSessionMatch) {
        const auth = resolveAuth(req, service);
        const sessionId = decodeURIComponent(revokeUserSessionMatch[1]!);
        const result = service.revokeMyUserSession(auth.memberId, sessionId, auth.sessionId);
        reply(200, result);
        return;
      }

      // ---- Workspace Governance & Invites ----
      if (method === "GET" && path === "/api/v1/workspace") {
        const auth = resolveAuth(req, service);
        const actor = service.store.getMember(auth.memberId);
        const wsId = service.resolveWorkspaceIdForMember(auth.memberId);
        const workspace = service.store.getWorkspace(wsId) ?? null;
        const members = service.store.listMembersForWorkspace(wsId);
        const projects = service.store
          .listProjectsForWorkspace(wsId)
          .filter((p) => canViewProject(p, actor))
          .filter((p) => canAccessProjectQuiet(auth, p.id));
        const invites =
          actor && isWorkspaceAdmin(actor) && workspace
            ? service.store.listInvites(workspace.id)
            : [];
        const securitySummary = service.getSecurityPosture();
        reply(200, { workspace, members, projects, invites, securitySummary });
        return;
      }

      if (method === "PATCH" && path === "/api/v1/workspace") {
        const auth = resolveAuth(req, service);
        const body = await readJsonBody(req);
        const workspace = service.updateWorkspaceSettings(auth.memberId, {
          ...(typeof body.name === "string" ? { name: body.name } : {}),
          ...(typeof body.description === "string" ? { description: body.description } : {}),
          ...(body.autonomyCap === null
            ? { autonomyCap: null }
            : typeof body.autonomyCap === "string"
              ? { autonomyCap: body.autonomyCap as AutonomyLevel }
              : {}),
        });
        reply(200, { workspace });
        return;
      }

      if (method === "POST" && path === "/api/v1/workspace/invites") {
        const auth = resolveAuth(req, service);
        const body = await readJsonBody(req);
        const invite = service.createWorkspaceInvite(auth.memberId, {
          ...(typeof body.role === "string" ? { role: body.role as WorkspaceRole } : {}),
          ...(Array.isArray(body.projectIds) ? { projectIds: body.projectIds.map(String) } : {}),
          ...(typeof body.maxUses === "number" ? { maxUses: body.maxUses } : {}),
          ...(typeof body.expiresInHours === "number"
            ? { expiresInHours: body.expiresInHours }
            : {}),
        });
        reply(201, { invite });
        return;
      }

      const revokeInviteMatch = /^\/api\/v1\/workspace\/invites\/([^/]+)\/revoke$/.exec(path);
      if (method === "POST" && revokeInviteMatch) {
        const auth = resolveAuth(req, service);
        const code = decodeURIComponent(revokeInviteMatch[1]!);
        const invite = service.revokeWorkspaceInvite(auth.memberId, code);
        reply(200, { invite });
        return;
      }

      const memberRoleMatch = /^\/api\/v1\/workspace\/members\/([^/]+)\/role$/.exec(path);
      if (method === "PATCH" && memberRoleMatch) {
        const auth = resolveAuth(req, service);
        const targetId = decodeURIComponent(memberRoleMatch[1]!);
        const body = await readJsonBody(req);
        const member = service.updateMemberWorkspaceRole(
          auth.memberId,
          targetId,
          body.role === "admin" ? "admin" : "member",
        );
        reply(200, { member });
        return;
      }

      // ---- Short-Lived Single-Use SSE Ticket ----
      if (method === "POST" && path === "/api/v1/events/ticket") {
        const auth = resolveAuth(req, service);
        const body = await readJsonBody(req);
        const projectId = typeof body.projectId === "string" && body.projectId ? body.projectId : undefined;
        if (projectId) {
          service.assertCanAccessProject(auth, projectId);
        }
        const issued = service.issueSseTicket(auth, projectId);
        reply(200, issued);
        return;
      }

      // ---- SSE Realtime Event Stream ----
      if (method === "GET" && path === "/api/v1/events") {
        const projectId = url.searchParams.get("projectId") ?? undefined;
        const ticket = url.searchParams.get("ticket");
        let auth: AgentAuthContext;
        if (ticket) {
          const consumed = service.consumeSseTicket(ticket, projectId);
          if (!consumed) {
            reply(401, { error: "Unauthorized: invalid or expired SSE ticket" });
            return;
          }
          auth = consumed;
        } else {
          const queryToken = url.searchParams.get("token");
          const allowLegacyQueryToken = /^(1|true|yes)$/i.test(
            process.env.ROSSY_ALLOW_SSE_QUERY_TOKEN ?? "",
          );
          if (queryToken && service.authMode === "strict" && !allowLegacyQueryToken) {
            reply(401, {
              error:
                "Unauthorized: 严格模式下禁止在 SSE URL 中传递明文 ?token=，请先调用 POST /api/v1/events/ticket 获取一次性票据或使用 Authorization Header",
            });
            return;
          }
          auth = resolveAuth(req, service, {
            ...(service.authMode === "strict" && !allowLegacyQueryToken ? {} : { queryToken }),
          });
        }
        const memberId =
          service.authMode === "strict" || auth.principalKind === "user_session"
            ? auth.memberId
            : (url.searchParams.get("memberId") ?? auth.memberId);
        // S4: subscribing to a project requires being able to see it.
        if (projectId) {
          service.assertCanAccessProject({ ...auth, memberId }, projectId);
        }
        const enforceVisibility = service.shouldEnforceVisibility(auth);
        const sseAgentId = auth.principalKind === "agent_token" ? auth.agentId : undefined;
        const sseWorkspaceId = service.resolveWorkspaceIdForMember(memberId);
        res.statusCode = 200;
        res.setHeader("content-type", "text/event-stream; charset=utf-8");
        res.setHeader("cache-control", "no-cache");
        res.setHeader("connection", "keep-alive");
        res.setHeader("x-accel-buffering", "no");
        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, memberId })}\n\n`);

        const remove = service.realtime.addClient({
          id: randomUUID(),
          ...(memberId ? { memberId } : {}),
          workspaceId: sseWorkspaceId,
          ...(projectId ? { projectId } : {}),
          // S4: every broadcast is filtered by THIS subscriber's workspace / project / node visibility.
          canReceive: (message) =>
            service.canReceiveRealtime(
              {
                memberId,
                workspaceId: sseWorkspaceId,
                ...(sseAgentId ? { agentId: sseAgentId } : {}),
                enforceVisibility,
              },
              message,
            ),
          res,
        });
        req.on("close", remove);
        return;
      }

      // ---- Streamable HTTP MCP Endpoint (2025-03-26: POST + GET SSE + DELETE) ----
      if (method === "POST" && path === "/mcp") {
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        const incomingSession =
          typeof req.headers["mcp-session-id"] === "string"
            ? req.headers["mcp-session-id"]
            : undefined;
        const sessionId =
          incomingSession ??
          (body.method === "initialize" ? `rossy_mcp_${randomUUID().slice(0, 12)}` : undefined);
        if (sessionId) {
          res.setHeader("mcp-session-id", sessionId);
        }
        // JSON-RPC notifications have no id -> return 202 Accepted per MCP Streamable HTTP spec.
        if (body.id === undefined) {
          res.statusCode = 202;
          res.end();
          return;
        }
        const rpcRes = service.handleMcpJsonRpc(body, auth);
        reply(200, rpcRes);
        return;
      }

      if (method === "GET" && path === "/mcp") {
        const auth = resolveAuth(req, service);
        if (auth.agentId && service.store.getAgent(auth.agentId)?.revokedAt) {
          reply(401, { error: "Unauthorized: Rossy Agent token has been revoked" });
          return;
        }
        const sessionId =
          typeof req.headers["mcp-session-id"] === "string"
            ? req.headers["mcp-session-id"]
            : `rossy_mcp_${randomUUID().slice(0, 12)}`;
        const mcpEnforce = service.shouldEnforceVisibility(auth);
        const mcpAgentId = auth.principalKind === "agent_token" ? auth.agentId : undefined;
        const mcpWorkspaceId = service.resolveWorkspaceIdForMember(auth.memberId);
        res.statusCode = 200;
        res.setHeader("content-type", "text/event-stream; charset=utf-8");
        res.setHeader("cache-control", "no-cache");
        res.setHeader("connection", "keep-alive");
        res.setHeader("x-accel-buffering", "no");
        res.setHeader("mcp-session-id", sessionId);
        res.write(`: rossy mcp streamable-http connected (${sessionId})\n\n`);

        const remove = service.realtime.addClient({
          // S22: the client-supplied session id is NOT used as the map key, so a reconnect with
          // the same mcp-session-id cannot be torn down by the old connection's close handler.
          id: `${sessionId}::${randomUUID()}`,
          memberId: auth.memberId,
          workspaceId: mcpWorkspaceId,
          protocol: "mcp",
          canReceive: (message) =>
            service.canReceiveRealtime(
              {
                memberId: auth.memberId,
                workspaceId: mcpWorkspaceId,
                ...(mcpAgentId ? { agentId: mcpAgentId } : {}),
                enforceVisibility: mcpEnforce,
              },
              message,
            ),
          res,
        });
        req.on("close", remove);
        return;
      }

      if (method === "DELETE" && path === "/mcp") {
        res.statusCode = 204;
        res.end();
        return;
      }

      // ---- MCP Stdio Bridge REST Endpoints ----
      if (method === "POST" && path === "/api/v1/mcp/resources/read") {
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        const result = service.readMcpResource(String(body.uri ?? ""), auth);
        reply(200, result);
        return;
      }

      if (method === "POST" && path === "/api/v1/mcp/prompts/get") {
        const body = await readJsonBody(req);
        resolveAuth(req, service);
        const result = service.getMcpPrompt(
          String(body.name ?? ""),
          (body.arguments ?? {}) as Record<string, unknown>,
        );
        reply(200, result);
        return;
      }

      const mcpToolMatch = /^\/api\/v1\/mcp\/tools\/([^/]+)$/.exec(path);
      if (method === "POST" && mcpToolMatch) {
        const toolName = decodeURIComponent(mcpToolMatch[1]!);
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        const result = service.executeMcpTool(toolName, body, auth);
        reply(200, result);
        return;
      }

      // ---- Agent Plugin Heartbeat & Hook Endpoints (Antigravity / Codex / WorkBuddy / Claude) ----
      if (method === "GET" && path === "/api/v1/mcp/heartbeat") {
        const auth = resolveAuth(req, service);
        const agent = auth.agentId ? service.store.getAgent(auth.agentId) : undefined;
        if (agent && auth.principalKind !== "agent_token") {
          const rawPluginVer =
            typeof req.headers["x-rossy-plugin-version"] === "string"
              ? req.headers["x-rossy-plugin-version"].trim().slice(0, 32)
              : "";
          service.recordAgentHeartbeat(agent, rawPluginVer || "legacy");
        }
        res.setHeader("cache-control", "no-store");
        reply(200, {
          ok: true,
          agentId: agent?.id ?? auth.agentId ?? null,
          serverVersion: CURRENT_ROSSY_PLUGIN_VERSION,
        });
        return;
      }

      if (method === "GET" && path === "/api/v1/mcp/agent-dispatches/pending") {
        const auth = resolveAuth(req, service);
        const projectId = url.searchParams.get("projectId") || undefined;
        const maxCharsParam = url.searchParams.get("maxContentChars");
        const maxContentChars = maxCharsParam ? Number(maxCharsParam) : undefined;
        const peekParam = (url.searchParams.get("peek") ?? "").trim().toLowerCase();
        const peek = peekParam === "1" || peekParam === "true";
        const result = service.handoff.getPendingAgentDispatchesForMcp(auth, {
          ...(projectId ? { projectId } : {}),
          ...(maxContentChars && Number.isFinite(maxContentChars) ? { maxContentChars } : {}),
          ...(peek ? { peek: true } : {}),
        });
        reply(200, result);
        return;
      }

      if (method === "POST" && path === "/api/v1/mcp/agent-dispatches/consume") {
        const auth = resolveAuth(req, service);
        const body = await readJsonBody(req);
        const dispatchIds = Array.isArray(body.dispatchIds) ? body.dispatchIds.map(String) : [];
        const result = service.consumeAgentDispatchesForMcp(auth, {
          dispatchIds,
          ...(typeof body.agentName === "string" ? { agentName: body.agentName } : {}),
        });
        reply(200, result);
        return;
      }

      // ---- GitHub Integrations (Local gh CLI Bridge + GitHub App Webhook) ----
      if (method === "POST" && path === "/api/v1/integrations/github/sync-pr") {
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        const prTitle =
          body.githubPr && typeof body.githubPr === "object"
            ? String((body.githubPr as Record<string, unknown>).title ?? "")
            : "";
        const prNode = service.resolveNodeForPrSync(
          String(body.branch ?? ""),
          prTitle,
          typeof body.nodeId === "string" && body.nodeId ? body.nodeId : undefined,
        );
        if (prNode) service.assertCanAccessNode(auth, prNode.id);
        const prAgentId = service.resolveActingAgentId(auth, body.agentId);
        const result = service.syncGitHubPr({
          ...(prNode ? { nodeId: prNode.id } : {}),
          branch: String(body.branch ?? ""),
          ...(typeof body.repoName === "string" ? { repoName: body.repoName } : {}),
          ...(typeof body.worktreePath === "string" ? { worktreePath: body.worktreePath } : {}),
          ownerMemberId: effectiveActorMemberId(auth, service, body.ownerMemberId),
          ...(prAgentId ? { agentId: prAgentId } : {}),
          ...(Array.isArray(body.changedFiles)
            ? { changedFiles: body.changedFiles.map(String) }
            : {}),
          ...(typeof body.latestCommit === "string" ? { latestCommit: body.latestCommit } : {}),
          githubPr: body.githubPr as GitHubPrInfo,
        });
        reply(200, result);
        return;
      }

      if (method === "POST" && path === "/api/v1/integrations/github/webhook") {
        // S7: strict mode refuses unsigned GitHub webhooks entirely (checked before reading).
        if (service.authMode === "strict" && !process.env.ROSSY_GITHUB_WEBHOOK_SECRET) {
          reply(503, {
            error:
              "GitHub Webhook 未启用：严格模式下必须配置 ROSSY_GITHUB_WEBHOOK_SECRET 才能接收 GitHub 事件",
          });
          return;
        }
        const rawBody = await readRawBody(req);
        const payload = rawBody.trim()
          ? (JSON.parse(rawBody) as Record<string, unknown>)
          : {};
        const eventName =
          typeof req.headers["x-github-event"] === "string"
            ? req.headers["x-github-event"]
            : "ping";
        const signature256 =
          typeof req.headers["x-hub-signature-256"] === "string"
            ? req.headers["x-hub-signature-256"]
            : undefined;
        const secret = process.env.ROSSY_GITHUB_WEBHOOK_SECRET || undefined;
        const result = service.handleGitHubWebhook({
          eventName,
          ...(signature256 ? { signature256 } : {}),
          rawBody,
          payload,
          ...(secret ? { secret } : {}),
        });
        reply(200, result);
        return;
      }

      // ---- Projects ----
      if (method === "GET" && path === "/api/v1/projects") {
        const auth = resolveAuth(req, service);
        const viewer = service.store.getMember(auth.memberId);
        const wsId = service.resolveWorkspaceIdForMember(auth.memberId);
        const includeArchived = url.searchParams.get("includeArchived") === "true";
        const projects = service.store
          .listProjectsForWorkspace(wsId, { includeArchived })
          .filter((p) => canViewProject(p, viewer))
          .filter((p) => canAccessProjectQuiet(auth, p.id));
        reply(200, { projects });
        return;
      }

      if (method === "POST" && path === "/api/v1/projects") {
        const auth = resolveAuth(req, service);
        const body = await readJsonBody(req);
        const project = service.createProject({
          name: String(body.name ?? "新项目"),
          description: typeof body.description === "string" ? body.description : "",
          defaultTrack: (body.defaultTrack as ProjectTrack) ?? "engineering",
          repoUrls: Array.isArray(body.repoUrls) ? body.repoUrls.map(String) : [],
          creatorMemberId: auth.memberId,
          ...(Array.isArray(body.adminMemberIds)
            ? { adminMemberIds: body.adminMemberIds.map(String) }
            : {}),
          ...(Array.isArray(body.memberIds) ? { memberIds: body.memberIds.map(String) } : {}),
        });
        reply(201, { project });
        return;
      }

      const patchProjectMatch = /^\/api\/v1\/projects\/([^/]+)$/.exec(path);
      if (method === "PATCH" && patchProjectMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(patchProjectMatch[1]!);
        const body = await readJsonBody(req);
        const project = service.updateProjectSettings(auth.memberId, projectId, {
          ...(typeof body.name === "string" ? { name: body.name } : {}),
          ...(typeof body.description === "string" ? { description: body.description } : {}),
          ...(body.defaultTrack === "engineering" || body.defaultTrack === "general"
            ? { defaultTrack: body.defaultTrack as ProjectTrack }
            : {}),
          ...(typeof body.maxAutoHops === "number" ? { maxAutoHops: body.maxAutoHops } : {}),
          ...(typeof body.autoGraphFromBlockingRequest === "boolean"
            ? { autoGraphFromBlockingRequest: body.autoGraphFromBlockingRequest }
            : {}),
          ...(Array.isArray(body.repoUrls) ? { repoUrls: body.repoUrls.map(String) } : {}),
          ...(body.collabPolicy && typeof body.collabPolicy === "object"
            ? { collabPolicy: body.collabPolicy as Partial<ProjectCollabPolicy> }
            : {}),
        });
        reply(200, { project });
        return;
      }

      if (method === "DELETE" && patchProjectMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(patchProjectMatch[1]!);
        const result = service.deleteProject(auth.memberId, projectId);
        reply(200, result);
        return;
      }

      const archiveProjectMatch = /^\/api\/v1\/projects\/([^/]+)\/archive$/.exec(path);
      if (method === "POST" && archiveProjectMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(archiveProjectMatch[1]!);
        const body = await readJsonBody(req);
        const archived = typeof body.archived === "boolean" ? body.archived : true;
        const project = service.archiveProject(auth.memberId, projectId, archived);
        reply(200, { project });
        return;
      }

      const govMatch = /^\/api\/v1\/projects\/([^/]+)\/governance$/.exec(path);
      if (method === "PATCH" && govMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(govMatch[1]!);
        const body = await readJsonBody(req);
        const project = service.updateProjectGovernance(auth.memberId, projectId, {
          ...(Array.isArray(body.adminMemberIds)
            ? { adminMemberIds: body.adminMemberIds.map(String) }
            : {}),
          ...(Array.isArray(body.memberIds) ? { memberIds: body.memberIds.map(String) } : {}),
        });
        reply(200, { project });
        return;
      }

      const snapMatch = /^\/api\/v1\/projects\/([^/]+)\/snapshot$/.exec(path);
      if (method === "GET" && snapMatch) {
        const projectId = decodeURIComponent(snapMatch[1]!);
        const auth = resolveAuth(req, service);
        service.assertCanAccessProject(auth, projectId);
        const viewerMemberId =
          service.authMode === "strict" || auth.principalKind === "user_session"
            ? auth.memberId
            : (url.searchParams.get("viewerMemberId") ?? auth.memberId);
        if (auth.agentId || auth.principalKind === "agent_token") {
          res.setHeader("cache-control", "private, no-store");
          reply(200, service.handoff.snapshotForCaller(projectId, auth));
          return;
        }
        const meta = service.getProjectSnapshotMeta(projectId, viewerMemberId);
        res.setHeader("etag", meta.etag);
        res.setHeader("x-rossy-revision", String(meta.revision));
        res.setHeader("cache-control", "private, no-cache");
        const inm = req.headers["if-none-match"];
        if (typeof inm === "string" && inm.trim() === meta.etag) {
          res.statusCode = 304;
          res.end();
          return;
        }
        const { raw } = service.getProjectSnapshotSerialized(projectId, viewerMemberId);
        res.statusCode = 200;
        res.setHeader("content-type", "application/json; charset=utf-8");
        const acceptEnc = String(req.headers["accept-encoding"] ?? "");
        if (raw.length >= 4096 && /\bgzip\b/i.test(acceptEnc)) {
          const gz = gzipSync(raw, { level: 4 });
          res.setHeader("content-encoding", "gzip");
          res.setHeader("vary", "Accept-Encoding");
          res.setHeader("content-length", String(gz.length));
          res.end(gz);
        } else {
          res.setHeader("content-length", String(raw.length));
          res.end(raw);
        }
        return;
      }

      const changesMatch = /^\/api\/v1\/projects\/([^/]+)\/changes$/.exec(path);
      if (method === "GET" && changesMatch) {
        const projectId = decodeURIComponent(changesMatch[1]!);
        const auth = resolveAuth(req, service);
        service.assertCanAccessProject(auth, projectId);
        const viewerMemberId =
          service.authMode === "strict" || auth.principalKind === "user_session"
            ? auth.memberId
            : (url.searchParams.get("viewerMemberId") ?? auth.memberId);
        const sinceRev = Number(url.searchParams.get("sinceRevision") ?? "0");
        const delta = service.getProjectChanges(projectId, sinceRev, viewerMemberId);
        res.setHeader("etag", delta.etag);
        res.setHeader("x-rossy-revision", String(delta.revision));
        reply(200, delta);
        return;
      }

      const searchMatch = /^\/api\/v1\/projects\/([^/]+)\/search$/.exec(path);
      if (method === "GET" && searchMatch) {
        const projectId = decodeURIComponent(searchMatch[1]!);
        const auth = resolveAuth(req, service);
        service.assertCanAccessProject(auth, projectId);
        const viewerMemberId =
          service.authMode === "strict" || auth.principalKind === "user_session" || auth.agentId || auth.principalKind === "agent_token"
            ? auth.memberId
            : (url.searchParams.get("viewerMemberId") ?? auth.memberId);
        const rawQ = url.searchParams.get("q");
        const rawMemberId = url.searchParams.get("memberId");
        const nodes = service.searchProject(projectId, {
          ...(rawQ ? { q: rawQ } : {}),
          ...(rawMemberId ? { memberId: rawMemberId } : {}),
          priority: (url.searchParams.get("priority") as PriorityLevel | "P0_P1" | "all") ?? "all",
          timeRange:
            (url.searchParams.get("timeRange") as "all" | "today" | "7d" | "stale_48h") ?? "all",
          track: (url.searchParams.get("track") as ProjectTrack | "all") ?? "all",
          status: (url.searchParams.get("status") as InferredNodeStatus | "all") ?? "all",
          viewerMemberId,
        });
        reply(200, { nodes: auth.agentId || auth.principalKind === "agent_token" ? service.handoff.projectNodesForAgent(nodes) : nodes });
        return;
      }

      const dupMatch = /^\/api\/v1\/projects\/([^/]+)\/check-duplicate$/.exec(path);
      if (method === "POST" && dupMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(dupMatch[1]!);
        service.assertCanAccessProject(auth, projectId);
        const body = await readJsonBody(req);
        const matches = service.checkSimilarNodes(
          projectId,
          String(body.text ?? ""),
          typeof body.excludeNodeId === "string" ? body.excludeNodeId : undefined,
          service.shouldEnforceVisibility(auth) ? auth.memberId : undefined,
        );
        reply(200, { matches });
        return;
      }

      const projGraphCsMatch = /^\/api\/v1\/projects\/([^/]+)\/graph-changesets$/.exec(path);
      if (projGraphCsMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(projGraphCsMatch[1]!);
        if (method === "GET") {
          const statusParam = url.searchParams.get("status");
          const statuses = statusParam
            ? (statusParam
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean) as Array<
                "pending" | "partially_applied" | "applied" | "rejected" | "stale" | "reverted"
              >)
            : undefined;
          const mineOnly = url.searchParams.get("mine") === "1" || url.searchParams.get("mine") === "true";
          const changeSets = service.listGraphChangeSetsForViewer(auth, projectId, {
            ...(statuses ? { statuses } : {}),
            mineOnly,
          });
          reply(200, { changeSets });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          const result = service.proposeGraphChangeSet(auth, {
            projectId,
            source:
              body.source === "agent_proposal" ||
              body.source === "request_rule" ||
              body.source === "doc_plan_agent" ||
              body.source === "doc_plan_local"
                ? body.source
                : "doc_plan_local",
            summary: String(body.summary ?? ""),
            ops: Array.isArray(body.ops) ? (body.ops as never[]) : [],
            perOpConfidence: Array.isArray(body.perOpConfidence)
              ? body.perOpConfidence.map(Number)
              : [],
            ...(Array.isArray(body.groundedInEventIds)
              ? { groundedInEventIds: body.groundedInEventIds.map(String) }
              : {}),
            ...(Array.isArray(body.groundedInArtifactIds)
              ? { groundedInArtifactIds: body.groundedInArtifactIds.map(String) }
              : {}),
            ...(typeof body.baseGraphVersion === "number"
              ? { baseGraphVersion: body.baseGraphVersion }
              : {}),
            ...(typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
              ? { idempotencyKey: body.idempotencyKey.trim() }
              : {}),
          });
          reply(201, result);
          return;
        }
      }

      const graphMetricsMatch = /^\/api\/v1\/projects\/([^/]+)\/graph-metrics$/.exec(path);
      if (method === "GET" && graphMetricsMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(graphMetricsMatch[1]!);
        const days = Number(url.searchParams.get("days") ?? 28);
        const metrics = service.getGraphMetrics(auth, projectId, Number.isFinite(days) ? days : 28);
        reply(200, metrics);
        return;
      }

      const getGraphCsMatch = /^\/api\/v1\/graph-changesets\/([^/]+)$/.exec(path);
      if (method === "GET" && getGraphCsMatch) {
        const auth = resolveAuth(req, service);
        const csId = decodeURIComponent(getGraphCsMatch[1]!);
        const changeSet = service.getGraphChangeSetForViewer(auth, csId);
        reply(200, { changeSet });
        return;
      }

      const applyGraphCsMatch = /^\/api\/v1\/graph-changesets\/([^/]+)\/apply$/.exec(path);
      if (method === "POST" && applyGraphCsMatch) {
        const auth = resolveAuth(req, service);
        const csId = decodeURIComponent(applyGraphCsMatch[1]!);
        const body = await readJsonBody(req);
        const result = service.applyGraphChangeSet(auth, csId, {
          ...(Array.isArray(body.acceptedOpIndexes)
            ? { acceptedOpIndexes: body.acceptedOpIndexes.map(Number) }
            : {}),
          ...(body.opOverrides && typeof body.opOverrides === "object"
            ? { opOverrides: body.opOverrides as Record<number, Record<string, unknown>> }
            : {}),
          ...(typeof body.acknowledgeNewWarnings === "boolean"
            ? { acknowledgeNewWarnings: body.acknowledgeNewWarnings }
            : {}),
        });
        reply(200, result);
        return;
      }

      const rejectGraphCsMatch = /^\/api\/v1\/graph-changesets\/([^/]+)\/reject$/.exec(path);
      if (method === "POST" && rejectGraphCsMatch) {
        const auth = resolveAuth(req, service);
        const csId = decodeURIComponent(rejectGraphCsMatch[1]!);
        const body = await readJsonBody(req);
        const changeSet = service.rejectGraphChangeSet(auth, csId, {
          ...(Array.isArray(body.opIndexes) ? { opIndexes: body.opIndexes.map(Number) } : {}),
          ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
        });
        reply(200, { changeSet });
        return;
      }

      const revertGraphCsMatch = /^\/api\/v1\/graph-changesets\/([^/]+)\/revert$/.exec(path);
      if (method === "POST" && revertGraphCsMatch) {
        const auth = resolveAuth(req, service);
        const csId = decodeURIComponent(revertGraphCsMatch[1]!);
        const body = await readJsonBody(req);
        const result = service.revertGraphChangeSet(auth, csId, {
          ...(typeof body.batchId === "string" && body.batchId ? { batchId: body.batchId } : {}),
          ...(body.mode === "partial" || body.mode === "full" ? { mode: body.mode } : {}),
        });
        reply(200, result);
        return;
      }

      const deletedNodesMatch = /^\/api\/v1\/projects\/([^/]+)\/deleted-nodes$/.exec(path);
      if (method === "GET" && deletedNodesMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(deletedNodesMatch[1]!);
        const nodes = service.listDeletedNodes(auth, projectId);
        reply(200, { nodes });
        return;
      }

      const layoutMatch = /^\/api\/v1\/projects\/([^/]+)\/auto-layout$/.exec(path);
      if (method === "POST" && layoutMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(layoutMatch[1]!);
        service.assertCanAccessProject(auth, projectId);
        const nodes = service.autoLayoutProject(projectId);
        reply(200, { nodes });
        return;
      }

      const batchPosMatch = /^\/api\/v1\/projects\/([^/]+)\/positions$/.exec(path);
      if (method === "POST" && batchPosMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(batchPosMatch[1]!);
        service.assertCanAccessProject(auth, projectId);
        const body = await readJsonBody(req);
        const rawPositions = Array.isArray(body.positions) ? body.positions : [];
        const positions = rawPositions.map((p: Record<string, unknown>) => ({
          nodeId: String(p.nodeId ?? ""),
          posX: Number(p.posX),
          posY: Number(p.posY),
        }));
        for (const p of positions) {
          if (p.nodeId) service.assertCanAccessNode(auth, p.nodeId);
        }
        const nodes = service.batchUpdateNodePositions(projectId, positions);
        reply(200, { nodes });
        return;
      }

      // ---- Project Chat Bot Notification Channels (Feishu / DingTalk / WeCom / Slack) ----
      const projChatBotsMatch = /^\/api\/v1\/projects\/([^/]+)\/chat-bots$/.exec(path);
      if (projChatBotsMatch) {
        const projectId = decodeURIComponent(projChatBotsMatch[1]!);
        const auth = resolveAuth(req, service);
        if (method === "GET") {
          const snap = service.getProjectSnapshot(projectId, auth.memberId);
          reply(200, { channels: snap.chatBotChannels });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          const channel = service.createProjectChatBot(auth, projectId, {
            platform: String(body.platform ?? "") as ChatBotPlatform,
            name: String(body.name ?? ""),
            webhookUrl: String(body.webhookUrl ?? ""),
            ...(typeof body.secret === "string" && body.secret.trim()
              ? { secret: body.secret.trim() }
              : {}),
            ...(Array.isArray(body.events)
              ? { events: body.events.map(String) as ChatBotEventType[] }
              : {}),
            ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
          });
          reply(201, { channel });
          return;
        }
      }

      const projWeeklyPushMatch = /^\/api\/v1\/projects\/([^/]+)\/weekly-report\/push$/.exec(path);
      if (method === "POST" && projWeeklyPushMatch) {
        const projectId = decodeURIComponent(projWeeklyPushMatch[1]!);
        const auth = resolveAuth(req, service);
        const body = await readJsonBody(req);
        const result = await service.pushWeeklyReportToChatBots(
          auth,
          projectId,
          {
            title: String(body.title ?? ""),
            headline: String(body.headline ?? ""),
            summary: String(body.summary ?? ""),
            ...(Array.isArray(body.botIds) ? { botIds: body.botIds.map(String) } : {}),
          },
          reqOriginHint,
        );
        reply(result.deliveredCount > 0 ? 200 : 502, result);
        return;
      }

      const projChatBotTestMatch = /^\/api\/v1\/projects\/([^/]+)\/chat-bots\/([^/]+)\/test$/.exec(path);
      if (method === "POST" && projChatBotTestMatch) {
        const projectId = decodeURIComponent(projChatBotTestMatch[1]!);
        const botId = decodeURIComponent(projChatBotTestMatch[2]!);
        const auth = resolveAuth(req, service);
        const result = await service.testProjectChatBot(auth, projectId, botId, reqOriginHint);
        reply(result.ok ? 200 : 502, result);
        return;
      }

      const projChatBotItemMatch = /^\/api\/v1\/projects\/([^/]+)\/chat-bots\/([^/]+)$/.exec(path);
      if (projChatBotItemMatch) {
        const projectId = decodeURIComponent(projChatBotItemMatch[1]!);
        const botId = decodeURIComponent(projChatBotItemMatch[2]!);
        const auth = resolveAuth(req, service);
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const channel = service.updateProjectChatBot(auth, projectId, botId, {
            ...(typeof body.platform === "string"
              ? { platform: body.platform as ChatBotPlatform }
              : {}),
            ...(typeof body.name === "string" ? { name: body.name } : {}),
            ...(typeof body.webhookUrl === "string" ? { webhookUrl: body.webhookUrl } : {}),
            ...(typeof body.secret === "string" ? { secret: body.secret } : {}),
            ...(typeof body.clearSecret === "boolean" ? { clearSecret: body.clearSecret } : {}),
            ...(Array.isArray(body.events)
              ? { events: body.events.map(String) as ChatBotEventType[] }
              : {}),
            ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
          });
          reply(200, { channel });
          return;
        }
        if (method === "DELETE") {
          const resDelete = service.deleteProjectChatBot(auth, projectId, botId);
          reply(200, resDelete);
          return;
        }
      }

      // ---- Bidirectional Enterprise IM App Integrations (Feishu / DingTalk / WeCom) ----
      const imCallbackMatch =
        /^\/api\/v1\/integrations\/im\/(feishu|dingtalk|wecom)\/([^/]+)\/callback$/.exec(path);
      if ((method === "GET" || method === "POST") && imCallbackMatch) {
        const platform = imCallbackMatch[1]! as ImChannelPlatform;
        const integrationId = decodeURIComponent(imCallbackMatch[2]!);
        imCallbackRateLimiter.checkAndRecord(`im-callback:${remoteIp}:${integrationId}`);
        const rawBody = method === "POST" ? await readRawBody(req) : "";
        const normalizedHeaders: Record<string, string | undefined> = {};
        for (const [hk, hv] of Object.entries(req.headers)) {
          normalizedHeaders[hk.toLowerCase()] = Array.isArray(hv) ? hv[0] : hv;
        }
        const cbRes = await service.imChannels.handlePlatformCallback(platform, integrationId, {
          method,
          query: url.searchParams,
          headers: normalizedHeaders,
          rawBody,
        });
        if (typeof cbRes.body === "string") {
          setCors(req, res, service.authMode);
          res.statusCode = cbRes.statusCode;
          res.setHeader("content-type", cbRes.contentType);
          res.end(cbRes.body);
          return;
        }
        reply(cbRes.statusCode, cbRes.body);
        return;
      }

      const projImIntsMatch = /^\/api\/v1\/projects\/([^/]+)\/im-integrations$/.exec(path);
      if (projImIntsMatch) {
        const projectId = decodeURIComponent(projImIntsMatch[1]!);
        const auth = resolveAuth(req, service);
        if (method === "GET") {
          service.assertCanAccessProject(auth, projectId);
          const integrations = service.imChannels.listProjectIntegrations(projectId, auth.memberId);
          reply(200, { integrations });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          const integration = service.imChannels.createProjectImIntegration(auth, projectId, {
            platform: String(body.platform ?? "") as ImChannelPlatform,
            name: String(body.name ?? ""),
            appId: String(body.appId ?? ""),
            appSecret: String(body.appSecret ?? ""),
            ...(typeof body.agentId === "string" ? { agentId: body.agentId } : {}),
            ...(typeof body.defaultChatId === "string" ? { defaultChatId: body.defaultChatId } : {}),
            ...(typeof body.apiBaseUrl === "string" ? { apiBaseUrl: body.apiBaseUrl } : {}),
            ...(typeof body.verificationToken === "string"
              ? { verificationToken: body.verificationToken }
              : {}),
            ...(typeof body.encryptKey === "string" ? { encryptKey: body.encryptKey } : {}),
            ...(typeof body.enableInteractiveCards === "boolean"
              ? { enableInteractiveCards: body.enableInteractiveCards }
              : {}),
            ...(typeof body.enableInboundIntake === "boolean"
              ? { enableInboundIntake: body.enableInboundIntake }
              : {}),
            ...(typeof body.enableCloudDocSync === "boolean"
              ? { enableCloudDocSync: body.enableCloudDocSync }
              : {}),
            ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
          });
          reply(201, { integration });
          return;
        }
      }

      const projImIntTestMatch =
        /^\/api\/v1\/projects\/([^/]+)\/im-integrations\/([^/]+)\/test$/.exec(path);
      if (method === "POST" && projImIntTestMatch) {
        const projectId = decodeURIComponent(projImIntTestMatch[1]!);
        const integrationId = decodeURIComponent(projImIntTestMatch[2]!);
        const auth = resolveAuth(req, service);
        const result = await service.imChannels.testProjectImIntegration(
          auth,
          projectId,
          integrationId,
        );
        reply(result.ok ? 200 : 502, result);
        return;
      }

      const projImIntItemMatch =
        /^\/api\/v1\/projects\/([^/]+)\/im-integrations\/([^/]+)$/.exec(path);
      if (projImIntItemMatch) {
        const projectId = decodeURIComponent(projImIntItemMatch[1]!);
        const integrationId = decodeURIComponent(projImIntItemMatch[2]!);
        const auth = resolveAuth(req, service);
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const integration = service.imChannels.updateProjectImIntegration(
            auth,
            projectId,
            integrationId,
            {
              ...(typeof body.name === "string" ? { name: body.name } : {}),
              ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
              ...(typeof body.appId === "string" ? { appId: body.appId } : {}),
              ...(typeof body.appSecret === "string" ? { appSecret: body.appSecret } : {}),
              ...(typeof body.agentId === "string" ? { agentId: body.agentId } : {}),
              ...(typeof body.defaultChatId === "string"
                ? { defaultChatId: body.defaultChatId }
                : {}),
              ...(typeof body.apiBaseUrl === "string" ? { apiBaseUrl: body.apiBaseUrl } : {}),
              ...(typeof body.verificationToken === "string"
                ? { verificationToken: body.verificationToken }
                : {}),
              ...(typeof body.clearVerificationToken === "boolean"
                ? { clearVerificationToken: body.clearVerificationToken }
                : {}),
              ...(typeof body.encryptKey === "string" ? { encryptKey: body.encryptKey } : {}),
              ...(typeof body.clearEncryptKey === "boolean"
                ? { clearEncryptKey: body.clearEncryptKey }
                : {}),
              ...(typeof body.enableInteractiveCards === "boolean"
                ? { enableInteractiveCards: body.enableInteractiveCards }
                : {}),
              ...(typeof body.enableInboundIntake === "boolean"
                ? { enableInboundIntake: body.enableInboundIntake }
                : {}),
              ...(typeof body.enableCloudDocSync === "boolean"
                ? { enableCloudDocSync: body.enableCloudDocSync }
                : {}),
            },
          );
          reply(200, { integration });
          return;
        }
        if (method === "DELETE") {
          const resDelete = service.imChannels.deleteProjectImIntegration(
            auth,
            projectId,
            integrationId,
          );
          reply(200, resDelete);
          return;
        }
      }

      if (path === "/api/v1/workspace/im-bindings") {
        const auth = resolveAuth(req, service);
        if (method === "GET") {
          const rawPlatform = url.searchParams.get("platform");
          const platform =
            rawPlatform === "feishu" || rawPlatform === "dingtalk" || rawPlatform === "wecom"
              ? rawPlatform
              : undefined;
          const bindings = service.imChannels.listWorkspaceImBindings(auth, platform);
          reply(200, { bindings });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          const binding = service.imChannels.upsertWorkspaceImBinding(auth, {
            memberId: String(body.memberId ?? auth.memberId),
            platform: String(body.platform ?? "") as ImChannelPlatform,
            externalUserId: String(body.externalUserId ?? ""),
            ...(typeof body.externalEmail === "string"
              ? { externalEmail: body.externalEmail }
              : {}),
            ...(typeof body.externalDisplayName === "string"
              ? { externalDisplayName: body.externalDisplayName }
              : {}),
          });
          reply(201, { binding });
          return;
        }
      }

      if (method === "POST" && path === "/api/v1/workspace/im-bindings/auto-match") {
        const auth = resolveAuth(req, service);
        const body = await readJsonBody(req);
        const projectId = String(body.projectId ?? "");
        const result = await service.imChannels.autoMatchImBindingsByEmail(
          auth,
          projectId,
          typeof body.integrationId === "string" ? body.integrationId : undefined,
        );
        reply(200, result);
        return;
      }

      const imBindingItemMatch = /^\/api\/v1\/workspace\/im-bindings\/([^/]+)$/.exec(path);
      if (method === "DELETE" && imBindingItemMatch) {
        const auth = resolveAuth(req, service);
        const bindingId = decodeURIComponent(imBindingItemMatch[1]!);
        const resDelete = service.imChannels.deleteWorkspaceImBinding(auth, bindingId);
        reply(200, resDelete);
        return;
      }

      // ---- Solo Onboarding: Simulated Teammate Handoff & Ghost Graph Drill ----
      const simHandoffMatch = /^\/api\/v1\/projects\/([^/]+)\/simulate-handoff$/.exec(path);
      if (simHandoffMatch) {
        const projectId = decodeURIComponent(simHandoffMatch[1]!);
        const auth = resolveAuth(req, service);
        if (method === "POST") {
          const body = await readJsonBody(req);
          const rawLocale =
            typeof body.locale === "string" ? body.locale : url.searchParams.get("locale");
          const result = service.simulateTeammateHandoff(auth, projectId, {
            ...(rawLocale ? { locale: normalizeLocale(rawLocale) } : {}),
          });
          reply(201, result);
          return;
        }
        if (method === "DELETE") {
          const result = service.clearSimulatedTeammateHandoff(auth, projectId);
          reply(200, result);
          return;
        }
      }

      // ---- Project Peer Collaboration Groups ----
      const projGroupsMatch = /^\/api\/v1\/projects\/([^/]+)\/groups$/.exec(path);
      if (projGroupsMatch) {
        const projectId = decodeURIComponent(projGroupsMatch[1]!);
        const auth = resolveAuth(req, service);
        service.assertCanAccessProject(auth, projectId);
        if (method === "GET") {
          const includeArchived = url.searchParams.get("includeArchived") === "true";
          const groups = service.store.listGroupsForProject(projectId, includeArchived);
          reply(200, { groups });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          const group = service.createPeerGroup(
            effectiveActorMemberId(auth, service, body.actorMemberId),
            {
              projectId,
              name: String(body.name ?? ""),
              ...(typeof body.description === "string" ? { description: body.description } : {}),
              ...(typeof body.color === "string" ? { color: body.color as GroupColor } : {}),
              ...(Array.isArray(body.memberIds) ? { memberIds: body.memberIds.map(String) } : {}),
            },
          );
          reply(201, { group });
          return;
        }
      }

      const patchGroupMatch = /^\/api\/v1\/groups\/([^/]+)$/.exec(path);
      if (method === "PATCH" && patchGroupMatch) {
        const groupId = decodeURIComponent(patchGroupMatch[1]!);
        const auth = resolveAuth(req, service);
        assertCanAccessGroup(auth, groupId);
        const body = await readJsonBody(req);
        const group = service.updatePeerGroup(
          effectiveActorMemberId(auth, service, body.actorMemberId),
          groupId,
          {
            ...(typeof body.name === "string" ? { name: body.name } : {}),
            ...(typeof body.description === "string" ? { description: body.description } : {}),
            ...(typeof body.color === "string" ? { color: body.color as GroupColor } : {}),
            ...(Array.isArray(body.memberIds) ? { memberIds: body.memberIds.map(String) } : {}),
          },
        );
        reply(200, { group });
        return;
      }

      const joinGroupMatch = /^\/api\/v1\/groups\/([^/]+)\/(join|leave)$/.exec(path);
      if (method === "POST" && joinGroupMatch) {
        const groupId = decodeURIComponent(joinGroupMatch[1]!);
        const mode = joinGroupMatch[2] as "join" | "leave";
        const auth = resolveAuth(req, service);
        assertCanAccessGroup(auth, groupId);
        const body = await readJsonBody(req);
        const group = service.joinOrLeavePeerGroup(
          effectiveActorMemberId(auth, service, body.actorMemberId),
          groupId,
          mode,
        );
        reply(200, { group });
        return;
      }

      const archiveGroupMatch = /^\/api\/v1\/groups\/([^/]+)\/archive$/.exec(path);
      if (method === "POST" && archiveGroupMatch) {
        const groupId = decodeURIComponent(archiveGroupMatch[1]!);
        const auth = resolveAuth(req, service);
        assertCanAccessGroup(auth, groupId);
        const body = await readJsonBody(req);
        const group = service.archivePeerGroup(
          effectiveActorMemberId(auth, service, body.actorMemberId),
          groupId,
          body.archive !== false,
        );
        reply(200, { group });
        return;
      }

      // ---- Nodes ----
      if (method === "POST" && path === "/api/v1/nodes") {
        const auth = resolveAuth(req, service);
        const body = await readJsonBody(req);
        service.assertCanAccessProject(auth, String(body.projectId ?? ""));
        for (const refId of [
          ...(typeof body.parentId === "string" && body.parentId ? [body.parentId] : []),
          ...(Array.isArray(body.linkedParentIds) ? body.linkedParentIds.map(String) : []),
        ]) {
          const ref = service.assertCanAccessNode(auth, refId);
          if (ref.projectId !== String(body.projectId ?? "")) {
            reply(400, { error: "父节点必须属于同一项目" });
            return;
          }
        }
        const nodeAuthorAgentId =
          typeof body.authorAgentId === "string" || auth.principalKind === "agent_token"
            ? service.resolveActingAgentId(auth, body.authorAgentId)
            : undefined;
        const nodeInput = {
          projectId: String(body.projectId ?? ""),
          title: String(body.title ?? "新节点"),
          description: typeof body.description === "string" ? body.description : "",
          track: (body.track as ProjectTrack) ?? "general",
          ...(typeof body.priority === "string"
            ? { priority: body.priority as PriorityLevel }
            : {}),
          ...(typeof body.parentId === "string" && body.parentId
            ? { parentId: body.parentId }
            : {}),
          ...(Array.isArray(body.linkedParentIds)
            ? { linkedParentIds: body.linkedParentIds.map(String) }
            : {}),
          ...(typeof body.promotedToCanvas === "boolean"
            ? { promotedToCanvas: body.promotedToCanvas }
            : {}),
          ...(Array.isArray(body.groundedInEventIds)
            ? { groundedInEventIds: body.groundedInEventIds.map(String) }
            : {}),
          ...(nodeAuthorAgentId ? { authorAgentId: nodeAuthorAgentId } : {}),
          ...(typeof body.forceCreate === "boolean" ? { forceCreate: body.forceCreate } : {}),
          dependsOn: Array.isArray(body.dependsOn) ? body.dependsOn.map(String) : [],
          ownerMemberIds: Array.isArray(body.ownerMemberIds)
            ? body.ownerMemberIds.map(String)
            : [],
          ...(Array.isArray(body.groupIds) ? { groupIds: body.groupIds.map(String) } : {}),
          ...(body.groupVisibility === "group_only" || body.groupVisibility === "project"
            ? { groupVisibility: body.groupVisibility as NodeGroupVisibility }
            : {}),
          ...(typeof body.autonomyOverride === "string"
            ? { autonomyOverride: body.autonomyOverride as AutonomyLevel }
            : {}),
          ...(typeof body.posX === "number" ? { posX: body.posX } : {}),
          ...(typeof body.posY === "number" ? { posY: body.posY } : {}),
        };
        const rawInitReq =
          body.initialRequest && typeof body.initialRequest === "object"
            ? (body.initialRequest as Record<string, unknown>)
            : null;
        if (rawInitReq && typeof rawInitReq.body === "string" && rawInitReq.body.trim()) {
          const result = service.createNodeWithInitialRequest(nodeInput, {
            authorMemberId: effectiveActorMemberId(auth, service, rawInitReq.authorMemberId),
            ...(nodeAuthorAgentId ? { authorAgentId: nodeAuthorAgentId } : {}),
            body: rawInitReq.body,
            targetMemberIds: Array.isArray(rawInitReq.targetMemberIds)
              ? rawInitReq.targetMemberIds.map(String)
              : [],
            blocking: Boolean(rawInitReq.blocking),
            ...(rawInitReq.requiresBusinessAcceptance === true ? { requiresBusinessAcceptance: true } : {}),
            ...(Array.isArray(rawInitReq.acceptanceCriteria)
              ? { acceptanceCriteria: rawInitReq.acceptanceCriteria.map(String) }
              : {}),
          });
          reply(201, result);
          return;
        }
        const node = service.createNode(nodeInput);
        reply(201, { node });
        return;
      }

      const continuationMatch = /^\/api\/v1\/agent-sessions\/([^/]+)\/continuation$/.exec(path);
      if (continuationMatch && (method === "GET" || method === "POST")) {
        const auth = resolveAuth(req, service);
        reply(200, service.delivery.continuation(auth, decodeURIComponent(continuationMatch[1]!),
          method === "POST" ? await readJsonBody(req) : undefined));
        return;
      }
      const deliveryRoute = /^\/api\/v1\/nodes\/([^/]+)\/(delivery-rules|delivery-reference|impact-preview)$/.exec(path);
      if (method === "POST" && deliveryRoute) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(deliveryRoute[1]!);
        const body = await readJsonBody(req);
        if (deliveryRoute[2] === "delivery-rules") {
          reply(200, { rules: service.delivery.setRules(auth, nodeId, String(body.artifactId ?? ""), body.rules) });
        } else if (deliveryRoute[2] === "delivery-reference") {
          reply(200, { reference: service.delivery.link(auth, nodeId, body) });
        } else {
          reply(200, service.delivery.preview(auth, nodeId, body as unknown as import("../../../packages/protocol/src/delivery.ts").ImpactSelection));
        }
        return;
      }
      const impactReview = /^\/api\/v1\/projects\/([^/]+)\/impact-reviews\/([^/]+)$/.exec(path);
      if (method === "POST" && impactReview) {
        const auth = resolveAuth(req, service);
        reply(200, service.delivery.resolve(auth, decodeURIComponent(impactReview[1]!),
          decodeURIComponent(impactReview[2]!), await readJsonBody(req)));
        return;
      }

      // ---- Node Artifacts (Non-Dev Deliverables, AI Handoff Docs & Cloud Links) ----
      const addArtifactMatch = /^\/api\/v1\/nodes\/([^/]+)\/artifacts$/.exec(path);
      if (method === "POST" && addArtifactMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(addArtifactMatch[1]!);
        service.assertCanAccessNode(auth, nodeId);
        // Allow up to 15 MB JSON body ONLY for base64 file uploads (10 MB raw limit enforced inside).
        const body = await readJsonBody(req, 15 * 1024 * 1024);
        const rawMode = String(body.mode ?? "link");
        const mode: "link" | "file" | "markdown" | "text" =
          rawMode === "file" || rawMode === "markdown" || rawMode === "text" ? rawMode : "link";
        const uploadedByAgentId =
          typeof body.uploadedByAgentId === "string" || auth.principalKind === "agent_token"
            ? service.resolveActingAgentId(auth, body.uploadedByAgentId)
            : undefined;
        const role =
          body.role === "handoff" || body.role === "reference" || body.role === "working_draft"
            ? body.role
            : undefined;
        const targetNodeForArtifact = service.store.getNode(nodeId);
        // Only auto-sync arbitrary new Feishu cloud doc URLs on human user sessions (prevents Agent confused-deputy reads)
        const shouldAutoSyncFeishuDoc =
          auth.principalKind === "user_session" &&
          mode === "link" &&
          body.impact === undefined && body.syncCloudDoc !== false &&
          typeof body.uri === "string" &&
          Boolean(parseFeishuDocUrl(body.uri.trim())) &&
          Boolean(
            targetNodeForArtifact &&
              service.imChannels.findActiveFeishuDocIntegration(targetNodeForArtifact.projectId),
          );
        if (
          shouldAutoSyncFeishuDoc &&
          typeof body.uri === "string" &&
          body.uri.trim()
        ) {
          try {
            const synced = await service.imChannels.syncFeishuDocArtifact({
              auth,
              nodeId,
              docUrl: body.uri.trim(),
              ...(typeof body.title === "string" && body.title.trim() ? { title: body.title } : {}),
              ...(typeof body.logicalKey === "string" ? { logicalKey: body.logicalKey } : {}),
              ...(role ? { role } : {}),
              ...(typeof body.summary === "string" ? { summary: body.summary } : {}),
              ...(Array.isArray(body.contractHighlights)
                ? { contractHighlights: body.contractHighlights.map((c) => String(c)) }
                : {}),
              ...(Array.isArray(body.handoffToMemberIds)
                ? { handoffToMemberIds: body.handoffToMemberIds.map(String) }
                : {}),
              ...(uploadedByAgentId ? { uploadedByAgentId } : {}),
            });
            reply(201, { ...synced, cloudDocSynced: true });
            return;
          } catch (syncErr) {
            // Gracefully fall back to standard link artifact with actionable hint if doc permission isn't granted
            const hint = syncErr instanceof Error ? syncErr.message : String(syncErr);
            const fallbackSummary = [
              typeof body.summary === "string" ? body.summary.trim() : "",
              `（云文档正文未拉取：${hint}）`,
            ]
              .filter(Boolean)
              .join(" ");
            const fallbackRes = service.addNodeArtifact({
              nodeId,
              mode: "link",
              title: String(body.title ?? ""),
              uri: body.uri.trim(),
              ...(role ? { role } : {}),
              ...(typeof body.logicalKey === "string" ? { logicalKey: body.logicalKey } : {}),
              summary: fallbackSummary,
              ...(Array.isArray(body.contractHighlights)
                ? { contractHighlights: body.contractHighlights.map((c) => String(c)) }
                : {}),
              ...(Array.isArray(body.handoffToMemberIds)
                ? { handoffToMemberIds: body.handoffToMemberIds.map(String) }
                : {}),
              uploadedByMemberId: effectiveActorMemberId(auth, service, body.uploadedByMemberId),
              ...(uploadedByAgentId ? { uploadedByAgentId } : {}),
            });
            reply(201, { ...fallbackRes, cloudDocSynced: false, cloudDocSyncError: hint });
            return;
          }
        }
        const result = service.handoff.addNodeArtifact({
          ...(body.impact !== undefined ? { publication: service.delivery.prepare(auth, nodeId,
            body.impact as import("../../../packages/protocol/src/delivery.ts").ImpactPublication) } : {}),
          nodeId,
          mode,
          title: String(body.title ?? ""),
          ...(typeof body.uri === "string" ? { uri: body.uri } : {}),
          ...(typeof body.fileName === "string" ? { fileName: body.fileName } : {}),
          ...(typeof body.mimeType === "string" ? { mimeType: body.mimeType } : {}),
          ...(typeof body.contentBase64 === "string" ? { contentBase64: body.contentBase64 } : {}),
          ...(typeof body.content === "string" ? { content: body.content } : {}),
          ...(role ? { role } : {}),
          ...(typeof body.logicalKey === "string" ? { logicalKey: body.logicalKey } : {}),
          ...(typeof body.summary === "string" ? { summary: body.summary } : {}),
          ...(Array.isArray(body.contractHighlights)
            ? { contractHighlights: body.contractHighlights.map((c) => String(c)) }
            : {}),
          ...(Array.isArray(body.handoffToMemberIds)
            ? { handoffToMemberIds: body.handoffToMemberIds.map(String) }
            : {}),
          uploadedByMemberId: effectiveActorMemberId(auth, service, body.uploadedByMemberId),
          ...(uploadedByAgentId ? { uploadedByAgentId } : {}),
        });
        reply(201, result);
        return;
      }

      const syncFeishuDocMatch = /^\/api\/v1\/nodes\/([^/]+)\/artifacts\/sync-feishu-doc$/.exec(
        path,
      );
      if (method === "POST" && syncFeishuDocMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(syncFeishuDocMatch[1]!);
        const body = await readJsonBody(req);
        const uploadedByAgentId =
          typeof body.uploadedByAgentId === "string" || auth.principalKind === "agent_token"
            ? service.resolveActingAgentId(auth, body.uploadedByAgentId)
            : undefined;
        const role =
          body.role === "handoff" || body.role === "reference" || body.role === "working_draft"
            ? body.role
            : undefined;
        const result = await service.imChannels.syncFeishuDocArtifact({
          auth,
          nodeId,
          docUrl: String(body.docUrl ?? body.uri ?? ""),
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(typeof body.logicalKey === "string" ? { logicalKey: body.logicalKey } : {}),
          ...(role ? { role } : {}),
          ...(typeof body.summary === "string" ? { summary: body.summary } : {}),
          ...(Array.isArray(body.contractHighlights)
            ? { contractHighlights: body.contractHighlights.map((c) => String(c)) }
            : {}),
          ...(Array.isArray(body.handoffToMemberIds)
            ? { handoffToMemberIds: body.handoffToMemberIds.map(String) }
            : {}),
          ...(typeof body.integrationId === "string" ? { integrationId: body.integrationId } : {}),
          ...(uploadedByAgentId ? { uploadedByAgentId } : {}),
        });
        reply(201, result);
        return;
      }

      const resyncDocMatch = /^\/api\/v1\/nodes\/([^/]+)\/artifacts\/([^/]+)\/resync-doc$/.exec(
        path,
      );
      if (method === "POST" && resyncDocMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(resyncDocMatch[1]!);
        const artifactId = decodeURIComponent(resyncDocMatch[2]!);
        const result = await service.imChannels.resyncFeishuDocArtifact(auth, nodeId, artifactId);
        reply(201, result);
        return;
      }

      const ackArtifactMatch = /^\/api\/v1\/nodes\/([^/]+)\/artifacts\/([^/]+)\/ack$/.exec(path);
      if (method === "POST" && ackArtifactMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(ackArtifactMatch[1]!);
        const artifactId = decodeURIComponent(ackArtifactMatch[2]!);
        const result = service.acknowledgeNodeArtifact(auth, nodeId, artifactId);
        reply(200, result);
        return;
      }

      const dispatchArtifactMatch =
        /^\/api\/v1\/nodes\/([^/]+)\/artifacts\/([^/]+)\/dispatch-agent$/.exec(path);
      if (method === "POST" && dispatchArtifactMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(dispatchArtifactMatch[1]!);
        const artifactId = decodeURIComponent(dispatchArtifactMatch[2]!);
        const body = await readJsonBody(req);
        const targetNodeId =
          typeof body.targetNodeId === "string" && body.targetNodeId.trim()
            ? body.targetNodeId.trim()
            : undefined;
        const result = service.handoff.approveArtifactForAgent(auth, nodeId, artifactId, targetNodeId, body.grant);
        reply(200, result);
        return;
      }

      const dispatchRequestMatch = /^\/api\/v1\/requests\/([^/]+)\/dispatch-agent$/.exec(path);
      if (method === "POST" && dispatchRequestMatch) {
        const auth = resolveAuth(req, service);
        const requestId = decodeURIComponent(dispatchRequestMatch[1]!);
        const result = service.handoff.approveRequestForAgent(auth, requestId, (await readJsonBody(req)).grant);
        reply(200, result);
        return;
      }

      const approveDispatchMatch = /^\/api\/v1\/agent-dispatches\/([^/]+)\/approve$/.exec(path);
      if (method === "POST" && approveDispatchMatch) {
        const auth = resolveAuth(req, service);
        const dispatchId = decodeURIComponent(approveDispatchMatch[1]!);
        const result = service.handoff.approveAgentDispatch(auth, dispatchId, (await readJsonBody(req)).grant);
        reply(200, result);
        return;
      }

      const dismissDispatchMatch = /^\/api\/v1\/agent-dispatches\/([^/]+)\/dismiss$/.exec(path);
      if (method === "POST" && dismissDispatchMatch) {
        const auth = resolveAuth(req, service);
        const dispatchId = decodeURIComponent(dismissDispatchMatch[1]!);
        const result = service.dismissAgentDispatch(auth, dispatchId);
        reply(200, result);
        return;
      }

      const delArtifactMatch = /^\/api\/v1\/nodes\/([^/]+)\/artifacts\/([^/]+)$/.exec(path);
      if (method === "DELETE" && delArtifactMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(delArtifactMatch[1]!);
        const artifactId = decodeURIComponent(delArtifactMatch[2]!);
        service.assertCanAccessNode(auth, nodeId);
        const node = service.removeNodeArtifact(nodeId, artifactId);
        reply(200, { node });
        return;
      }

      const getArtifactMatch = /^\/api\/v1\/artifacts\/([^/]+)\/content$/.exec(path);
      if (method === "GET" && getArtifactMatch) {
        const auth = resolveAuth(req, service, { queryToken: url.searchParams.get("token") });
        const artifactId = decodeURIComponent(getArtifactMatch[1]!);
        const { buffer, mimeType, fileName } = service.readArtifactContent(auth, artifactId);
        const disposition = url.searchParams.get("download") === "1" ? "attachment" : "inline";
        res.statusCode = 200;
        res.setHeader("content-type", mimeType);
        res.setHeader("x-content-type-options", "nosniff");
        res.setHeader("cache-control", "private, max-age=60");
        res.setHeader(
          "content-disposition",
          `${disposition}; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        );
        res.end(buffer);
        return;
      }

      const patchNodeMatch = /^\/api\/v1\/nodes\/([^/]+)$/.exec(path);
      if (method === "PATCH" && patchNodeMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(patchNodeMatch[1]!);
        service.assertCanAccessNode(auth, nodeId);
        const body = await readJsonBody(req);
        const node = service.updateNode(nodeId, {
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(typeof body.description === "string" ? { description: body.description } : {}),
          ...(typeof body.priority === "string"
            ? { priority: body.priority as PriorityLevel }
            : {}),
          ...(typeof body.track === "string" ? { track: body.track as ProjectTrack } : {}),
          ...(body.primaryOwnerMemberId === null
            ? { primaryOwnerMemberId: null }
            : typeof body.primaryOwnerMemberId === "string"
              ? { primaryOwnerMemberId: body.primaryOwnerMemberId }
              : {}),
          ...(Array.isArray(body.ownerMemberIds)
            ? { ownerMemberIds: body.ownerMemberIds.map(String) }
            : {}),
          ...(Array.isArray(body.groupIds) ? { groupIds: body.groupIds.map(String) } : {}),
          ...(body.groupVisibility === "group_only" || body.groupVisibility === "project"
            ? { groupVisibility: body.groupVisibility as NodeGroupVisibility }
            : {}),
          ...(body.autonomyOverride === null
            ? { autonomyOverride: null }
            : typeof body.autonomyOverride === "string"
              ? { autonomyOverride: body.autonomyOverride as AutonomyLevel }
              : {}),
          ...(Array.isArray(body.dependsOn) ? { dependsOn: body.dependsOn.map(String) } : {}),
          ...(typeof body.promotedToCanvas === "boolean"
            ? { promotedToCanvas: body.promotedToCanvas }
            : {}),
        });
        reply(200, { node });
        return;
      }

      const deleteNodeMatch = /^\/api\/v1\/nodes\/([^/]+)$/.exec(path);
      if (method === "DELETE" && deleteNodeMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(deleteNodeMatch[1]!);
        const result = service.deleteNode(auth, nodeId);
        reply(200, result);
        return;
      }

      const restoreNodeMatch = /^\/api\/v1\/nodes\/([^/]+)\/restore$/.exec(path);
      if (method === "POST" && restoreNodeMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(restoreNodeMatch[1]!);
        const node = service.restoreNode(auth, nodeId);
        reply(200, { node });
        return;
      }

      const attachGroupMatch = /^\/api\/v1\/nodes\/([^/]+)\/attach-group$/.exec(path);
      if (method === "POST" && attachGroupMatch) {
        const nodeId = decodeURIComponent(attachGroupMatch[1]!);
        const auth = resolveAuth(req, service);
        service.assertCanAccessNode(auth, nodeId);
        const body = await readJsonBody(req);
        const result = service.assignNodeToGroup({
          nodeId,
          groupId: String(body.groupId ?? ""),
          actorMemberId: effectiveActorMemberId(auth, service, body.actorMemberId),
          triggerTriage: Boolean(body.triggerTriage),
        });
        reply(200, result);
        return;
      }

      const addDepMatch = /^\/api\/v1\/nodes\/([^/]+)\/dependencies$/.exec(path);
      if (method === "POST" && addDepMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(addDepMatch[1]!);
        service.assertCanAccessNode(auth, nodeId);
        const body = await readJsonBody(req);
        const depNodeId = String(body.dependsOnNodeId ?? body.depNodeId ?? "");
        if (!depNodeId) {
          reply(400, { error: "dependsOnNodeId is required" });
          return;
        }
        service.assertCanAccessNode(auth, depNodeId);
        const node = service.addNodeDependency(nodeId, depNodeId, auth.memberId);
        reply(200, { node });
        return;
      }

      const flagDepMatch = /^\/api\/v1\/nodes\/([^/]+)\/dependencies\/([^/]+)\/flag$/.exec(path);
      if (method === "POST" && flagDepMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(flagDepMatch[1]!);
        const depNodeId = decodeURIComponent(flagDepMatch[2]!);
        const body = await readJsonBody(req);
        const node = service.flagWrongEdge(
          auth,
          nodeId,
          depNodeId,
          typeof body.reason === "string" ? body.reason : undefined,
        );
        reply(200, { node });
        return;
      }

      const delDepMatch = /^\/api\/v1\/nodes\/([^/]+)\/dependencies\/([^/]+)$/.exec(path);
      if (method === "DELETE" && delDepMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(delDepMatch[1]!);
        const depNodeId = decodeURIComponent(delDepMatch[2]!);
        service.assertCanAccessNode(auth, nodeId);
        const node = service.removeNodeDependency(nodeId, depNodeId, auth.memberId);
        reply(200, { node });
        return;
      }

      const addRelatedMatch = /^\/api\/v1\/nodes\/([^/]+)\/related$/.exec(path);
      if (method === "POST" && addRelatedMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(addRelatedMatch[1]!);
        const body = await readJsonBody(req);
        const relatedNodeId = String(body.relatedNodeId ?? "");
        if (!relatedNodeId) {
          reply(400, { error: "relatedNodeId is required" });
          return;
        }
        const node = service.addNodeRelated(auth, nodeId, relatedNodeId);
        reply(200, { node });
        return;
      }

      const delRelatedMatch = /^\/api\/v1\/nodes\/([^/]+)\/related\/([^/]+)$/.exec(path);
      if (method === "DELETE" && delRelatedMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(delRelatedMatch[1]!);
        const relatedNodeId = decodeURIComponent(delRelatedMatch[2]!);
        const node = service.removeNodeRelated(auth, nodeId, relatedNodeId);
        reply(200, { node });
        return;
      }

      const declinePendingMatch = /^\/api\/v1\/nodes\/([^/]+)\/pending-owner\/decline$/.exec(path);
      if (method === "POST" && declinePendingMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(declinePendingMatch[1]!);
        const node = service.declinePendingOwner(auth, nodeId);
        reply(200, { node });
        return;
      }

      const nodeRunsMatch = /^\/api\/v1\/nodes\/([^/]+)\/runs$/.exec(path);
      if (nodeRunsMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(nodeRunsMatch[1]!);
        service.assertCanAccessNode(auth, nodeId);
        if (method === "GET") {
          const runs = service.listAgentRunsForNode(nodeId);
          reply(200, { runs });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          const run = service.createAgentRun({
            nodeId,
            memberId: effectiveActorMemberId(auth, service, body.memberId),
            ...(typeof body.agentId === "string" && body.agentId ? { agentId: body.agentId } : {}),
            agentKind: (body.agentKind as AgentKind) ?? "codex",
            mode: (body.mode as AgentExecutionMode) ?? "engineering_worktree",
            prompt: String(body.prompt ?? ""),
            ...(typeof body.repoPath === "string" && body.repoPath ? { repoPath: body.repoPath } : {}),
            ...(typeof body.branch === "string" && body.branch ? { branch: body.branch } : {}),
            ...(typeof body.worktreePath === "string" && body.worktreePath
              ? { worktreePath: body.worktreePath }
              : {}),
            ...(typeof body.runnerCli === "string" && body.runnerCli
              ? { runnerCli: body.runnerCli }
              : {}),
          });
          reply(201, { run });
          return;
        }
      }

      const patchRunMatch = /^\/api\/v1\/runs\/([^/]+)$/.exec(path);
      if (method === "PATCH" && patchRunMatch) {
        const auth = resolveAuth(req, service);
        const runId = decodeURIComponent(patchRunMatch[1]!);
        const existingRun = service.store.getAgentRun(runId);
        if (!existingRun) {
          reply(404, { error: "执行记录不存在" });
          return;
        }
        service.assertCanAccessNode(auth, existingRun.nodeId);
        const body = await readJsonBody(req);
        const run = service.updateAgentRun(runId, auth.memberId, {
          ...(typeof body.status === "string" ? { status: body.status as AgentExecutionStatus } : {}),
          ...(typeof body.branch === "string" ? { branch: body.branch } : {}),
          ...(typeof body.worktreePath === "string" ? { worktreePath: body.worktreePath } : {}),
          ...(typeof body.runnerCli === "string" ? { runnerCli: body.runnerCli } : {}),
          ...(typeof body.logTail === "string" ? { logTail: body.logTail } : {}),
          ...(typeof body.summary === "string" ? { summary: body.summary } : {}),
          ...(typeof body.error === "string" ? { error: body.error } : {}),
          ...(typeof body.prUrl === "string" ? { prUrl: body.prUrl } : {}),
          ...(typeof body.artifactId === "string" ? { artifactId: body.artifactId } : {}),
        });
        reply(200, { run });
        return;
      }

      const assignMatch = /^\/api\/v1\/nodes\/([^/]+)\/assign$/.exec(path);
      if (method === "POST" && assignMatch) {
        const nodeId = decodeURIComponent(assignMatch[1]!);
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        service.assertCanAccessNode(auth, nodeId);
        const result = service.assignNode({
          nodeId,
          memberIds: Array.isArray(body.memberIds) ? body.memberIds.map(String) : [],
          actorMemberId: effectiveActorMemberId(auth, service, body.actorMemberId),
          mode: (body.mode as "assign" | "claim" | "takeover" | "triage") ?? "assign",
        });
        reply(200, result);
        return;
      }

      const linkSubMatch = /^\/api\/v1\/nodes\/([^/]+)\/link-subnode$/.exec(path);
      if (method === "POST" && linkSubMatch) {
        const targetParentId = decodeURIComponent(linkSubMatch[1]!);
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        service.assertCanAccessNode(auth, targetParentId);
        service.assertCanAccessNode(auth, String(body.subNodeId ?? ""));
        const node = service.linkSharedSubNode({
          subNodeId: String(body.subNodeId ?? ""),
          targetParentId,
          actorMemberId: effectiveActorMemberId(auth, service, body.actorMemberId),
        });
        reply(200, { node });
        return;
      }

      const unlinkSubMatch = /^\/api\/v1\/nodes\/([^/]+)\/unlink-subnode$/.exec(path);
      if (method === "POST" && unlinkSubMatch) {
        const auth = resolveAuth(req, service);
        const targetParentId = decodeURIComponent(unlinkSubMatch[1]!);
        const body = await readJsonBody(req);
        service.assertCanAccessNode(auth, targetParentId);
        service.assertCanAccessNode(auth, String(body.subNodeId ?? ""));
        const node = service.unlinkSharedSubNode({
          subNodeId: String(body.subNodeId ?? ""),
          targetParentId,
        });
        reply(200, { node });
        return;
      }

      const recMatch = /^\/api\/v1\/nodes\/([^/]+)\/recommendations$/.exec(path);
      if (method === "GET" && recMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(recMatch[1]!);
        const target = service.assertCanAccessNode(auth, nodeId);
        const recommendations = service.getAssignRecommendations(target.projectId, nodeId);
        reply(200, { recommendations });
        return;
      }

      const posMatch = /^\/api\/v1\/nodes\/([^/]+)\/position$/.exec(path);
      if (method === "PATCH" && posMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(posMatch[1]!);
        service.assertCanAccessNode(auth, nodeId);
        const body = await readJsonBody(req);
        const node = service.updateNodePosition(
          nodeId,
          Number(body.posX ?? 100),
          Number(body.posY ?? 100),
        );
        reply(200, { node });
        return;
      }

      const overrideMatch = /^\/api\/v1\/nodes\/([^/]+)\/override-status$/.exec(path);
      if (method === "POST" && overrideMatch) {
        const nodeId = decodeURIComponent(overrideMatch[1]!);
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        service.assertCanAccessNode(auth, nodeId);
        const node = service.setManualStatusOverride(
          nodeId,
          effectiveActorMemberId(auth, service, body.memberId),
          body.status === null ? null : (body.status as InferredNodeStatus),
          typeof body.reason === "string" ? body.reason : undefined,
        );
        reply(200, { node });
        return;
      }

      // ---- Comments & Requests ----
      const commentMatch = /^\/api\/v1\/nodes\/([^/]+)\/comments$/.exec(path);
      if (method === "POST" && commentMatch) {
        const nodeId = decodeURIComponent(commentMatch[1]!);
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        service.assertCanAccessNode(auth, nodeId);
        const commentAgentId =
          typeof body.authorAgentId === "string" || auth.principalKind === "agent_token"
            ? service.resolveActingAgentId(auth, body.authorAgentId)
            : undefined;
        const item = service.addComment({
          nodeId,
          authorMemberId: effectiveActorMemberId(auth, service, body.authorMemberId),
          ...(commentAgentId ? { authorAgentId: commentAgentId } : {}),
          body: String(body.body ?? ""),
        });
        reply(201, { item });
        return;
      }

      const reqMatch = /^\/api\/v1\/nodes\/([^/]+)\/requests$/.exec(path);
      if (method === "POST" && reqMatch) {
        const nodeId = decodeURIComponent(reqMatch[1]!);
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        service.assertCanAccessNode(auth, nodeId);
        const requestAgentId =
          typeof body.authorAgentId === "string" || auth.principalKind === "agent_token"
            ? service.resolveActingAgentId(auth, body.authorAgentId)
            : undefined;
        const rawIntent = typeof body.intent === "string" ? body.intent.trim() : "";
        const intent: RequestIntent | undefined =
          rawIntent === "ask" || rawIntent === "handoff" || rawIntent === "accept" || rawIntent === "deliver"
            ? rawIntent
            : undefined;
        const handoffMode: HandoffTransferMode | undefined =
          body.handoffMode === "replace_primary" || body.handoffMode === "add_co_owner"
            ? body.handoffMode
            : undefined;
        const item = service.createRequest({
          nodeId,
          authorMemberId: effectiveActorMemberId(auth, service, body.authorMemberId),
          ...(requestAgentId ? { authorAgentId: requestAgentId } : {}),
          body: String(body.body ?? ""),
          targetMemberIds: Array.isArray(body.targetMemberIds)
            ? body.targetMemberIds.map(String)
            : [],
          ...(intent ? { intent } : {}),
          ...(handoffMode ? { handoffMode } : {}),
          ...(typeof body.handoffBatchId === "string" ? { handoffBatchId: body.handoffBatchId } : {}),
          ...(body.retainPreviousOwner === true ? { retainPreviousOwner: true } : {}),
          ...(typeof body.priority === "string"
            ? { priority: body.priority as PriorityLevel }
            : {}),
          blocking: Boolean(body.blocking),
          ...(body.requiresBusinessAcceptance === true ? { requiresBusinessAcceptance: true } : {}),
          acceptanceCriteria: Array.isArray(body.acceptanceCriteria)
            ? body.acceptanceCriteria.map(String)
            : [],
          ...(typeof body.primaryParentRequestId === "string"
            ? { primaryParentRequestId: body.primaryParentRequestId }
            : {}),
          ...(Array.isArray(body.linkedParentRequestIds)
            ? { linkedParentRequestIds: body.linkedParentRequestIds.map(String) }
            : {}),
          ...(Array.isArray(body.groundedInEventIds)
            ? { groundedInEventIds: body.groundedInEventIds.map(String) }
            : {}),
          autoScheduleTriage: body.autoScheduleTriage !== false,
        });
        reply(201, { item });
        return;
      }

      // ---- Ownership Votes & Triage Finalization ----
      const voteMatch = /^\/api\/v1\/requests\/([^/]+)\/votes$/.exec(path);
      if (method === "POST" && voteMatch) {
        const requestId = decodeURIComponent(voteMatch[1]!);
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        service.assertCanAccessRequest(auth, requestId);
        const voteAgentId = service.resolveActingAgentId(auth, body.agentId);
        if (!voteAgentId) {
          reply(400, { error: "agentId is required" });
          return;
        }
        const result = service.submitOwnershipVote({
          requestId,
          agentId: voteAgentId,
          ownerMemberId: effectiveActorMemberId(auth, service, body.ownerMemberId),
          verdict: body.verdict as OwnershipVerdict,
          confidence: Number(body.confidence ?? 0.5),
          ...(typeof body.suggestedScope === "string"
            ? { suggestedScope: body.suggestedScope }
            : {}),
          reason: String(body.reason ?? ""),
        });
        reply(200, result);
        return;
      }

      const resolveReqMatch = /^\/api\/v1\/requests\/([^/]+)\/resolve$/.exec(path);
      if (method === "POST" && resolveReqMatch) {
        const auth = resolveAuth(req, service);
        const requestId = decodeURIComponent(resolveReqMatch[1]!);
        service.assertCanAccessRequest(auth, requestId);
        const body = await readJsonBody(req);
        const result = service.resolveRequest({
          requestId,
          actorMemberId: effectiveActorMemberId(auth, service, body.actorMemberId),
          ...(typeof body.replyBody === "string" ? { replyBody: body.replyBody } : {}),
          marksNodeComplete: Boolean(body.marksNodeComplete),
        });
        reply(200, result);
        return;
      }

      const handoffRespMatch = /^\/api\/v1\/requests\/([^/]+)\/handoff-response$/.exec(path);
      if (method === "POST" && handoffRespMatch) {
        const auth = resolveAuth(req, service);
        const requestId = decodeURIComponent(handoffRespMatch[1]!);
        service.assertCanAccessRequest(auth, requestId);
        const body = await readJsonBody(req);
        const rawDecision = String(body.decision ?? "").trim();
        if (rawDecision !== "accept" && rawDecision !== "decline" && rawDecision !== "cancel") {
          reply(400, { error: "decision 必须是 accept、decline 或 cancel" });
          return;
        }
        const result = service.respondHandoffRequest({
          auth,
          requestId,
          decision: rawDecision,
          ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
        });
        reply(200, result);
        return;
      }

      const finalizeMatch = /^\/api\/v1\/requests\/([^/]+)\/finalize-triage$/.exec(path);
      if (method === "POST" && finalizeMatch) {
        const auth = resolveAuth(req, service);
        const requestId = decodeURIComponent(finalizeMatch[1]!);
        service.assertCanAccessRequest(auth, requestId);
        const outcome = service.finalizeTriage(requestId);
        reply(200, outcome);
        return;
      }

      const simTriageMatch = /^\/api\/v1\/demo\/requests\/([^/]+)\/simulate-triage$/.exec(
        path,
      );
      if (method === "POST" && simTriageMatch) {
        const auth = resolveAuth(req, service);
        const requestId = decodeURIComponent(simTriageMatch[1]!);
        service.assertCanAccessRequest(auth, requestId);
        const outcome = service.simulateMultiAgentTriage(requestId);
        reply(200, outcome);
        return;
      }

      // ---- Resolve Unified Elicitation ----
      const elMatch = /^\/api\/v1\/elicitations\/([^/]+)\/resolve$/.exec(path);
      if (method === "POST" && elMatch) {
        const elicitationId = decodeURIComponent(elMatch[1]!);
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        service.assertCanAccessElicitation(auth, elicitationId);
        const elicitation = service.resolveElicitation({
          elicitationId,
          resolvedByMemberId: effectiveActorMemberId(auth, service, body.resolvedByMemberId),
          ...(Array.isArray(body.assignedMemberIds)
            ? { assignedMemberIds: body.assignedMemberIds.map(String) }
            : {}),
          ...(Array.isArray(body.splitPlan)
            ? {
                splitPlan: body.splitPlan as Array<{ memberId: string; scope: string }>,
              }
            : {}),
          ...(typeof body.note === "string" ? { note: body.note } : {}),
        });
        reply(200, { elicitation });
        return;
      }

      // ---- Agent Reply / Request Action (Autonomy Gate) ----
      const agentActMatch = /^\/api\/v1\/nodes\/([^/]+)\/agent-action$/.exec(path);
      if (method === "POST" && agentActMatch) {
        const nodeId = decodeURIComponent(agentActMatch[1]!);
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        service.assertCanAccessNode(auth, nodeId);
        const actingAgentId = service.resolveActingAgentId(auth, body.agentId);
        if (!actingAgentId) {
          reply(400, { error: "agentId is required" });
          return;
        }
        const result = service.submitAgentAction({
          nodeId,
          agentId: actingAgentId,
          ownerMemberId: effectiveActorMemberId(auth, service, body.ownerMemberId),
          actionType: (body.actionType as "reply" | "request" | "reply_and_request") ?? "reply",
          ...(typeof body.inReplyToRequestId === "string"
            ? { inReplyToRequestId: body.inReplyToRequestId }
            : {}),
          ...(typeof body.replyBody === "string" ? { replyBody: body.replyBody } : {}),
          ...(typeof body.completionPercent === "number"
            ? { completionPercent: body.completionPercent }
            : {}),
          marksNodeComplete: Boolean(body.marksNodeComplete),
          evidence: Array.isArray(body.evidence) ? body.evidence.map(String) : [],
          proposedRequests: Array.isArray(body.proposedRequests)
            ? (body.proposedRequests as ProposedDownstreamRequest[])
            : [],
          confidence: Number(body.confidence ?? 0.9),
          questionsForOwner: Array.isArray(body.questionsForOwner)
            ? body.questionsForOwner.map(String)
            : [],
          riskFlags: Array.isArray(body.riskFlags) ? (body.riskFlags as RiskFlag[]) : [],
          baseThreadVersion: Number(body.baseThreadVersion ?? 0),
          ...(typeof body.chainDepth === "number" ? { chainDepth: body.chainDepth } : {}),
          idempotencyKey: String(body.idempotencyKey ?? randomUUID()),
        });
        reply(result.status === "stale_context" ? 409 : 200, result);
        return;
      }

      // ---- Owner Private Pre-Flight Draft Decision ----
      const draftMatch = /^\/api\/v1\/drafts\/([^/]+)\/decision$/.exec(path);
      if (method === "POST" && draftMatch) {
        const draftId = decodeURIComponent(draftMatch[1]!);
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        const result = service.decidePrivateDraft({
          draftId,
          actorMemberId: effectiveActorMemberId(auth, service, body.actorMemberId),
          decision: body.decision === "dismiss" ? "dismiss" : "approve",
          ...(typeof body.editedReplyBody === "string"
            ? { editedReplyBody: body.editedReplyBody }
            : {}),
          ...(typeof body.ownerAnswerNote === "string"
            ? { ownerAnswerNote: body.ownerAnswerNote }
            : {}),
          ...(Array.isArray(body.editedRequests)
            ? { editedRequests: body.editedRequests as ProposedDownstreamRequest[] }
            : {}),
        });
        reply(200, result);
        return;
      }

      // ---- Worktrees ----
      if (method === "POST" && path === "/api/v1/worktrees") {
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        service.assertCanAccessNode(auth, String(body.nodeId ?? ""));
        const snapshot: WorktreeSnapshot = {
          agentId: service.resolveActingAgentId(auth, body.agentId) ?? `local_${auth.memberId}`,
          ownerMemberId: effectiveActorMemberId(auth, service, body.ownerMemberId),
          nodeId: String(body.nodeId ?? ""),
          repoName: String(body.repoName ?? "local-repo"),
          branch: String(body.branch ?? "main"),
          worktreePath: String(body.worktreePath ?? ""),
          changedFiles: Array.isArray(body.changedFiles)
            ? body.changedFiles.map(String)
            : [],
          ...(typeof body.latestCommit === "string"
            ? { latestCommit: body.latestCommit }
            : {}),
          testStatus: (body.testStatus as WorktreeSnapshot["testStatus"]) ?? "unknown",
          updatedAt: new Date().toISOString(),
        };
        const conflicts = service.upsertWorktreeTelemetry(snapshot);
        reply(200, { snapshot, conflicts });
        return;
      }

      // ---- Members & Agents ----
      if (method === "POST" && path === "/api/v1/members") {
        const auth = resolveAuth(req, service);
        const body = await readJsonBody(req);
        const targetId = String(body.id ?? "").trim();
        if (!targetId) {
          reply(400, { error: "成员 id 不能为空" });
          return;
        }
        const actor = service.store.getMember(auth.memberId);
        const actorWsId = service.resolveWorkspaceIdForMember(auth.memberId);
        const actorIsAdmin = isWorkspaceAdmin(actor);
        const existingMember = service.store.getMember(targetId);
        if (
          existingMember &&
          existingMember.workspaceId &&
          existingMember.workspaceId !== actorWsId
        ) {
          reply(403, { error: "权限不足：不能修改其他工作空间的成员档案" });
          return;
        }
        if (service.shouldEnforceVisibility(auth)) {
          if (!actorIsAdmin && targetId !== auth.memberId) {
            reply(403, { error: "仅管理员或本人可更新成员档案" });
            return;
          }
          if (!actorIsAdmin && !existingMember) {
            reply(403, { error: "仅管理员可以创建成员档案" });
            return;
          }
        }
        // S1: only whitelisted profile fields are accepted here. `workspaceRole` is ALWAYS
        // ignored (roles change exclusively via PATCH /api/v1/workspace/members/:id/role).
        const manifestPatch =
          body.manifest && typeof body.manifest === "object"
            ? (body.manifest as Partial<Member["manifest"]>)
            : {};
        const baseManifest: Member["manifest"] = existingMember?.manifest ?? {
          roles: [],
          keywords: [],
          ownedPaths: [],
          summary: "",
        };
        const nextMember: Member = {
          ...(existingMember ?? {
            id: targetId,
            workspaceId: actorWsId,
            displayName: targetId,
            workspaceRole: "member" as WorkspaceRole,
            defaultAutonomy: "L3_AUTONOMOUS" as AutonomyLevel,
            createdAt: new Date().toISOString(),
          }),
          id: targetId,
          workspaceId: existingMember?.workspaceId ?? actorWsId,
          displayName:
            typeof body.displayName === "string" && body.displayName.trim()
              ? body.displayName.trim()
              : (existingMember?.displayName ?? targetId),
          manifest: {
            roles: Array.isArray(manifestPatch.roles)
              ? manifestPatch.roles.map(String)
              : baseManifest.roles,
            keywords: Array.isArray(manifestPatch.keywords)
              ? manifestPatch.keywords.map(String)
              : baseManifest.keywords,
            ownedPaths: Array.isArray(manifestPatch.ownedPaths)
              ? manifestPatch.ownedPaths.map(String)
              : baseManifest.ownedPaths,
            summary:
              typeof manifestPatch.summary === "string"
                ? manifestPatch.summary
                : baseManifest.summary,
          },
          defaultAutonomy:
            typeof body.defaultAutonomy === "string"
              ? (body.defaultAutonomy as AutonomyLevel)
              : (existingMember?.defaultAutonomy ?? "L3_AUTONOMOUS"),
        };
        const member = service.upsertMember(nextMember);
        reply(200, { member: service.store.getMember(member.id) ?? member });
        return;
      }

      if (method === "POST" && path === "/api/v1/agents") {
        const auth = resolveAuth(req, service);
        const body = await readJsonBody(req);
        const ownerMemberId = effectiveActorMemberId(auth, service, body.ownerMemberId);
        service.assertCanManageAgent(auth.memberId, ownerMemberId, "manage");
        // S2: re-registering an existing id requires managing THAT agent's real owner; the
        // existing token is never echoed back (use rotate-token to obtain a fresh one).
        const existingAgent =
          typeof body.id === "string" && body.id ? service.store.getAgent(body.id) : undefined;
        if (existingAgent) {
          service.assertCanManageAgent(auth.memberId, existingAgent.ownerMemberId, "manage");
        }
        const agent = service.registerAgent({
          ...(typeof body.id === "string" ? { id: body.id } : {}),
          name: String(body.name ?? "My Agent"),
          ownerMemberId,
          kind: (body.kind as AgentIdentity["kind"]) ?? "custom",
          transport: (body.transport as AgentIdentity["transport"]) ?? "mcp_stdio",
          ...(typeof body.autonomyCap === "string"
            ? { autonomyCap: body.autonomyCap as AutonomyLevel }
            : {}),
          ...(typeof body.presence === "string"
            ? { presence: body.presence as AgentIdentity["presence"] }
            : {}),
          ...(Array.isArray(body.scopes)
            ? { scopes: body.scopes.map(String) as AgentScope[] }
            : {}),
          ...(Array.isArray(body.allowedProjectIds)
            ? { allowedProjectIds: body.allowedProjectIds.map(String) }
            : {}),
          ...(typeof body.webhookUrl === "string" ? { webhookUrl: body.webhookUrl } : {}),
          ...(typeof body.webhookSecret === "string"
            ? { webhookSecret: body.webhookSecret }
            : {}),
        });
        if (existingAgent) {
          const {
            token: _token,
            tokenHash: _hash,
            webhookSecret: _secret,
            ...publicAgent
          } = agent;
          reply(200, { agent: publicAgent });
          return;
        }
        const { tokenHash: _hash, webhookSecret: _secret, ...createdAgent } = agent;
        reply(201, { agent: createdAgent });
        return;
      }

      const permMatch = /^\/api\/v1\/agents\/([^/]+)\/permissions$/.exec(path);
      if (method === "PATCH" && permMatch) {
        const auth = resolveAuth(req, service);
        const agentId = decodeURIComponent(permMatch[1]!);
        const target = service.store.getAgent(agentId);
        if (!target) {
          reply(404, { error: `Agent not found: ${agentId}` });
          return;
        }
        service.assertCanManageAgent(auth.memberId, target.ownerMemberId, "manage");
        const body = await readJsonBody(req);
        const agent = service.updateAgentPermissions(agentId, {
          ...(Array.isArray(body.scopes)
            ? { scopes: body.scopes.map(String) as AgentScope[] }
            : {}),
          ...(Array.isArray(body.allowedProjectIds)
            ? { allowedProjectIds: body.allowedProjectIds.map(String) }
            : {}),
          ...(typeof body.autonomyCap === "string"
            ? { autonomyCap: body.autonomyCap as AutonomyLevel }
            : {}),
          ...(typeof body.federatedReviewEnabled === "boolean"
            ? { federatedReviewEnabled: body.federatedReviewEnabled }
            : {}),
        });
        reply(200, { agent });
        return;
      }

      const rotateMatch = /^\/api\/v1\/agents\/([^/]+)\/rotate-token$/.exec(path);
      if (method === "POST" && rotateMatch) {
        const auth = resolveAuth(req, service);
        const agentId = decodeURIComponent(rotateMatch[1]!);
        const target = service.store.getAgent(agentId);
        if (!target) {
          reply(404, { error: `Agent not found: ${agentId}` });
          return;
        }
        service.assertCanManageAgent(auth.memberId, target.ownerMemberId, "manage");
        const result = service.rotateAgentToken(agentId);
        reply(200, result);
        return;
      }

      const revokeMatch = /^\/api\/v1\/agents\/([^/]+)\/revoke$/.exec(path);
      if (method === "POST" && revokeMatch) {
        const auth = resolveAuth(req, service);
        const agentId = decodeURIComponent(revokeMatch[1]!);
        const target = service.store.getAgent(agentId);
        if (!target) {
          reply(404, { error: `Agent not found: ${agentId}` });
          return;
        }
        service.assertCanManageAgent(auth.memberId, target.ownerMemberId, "revoke");
        const agent = service.revokeAgentToken(agentId);
        reply(200, { agent });
        return;
      }

      const restoreMatch = /^\/api\/v1\/agents\/([^/]+)\/restore$/.exec(path);
      if (method === "POST" && restoreMatch) {
        const auth = resolveAuth(req, service);
        const agentId = decodeURIComponent(restoreMatch[1]!);
        const target = service.store.getAgent(agentId);
        if (!target) {
          reply(404, { error: `Agent not found: ${agentId}` });
          return;
        }
        service.assertCanManageAgent(auth.memberId, target.ownerMemberId, "manage");
        const result = service.restoreAgentToken(agentId);
        reply(200, result);
        return;
      }

      if (method === "GET" && path === "/api/v1/audit/mcp") {
        const auth = resolveAuth(req, service);
        // S6: workspace admins see entries within their OWN workspace; other real identities only their own entries.
        const auditActor = service.store.getMember(auth.memberId);
        const actorWsId = service.resolveWorkspaceIdForMember(auth.memberId);
        const restrictToSelf =
          service.shouldEnforceVisibility(auth) && !isWorkspaceAdmin(auditActor);
        const agentId = url.searchParams.get("agentId") ?? undefined;
        const status = (url.searchParams.get("status") as McpAuditStatus | null) ?? undefined;
        const limit = url.searchParams.get("limit")
          ? Number(url.searchParams.get("limit"))
          : 50;
        const logs = service.listAuditLogs({
          ...(agentId ? { agentId } : {}),
          ...(status ? { status } : {}),
          ...(restrictToSelf ? { memberId: auth.memberId } : { workspaceId: actorWsId }),
          limit,
        });
        reply(200, { logs });
        return;
      }

      const webhookTestMatch = /^\/api\/v1\/agents\/([^/]+)\/test-webhook$/.exec(path);
      if (method === "POST" && webhookTestMatch) {
        const auth = resolveAuth(req, service);
        const agentId = decodeURIComponent(webhookTestMatch[1]!);
        const agent = service.store.getAgent(agentId);
        if (!agent || !agent.webhookUrl) {
          reply(400, { error: "Agent not found or has no webhookUrl configured" });
          return;
        }
        service.assertCanManageAgent(auth.memberId, agent.ownerMemberId, "manage");
        if (agent.revokedAt) {
          reply(409, { error: "该 Agent 的令牌已吊销，不能发送测试 Webhook" });
          return;
        }
        await dispatchAgentWebhooks(
          service.store,
          [agent],
          {
            eventId: `evt_ping_${randomUUID().slice(0, 6)}`,
            type: "request.created",
            projectId: agent.allowedProjectIds[0] ?? "ping",
            nodeId: "ping",
            occurredAt: new Date().toISOString(),
            payload: { ping: true, message: "Rossy webhook connectivity test" },
          },
          { policy: service.webhookPolicy() },
        );
        const latest = service.store.listRecentWebhookDeliveries(1, { agentIds: [agent.id] })[0];
        reply(200, { delivery: latest });
        return;
      }

      // ---- Advisory File & Glob Leases ----
      const projectLeasesMatch = /^\/api\/v1\/projects\/([^/]+)\/file-leases$/.exec(path);
      if (method === "GET" && projectLeasesMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(projectLeasesMatch[1]!);
        service.assertCanAccessProject(auth, projectId);
        const nodeId = url.searchParams.get("nodeId") ?? undefined;
        const leases = service.listActiveFileLeases(projectId, auth.memberId, nodeId);
        reply(200, { leases });
        return;
      }

      const nodeLeasesMatch = /^\/api\/v1\/nodes\/([^/]+)\/file-leases$/.exec(path);
      if (method === "POST" && nodeLeasesMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(nodeLeasesMatch[1]!);
        const body = await readJsonBody(req);
        const patterns = Array.isArray(body.patterns)
          ? body.patterns.map((p) => String(p))
          : typeof body.pattern === "string"
            ? [body.pattern]
            : [];
        const result = service.reserveFiles({
          auth,
          nodeId,
          patterns,
          ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
          ...(typeof body.ttlMinutes === "number" ? { ttlMinutes: body.ttlMinutes } : {}),
          ...(typeof body.exclusive === "boolean" ? { exclusive: body.exclusive } : {}),
        });
        reply(201, result);
        return;
      }

      const releaseLeaseMatch = /^\/api\/v1\/file-leases\/([^/]+)\/release$/.exec(path);
      if (method === "POST" && releaseLeaseMatch) {
        const auth = resolveAuth(req, service);
        const leaseId = decodeURIComponent(releaseLeaseMatch[1]!);
        const result = service.releaseFileLease({ auth, leaseId });
        reply(200, result);
        return;
      }

      // ---- Project Team Lore (Decision Memory) ----
      const projectLoreMatch = /^\/api\/v1\/projects\/([^/]+)\/lore$/.exec(path);
      if (projectLoreMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(projectLoreMatch[1]!);
        if (method === "GET") {
          service.assertCanAccessProject(auth, projectId);
          const includeArchived = url.searchParams.get("includeArchived") !== "false";
          const category = (url.searchParams.get("category") as ProjectLoreCategory | null) ?? undefined;
          const entries = service.listProjectLore(projectId, auth.memberId, {
            includeArchived,
            ...(category ? { category } : {}),
          });
          reply(200, { entries });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          const entry = service.createProjectLore({
            auth,
            projectId,
            title: String(body.title ?? ""),
            body: String(body.body ?? ""),
            ...(typeof body.category === "string"
              ? { category: body.category as ProjectLoreCategory }
              : {}),
            ...(Array.isArray(body.scopeGlobs)
              ? { scopeGlobs: body.scopeGlobs.map((g) => String(g)) }
              : {}),
            ...(typeof body.sourceNodeId === "string" && body.sourceNodeId
              ? { sourceNodeId: body.sourceNodeId }
              : {}),
            ...(typeof body.sourceThreadItemId === "string" && body.sourceThreadItemId
              ? { sourceThreadItemId: body.sourceThreadItemId }
              : {}),
            ...(typeof body.sourceDraftId === "string" && body.sourceDraftId
              ? { sourceDraftId: body.sourceDraftId }
              : {}),
            ...(typeof body.pinned === "boolean" ? { pinned: body.pinned } : {}),
          });
          reply(201, { entry });
          return;
        }
      }

      const loreItemMatch = /^\/api\/v1\/projects\/([^/]+)\/lore\/([^/]+)$/.exec(path);
      if (loreItemMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(loreItemMatch[1]!);
        const loreId = decodeURIComponent(loreItemMatch[2]!);
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const entry = service.updateProjectLore({
            auth,
            projectId,
            loreId,
            patch: {
              ...(typeof body.title === "string" ? { title: body.title } : {}),
              ...(typeof body.body === "string" ? { body: body.body } : {}),
              ...(typeof body.category === "string"
                ? { category: body.category as ProjectLoreCategory }
                : {}),
              ...(Array.isArray(body.scopeGlobs)
                ? { scopeGlobs: body.scopeGlobs.map((g) => String(g)) }
                : {}),
              ...(typeof body.pinned === "boolean" ? { pinned: body.pinned } : {}),
              ...(body.status === "active" || body.status === "archived"
                ? { status: body.status }
                : {}),
            },
          });
          reply(200, { entry });
          return;
        }
        if (method === "DELETE") {
          service.deleteProjectLore(auth, projectId, loreId);
          reply(200, { ok: true });
          return;
        }
      }

      // ---- Live Agent Sessions & Mid-Flight Steering ----
      const agentSessionMatch = /^\/api\/v1\/nodes\/([^/]+)\/agent-session$/.exec(path);
      if (method === "POST" && agentSessionMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(agentSessionMatch[1]!);
        const body = await readJsonBody(req);
        const result = service.upsertAgentSession({
          auth,
          nodeId,
          state: String(body.state ?? "active") as AgentSessionState,
          ...(typeof body.currentStep === "string" ? { currentStep: body.currentStep } : {}),
          ...(typeof body.planSummary === "string" ? { planSummary: body.planSummary } : {}),
          ...(Array.isArray(body.plannedFiles)
            ? { plannedFiles: body.plannedFiles.map((p) => String(p)) }
            : {}),
          ...(Array.isArray(body.contractHighlights)
            ? { contractHighlights: body.contractHighlights.map((c) => String(c)) }
            : {}),
          ...(Array.isArray(body.upstreamAssumptions)
            ? { upstreamAssumptions: body.upstreamAssumptions.map((a) => String(a)) }
            : {}),
          ...(typeof body.blockerReason === "string" ? { blockerReason: body.blockerReason } : {}),
          ...(typeof body.agentId === "string" && body.agentId ? { agentId: body.agentId } : {}),
        });
        reply(200, result);
        return;
      }

      const planReviewMatch = /^\/api\/v1\/nodes\/([^/]+)\/agent-session\/plan-review$/.exec(path);
      if (method === "POST" && planReviewMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(planReviewMatch[1]!);
        const body = await readJsonBody(req);
        const decision =
          body.decision === "changes_requested" ? "changes_requested" : "approved";
        const result = service.reviewAgentSessionPlan({
          auth,
          nodeId,
          sessionId: String(body.sessionId ?? ""),
          decision,
          ...(typeof body.note === "string" ? { note: body.note } : {}),
        });
        reply(200, result);
        return;
      }

      const steeringCreateMatch = /^\/api\/v1\/nodes\/([^/]+)\/steering$/.exec(path);
      if (method === "POST" && steeringCreateMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(steeringCreateMatch[1]!);
        const body = await readJsonBody(req);
        const directive = service.createSteeringDirective({
          auth,
          nodeId,
          body: String(body.body ?? ""),
          ...(typeof body.targetMemberId === "string" && body.targetMemberId
            ? { targetMemberId: body.targetMemberId }
            : {}),
          ...(typeof body.targetAgentId === "string" && body.targetAgentId
            ? { targetAgentId: body.targetAgentId }
            : {}),
          ...(body.priority === "urgent" ? { priority: "urgent" } : { priority: "normal" }),
          ...(typeof body.artifactId === "string" && body.artifactId
            ? { artifactId: body.artifactId }
            : {}),
          ...(typeof body.artifactVersion === "number"
            ? { artifactVersion: body.artifactVersion }
            : {}),
          ...(typeof body.quote === "string" && body.quote ? { quote: body.quote } : {}),
        });
        reply(201, { directive });
        return;
      }

      const steeringAckMatch = /^\/api\/v1\/steering\/([^/]+)\/ack$/.exec(path);
      if (method === "POST" && steeringAckMatch) {
        const auth = resolveAuth(req, service);
        const directiveId = decodeURIComponent(steeringAckMatch[1]!);
        const directive = service.acknowledgeSteeringDirective(directiveId, auth);
        reply(200, { directive });
        return;
      }

      const steeringDismissMatch = /^\/api\/v1\/steering\/([^/]+)\/dismiss$/.exec(path);
      if (method === "POST" && steeringDismissMatch) {
        const auth = resolveAuth(req, service);
        const directiveId = decodeURIComponent(steeringDismissMatch[1]!);
        const directive = service.dismissSteeringDirective(directiveId, auth);
        reply(200, { directive });
        return;
      }

      // ---- Multiplayer Canvas Presence ----
      const presenceMatch = /^\/api\/v1\/projects\/([^/]+)\/presence$/.exec(path);
      if (presenceMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(presenceMatch[1]!);
        if (method === "GET") {
          service.assertCanAccessProject(auth, projectId);
          reply(200, { presence: service.listProjectPresence(projectId, auth.memberId) });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          const presence = service.heartbeatPresence({
            auth,
            projectId,
            ...(body.focusedNodeId !== undefined
              ? { focusedNodeId: body.focusedNodeId ? String(body.focusedNodeId) : null }
              : {}),
            ...(typeof body.cursorX === "number" ? { cursorX: body.cursorX } : {}),
            ...(typeof body.cursorY === "number" ? { cursorY: body.cursorY } : {}),
            ...(body.mode === "editing" || body.mode === "reviewing" || body.mode === "viewing"
              ? { mode: body.mode as PresenceActivityMode }
              : {}),
            ...(body.activeAgentId !== undefined
              ? { activeAgentId: body.activeAgentId ? String(body.activeAgentId) : null }
              : {}),
            ...(body.leaving === true ? { leaving: true } : {}),
          });
          reply(200, { presence });
          return;
        }
      }

      // ---- Agent Collaboration Efficiency & Rework Metrics ----
      const efficiencyMetricsMatch = /^\/api\/v1\/projects\/([^/]+)\/efficiency-metrics$/.exec(path);
      if (method === "GET" && efficiencyMetricsMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(efficiencyMetricsMatch[1]!);
        const rawDays = Number(url.searchParams.get("days") ?? "30");
        const metrics = service.getProjectEfficiencyMetrics(auth, projectId, rawDays);
        reply(200, { metrics });
        return;
      }

      // ---- Built-in Lightweight Coordinator Agent (Rossy Steward) ----
      const coordSettingsMatch = /^\/api\/v1\/projects\/([^/]+)\/coordinator\/settings$/.exec(path);
      if (coordSettingsMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(coordSettingsMatch[1]!);
        if (method === "GET") {
          const settings = service.getCoordinatorSettings(auth, projectId);
          reply(200, { settings });
          return;
        }
        if (method === "PUT") {
          const body = await readJsonBody(req);
          const settings = service.updateCoordinatorSettings(auth, projectId, {
            ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
            ...(body.mode === "federated_agents" ||
            body.mode === "rules_only" ||
            body.mode === "byok_llm" ||
            body.mode === "trial_llm"
              ? { mode: body.mode as CoordinatorMode }
              : {}),
            ...(body.fallbackPolicy === "cloud_then_rules" || body.fallbackPolicy === "rules_only"
              ? { fallbackPolicy: body.fallbackPolicy as "cloud_then_rules" | "rules_only" }
              : {}),
            ...(typeof body.federatedTimeoutSeconds === "number"
              ? { federatedTimeoutSeconds: body.federatedTimeoutSeconds }
              : {}),
            ...(typeof body.maxNegotiationRounds === "number"
              ? { maxNegotiationRounds: body.maxNegotiationRounds }
              : {}),
            ...(typeof body.allowMemberAgentReview === "boolean"
              ? { allowMemberAgentReview: body.allowMemberAgentReview }
              : {}),
            ...(typeof body.llmProvider === "string" ? { llmProvider: body.llmProvider } : {}),
            ...(typeof body.apiBaseUrl === "string" ? { apiBaseUrl: body.apiBaseUrl } : {}),
            ...(typeof body.model === "string" ? { model: body.model } : {}),
            ...(body.compatMode === "auto" || body.compatMode === "tool_calls" || body.compatMode === "json_react"
              ? { compatMode: body.compatMode as CoordinatorCompatMode }
              : {}),
            ...(typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {}),
            ...(body.clearApiKey === true ? { clearApiKey: true } : {}),
            ...(typeof body.copyLlmFromProjectId === "string"
              ? { copyLlmFromProjectId: body.copyLlmFromProjectId }
              : {}),
            ...(Array.isArray(body.enabledScenarios)
              ? { enabledScenarios: body.enabledScenarios.map(String) as CoordinatorScenario[] }
              : {}),
            ...(typeof body.dailyTokenLimit === "number"
              ? { dailyTokenLimit: body.dailyTokenLimit }
              : {}),
            ...(typeof body.maxProactiveCardsPerDay === "number"
              ? { maxProactiveCardsPerDay: body.maxProactiveCardsPerDay }
              : {}),
            ...(body.quietHours && typeof body.quietHours === "object"
              ? { quietHours: body.quietHours as Partial<CoordinatorQuietHours> }
              : {}),
          });
          reply(200, { settings });
          return;
        }
      }

      const coordTestMatch = /^\/api\/v1\/projects\/([^/]+)\/coordinator\/test-connection$/.exec(path);
      if (method === "POST" && coordTestMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(coordTestMatch[1]!);
        const body = await readJsonBody(req);
        const result = await service.testCoordinatorConnection(auth, projectId, {
          ...(typeof body.apiBaseUrl === "string" ? { apiBaseUrl: body.apiBaseUrl } : {}),
          ...(typeof body.model === "string" ? { model: body.model } : {}),
          ...(typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {}),
          ...(body.compatMode === "auto" || body.compatMode === "tool_calls" || body.compatMode === "json_react"
            ? { compatMode: body.compatMode as CoordinatorCompatMode }
            : {}),
        });
        reply(200, { result });
        return;
      }

      const coordOpenRouterExchangeMatch =
        /^\/api\/v1\/projects\/([^/]+)\/coordinator\/oauth\/openrouter\/exchange$/.exec(path);
      if (method === "POST" && coordOpenRouterExchangeMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(coordOpenRouterExchangeMatch[1]!);
        const body = await readJsonBody(req);
        const result = await service.exchangeCoordinatorOpenRouterPkce(auth, projectId, {
          code: typeof body.code === "string" ? body.code : "",
          codeVerifier: typeof body.codeVerifier === "string" ? body.codeVerifier : "",
          ...(typeof body.model === "string" ? { model: body.model } : {}),
          ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
          ...(body.mode === "federated_agents" || body.mode === "byok_llm"
            ? { mode: body.mode as CoordinatorMode }
            : {}),
        });
        reply(200, result);
        return;
      }

      const coordDetectOllamaMatch =
        /^\/api\/v1\/projects\/([^/]+)\/coordinator\/detect-ollama$/.exec(path);
      if (method === "POST" && coordDetectOllamaMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(coordDetectOllamaMatch[1]!);
        const result = await service.detectCoordinatorLocalOllama(auth, projectId);
        reply(200, { result });
        return;
      }

      const coordProposalsMatch = /^\/api\/v1\/projects\/([^/]+)\/coordinator\/proposals$/.exec(path);
      if (method === "GET" && coordProposalsMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(coordProposalsMatch[1]!);
        service.access.assertCanAccessProject(auth, projectId);
        const statusParam = url.searchParams.get("status")?.trim();
        const nodeId = url.searchParams.get("nodeId")?.trim() || undefined;
        const allowedStatuses: CoordinatorProposalStatus[] = [
          "pending",
          "accepted",
          "edited_and_accepted",
          "dismissed",
          "expired",
        ];
        const statuses = statusParam
          ? statusParam
              .split(",")
              .map((s) => s.trim())
              .filter((s): s is CoordinatorProposalStatus =>
                allowedStatuses.includes(s as CoordinatorProposalStatus),
              )
          : undefined;
        const proposals = service.listCoordinatorProposals(projectId, auth.memberId, {
          ...(statuses && statuses.length > 0 ? { statuses } : {}),
          ...(nodeId ? { nodeId } : {}),
        });
        reply(200, { proposals });
        return;
      }

      const coordResolveMatch = /^\/api\/v1\/coordinator\/proposals\/([^/]+)\/resolve$/.exec(path);
      if (method === "POST" && coordResolveMatch) {
        const auth = resolveAuth(req, service);
        const proposalId = decodeURIComponent(coordResolveMatch[1]!);
        const body = await readJsonBody(req);
        const rawDecision = String(body.decision ?? "accept");
        const decision: "accept" | "edit_and_accept" | "dismiss" =
          rawDecision === "dismiss" || rawDecision === "edit_and_accept"
            ? rawDecision
            : "accept";
        const applySteerings = Array.isArray(body.applySteerings)
          ? (body.applySteerings as Array<Record<string, unknown>>).map((s) => ({
              targetNodeId: String(s.targetNodeId ?? ""),
              ...(typeof s.targetMemberId === "string" ? { targetMemberId: s.targetMemberId } : {}),
              ...(typeof s.targetAgentId === "string" ? { targetAgentId: s.targetAgentId } : {}),
              body: String(s.body ?? ""),
              ...(s.priority === "urgent" || s.priority === "normal"
                ? { priority: s.priority as "normal" | "urgent" }
                : {}),
            }))
          : undefined;
        const result = service.resolveCoordinatorProposal(auth, proposalId, {
          decision,
          ...(applySteerings !== undefined ? { applySteerings } : {}),
          ...(body.postComment === true ? { postComment: true } : {}),
          ...(typeof body.commentNodeId === "string" ? { commentNodeId: body.commentNodeId } : {}),
          ...(typeof body.commentBody === "string" ? { commentBody: body.commentBody } : {}),
          ...(typeof body.note === "string" ? { note: body.note } : {}),
          ...(typeof body.chosenOptionId === "string" && body.chosenOptionId.trim()
            ? { chosenOptionId: body.chosenOptionId.trim() }
            : {}),
          ...(body.saveConsensusToLore === true ? { saveConsensusToLore: true } : {}),
        });
        reply(200, result);
        return;
      }

      const coordRunsMatch = /^\/api\/v1\/projects\/([^/]+)\/coordinator\/runs$/.exec(path);
      if (method === "GET" && coordRunsMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(coordRunsMatch[1]!);
        service.access.assertCanAccessProject(auth, projectId);
        const limit = Number(url.searchParams.get("limit") ?? "30") || 30;
        const runs = service.listCoordinatorRuns(projectId, auth.memberId, limit);
        reply(200, { runs });
        return;
      }

      const coordHealthMatch = /^\/api\/v1\/projects\/([^/]+)\/coordinator\/health$/.exec(path);
      if (method === "GET" && coordHealthMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(coordHealthMatch[1]!);
        const days = Number(url.searchParams.get("days") ?? "14") || 14;
        const metrics = service.getCoordinatorHealthMetrics(auth, projectId, days);
        reply(200, { metrics });
        return;
      }

      const coordTriggerMatch = /^\/api\/v1\/projects\/([^/]+)\/coordinator\/trigger-patrol$/.exec(path);
      if (method === "POST" && coordTriggerMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(coordTriggerMatch[1]!);
        const body = await readJsonBody(req);
        const scenario: CoordinatorScenario | undefined =
          body.scenario === "handoff_drift" ||
          body.scenario === "plan_alignment" ||
          body.scenario === "blocker_cascade"
            ? body.scenario
            : undefined;
        const resPayload = await service.triggerCoordinatorManualCheck(auth, projectId, {
          ...(scenario ? { scenario } : {}),
          ...(typeof body.nodeId === "string" && body.nodeId.trim()
            ? { nodeId: body.nodeId.trim() }
            : {}),
          ...(typeof body.artifactId === "string" && body.artifactId.trim()
            ? { artifactId: body.artifactId.trim() }
            : {}),
        });
        reply(200, resPayload);
        return;
      }

      const coordTicketsMatch = /^\/api\/v1\/projects\/([^/]+)\/coordinator\/tickets$/.exec(path);
      if (method === "GET" && coordTicketsMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(coordTicketsMatch[1]!);
        const onlyMine = url.searchParams.get("onlyMine") === "true";
        const statusParam = url.searchParams.get("status")?.trim();
        const allowedStatuses = [
          "open",
          "converged_noop",
          "converged_proposed",
          "converged_consensus",
          "escalated_matrix",
          "fallback_cloud",
          "fallback_rules",
          "expired",
        ] as const;
        type AllowedTicketStatus = (typeof allowedStatuses)[number];
        const statuses = statusParam
          ? statusParam
              .split(",")
              .map((s) => s.trim())
              .filter((s): s is AllowedTicketStatus =>
                (allowedStatuses as readonly string[]).includes(s),
              )
          : undefined;
        const tickets = service.listCoordinationTickets(auth, projectId, {
          ...(statuses && statuses.length > 0 ? { statuses } : {}),
          onlyMine,
        });
        reply(200, { tickets });
        return;
      }

      const coordAssessMatch = /^\/api\/v1\/coordinator\/tickets\/([^/]+)\/assessments$/.exec(path);
      if (method === "POST" && coordAssessMatch) {
        const auth = resolveAuth(req, service);
        const ticketId = decodeURIComponent(coordAssessMatch[1]!);
        const body = await readJsonBody(req);
        const evidence = Array.isArray(body.evidence)
          ? (body.evidence as Array<Record<string, unknown>>)
              .filter((e) => e && typeof e.quote === "string")
              .map((e) => ({
                ...(typeof e.sourceKind === "string"
                  ? {
                      sourceKind: e.sourceKind as
                        | "artifact_diff"
                        | "plan_summary"
                        | "file_lease"
                        | "thread"
                        | "lore"
                        | "dag_blocker"
                        | "local_code"
                        | "contract_snapshot",
                    }
                  : {}),
                ...(typeof e.sourceId === "string" ? { sourceId: e.sourceId } : {}),
                ...(typeof e.label === "string" ? { label: e.label } : {}),
                quote: String(e.quote),
              }))
          : undefined;
        const result = service.submitCoordinationAssessment(auth, ticketId, {
          verdict: String(body.verdict ?? "abstain") as
            | "aligned"
            | "conflict"
            | "impacted"
            | "needs_human"
            | "abstain",
          confidence: Number(body.confidence ?? 0.85),
          summary: String(body.summary ?? ""),
          ...(typeof body.conflictKind === "string"
            ? {
                conflictKind: body.conflictKind as
                  | "file_overlap"
                  | "contract_mismatch"
                  | "lore_violation"
                  | "duplicate_work",
              }
            : {}),
          ...(evidence ? { evidence } : {}),
          ...(typeof body.suggestedSteeringBody === "string"
            ? { suggestedSteeringBody: body.suggestedSteeringBody }
            : {}),
          ...(typeof body.suggestedTargetNodeId === "string"
            ? { suggestedTargetNodeId: body.suggestedTargetNodeId }
            : {}),
          ...(body.suggestedPriority === "urgent" || body.suggestedPriority === "normal"
            ? { suggestedPriority: body.suggestedPriority as "normal" | "urgent" }
            : {}),
          ...(typeof body.suggestedCommentBody === "string"
            ? { suggestedCommentBody: body.suggestedCommentBody }
            : {}),
          ...(Array.isArray(body.localFilesInspected)
            ? { localFilesInspected: body.localFilesInspected.map((f) => String(f)) }
            : {}),
          ...(typeof body.negotiationAction === "string"
            ? { negotiationAction: body.negotiationAction as NegotiationActionKind }
            : {}),
          ...(Array.isArray(body.hardConstraints)
            ? { hardConstraints: body.hardConstraints.map((s) => String(s)) }
            : {}),
          ...(Array.isArray(body.flexibilities)
            ? { flexibilities: body.flexibilities.map((s) => String(s)) }
            : {}),
          ...(body.proposedContract && typeof body.proposedContract === "object"
            ? {
                proposedContract: {
                  title: String((body.proposedContract as Record<string, unknown>).title ?? ""),
                  items: Array.isArray((body.proposedContract as Record<string, unknown>).items)
                    ? ((body.proposedContract as Record<string, unknown>).items as unknown[]).map(
                        String,
                      )
                    : [],
                  ...(typeof (body.proposedContract as Record<string, unknown>).compatibilityNote ===
                  "string"
                    ? {
                        compatibilityNote: String(
                          (body.proposedContract as Record<string, unknown>).compatibilityNote,
                        ),
                      }
                    : {}),
                } as StructuredContractSpec,
              }
            : {}),
          ...(typeof body.acceptedContractHash === "string"
            ? { acceptedContractHash: body.acceptedContractHash }
            : {}),
        });
        reply(200, result);
        return;
      }

      const coordClaimLocalMatch =
        /^\/api\/v1\/coordinator\/tickets\/([^/]+)\/claim-local-eval$/.exec(path);
      if (method === "POST" && coordClaimLocalMatch) {
        const auth = resolveAuth(req, service);
        const ticketId = decodeURIComponent(coordClaimLocalMatch[1]!);
        const body = await readJsonBody(req);
        const result = service.claimLocalEvalForTicket(auth, ticketId, {
          deviceId: String(body.deviceId ?? ""),
          ...(typeof body.leaseSeconds === "number" ? { leaseSeconds: body.leaseSeconds } : {}),
        });
        reply(result.granted ? 200 : 409, result);
        return;
      }

      const coordReleaseLocalMatch =
        /^\/api\/v1\/coordinator\/tickets\/([^/]+)\/release-local-eval$/.exec(path);
      if (method === "POST" && coordReleaseLocalMatch) {
        const auth = resolveAuth(req, service);
        const ticketId = decodeURIComponent(coordReleaseLocalMatch[1]!);
        const body = await readJsonBody(req);
        const result = service.releaseLocalEvalForTicket(auth, ticketId, {
          ...(typeof body.deviceId === "string" ? { deviceId: body.deviceId } : {}),
        });
        reply(200, result);
        return;
      }

      // ---- Phase 1: Engineering -> Non-Dev Acceptance Briefs ----
      const projAcceptanceMatch = /^\/api\/v1\/projects\/([^/]+)\/acceptance-briefs$/.exec(path);
      if (method === "GET" && projAcceptanceMatch) {
        const auth = resolveAuth(req, service);
        const projectId = decodeURIComponent(projAcceptanceMatch[1]!);
        service.assertCanAccessProject(auth, projectId);
        const briefs = service.acceptance.listProjectAcceptanceBriefs(projectId, auth.memberId);
        reply(200, { briefs });
        return;
      }

      const nodeAcceptanceMatch = /^\/api\/v1\/nodes\/([^/]+)\/acceptance-briefs$/.exec(path);
      if (method === "POST" && nodeAcceptanceMatch) {
        const auth = resolveAuth(req, service);
        const nodeId = decodeURIComponent(nodeAcceptanceMatch[1]!);
        const body = await readJsonBody(req);
        const checklist = Array.isArray(body.checklist)
          ? (body.checklist as Array<Record<string, unknown>>)
              .filter((c) => c && typeof c.title === "string")
              .map((c) => ({
                ...(typeof c.id === "string" ? { id: c.id } : {}),
                title: String(c.title),
                ...(typeof c.expectedBehavior === "string"
                  ? { expectedBehavior: c.expectedBehavior }
                  : {}),
                ...(typeof c.sourceRef === "string" ? { sourceRef: c.sourceRef } : {}),
                ...(typeof c.evidence === "string" ? { evidence: c.evidence } : {}),
              }))
          : undefined;
        const prRefs = Array.isArray(body.prRefs)
          ? (body.prRefs as AcceptanceBriefPrRef[])
          : undefined;
        const brief = service.acceptance.createAcceptanceBrief(auth, nodeId, {
          ...(typeof body.businessRequestId === "string" ? { businessRequestId: body.businessRequestId } : {}),
          ...(typeof body.humanSummary === "string" ? { humanSummary: body.humanSummary } : {}),
          ...(typeof body.testEntryUrl === "string" ? { testEntryUrl: body.testEntryUrl } : {}),
          ...(typeof body.testCredentialsHint === "string"
            ? { testCredentialsHint: body.testCredentialsHint }
            : {}),
          ...(checklist ? { checklist } : {}),
          ...(Array.isArray(body.regressionRisks)
            ? { regressionRisks: body.regressionRisks.map(String) }
            : {}),
          ...(Array.isArray(body.caveats) ? { caveats: body.caveats.map(String) } : {}),
          ...(Array.isArray(body.reviewerMemberIds)
            ? { reviewerMemberIds: body.reviewerMemberIds.map(String) }
            : {}),
          ...(prRefs ? { prRefs } : {}),
          ...(body.sendImmediately === true ? { sendImmediately: true } : {}),
        });
        reply(201, { brief });
        return;
      }

      const retestAcceptance = /^\/api\/v1\/acceptance-briefs\/([^/]+)\/retest$/.exec(path);
      if (method === "POST" && retestAcceptance) {
        const auth = resolveAuth(req, service);
        const brief = service.acceptance.createRetest(auth, decodeURIComponent(retestAcceptance[1]!), await readJsonBody(req));
        reply(201, { brief });
        return;
      }

      const sendAcceptanceMatch = /^\/api\/v1\/acceptance-briefs\/([^/]+)\/send$/.exec(path);
      if (method === "POST" && sendAcceptanceMatch) {
        const auth = resolveAuth(req, service);
        const briefId = decodeURIComponent(sendAcceptanceMatch[1]!);
        const body = await readJsonBody(req);
        const checklist = Array.isArray(body.checklist)
          ? (body.checklist as Array<Record<string, unknown>>)
              .filter((c) => c && typeof c.title === "string")
              .map((c) => ({
                ...(typeof c.id === "string" ? { id: c.id } : {}),
                title: String(c.title),
                ...(typeof c.expectedBehavior === "string"
                  ? { expectedBehavior: c.expectedBehavior }
                  : {}),
                ...(typeof c.sourceRef === "string" ? { sourceRef: c.sourceRef } : {}),
                ...(typeof c.evidence === "string" ? { evidence: c.evidence } : {}),
              }))
          : undefined;
        const brief = service.acceptance.sendAcceptanceBrief(auth, briefId, {
          ...(typeof body.humanSummary === "string" ? { humanSummary: body.humanSummary } : {}),
          ...(typeof body.testEntryUrl === "string" ? { testEntryUrl: body.testEntryUrl } : {}),
          ...(typeof body.testCredentialsHint === "string"
            ? { testCredentialsHint: body.testCredentialsHint }
            : {}),
          ...(Array.isArray(body.reviewerMemberIds)
            ? { reviewerMemberIds: body.reviewerMemberIds.map(String) }
            : {}),
          ...(checklist ? { checklist } : {}),
        });
        reply(200, { brief });
        return;
      }

      const updateAcceptanceItemMatch =
        /^\/api\/v1\/acceptance-briefs\/([^/]+)\/items\/([^/]+)$/.exec(path);
      if (method === "POST" && updateAcceptanceItemMatch) {
        const auth = resolveAuth(req, service);
        const briefId = decodeURIComponent(updateAcceptanceItemMatch[1]!);
        const itemId = decodeURIComponent(updateAcceptanceItemMatch[2]!);
        const body = await readJsonBody(req);
        const brief = service.acceptance.updateCheckItem(auth, briefId, itemId, {
          ...(body.verification !== undefined ? { verification: body.verification } : {}),
          ...(typeof body.evidence === "string" ? { evidence: body.evidence } : {}),
          status: String(body.status ?? "pending") as AcceptanceCheckItemStatus,
          ...(typeof body.note === "string" ? { note: body.note } : {}),
        });
        reply(200, { brief });
        return;
      }

      const decideAcceptanceMatch = /^\/api\/v1\/acceptance-briefs\/([^/]+)\/decision$/.exec(path);
      if (method === "POST" && decideAcceptanceMatch) {
        const auth = resolveAuth(req, service);
        const briefId = decodeURIComponent(decideAcceptanceMatch[1]!);
        const body = await readJsonBody(req);
        if (body.decision !== "accept" && body.decision !== "request_changes") throw service.access.httpError("请选择验收结论", 400);
        const decision = body.decision;
        const result = service.acceptance.decideAcceptanceBrief(auth, briefId, {
          decision,
          ...(typeof body.note === "string" ? { note: body.note } : {}),
          ...(Array.isArray(body.failedItemIds)
            ? { failedItemIds: body.failedItemIds.map(String) }
            : {}),
        });
        reply(200, result);
        return;
      }

      const coordRequestReviewMatch =
        /^\/api\/v1\/coordinator\/proposals\/([^/]+)\/request-agent-review$/.exec(path);
      if (method === "POST" && coordRequestReviewMatch) {
        const auth = resolveAuth(req, service);
        const proposalId = decodeURIComponent(coordRequestReviewMatch[1]!);
        const result = service.requestCoordinatorAgentReview(auth, proposalId);
        reply(200, result);
        return;
      }

      const coordConvergeTicketMatch =
        /^\/api\/v1\/coordinator\/tickets\/([^/]+)\/converge$/.exec(path);
      if (method === "POST" && coordConvergeTicketMatch) {
        const auth = resolveAuth(req, service);
        const ticketId = decodeURIComponent(coordConvergeTicketMatch[1]!);
        const result = await service.forceConvergeCoordinationTicket(auth, ticketId);
        reply(200, result);
        return;
      }

      const deleteAgentSessionMatch = /^\/api\/v1\/agent-sessions\/([^/]+)$/.exec(path);
      if (method === "DELETE" && deleteAgentSessionMatch) {
        const auth = resolveAuth(req, service);
        const sessionId = decodeURIComponent(deleteAgentSessionMatch[1]!);
        const result = service.dismissAgentSession(auth, sessionId);
        reply(200, result);
        return;
      }

      // ---- Built-In Web Companion Static Assets & SPA Fallback ----
      if (method === "GET" && tryServeWebStatic(webRoot, req, path, res)) {
        return;
      }

      reply(404, { error: `Route not found: ${method} ${path}` });
    } catch (err) {
      const status =
        typeof (err as { statusCode?: number }).statusCode === "number"
          ? (err as { statusCode: number }).statusCode
          : 400;
      const similarMatches = (err as { similarMatches?: unknown }).similarMatches;
      const errCode = (err as { code?: string }).code;
      const errDetails = (err as { details?: unknown }).details;
      if (res.headersSent) {
        // e.g. an SSE stream already started; nothing sensible can be sent anymore.
        res.end();
        return;
      }
      if (status === 413) {
        // S18: stop reading the oversized body and close gracefully after flushing 413
        // (avoids TCP RST racing ahead of clients still streaming the request body).
        req.pause();
        res.setHeader("connection", "close");
        res.on("finish", () => {
          setTimeout(() => res.socket?.end(), 25).unref?.();
        });
      }
      reply(status, {
        error: err instanceof Error ? err.message : String(err),
        ...(errCode ? { code: errCode } : {}),
        ...(errDetails !== undefined ? { details: errDetails } : {}),
        ...(similarMatches ? { similarMatches } : {}),
      });
    }
  });
}

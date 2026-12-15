import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import {
  canViewProject,
  isWorkspaceAdmin,
  type AgentIdentity,
  type AgentScope,
  type AutonomyLevel,
  type GitHubPrInfo,
  type GroupColor,
  type InferredNodeStatus,
  type McpAuditStatus,
  type Member,
  type NodeGroupVisibility,
  type OwnershipVerdict,
  type PriorityLevel,
  type ProjectTrack,
  type ProposedDownstreamRequest,
  type RiskFlag,
  type WorkspaceRole,
  type WorktreeSnapshot,
} from "../../../packages/protocol/src/index.ts";
import { SlidingWindowRateLimiter } from "./auth.ts";
import type { AgentAuthContext, RossyService } from "./service.ts";
import { dispatchAgentWebhooks } from "./webhooks.ts";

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

function tryServeWebStatic(
  webRoot: string | null,
  reqPath: string,
  res: ServerResponse,
): boolean {
  if (!webRoot) return false;
  if (reqPath.startsWith("/api/") || reqPath === "/mcp" || reqPath === "/health") {
    return false;
  }
  const safePath = decodeURIComponent(reqPath.split("?")[0] ?? "/");
  const relative = safePath === "/" ? "index.html" : safePath.replace(/^\/+/, "");
  let target = resolve(webRoot, relative);
  if (!target.startsWith(webRoot + sep) && target !== resolve(webRoot, "index.html")) {
    return false;
  }
  if (!existsSync(target) || !statSync(target).isFile()) {
    // SPA fallback for client routes (avoid falling back for missing asset files like .js/.css)
    if (extname(relative)) return false;
    target = resolve(webRoot, "index.html");
  }
  const ext = extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const body = readFileSync(target);
  res.statusCode = 200;
  res.setHeader("content-type", contentType);
  if (relative.startsWith("assets/")) {
    res.setHeader("cache-control", "public, max-age=31536000, immutable");
  } else {
    res.setHeader("cache-control", "no-cache");
  }
  res.end(body);
  return true;
}

function setCors(req: IncomingMessage, res: ServerResponse): void {
  const configured = process.env.ROSSY_CORS_ORIGINS?.trim();
  const origin = req.headers.origin;
  if (configured && configured !== "*") {
    const allowed = configured
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (origin && allowed.includes(origin)) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "Origin");
    }
  } else {
    res.setHeader("access-control-allow-origin", "*");
  }
  res.setHeader("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader(
    "access-control-allow-headers",
    "content-type,authorization,x-rossy-member-id,x-rossy-agent-id,mcp-session-id,last-event-id",
  );
  res.setHeader("access-control-expose-headers", "mcp-session-id");
}

function sendJson(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  data: unknown,
): void {
  setCors(req, res);
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(data));
}

async function readRawBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = (await readRawBody(req)).trim();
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
  const fallback = service.store.listMembers()[0]?.id ?? "m_bob";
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

export function createRossyHttpServer(
  service: RossyService,
  options: { webDistDir?: string | null; disableRateLimit?: boolean } = {},
): Server {
  const webRoot =
    options.webDistDir !== undefined ? options.webDistDir : resolveWebDistDir();
  const authRateLimiter = new SlidingWindowRateLimiter({
    maxAttempts: options.disableRateLimit ? 10000 : 30,
    windowMs: 5 * 60 * 1000,
  });

  return createServer(async (req, res) => {
    setCors(req, res);
    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const path = url.pathname;
    const method = req.method ?? "GET";
    const remoteIp =
      (typeof req.headers["x-forwarded-for"] === "string"
        ? req.headers["x-forwarded-for"].split(",")[0]?.trim()
        : undefined) ??
      req.socket.remoteAddress ??
      "local";

    const reply = (statusCode: number, data: unknown) => sendJson(req, res, statusCode, data);

    try {
      // ---- Health ----
      if (method === "GET" && path === "/health") {
        reply(200, {
          ok: true,
          service: "rossy-sync-server",
          version: "0.4.0",
          authMode: service.authMode,
          initialized: service.store.countUserAccounts() > 0,
          webEnabled: Boolean(webRoot),
        });
        return;
      }

      // ---- Public Auth & Workspace Onboarding Routes ----
      if (method === "GET" && path === "/api/v1/auth/status") {
        reply(200, service.getAuthStatus());
        return;
      }

      if (method === "POST" && path === "/api/v1/auth/bootstrap") {
        authRateLimiter.checkAndRecord(`bootstrap:${remoteIp}`);
        const body = await readJsonBody(req);
        const result = service.bootstrapWorkspace({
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

      if (method === "POST" && path === "/api/v1/auth/login") {
        const body = await readJsonBody(req);
        authRateLimiter.checkAndRecord(`login:${remoteIp}:${String(body.email ?? "").toLowerCase()}`);
        const result = service.loginWithPassword({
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
        const result = service.joinWithInvite({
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
        const workspace = service.store.listWorkspaces()[0];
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

      // ---- Workspace Governance & Invites ----
      if (method === "GET" && path === "/api/v1/workspace") {
        const auth = resolveAuth(req, service);
        const actor = service.store.getMember(auth.memberId);
        const workspace = service.store.listWorkspaces()[0] ?? null;
        const members = service.store.listMembers();
        const projects = service.store
          .listProjects()
          .filter((p) => canViewProject(p, actor));
        const invites =
          actor && isWorkspaceAdmin(actor) && workspace
            ? service.store.listInvites(workspace.id)
            : [];
        reply(200, { workspace, members, projects, invites });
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

      // ---- SSE Realtime Event Stream ----
      if (method === "GET" && path === "/api/v1/events") {
        const queryToken = url.searchParams.get("token");
        const auth = resolveAuth(req, service, { queryToken });
        const memberId =
          service.authMode === "strict" || auth.principalKind === "user_session"
            ? auth.memberId
            : (url.searchParams.get("memberId") ?? auth.memberId);
        const projectId = url.searchParams.get("projectId") ?? undefined;
        res.statusCode = 200;
        res.setHeader("content-type", "text/event-stream; charset=utf-8");
        res.setHeader("cache-control", "no-cache");
        res.setHeader("connection", "keep-alive");
        res.setHeader("x-accel-buffering", "no");
        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, memberId })}\n\n`);

        const remove = service.realtime.addClient({
          id: randomUUID(),
          ...(memberId ? { memberId } : {}),
          ...(projectId ? { projectId } : {}),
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
        res.statusCode = 200;
        res.setHeader("content-type", "text/event-stream; charset=utf-8");
        res.setHeader("cache-control", "no-cache");
        res.setHeader("connection", "keep-alive");
        res.setHeader("x-accel-buffering", "no");
        res.setHeader("mcp-session-id", sessionId);
        res.write(`: rossy mcp streamable-http connected (${sessionId})\n\n`);

        const remove = service.realtime.addClient({
          id: sessionId,
          memberId: auth.memberId,
          protocol: "mcp",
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

      // ---- GitHub Integrations (Local gh CLI Bridge + GitHub App Webhook) ----
      if (method === "POST" && path === "/api/v1/integrations/github/sync-pr") {
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        const result = service.syncGitHubPr({
          ...(typeof body.nodeId === "string" && body.nodeId ? { nodeId: body.nodeId } : {}),
          branch: String(body.branch ?? ""),
          ...(typeof body.repoName === "string" ? { repoName: body.repoName } : {}),
          ...(typeof body.worktreePath === "string" ? { worktreePath: body.worktreePath } : {}),
          ownerMemberId: effectiveActorMemberId(auth, service, body.ownerMemberId),
          ...(typeof body.agentId === "string"
            ? { agentId: body.agentId }
            : auth.agentId
              ? { agentId: auth.agentId }
              : {}),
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
          signature256,
          rawBody,
          payload,
          secret,
        });
        reply(200, result);
        return;
      }

      // ---- Projects ----
      if (method === "GET" && path === "/api/v1/projects") {
        const auth = resolveAuth(req, service);
        const viewer = service.store.getMember(auth.memberId);
        const projects = service.store.listProjects().filter((p) => canViewProject(p, viewer));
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
        const viewerMemberId =
          service.authMode === "strict" || auth.principalKind === "user_session"
            ? auth.memberId
            : (url.searchParams.get("viewerMemberId") ?? auth.memberId);
        const snapshot = service.getProjectSnapshot(projectId, viewerMemberId);
        reply(200, snapshot);
        return;
      }

      const searchMatch = /^\/api\/v1\/projects\/([^/]+)\/search$/.exec(path);
      if (method === "GET" && searchMatch) {
        const projectId = decodeURIComponent(searchMatch[1]!);
        const auth = resolveAuth(req, service);
        const viewerMemberId =
          service.authMode === "strict" || auth.principalKind === "user_session"
            ? auth.memberId
            : (url.searchParams.get("viewerMemberId") ?? auth.memberId);
        const nodes = service.searchProject(projectId, {
          q: url.searchParams.get("q") ?? undefined,
          memberId: url.searchParams.get("memberId") ?? undefined,
          priority: (url.searchParams.get("priority") as PriorityLevel | "P0_P1" | "all") ?? "all",
          timeRange:
            (url.searchParams.get("timeRange") as "all" | "today" | "7d" | "stale_48h") ?? "all",
          track: (url.searchParams.get("track") as ProjectTrack | "all") ?? "all",
          status: (url.searchParams.get("status") as InferredNodeStatus | "all") ?? "all",
          viewerMemberId,
        });
        reply(200, { nodes });
        return;
      }

      const dupMatch = /^\/api\/v1\/projects\/([^/]+)\/check-duplicate$/.exec(path);
      if (method === "POST" && dupMatch) {
        resolveAuth(req, service);
        const projectId = decodeURIComponent(dupMatch[1]!);
        const body = await readJsonBody(req);
        const matches = service.checkSimilarNodes(
          projectId,
          String(body.text ?? ""),
          typeof body.excludeNodeId === "string" ? body.excludeNodeId : undefined,
        );
        reply(200, { matches });
        return;
      }

      const layoutMatch = /^\/api\/v1\/projects\/([^/]+)\/auto-layout$/.exec(path);
      if (method === "POST" && layoutMatch) {
        resolveAuth(req, service);
        const projectId = decodeURIComponent(layoutMatch[1]!);
        const nodes = service.autoLayoutProject(projectId);
        reply(200, { nodes });
        return;
      }

      // ---- Project Peer Collaboration Groups ----
      const projGroupsMatch = /^\/api\/v1\/projects\/([^/]+)\/groups$/.exec(path);
      if (projGroupsMatch) {
        const projectId = decodeURIComponent(projGroupsMatch[1]!);
        const auth = resolveAuth(req, service);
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
        resolveAuth(req, service);
        const body = await readJsonBody(req);
        const node = service.createNode({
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
          ...(typeof body.authorAgentId === "string"
            ? { authorAgentId: body.authorAgentId }
            : {}),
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
        });
        reply(201, { node });
        return;
      }

      const patchNodeMatch = /^\/api\/v1\/nodes\/([^/]+)$/.exec(path);
      if (method === "PATCH" && patchNodeMatch) {
        resolveAuth(req, service);
        const nodeId = decodeURIComponent(patchNodeMatch[1]!);
        const body = await readJsonBody(req);
        const node = service.updateNode(nodeId, {
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(typeof body.description === "string" ? { description: body.description } : {}),
          ...(typeof body.priority === "string"
            ? { priority: body.priority as PriorityLevel }
            : {}),
          ...(typeof body.track === "string" ? { track: body.track as ProjectTrack } : {}),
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

      const attachGroupMatch = /^\/api\/v1\/nodes\/([^/]+)\/attach-group$/.exec(path);
      if (method === "POST" && attachGroupMatch) {
        const nodeId = decodeURIComponent(attachGroupMatch[1]!);
        const auth = resolveAuth(req, service);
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

      const assignMatch = /^\/api\/v1\/nodes\/([^/]+)\/assign$/.exec(path);
      if (method === "POST" && assignMatch) {
        const nodeId = decodeURIComponent(assignMatch[1]!);
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
        const result = service.assignNode({
          nodeId,
          memberIds: Array.isArray(body.memberIds) ? body.memberIds.map(String) : [],
          actorMemberId: effectiveActorMemberId(auth, service, body.actorMemberId),
          mode: (body.mode as "assign" | "claim" | "triage") ?? "assign",
        });
        reply(200, result);
        return;
      }

      const linkSubMatch = /^\/api\/v1\/nodes\/([^/]+)\/link-subnode$/.exec(path);
      if (method === "POST" && linkSubMatch) {
        const targetParentId = decodeURIComponent(linkSubMatch[1]!);
        const body = await readJsonBody(req);
        const auth = resolveAuth(req, service);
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
        resolveAuth(req, service);
        const targetParentId = decodeURIComponent(unlinkSubMatch[1]!);
        const body = await readJsonBody(req);
        const node = service.unlinkSharedSubNode({
          subNodeId: String(body.subNodeId ?? ""),
          targetParentId,
        });
        reply(200, { node });
        return;
      }

      const recMatch = /^\/api\/v1\/nodes\/([^/]+)\/recommendations$/.exec(path);
      if (method === "GET" && recMatch) {
        resolveAuth(req, service);
        const nodeId = decodeURIComponent(recMatch[1]!);
        const target = service.store.getNode(nodeId);
        if (!target) {
          reply(404, { error: `Node not found: ${nodeId}` });
          return;
        }
        const recommendations = service.getAssignRecommendations(target.projectId, nodeId);
        reply(200, { recommendations });
        return;
      }

      const posMatch = /^\/api\/v1\/nodes\/([^/]+)\/position$/.exec(path);
      if (method === "PATCH" && posMatch) {
        resolveAuth(req, service);
        const nodeId = decodeURIComponent(posMatch[1]!);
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
        const item = service.addComment({
          nodeId,
          authorMemberId: effectiveActorMemberId(auth, service, body.authorMemberId),
          ...(typeof body.authorAgentId === "string"
            ? { authorAgentId: body.authorAgentId }
            : {}),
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
        const item = service.createRequest({
          nodeId,
          authorMemberId: effectiveActorMemberId(auth, service, body.authorMemberId),
          ...(typeof body.authorAgentId === "string"
            ? { authorAgentId: body.authorAgentId }
            : {}),
          body: String(body.body ?? ""),
          targetMemberIds: Array.isArray(body.targetMemberIds)
            ? body.targetMemberIds.map(String)
            : [],
          ...(typeof body.priority === "string"
            ? { priority: body.priority as PriorityLevel }
            : {}),
          blocking: Boolean(body.blocking),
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
        const result = service.submitOwnershipVote({
          requestId,
          agentId: String(body.agentId ?? auth.agentId ?? "ag_unknown"),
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

      const finalizeMatch = /^\/api\/v1\/requests\/([^/]+)\/finalize-triage$/.exec(path);
      if (method === "POST" && finalizeMatch) {
        resolveAuth(req, service);
        const requestId = decodeURIComponent(finalizeMatch[1]!);
        const outcome = service.finalizeTriage(requestId);
        reply(200, outcome);
        return;
      }

      const simTriageMatch = /^\/api\/v1\/demo\/requests\/([^/]+)\/simulate-triage$/.exec(
        path,
      );
      if (method === "POST" && simTriageMatch) {
        resolveAuth(req, service);
        const requestId = decodeURIComponent(simTriageMatch[1]!);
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
        const result = service.submitAgentAction({
          nodeId,
          agentId: String(body.agentId ?? auth.agentId ?? ""),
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
        const snapshot: WorktreeSnapshot = {
          agentId: String(body.agentId ?? auth.agentId ?? `local_${auth.memberId}`),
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
        if (service.authMode === "strict") {
          const actor = service.store.getMember(auth.memberId);
          if (!isWorkspaceAdmin(actor) && String(body.id ?? "") !== auth.memberId) {
            reply(403, { error: "仅管理员或本人可更新成员档案" });
            return;
          }
        }
        const member = service.upsertMember(body as unknown as Member);
        reply(200, { member });
        return;
      }

      if (method === "POST" && path === "/api/v1/agents") {
        const auth = resolveAuth(req, service);
        const body = await readJsonBody(req);
        const ownerMemberId = effectiveActorMemberId(auth, service, body.ownerMemberId);
        service.assertCanManageAgent(auth.memberId, ownerMemberId, "manage");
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
        reply(201, { agent });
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
        resolveAuth(req, service);
        const agentId = url.searchParams.get("agentId") ?? undefined;
        const status = (url.searchParams.get("status") as McpAuditStatus | null) ?? undefined;
        const limit = url.searchParams.get("limit")
          ? Number(url.searchParams.get("limit"))
          : 50;
        const logs = service.listAuditLogs({
          ...(agentId ? { agentId } : {}),
          ...(status ? { status } : {}),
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
        await dispatchAgentWebhooks(service.store, [agent], {
          eventId: `evt_ping_${randomUUID().slice(0, 6)}`,
          type: "request.created",
          projectId: service.store.listProjects()[0]?.id ?? "ping",
          nodeId: "ping",
          occurredAt: new Date().toISOString(),
          payload: { ping: true, message: "Rossy webhook connectivity test" },
        });
        const latest = service.store.listRecentWebhookDeliveries(1)[0];
        reply(200, { delivery: latest });
        return;
      }

      // ---- Built-In Web Companion Static Assets & SPA Fallback ----
      if (method === "GET" && tryServeWebStatic(webRoot, path, res)) {
        return;
      }

      reply(404, { error: `Route not found: ${method} ${path}` });
    } catch (err) {
      const status =
        typeof (err as { statusCode?: number }).statusCode === "number"
          ? (err as { statusCode: number }).statusCode
          : 400;
      const similarMatches = (err as { similarMatches?: unknown }).similarMatches;
      reply(status, {
        error: err instanceof Error ? err.message : String(err),
        ...(similarMatches ? { similarMatches } : {}),
      });
    }
  });
}

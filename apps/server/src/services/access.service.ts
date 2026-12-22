import { randomUUID } from "node:crypto";
import { agentHasScope, canViewNode, canViewProject, isWorkspaceAdmin, type Project, type Workspace } from "../../../../packages/protocol/src/index.ts";
import type { RealtimeHub } from "../realtime.ts";
import type { RossyStore, StoredAgentIdentity, StoredWorkNode } from "../store.ts";
import type { WebhookUrlPolicy } from "../webhooks.ts";
import type { RealtimeMessage } from "../realtime.ts";
import type { AgentAuthContext } from "./types.ts";
import type { RossyService } from "../service.ts";

export class AccessControlService {
  private readonly host: RossyService;

  constructor(host: RossyService) {
    this.host = host;
  }

  private get store(): RossyStore {
    return this.host.store;
  }

  private get realtime(): RealtimeHub {
    return this.host.realtime;
  }

  publicBaseUrlHint?: string;

  private readonly sseTickets = new Map<
    string,
    { auth: AgentAuthContext; projectId?: string; expiresAt: number }
  >();


  setPublicBaseUrlHint(rawOrigin?: string): void {
    if (!rawOrigin) return;
    try {
      const u = new URL(rawOrigin.trim());
      if (u.protocol === "http:" || u.protocol === "https:") {
        this.publicBaseUrlHint = u.origin;
      }
    } catch {
      // ignore invalid origin hints
    }
  }


  resolvePublicBaseUrl(override?: string): string | undefined {
    const raw = (override || process.env.ROSSY_PUBLIC_URL || this.publicBaseUrlHint || "").trim();
    if (!raw) return undefined;
    return raw.replace(/\/+$/, "");
  }


  buildNodeDeepLink(projectId: string, nodeId?: string, baseOverride?: string): string | undefined {
    const base = this.resolvePublicBaseUrl(baseOverride);
    if (!base) return undefined;
    if (nodeId) {
      return `${base}/?project=${encodeURIComponent(projectId)}&node=${encodeURIComponent(nodeId)}`;
    }
    return `${base}/?project=${encodeURIComponent(projectId)}`;
  }


  // ---- Authentication, Workspaces, Invites & Multi-Admin Governance ----

  httpError(
    message: string,
    statusCode: number,
    code?: string,
    details?: unknown,
  ): Error & { statusCode: number; code?: string; details?: unknown } {
    const err = new Error(message) as Error & {
      statusCode: number;
      code?: string;
      details?: unknown;
    };
    err.statusCode = statusCode;
    if (code) err.code = code;
    if (details !== undefined) err.details = details;
    return err;
  }


  sanitizeAgent(
    agent: StoredAgentIdentity,
  ): Omit<StoredAgentIdentity, "token" | "tokenHash" | "webhookSecret"> {
    const { token: _t, tokenHash: _h, webhookSecret: _s, ...publicAgent } = agent;
    return publicAgent;
  }


  // ---- Central Access Control Helpers (S3 / S4 / S5 / S6 / S15) ----

  /**
   * Project / node visibility is enforced for real identities: always in strict mode, and for
   * logged-in user sessions in demo mode (same rule as the existing viewerMemberId handling).
   */
  shouldEnforceVisibility(auth: AgentAuthContext): boolean {
    return this.host.authMode === "strict" || auth.principalKind === "user_session";
  }


  resolveWorkspaceIdForMember(memberId?: string): string {
    if (memberId) {
      const member = this.store.getMember(memberId);
      if (member?.workspaceId) return member.workspaceId;
      const account = this.store.getUserAccountByMemberId(memberId);
      if (account?.workspaceId) return account.workspaceId;
    }
    return this.store.listWorkspaces()[0]?.id ?? "ws_default";
  }


  resolveWorkspaceForMember(memberId?: string): Workspace | undefined {
    const wsId = this.resolveWorkspaceIdForMember(memberId);
    return this.store.getWorkspace(wsId) ?? (memberId ? undefined : this.store.listWorkspaces()[0]);
  }


  assertMembersInWorkspace(workspaceId: string, memberIds: string[]): void {
    for (const id of memberIds) {
      const m = this.store.getMember(id);
      if (!m) continue;
      const mWs = m.workspaceId ?? this.resolveWorkspaceIdForMember(id);
      if (mWs !== workspaceId) {
        throw this.httpError("权限不足：不能引用其他工作空间的成员", 403);
      }
    }
  }


  enforceUploadQuota(workspaceId: string, incomingBytes: number): void {
    if (this.host.maxUploadBytesPerWorkspace <= 0) return;
    const current = this.store.sumArtifactBlobBytesForWorkspace(workspaceId);
    if (current + incomingBytes > this.host.maxUploadBytesPerWorkspace) {
      const limitMb = Math.max(1, Math.round(this.host.maxUploadBytesPerWorkspace / (1024 * 1024)));
      throw this.httpError(`当前工作空间附件存储已达上限（${limitMb} MB）`, 413);
    }
  }


  private tokenAgent(auth: AgentAuthContext): StoredAgentIdentity | undefined {
    if (auth.principalKind !== "agent_token" || !auth.agentId) return undefined;
    return this.store.getAgent(auth.agentId);
  }


  /** Throws 404 / 403 unless `auth` may access the project. Returns the project. */
  assertCanAccessProject(auth: AgentAuthContext, projectId: string): Project {
    const project = this.store.getProject(projectId);
    if (!project) throw this.httpError(`Project not found: ${projectId}`, 404);
    const agent = this.tokenAgent(auth);
    if (
      agent &&
      agent.allowedProjectIds.length > 0 &&
      !agent.allowedProjectIds.includes(project.id)
    ) {
      throw this.httpError(
        `无权访问该项目：${agent.name} 仅授权访问 ${agent.allowedProjectIds.join("、")}`,
        403,
      );
    }
    if (this.shouldEnforceVisibility(auth)) {
      const member = this.store.getMember(auth.memberId);
      if (!member || !canViewProject(project, member)) {
        throw this.httpError("权限不足：你尚未被加入此项目", 403);
      }
    }
    return project;
  }


  /** Throws 404 / 403 unless `auth` may access the node (project membership + group_only). */
  assertCanAccessNode(auth: AgentAuthContext, nodeId: string): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw this.httpError(`Node not found: ${nodeId}`, 404);
    const project = this.assertCanAccessProject(auth, node.projectId);
    if (this.shouldEnforceVisibility(auth)) {
      const member = this.store.getMember(auth.memberId);
      const groups = this.store.listGroupsForProject(project.id, false);
      if (!canViewNode({ node, project, groups, ...(member ? { viewer: member } : {}) })) {
        throw this.httpError("权限不足：该节点仅对所属协作小组可见", 403);
      }
    }
    return node;
  }


  assertCanAccessRequest(auth: AgentAuthContext, requestId: string): StoredWorkNode {
    const reqItem = this.store.findRequestThreadItem(requestId);
    if (!reqItem) throw this.httpError(`Request not found: ${requestId}`, 404);
    return this.assertCanAccessNode(auth, reqItem.nodeId);
  }


  assertCanAccessElicitation(auth: AgentAuthContext, elicitationId: string): StoredWorkNode {
    const el = this.store.getElicitation(elicitationId);
    if (!el) throw this.httpError(`Elicitation not found: ${elicitationId}`, 404);
    return this.assertCanAccessNode(auth, el.nodeId);
  }


  assertCanManageAgent(
    actorMemberId: string,
    agentOwnerMemberId: string,
    action: "manage" | "revoke",
  ): void {
    if (this.host.authMode !== "strict") return;
    if (actorMemberId === agentOwnerMemberId) return;
    const actor = this.store.getMember(actorMemberId);
    const sameWorkspace =
      this.resolveWorkspaceIdForMember(actorMemberId) ===
      this.resolveWorkspaceIdForMember(agentOwnerMemberId);
    if (action === "revoke" && sameWorkspace && isWorkspaceAdmin(actor)) return;
    throw this.httpError(
      action === "revoke"
        ? "权限不足：仅 Agent 所属成员或同工作空间管理员可吊销该令牌"
        : "权限不足：成员仅可管理自己名下的私人 Agent",
      403,
    );
  }


  /**
   * S15: the acting agent id. An agent token always acts as itself; a human may only name
   * one of their own agents (enforced for real identities).
   */
  resolveActingAgentId(auth: AgentAuthContext, bodyAgentId: unknown): string | undefined {
    if (auth.principalKind === "agent_token" && auth.agentId) return auth.agentId;
    const requested =
      typeof bodyAgentId === "string" && bodyAgentId.trim() ? bodyAgentId.trim() : undefined;
    if (!requested) return auth.agentId;
    // A human without a registered agent reports as the pseudo-agent `local_<memberId>`
    // (desktop client + server defaults). Allow only their own pseudo id.
    if (requested === `local_${auth.memberId}`) return requested;
    if (this.shouldEnforceVisibility(auth)) {
      const agent = this.store.getAgent(requested);
      if (!agent) throw this.httpError(`Agent not found: ${requested}`, 404);
      if (agent.ownerMemberId !== auth.memberId) {
        throw this.httpError("权限不足：只能以自己名下的 Agent 身份提交", 403);
      }
      if (agent.revokedAt) {
        throw this.httpError(`${agent.name} 的令牌已吊销`, 401);
      }
    }
    return requested;
  }


  /** S4: can an SSE subscriber (member / agent) receive this realtime message? */
  canReceiveRealtime(
    subscriber: { memberId?: string; agentId?: string; workspaceId?: string; enforceVisibility: boolean },
    message: RealtimeMessage,
  ): boolean {
    const agent = subscriber.agentId ? this.store.getAgent(subscriber.agentId) : undefined;
    if (agent?.revokedAt) return false;
    const subWsId =
      subscriber.workspaceId ??
      (subscriber.memberId ? this.resolveWorkspaceIdForMember(subscriber.memberId) : undefined);
    if (message.workspaceId && subWsId && message.workspaceId !== subWsId) {
      return false;
    }
    if (!message.projectId) return true;
    const project = this.store.getProject(message.projectId);
    if (!project) return true;
    if (subWsId && project.workspaceId && project.workspaceId !== subWsId) {
      return false;
    }
    if (
      agent &&
      agent.allowedProjectIds.length > 0 &&
      !agent.allowedProjectIds.includes(project.id)
    ) {
      return false;
    }
    const member = subscriber.memberId ? this.store.getMember(subscriber.memberId) : undefined;
    if (subscriber.enforceVisibility && !member) return false;
    if (member && !canViewProject(project, member)) return false;
    const nodeId = typeof message.data.nodeId === "string" ? message.data.nodeId : undefined;
    if (nodeId) {
      const node = this.store.getNode(nodeId);
      if (node && node.groupVisibility === "group_only") {
        const groups = this.store.listGroupsForProject(project.id, false);
        if (!canViewNode({ node, project, groups, ...(member ? { viewer: member } : {}) })) {
          return false;
        }
      }
    }
    return true;
  }


  /** S5: outbound webhook URL policy (private hosts only allowed in demo or by explicit opt-in). */
  webhookPolicy(): WebhookUrlPolicy {
    const optIn = /^(1|true|yes)$/i.test(process.env.ROSSY_WEBHOOK_ALLOW_PRIVATE_HOSTS ?? "");
    return { allowPrivateHosts: this.host.authMode !== "strict" || optIn };
  }


  /**
   * S5: agents that may receive a webhook for an event in `projectId` / `nodeId`:
   * webhook configured, not revoked, project allow-listed, and owner can see the project / node.
   */
  webhookRecipients(projectId: string, nodeId?: string): StoredAgentIdentity[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const node = nodeId ? this.store.getNode(nodeId) : undefined;
    const groups = this.store.listGroupsForProject(projectId, false);
    const wsId = project.workspaceId ?? "ws_default";
    return this.store.listAgentsForWorkspace(wsId).filter((agent) => {
      if (!agent.webhookUrl || agent.revokedAt) return false;
      // Webhook payloads carry request bodies: only agents with read scope may receive them.
      if (!agentHasScope(agent, "read")) return false;
      if (agent.allowedProjectIds.length > 0 && !agent.allowedProjectIds.includes(projectId)) {
        return false;
      }
      const owner = this.store.getMember(agent.ownerMemberId);
      if (!owner) return false;
      if (!canViewProject(project, owner)) return false;
      if (node && !canViewNode({ node, project, groups, viewer: owner })) return false;
      return true;
    });
  }


  /** S3: a revoked agent token is rejected everywhere (audited like MCP denials). */
  rejectRevokedAgent(agent: StoredAgentIdentity, target: string): never {
    this.host.mcp.recordMcpAudit({
      agentId: agent.id,
      agentName: agent.name,
      memberId: agent.ownerMemberId,
      method: target.startsWith("/api/v1/mcp/resources") ? "resources/read" : "tools/call",
      target,
      status: "denied_revoked",
      summary: `${agent.name} 的令牌已吊销，请重新签发`,
      durationMs: 0,
    });
    throw this.httpError(
      `Unauthorized: ${agent.name} 的令牌已吊销，请重新签发`,
      401,
    );
  }


  /** Default project for MCP calls that omit projectId (S8): first project this caller may access. */
  defaultProjectIdFor(auth: AgentAuthContext): string | undefined {
    const wsId = this.resolveWorkspaceIdForMember(auth.memberId);
    for (const p of this.store.listProjectsForWorkspace(wsId)) {
      try {
        this.assertCanAccessProject(auth, p.id);
        return p.id;
      } catch {
        // not accessible -> try next
      }
    }
    return undefined;
  }


  // ---- Short-Lived Single-Use SSE Tickets (avoid long-lived session tokens in URLs) ----

  issueSseTicket(auth: AgentAuthContext, projectId?: string): { ticket: string; expiresInSeconds: number } {
    const now = Date.now();
    for (const [k, v] of this.sseTickets.entries()) {
      if (v.expiresAt <= now) this.sseTickets.delete(k);
    }
    const ticket = `rsy_sse_${randomUUID().replace(/-/g, "")}`;
    this.sseTickets.set(ticket, {
      auth,
      ...(projectId ? { projectId } : {}),
      expiresAt: now + 60_000,
    });
    return { ticket, expiresInSeconds: 60 };
  }


  consumeSseTicket(
    ticket: string,
    requestedProjectId?: string,
  ): AgentAuthContext | null {
    const entry = this.sseTickets.get(ticket);
    if (!entry) return null;
    this.sseTickets.delete(ticket);
    if (entry.expiresAt <= Date.now()) return null;
    if (entry.projectId && requestedProjectId && entry.projectId !== requestedProjectId) {
      return null;
    }
    return entry.auth;
  }
}

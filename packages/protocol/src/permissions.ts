import {
  DEFAULT_AGENT_SCOPES,
  type AgentIdentity,
  type AgentScope,
  type McpAuditStatus,
  type Member,
  type Project,
  type ProjectGroup,
  type WorkNode,
} from "./types.ts";

export interface AgentAccessDecision {
  allowed: boolean;
  status: McpAuditStatus;
  requiredScope?: AgentScope;
  reason: string;
  httpStatus: number;
}

/**
 * Maps every Rossy MCP tool to the minimum fine-grained AgentScope required.
 */
export function requiredScopeForMcpTool(
  toolName: string,
  args: Record<string, unknown> = {},
): AgentScope {
  switch (toolName) {
    case "rossy_list_projects_and_nodes":
    case "rossy_read_feed":
    case "rossy_get_my_inbox":
    case "rossy_search_workspace":
    case "rossy_check_file_conflicts":
    case "rossy_get_graph_context":
    case "rossy_read_artifact":
    case "rossy_list_file_leases":
    case "rossy_list_project_lore":
    case "rossy_list_coordination_tickets":
      return "read";
    case "rossy_get_owner_drafts":
      return "owner_private";
    case "rossy_vote_ownership":
    case "rossy_submit_coordination_assessment":
      return "triage";
    case "rossy_claim_or_assign":
      return args.mode === "recommend" ? "read" : "write_collab";
    case "rossy_report_progress":
    case "rossy_publish_artifact":
    case "rossy_publish_acceptance_brief":
    case "rossy_reserve_files":
    case "rossy_release_file_leases":
    case "rossy_update_agent_session":
    case "rossy_ack_steering":
      return "write_progress";
    case "rossy_propose_graph_changes":
      return "write_graph";
    case "rossy_create_or_link_subrequest":
    case "rossy_submit_reply":
    case "rossy_submit_request":
    case "rossy_answer_elicitation":
    case "rossy_record_project_lore":
      return "write_collab";
    default:
      return "write_collab";
  }
}

export function requiredScopeForMcpResource(uri: string): AgentScope {
  if (uri === "rossy://me/inbox") {
    return "read";
  }
  return "read";
}

/** Effective scope set of an agent (empty / missing scopes fall back to DEFAULT_AGENT_SCOPES). */
export function effectiveAgentScopes(agent: Pick<AgentIdentity, "scopes">): AgentScope[] {
  return agent.scopes && agent.scopes.length > 0 ? agent.scopes : DEFAULT_AGENT_SCOPES;
}

export function agentHasScope(
  agent: Pick<AgentIdentity, "scopes"> | undefined,
  scope: AgentScope,
): boolean {
  if (!agent) return true;
  return effectiveAgentScopes(agent).includes(scope);
}

/**
 * Required capability for an agent token (`principalKind === "agent_token"`) calling a
 * plain REST route (S3).
 *
 * - `null`: the route enforces scopes itself (MCP bridge / Streamable HTTP MCP) or is public.
 * - `"human_only"`: identity / governance / owner-approval routes that an agent token must
 *   never call (managing agents, members, invites, approving its own private drafts...).
 * - otherwise the AgentScope the token must hold.
 */
export function requiredScopeForRestRoute(
  method: string,
  path: string,
): AgentScope | "human_only" | null {
  const m = method.toUpperCase();
  if (path === "/mcp" || path.startsWith("/api/v1/mcp/")) return null;
  if (
    path === "/health" ||
    path === "/api/v1/auth/status" ||
    path === "/api/v1/auth/challenge" ||
    path === "/api/v1/auth/invite-preview" ||
    path === "/api/v1/auth/github/start" ||
    path === "/api/v1/auth/github/callback" ||
    path === "/api/v1/auth/github/exchange" ||
    path === "/api/v1/skills/rossy-collab" ||
    path === "/api/v1/plugins/rossy-mcp.mjs" ||
    path === "/api/v1/plugins/rossy-hook.mjs" ||
    path === "/api/v1/plugins/install-rossy-plugin.mjs"
  ) {
    return null;
  }
  if (path === "/api/v1/integrations/github/webhook") return null;
  if (/^\/api\/v1\/integrations\/im\/(feishu|dingtalk|wecom)\/[^/]+\/callback$/.test(path)) {
    return null;
  }

  // Identity, governance and owner-only decisions are reserved for humans.
  if (
    path === "/api/v1/admin/metrics" ||
    path === "/api/v1/admin/metrics/test-alert" ||
    path.startsWith("/api/v1/agents") ||
    path.startsWith("/api/v1/workspace") ||
    path === "/api/v1/members" ||
    path === "/api/v1/audit/mcp" ||
    path === "/api/v1/auth/bootstrap" ||
    path === "/api/v1/auth/register" ||
    path === "/api/v1/auth/login" ||
    path === "/api/v1/auth/join" ||
    path === "/api/v1/auth/send-code" ||
    path === "/api/v1/auth/reset-password" ||
    path === "/api/v1/auth/change-password" ||
    path === "/api/v1/auth/profile" ||
    path.startsWith("/api/v1/auth/sessions") ||
    /^\/api\/v1\/agent-sessions\/[^/]+\/continuation$/.test(path) ||
    (m === "POST" && /^\/api\/v1\/nodes\/[^/]+\/(delivery-rules|delivery-reference|impact-preview)$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/projects\/[^/]+\/impact-reviews\/[^/]+$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/acceptance-briefs\/[^/]+\/retest$/.test(path)) ||
    (m === "DELETE" && /^\/api\/v1\/agent-sessions\/[^/]+$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/coordinator\/tickets\/[^/]+\/converge$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/coordinator\/tickets\/[^/]+\/(claim-local-eval|release-local-eval)$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/acceptance-briefs\/[^/]+\/(send|decision)$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/acceptance-briefs\/[^/]+\/items\/[^/]+$/.test(path)) ||
    /^\/api\/v1\/drafts\/[^/]+\/decision$/.test(path) ||
    /^\/api\/v1\/projects\/[^/]+\/governance$/.test(path) ||
    (m === "DELETE" && /^\/api\/v1\/nodes\/[^/]+$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/nodes\/[^/]+\/restore$/.test(path)) ||
    (m === "GET" && /^\/api\/v1\/projects\/[^/]+\/deleted-nodes$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/graph-changesets\/[^/]+\/(apply|reject|revert)$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/nodes\/[^/]+\/dependencies\/[^/]+\/flag$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/nodes\/[^/]+\/pending-owner\/decline$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/agent-dispatches\/[^/]+\/(approve|dismiss)$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/nodes\/[^/]+\/artifacts\/[^/]+\/dispatch-agent$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/requests\/[^/]+\/dispatch-agent$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/requests\/[^/]+\/handoff-response$/.test(path)) ||
    /^\/api\/v1\/projects\/[^/]+\/chat-bots(\/[^/]+(\/test)?)?$/.test(path) ||
    /^\/api\/v1\/projects\/[^/]+\/im-integrations(\/[^/]+(\/test)?)?$/.test(path) ||
    /^\/api\/v1\/workspace\/im-bindings(\/[^/]+)?$/.test(path) ||
    (m === "POST" && /^\/api\/v1\/nodes\/[^/]+\/artifacts\/sync-feishu-doc$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/projects\/[^/]+\/weekly-report\/push$/.test(path)) ||
    /^\/api\/v1\/projects\/[^/]+\/simulate-handoff$/.test(path) ||
    (m === "POST" && /^\/api\/v1\/projects\/[^/]+\/archive$/.test(path)) ||
    (m === "DELETE" && /^\/api\/v1\/projects\/[^/]+$/.test(path)) ||
    (m === "GET" && /^\/api\/v1\/projects\/[^/]+\/graph-metrics$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/nodes\/[^/]+\/agent-session\/plan-review$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/nodes\/[^/]+\/steering$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/steering\/[^/]+\/dismiss$/.test(path)) ||
    (m === "DELETE" && /^\/api\/v1\/projects\/[^/]+\/lore\/[^/]+$/.test(path)) ||
    (m === "PUT" && /^\/api\/v1\/projects\/[^/]+\/coordinator\/settings$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/projects\/[^/]+\/coordinator\/test-connection$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/projects\/[^/]+\/coordinator\/trigger-patrol$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/projects\/[^/]+\/coordinator\/oauth\/openrouter\/exchange$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/projects\/[^/]+\/coordinator\/detect-ollama$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/coordinator\/proposals\/[^/]+\/resolve$/.test(path)) ||
    (m === "POST" && /^\/api\/v1\/coordinator\/proposals\/[^/]+\/request-agent-review$/.test(path)) ||
    (m === "POST" && path === "/api/v1/projects")
  ) {
    return "human_only";
  }

  if (m === "GET" || m === "HEAD") return "read";
  if (m === "POST" && /^\/api\/v1\/projects\/[^/]+\/check-duplicate$/.test(path)) return "read";
  if (m === "POST" && /^\/api\/v1\/projects\/[^/]+\/presence$/.test(path)) return "read";
  if (m === "POST" && path === "/api/v1/auth/logout") return "read";
  if (m === "POST" && /^\/api\/v1\/projects\/[^/]+\/graph-changesets$/.test(path)) {
    return "write_graph";
  }

  if (/^\/api\/v1\/requests\/[^/]+\/(votes|finalize-triage)$/.test(path)) return "triage";
  if (/^\/api\/v1\/coordinator\/tickets\/[^/]+\/assessments$/.test(path)) return "triage";
  if (/^\/api\/v1\/demo\/requests\/[^/]+\/simulate-triage$/.test(path)) return "triage";
  if (
    path === "/api/v1/worktrees" ||
    path === "/api/v1/integrations/github/sync-pr" ||
    /^\/api\/v1\/nodes\/[^/]+\/file-leases$/.test(path) ||
    /^\/api\/v1\/file-leases\/[^/]+\/release$/.test(path) ||
    /^\/api\/v1\/nodes\/[^/]+\/agent-session$/.test(path) ||
    /^\/api\/v1\/steering\/[^/]+\/ack$/.test(path) ||
    /^\/api\/v1\/nodes\/[^/]+\/artifacts\/[^/]+\/resync-doc$/.test(path) ||
    (m === "POST" && /^\/api\/v1\/nodes\/[^/]+\/acceptance-briefs$/.test(path))
  ) {
    return "write_progress";
  }
  return "write_collab";
}

/**
 * Deterministically enforces:
 * 1. Immediate token revocation (`revokedAt`) -> 401
 * 2. Fine-grained capability scope (`scopes`) -> 403
 * 3. Optional project allow-list (`allowedProjectIds`) -> 403
 */
export function evaluateAgentAccess(input: {
  agent?: AgentIdentity;
  requiredScope: AgentScope;
  projectId?: string;
}): AgentAccessDecision {
  const { agent, requiredScope, projectId } = input;
  if (!agent) {
    return {
      allowed: true,
      status: "ok",
      requiredScope,
      reason: "Human session fallback",
      httpStatus: 200,
    };
  }

  if (agent.revokedAt) {
    return {
      allowed: false,
      status: "denied_revoked",
      requiredScope,
      reason: `${agent.name} 的令牌已吊销，请重新签发`,
      httpStatus: 401,
    };
  }

  const effectiveScopes = agent.scopes && agent.scopes.length > 0
    ? agent.scopes
    : DEFAULT_AGENT_SCOPES;

  if (!effectiveScopes.includes(requiredScope)) {
    return {
      allowed: false,
      status: "denied_scope",
      requiredScope,
      reason: `权限不足：${agent.name} 缺少 ${requiredScope} 权限`,
      httpStatus: 403,
    };
  }

  if (
    projectId &&
    agent.allowedProjectIds &&
    agent.allowedProjectIds.length > 0 &&
    !agent.allowedProjectIds.includes(projectId)
  ) {
    return {
      allowed: false,
      status: "denied_project",
      requiredScope,
      reason: `无权访问该项目：${agent.name} 仅授权访问 ${agent.allowedProjectIds.join("、")}`,
      httpStatus: 403,
    };
  }

  return {
    allowed: true,
    status: "ok",
    requiredScope,
    reason: "Authorized",
    httpStatus: 200,
  };
}

// ---- Workspace / Project / Peer Group Authorization Helpers ----

export function isWorkspaceAdmin(member?: Pick<Member, "workspaceRole">): boolean {
  return member?.workspaceRole === "admin";
}

function sameWorkspaceIfKnown(
  project: Pick<Project, "workspaceId">,
  member?: Pick<Member, "workspaceId">,
): boolean {
  if (!member) return true;
  if (project.workspaceId && member.workspaceId && project.workspaceId !== member.workspaceId) {
    return false;
  }
  return true;
}

export function isProjectAdmin(
  project: Pick<Project, "adminMemberIds" | "workspaceId">,
  member?: Pick<Member, "id" | "workspaceRole" | "workspaceId">,
): boolean {
  if (!member) return false;
  if (!sameWorkspaceIfKnown(project, member)) return false;
  if (isWorkspaceAdmin(member)) return true;
  return Boolean(project.adminMemberIds?.includes(member.id));
}

export function canViewProject(
  project: Pick<Project, "adminMemberIds" | "memberIds" | "workspaceId">,
  member?: Pick<Member, "id" | "workspaceRole" | "workspaceId">,
): boolean {
  if (!member) return true;
  if (!sameWorkspaceIfKnown(project, member)) return false;
  if (isProjectAdmin(project, member)) return true;
  if (!project.memberIds || project.memberIds.length === 0) return true;
  return project.memberIds.includes(member.id);
}

/**
 * Evaluates lightweight node visibility:
 * - Default ("project"): visible to any project member.
 * - "group_only": visible to node owners, any peer in the node's assigned groups, project admins, and workspace admins.
 */
export function canViewNode(input: {
  node: Pick<WorkNode, "ownerMemberIds" | "groupIds" | "groupVisibility">;
  project: Pick<Project, "adminMemberIds" | "workspaceId">;
  groups: ProjectGroup[];
  viewer?: Pick<Member, "id" | "workspaceRole" | "workspaceId">;
}): boolean {
  const { node, project, groups, viewer } = input;
  if (viewer && !sameWorkspaceIfKnown(project, viewer)) return false;
  if (node.groupVisibility !== "group_only") return true;
  if (!viewer) return false;
  if (isProjectAdmin(project, viewer)) return true;
  if (node.ownerMemberIds.includes(viewer.id)) return true;
  const nodeGroupIds = node.groupIds ?? [];
  if (nodeGroupIds.length === 0) return true;
  return groups.some(
    (g) => !g.archivedAt && nodeGroupIds.includes(g.id) && g.memberIds.includes(viewer.id),
  );
}

export function canEditPeerGroup(
  group: Pick<ProjectGroup, "memberIds" | "createdByMemberId">,
  project: Pick<Project, "adminMemberIds" | "workspaceId">,
  actor?: Pick<Member, "id" | "workspaceRole" | "workspaceId">,
): boolean {
  if (!actor) return false;
  if (!sameWorkspaceIfKnown(project, actor)) return false;
  if (isProjectAdmin(project, actor)) return true;
  return group.memberIds.includes(actor.id) || group.createdByMemberId === actor.id;
}

export function canArchivePeerGroup(
  group: Pick<ProjectGroup, "createdByMemberId">,
  project: Pick<Project, "adminMemberIds" | "workspaceId">,
  actor?: Pick<Member, "id" | "workspaceRole" | "workspaceId">,
): boolean {
  if (!actor) return false;
  if (!sameWorkspaceIfKnown(project, actor)) return false;
  if (isProjectAdmin(project, actor)) return true;
  return group.createdByMemberId === actor.id;
}

export interface NodeAccountability {
  /** Explicit primary owner (or the sole owner when ownerMemberIds has length 1); never guessed for multi-owner nodes. */
  primaryOwnerId?: string;
  /** Formal delivery owners with primary owner ordered first. */
  deliveryOwnerIds: string[];
  /** True when a node has multiple owners but no explicit primaryOwnerMemberId has been chosen yet. */
  needsPrimaryClarification: boolean;
}

export function resolveNodeAccountability(
  node: Pick<WorkNode, "primaryOwnerMemberId" | "ownerMemberIds">,
): NodeAccountability {
  const owners = Array.from(new Set(node.ownerMemberIds.filter(Boolean)));
  const explicitPrimary =
    node.primaryOwnerMemberId && owners.includes(node.primaryOwnerMemberId)
      ? node.primaryOwnerMemberId
      : undefined;
  const primaryOwnerId = explicitPrimary ?? (owners.length === 1 ? owners[0] : undefined);
  const deliveryOwnerIds = primaryOwnerId
    ? [primaryOwnerId, ...owners.filter((id) => id !== primaryOwnerId)]
    : owners;
  return {
    ...(primaryOwnerId ? { primaryOwnerId } : {}),
    deliveryOwnerIds,
    needsPrimaryClarification: owners.length > 1 && !explicitPrimary,
  };
}

export function computeOwnerFingerprint(
  node: Pick<WorkNode, "primaryOwnerMemberId" | "ownerMemberIds">,
): string {
  const owners = Array.from(new Set(node.ownerMemberIds.filter(Boolean))).sort();
  return `${node.primaryOwnerMemberId ?? ""}::${owners.join(",")}`;
}

export function normalizeNodeOwnership(input: {
  ownerMemberIds: string[];
  primaryOwnerMemberId?: string | null;
}): { ownerMemberIds: string[]; primaryOwnerMemberId?: string } {
  const owners = Array.from(new Set(input.ownerMemberIds.filter(Boolean)));
  const explicit =
    typeof input.primaryOwnerMemberId === "string" && input.primaryOwnerMemberId.trim()
      ? input.primaryOwnerMemberId.trim()
      : undefined;
  if (explicit) {
    const merged = owners.includes(explicit) ? owners : [explicit, ...owners];
    return { ownerMemberIds: merged, primaryOwnerMemberId: explicit };
  }
  if (input.primaryOwnerMemberId === null) {
    return { ownerMemberIds: owners };
  }
  if (owners.length === 1) {
    return { ownerMemberIds: owners, primaryOwnerMemberId: owners[0]! };
  }
  return { ownerMemberIds: owners };
}

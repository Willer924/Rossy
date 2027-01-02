import type { ContinuationView, DeliveryRule, ImpactPreview, ImpactPublication, ImpactSelection,
  ItemEvidence, SessionContinuation, DeliveryReference, ImpactReview } from "../../../packages/protocol/src/delivery.ts";
import { requestGrant } from "./utils/dispatchConsent";
import { invoke } from "@tauri-apps/api/core";
import { detectDefaultServerUrl, getActiveProfile } from "./authStorage";
import { getCurrentLocale } from "./i18n";
import type {
  AcceptanceBrief,
  AcceptanceCheckItemStatus,
  AdminMetricsSnapshot,
  AdminQuotaTestAlertResult,
  AgentDispatchItem,
  AgentExecutionMode,
  AgentExecutionRun,
  AgentExecutionStatus,
  AgentKind,
  AgentScope,
  AgentSession,
  AgentSessionState,
  ArtifactRef,
  AuthChallenge,
  AuthChallengeProof,
  AuthenticatedUser,
  AuthStatusResponse,
  AutonomyLevel,
  ChatBotEventType,
  ChatBotPlatform,
  CoordinationTicket,
  CoordinationTicketStatus,
  CoordinatorCompatMode,
  CoordinatorFallbackPolicy,
  CoordinatorHealthMetrics,
  CoordinatorMode,
  CoordinatorOllamaDetectResult,
  CoordinatorProposal,
  CoordinatorProposalStatus,
  CoordinatorQuietHours,
  CoordinatorRun,
  CoordinatorScenario,
  CoordinatorSettings,
  DetectedLocalAgent,
  ExecutionFinishEvent,
  ExecutionRunnerInfo,
  ExecutionStartResponse,
  FileLease,
  FileLeaseConflict,
  GitHubCliStatus,
  GitHubPrInfo,
  GraphChangeSet,
  GraphChangeSetSource,
  GraphChangeSetStatus,
  GraphMetricsSummary,
  GraphOp,
  GraphOpOverride,
  GroupColor,
  ImChannelPlatform,
  InferredNodeStatus,
  InvitePreviewResponse,
  LocalGitHubPrEntry,
  LocalWorktreeEntry,
  McpAuditLogEntry,
  McpAuditStatus,
  Member,
  MemberAssignRecommendation,
  MemberImIdentityBinding,
  NegotiationActionKind,
  NodeGroupVisibility,
  PresenceActivityMode,
  PriorityLevel,
  Project,
  ProjectChatBotChannel,
  ProjectCollabPolicy,
  ProjectEfficiencyMetrics,
  ProjectGroup,
  ProjectImAppIntegration,
  ProjectLoreCategory,
  ProjectLoreEntry,
  ProjectPresenceMember,
  ProjectSnapshot,
  ProjectTrack,
  ProposedDownstreamRequest,
  ReadonlyEvalResult,
  SimilarItemMatch,
  SteeringDirective,
  SimulateHandoffResult,
  StructuredContractSpec,
  ThreadItem,
  WeeklyReportPushResult,
  UserSessionInfo,
  Workspace,
  WorkspaceInvite,
  WorkspaceRole,
  WorkspaceSecuritySummary,
} from "./types";

export function getServerUrl(): string {
  const active = getActiveProfile();
  if (active?.serverUrl) return active.serverUrl;
  return detectDefaultServerUrl();
}

export function setServerUrl(url: string): void {
  localStorage.setItem("rossy_server_url", url.replace(/\/$/, ""));
}

export function getActiveSessionToken(): string | null {
  return getActiveProfile()?.sessionToken ?? null;
}

const unauthorizedListeners = new Set<(rejectedToken: string) => void>();

/**
 * Subscribe to 401 responses on authenticated API calls so the app immediately
 * invalidates stale/revoked sessions instead of staying stuck in a half-loaded shell.
 */
export function onAuthUnauthorized(listener: (rejectedToken: string) => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyAuthUnauthorized(rejectedToken: string): void {
  for (const listener of unauthorizedListeners) {
    try {
      listener(rejectedToken);
    } catch {
      // ignore listener errors
    }
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function safeTauriInvoke<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T | null> {
  if (!isTauriRuntime()) return null;
  return invoke<T>(cmd, args);
}

async function apiJson<T>(
  path: string,
  init: RequestInit = {},
  memberId?: string,
  options: { baseUrl?: string; skipAuth?: boolean } = {},
): Promise<T> {
  const baseUrl = (options.baseUrl ?? getServerUrl()).replace(/\/$/, "");
  const token = options.skipAuth ? null : getActiveSessionToken();
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(!token && memberId ? { "x-rossy-member-id": memberId } : {}),
      ...(init.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    code?: string;
    details?: unknown;
  };
  if (!res.ok) {
    if (res.status === 401 && token && !options.skipAuth && path !== "/api/v1/auth/logout") {
      notifyAuthUnauthorized(token);
    }
    const err = new Error(data.error || `服务器返回错误（${res.status}），请稍后重试`) as Error & {
      status?: number;
      code?: string;
      details?: unknown;
    };
    err.status = res.status;
    if (data.code) err.code = data.code;
    if (data.details !== undefined) err.details = data.details;
    throw err;
  }
  return data;
}

const snapshotCache = new Map<
  string,
  { etag: string; revision: number; snapshot: ProjectSnapshot }
>();

export function clearSnapshotCache(): void {
  snapshotCache.clear();
}

export interface ProjectChangeEventDto {
  revision: number;
  event: string;
  nodeId?: string;
  reason?: string;
  occurredAt: string;
}

export interface ProjectChangesDto {
  projectId: string;
  revision: number;
  etag: string;
  changed: boolean;
  requiresFullSync: boolean;
  events: ProjectChangeEventDto[];
}

export const rossyApi = {
  checkHealth: (baseUrl?: string) =>
    apiJson<{
      ok: boolean;
      version: string;
      authMode?: "strict" | "demo";
      initialized?: boolean;
      webEnabled?: boolean;
    }>("/health", {}, undefined, { baseUrl, skipAuth: true }),

  // ---- Authentication, Onboarding & Profile ----
  getAuthStatus: (baseUrl?: string) =>
    apiJson<AuthStatusResponse>("/api/v1/auth/status", {}, undefined, {
      baseUrl,
      skipAuth: true,
    }),

  getAuthChallenge: (baseUrl: string) =>
    apiJson<{ challenge: AuthChallenge }>("/api/v1/auth/challenge", {}, undefined, {
      baseUrl,
      skipAuth: true,
    }),

  previewInvite: (baseUrl: string, code: string) =>
    apiJson<InvitePreviewResponse>(
      `/api/v1/auth/invite-preview?code=${encodeURIComponent(code)}`,
      {},
      undefined,
      { baseUrl, skipAuth: true },
    ),

  bootstrapWorkspace: (
    baseUrl: string,
    input: {
      workspaceName: string;
      workspaceDescription?: string;
      displayName: string;
      email: string;
      password: string;
      bootstrapToken?: string;
      initialProjectName?: string;
      deviceLabel?: string;
    },
  ) =>
    apiJson<{ user: AuthenticatedUser; sessionToken: string; project: Project }>(
      "/api/v1/auth/bootstrap",
      { method: "POST", body: JSON.stringify(input) },
      undefined,
      { baseUrl, skipAuth: true },
    ),

  registerWorkspace: (
    baseUrl: string,
    input: {
      workspaceName?: string;
      workspaceDescription?: string;
      displayName?: string;
      email: string;
      password: string;
      initialProjectName?: string;
      seedStarterNodes?: boolean;
      deviceLabel?: string;
      verificationCode?: string;
      turnstileToken?: string;
      honeypot?: string;
      locale?: "zh" | "en";
    },
  ) =>
    apiJson<{ user: AuthenticatedUser; sessionToken: string; project: Project }>(
      "/api/v1/auth/register",
      { method: "POST", body: JSON.stringify({ locale: getCurrentLocale(), ...input }) },
      undefined,
      { baseUrl, skipAuth: true },
    ),

  sendEmailVerificationCode: (
    baseUrl: string,
    input: {
      email: string;
      purpose: "register" | "reset_password";
      turnstileToken?: string;
      challengeProof?: AuthChallengeProof;
      honeypot?: string;
      locale?: "zh" | "en";
    },
  ) =>
    apiJson<{
      ok: true;
      cooldownSeconds: number;
      expiresInMinutes: number;
      message: string;
    }>(
      "/api/v1/auth/send-code",
      { method: "POST", body: JSON.stringify({ locale: getCurrentLocale(), ...input }) },
      undefined,
      { baseUrl, skipAuth: true },
    ),

  getGithubOAuthStartUrl: (
    baseUrl: string,
    opts?: { inviteCode?: string; locale?: "zh" | "en"; returnOrigin?: string },
  ) => {
    const cleanBase = baseUrl.replace(/\/$/, "");
    const params = new URLSearchParams();
    params.set("locale", opts?.locale ?? getCurrentLocale());
    if (opts?.inviteCode?.trim()) params.set("inviteCode", opts.inviteCode.trim());
    const returnOrigin =
      opts?.returnOrigin ?? (typeof window !== "undefined" ? window.location.origin : "");
    if (returnOrigin) params.set("returnOrigin", returnOrigin);
    return `${cleanBase}/api/v1/auth/github/start?${params.toString()}`;
  },

  exchangeGithubOAuthCode: (baseUrl: string, code: string) =>
    apiJson<{ user: AuthenticatedUser; sessionToken: string; isNewUser?: boolean }>(
      "/api/v1/auth/github/exchange",
      { method: "POST", body: JSON.stringify({ code }) },
      undefined,
      { baseUrl, skipAuth: true },
    ),

  resetPasswordWithCode: (
    baseUrl: string,
    input: {
      email: string;
      code: string;
      newPassword: string;
    },
  ) =>
    apiJson<{ ok: true; revokedSessions: number }>(
      "/api/v1/auth/reset-password",
      { method: "POST", body: JSON.stringify(input) },
      undefined,
      { baseUrl, skipAuth: true },
    ),

  changePassword: (input: { currentPassword: string; newPassword: string }) =>
    apiJson<{ ok: true; revokedOtherSessions: number }>("/api/v1/auth/change-password", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  login: (
    baseUrl: string,
    input: { email: string; password: string; deviceLabel?: string },
  ) =>
    apiJson<{ user: AuthenticatedUser; sessionToken: string }>(
      "/api/v1/auth/login",
      { method: "POST", body: JSON.stringify(input) },
      undefined,
      { baseUrl, skipAuth: true },
    ),

  joinWithInvite: (
    baseUrl: string,
    input: {
      inviteCode: string;
      email: string;
      password: string;
      displayName: string;
      roles?: string[];
      keywords?: string[];
      summary?: string;
      defaultAutonomy?: AutonomyLevel;
      deviceLabel?: string;
    },
  ) =>
    apiJson<{ user: AuthenticatedUser; sessionToken: string }>(
      "/api/v1/auth/join",
      { method: "POST", body: JSON.stringify(input) },
      undefined,
      { baseUrl, skipAuth: true },
    ),

  getMe: (baseUrl?: string) =>
    apiJson<{ user: AuthenticatedUser; activeSessionsCount: number }>(
      "/api/v1/auth/me",
      {},
      undefined,
      baseUrl ? { baseUrl } : {},
    ),

  logout: () => apiJson<{ ok: boolean }>("/api/v1/auth/logout", { method: "POST" }),

  updateMyProfile: (patch: {
    displayName?: string;
    githubLogin?: string | null;
    defaultAutonomy?: AutonomyLevel;
    manifest?: Partial<Member["manifest"]>;
  }) =>
    apiJson<{ member: Member }>("/api/v1/auth/profile", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  // ---- Account Sessions ----
  listMySessions: () => apiJson<{ sessions: UserSessionInfo[] }>("/api/v1/auth/sessions"),

  revokeMySession: (sessionId: string) =>
    apiJson<{ ok: true; revoked: boolean }>(
      `/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`,
      { method: "DELETE" },
    ),

  revokeOtherSessions: () =>
    apiJson<{ ok: true; revokedCount: number }>("/api/v1/auth/sessions/revoke-others", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  // ---- Workspace Governance & Invites ----
  getWorkspaceOverview: () =>
    apiJson<{
      workspace: Workspace | null;
      members: Member[];
      projects: Project[];
      invites: WorkspaceInvite[];
      securitySummary?: WorkspaceSecuritySummary;
    }>("/api/v1/workspace"),

  updateWorkspaceSettings: (patch: {
    name?: string;
    description?: string;
    autonomyCap?: AutonomyLevel | null;
  }) =>
    apiJson<{ workspace: Workspace }>("/api/v1/workspace", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  createInvite: (input: {
    role: WorkspaceRole;
    projectIds?: string[];
    maxUses?: number;
    expiresInHours?: number;
  }) =>
    apiJson<{ invite: WorkspaceInvite }>("/api/v1/workspace/invites", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  revokeInvite: (code: string) =>
    apiJson<{ invite: WorkspaceInvite }>(
      `/api/v1/workspace/invites/${encodeURIComponent(code)}/revoke`,
      { method: "POST" },
    ),

  updateMemberRole: (memberId: string, role: WorkspaceRole) =>
    apiJson<{ member: Member }>(
      `/api/v1/workspace/members/${encodeURIComponent(memberId)}/role`,
      { method: "PATCH", body: JSON.stringify({ role }) },
    ),

  updateProjectGovernance: (
    projectId: string,
    patch: { adminMemberIds?: string[]; memberIds?: string[] },
  ) =>
    apiJson<{ project: Project }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/governance`,
      { method: "PATCH", body: JSON.stringify(patch) },
    ),

  updateProjectSettings: (
    projectId: string,
    patch: {
      name?: string;
      description?: string;
      defaultTrack?: ProjectTrack;
      maxAutoHops?: number;
      autoGraphFromBlockingRequest?: boolean;
      repoUrls?: string[];
      collabPolicy?: Partial<ProjectCollabPolicy>;
    },
  ) =>
    apiJson<{ project: Project }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    ),

  // ---- Project Peer Collaboration Groups ----
  createGroup: (
    projectId: string,
    input: {
      name: string;
      description?: string;
      color?: GroupColor;
      memberIds?: string[];
    },
  ) =>
    apiJson<{ group: ProjectGroup }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/groups`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  updateGroup: (
    groupId: string,
    patch: {
      name?: string;
      description?: string;
      color?: GroupColor;
      memberIds?: string[];
    },
  ) =>
    apiJson<{ group: ProjectGroup }>(`/api/v1/groups/${encodeURIComponent(groupId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  joinGroup: (groupId: string) =>
    apiJson<{ group: ProjectGroup }>(`/api/v1/groups/${encodeURIComponent(groupId)}/join`, {
      method: "POST",
    }),

  leaveGroup: (groupId: string) =>
    apiJson<{ group: ProjectGroup }>(`/api/v1/groups/${encodeURIComponent(groupId)}/leave`, {
      method: "POST",
    }),

  archiveGroup: (groupId: string, archive = true) =>
    apiJson<{ group: ProjectGroup }>(
      `/api/v1/groups/${encodeURIComponent(groupId)}/archive`,
      { method: "POST", body: JSON.stringify({ archive }) },
    ),

  attachNodeToGroup: (input: {
    nodeId: string;
    groupId: string;
    triggerTriage?: boolean;
  }) =>
    apiJson<{ node: { id: string; title: string }; group: ProjectGroup }>(
      `/api/v1/nodes/${encodeURIComponent(input.nodeId)}/attach-group`,
      {
        method: "POST",
        body: JSON.stringify({
          groupId: input.groupId,
          triggerTriage: Boolean(input.triggerTriage),
        }),
      },
    ),

  listProjects: (opts?: { includeArchived?: boolean }) =>
    apiJson<{ projects: Project[] }>(
      opts?.includeArchived ? "/api/v1/projects?includeArchived=true" : "/api/v1/projects",
    ),

  createProject: (input: {
    name: string;
    description: string;
    defaultTrack: ProjectTrack;
  }) =>
    apiJson<{ project: Project }>("/api/v1/projects", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  archiveProject: (projectId: string, archived = true) =>
    apiJson<{ project: Project }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/archive`,
      {
        method: "POST",
        body: JSON.stringify({ archived }),
      },
    ),

  deleteProject: (projectId: string) =>
    apiJson<{ deletedProjectId: string; removedNodeIds: string[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}`,
      { method: "DELETE" },
    ),

  clearSnapshotCache,

  getSnapshot: async (projectId: string, viewerMemberId: string): Promise<ProjectSnapshot> => {
    const baseUrl = getServerUrl().replace(/\/$/, "");
    const token = getActiveSessionToken();
    const cacheKey = `${baseUrl}::${projectId}::${viewerMemberId}::${token ? token.slice(0, 14) : "demo"}`;
    const cached = snapshotCache.get(cacheKey);
    const path = `/api/v1/projects/${encodeURIComponent(projectId)}/snapshot?viewerMemberId=${encodeURIComponent(viewerMemberId)}`;
    const res = await fetch(`${baseUrl}${path}`, {
      headers: {
        accept: "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(!token && viewerMemberId ? { "x-rossy-member-id": viewerMemberId } : {}),
        ...(cached?.etag ? { "if-none-match": cached.etag } : {}),
      },
    });
    if (res.status === 304 && cached) {
      return cached.snapshot;
    }
    const data = (await res.json().catch(() => ({}))) as ProjectSnapshot & {
      error?: string;
      code?: string;
      details?: unknown;
    };
    if (!res.ok) {
      if (res.status === 401 && token) {
        notifyAuthUnauthorized(token);
      }
      const err = new Error(data.error || `服务器返回错误（${res.status}），请稍后重试`) as Error & {
        status?: number;
        code?: string;
        details?: unknown;
      };
      err.status = res.status;
      if (data.code) err.code = data.code;
      if (data.details !== undefined) err.details = data.details;
      throw err;
    }
    const etag = res.headers.get("etag");
    const rev = Number(res.headers.get("x-rossy-revision") ?? "1");
    if (etag) {
      if (snapshotCache.size >= 16) {
        const oldest = snapshotCache.keys().next().value;
        if (oldest) snapshotCache.delete(oldest);
      }
      snapshotCache.set(cacheKey, {
        etag,
        revision: Number.isFinite(rev) ? rev : 1,
        snapshot: data,
      });
    }
    return data;
  },

  getProjectChanges: (projectId: string, sinceRevision: number, viewerMemberId: string) =>
    apiJson<ProjectChangesDto>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/changes?sinceRevision=${encodeURIComponent(String(sinceRevision))}&viewerMemberId=${encodeURIComponent(viewerMemberId)}`,
      {},
      viewerMemberId,
    ),

  createNode: (input: {
    projectId: string;
    title: string;
    description: string;
    track: ProjectTrack;
    priority?: PriorityLevel;
    parentId?: string;
    linkedParentIds?: string[];
    promotedToCanvas?: boolean;
    groundedInEventIds?: string[];
    forceCreate?: boolean;
    dependsOn: string[];
    ownerMemberIds: string[];
    groupIds?: string[];
    groupVisibility?: NodeGroupVisibility;
    initialRequest?: {
      authorMemberId: string;
      body: string;
      targetMemberIds?: string[];
      blocking?: boolean;
      requiresBusinessAcceptance?: boolean;
      acceptanceCriteria?: string[];
    };
  }) =>
    apiJson<{ node: { id: string; title: string } }>("/api/v1/nodes", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  addNodeArtifact: (
    nodeId: string,
    input: {
      mode: "link" | "file" | "markdown" | "text";
      title: string;
      uri?: string;
      fileName?: string;
      mimeType?: string;
      contentBase64?: string;
      content?: string;
      role?: "handoff" | "reference" | "working_draft";
      logicalKey?: string;
      summary?: string;
      handoffToMemberIds?: string[];
      uploadedByMemberId: string;
      syncCloudDoc?: boolean;
      impact?: ImpactPublication;
    },
  ) =>
    apiJson<{
      node: { id: string };
      artifact: ArtifactRef;
      cloudDocSynced?: boolean;
      cloudDocSyncError?: string;
    }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/artifacts`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),

  syncFeishuDocArtifact: (
    nodeId: string,
    input: {
      docUrl: string;
      title?: string;
      logicalKey?: string;
      summary?: string;
      role?: "handoff" | "reference" | "working_draft";
    },
  ) =>
    apiJson<{
      node: { id: string };
      artifact: ArtifactRef;
      syncedChars: number;
      docToken: string;
      revisionId?: string;
    }>(`/api/v1/nodes/${encodeURIComponent(nodeId)}/artifacts/sync-feishu-doc`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  resyncFeishuDocArtifact: (nodeId: string, artifactId: string) =>
    apiJson<{
      node: { id: string };
      artifact: ArtifactRef;
      syncedChars: number;
      docToken: string;
      revisionId?: string;
    }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/artifacts/${encodeURIComponent(artifactId)}/resync-doc`,
      {
        method: "POST",
        body: JSON.stringify({}),
      },
    ),

  acknowledgeNodeArtifact: (nodeId: string, artifactId: string) =>
    apiJson<{ node: { id: string }; artifact: ArtifactRef }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/artifacts/${encodeURIComponent(artifactId)}/ack`,
      { method: "POST" },
    ),

  setDeliveryRules: (nodeId: string, artifactId: string, rules: {id?: string; label: string}[]) =>
    apiJson<{rules: DeliveryRule[]}>(`/api/v1/nodes/${encodeURIComponent(nodeId)}/delivery-rules`,
      {method: "POST", body: JSON.stringify({artifactId, rules})}),

  linkDelivery: (nodeId: string, input: Pick<DeliveryReference,"sourceNodeId" | "outputId" | "artifactId" | "ruleIds"> & { remove?: boolean }) =>
    apiJson<{reference: DeliveryReference}>(`/api/v1/nodes/${encodeURIComponent(nodeId)}/delivery-reference`,
      {method: "POST", body: JSON.stringify(input)}),

  previewImpact: (nodeId: string, input: ImpactSelection) =>
    apiJson<ImpactPreview>(`/api/v1/nodes/${encodeURIComponent(nodeId)}/impact-preview`,
      {method: "POST", body: JSON.stringify(input)}),

  resolveImpact: (projectId: string, reviewId: string, input: {action: "adopted"|"unaffected"|"review"|"keep"; resultId?: string; note?: string; ruleIds?: string[]}) =>
    apiJson<ImpactReview>(`/api/v1/projects/${encodeURIComponent(projectId)}/impact-reviews/${encodeURIComponent(reviewId)}`,
      {method: "POST", body: JSON.stringify(input)}),

  getContinuation: (sessionId: string) =>
    apiJson<ContinuationView>(`/api/v1/agent-sessions/${encodeURIComponent(sessionId)}/continuation`),

  saveContinuation: (sessionId: string, input: Pick<SessionContinuation,"revision"|"lastConfirmed"|"note"|"externalResult"|"status"|"targetAgentId"> & {
    savedAt?: string; versionsChecked: boolean;
  }) => apiJson<ContinuationView>(`/api/v1/agent-sessions/${encodeURIComponent(sessionId)}/continuation`,
      {method: "POST", body: JSON.stringify(input)}),

  dispatchArtifactToAgent: async (nodeId: string, artifactId: string, targetNodeId?: string) =>
    apiJson<{ dispatch: AgentDispatchItem; artifact: ArtifactRef }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/artifacts/${encodeURIComponent(artifactId)}/dispatch-agent`,
      {
        method: "POST",
        body: JSON.stringify({targetNodeId, grant: await requestGrant({nodeId, artifactId, targetNodeId})}),
      },
    ),

  dispatchRequestToAgent: async (requestId: string) =>
    apiJson<{ dispatch: AgentDispatchItem }>(
      `/api/v1/requests/${encodeURIComponent(requestId)}/dispatch-agent`,
      { method: "POST", body: JSON.stringify({grant: await requestGrant({requestId})}) },
    ),

  approveAgentDispatch: async (dispatchId: string) =>
    apiJson<{ dispatch: AgentDispatchItem; artifact?: ArtifactRef }>(
      `/api/v1/agent-dispatches/${encodeURIComponent(dispatchId)}/approve`,
      { method: "POST", body: JSON.stringify({grant: await requestGrant({dispatchId})}) },
    ),

  dismissAgentDispatch: (dispatchId: string) =>
    apiJson<{ dispatch: AgentDispatchItem }>(
      `/api/v1/agent-dispatches/${encodeURIComponent(dispatchId)}/dismiss`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  removeNodeArtifact: (nodeId: string, artifactId: string) =>
    apiJson<{ node: { id: string } }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/artifacts/${encodeURIComponent(artifactId)}`,
      { method: "DELETE" },
    ),

  fetchArtifactBlob: async (uri: string): Promise<{ blob: Blob; mimeType: string }> => {
    const cleanPath = uri.startsWith("http") ? uri : `${getServerUrl()}${uri}`;
    const token = getActiveSessionToken();
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(cleanPath, { headers });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(errText || `加载交付物失败（${res.status}）`);
    }
    const blob = await res.blob();
    return {
      blob,
      mimeType: res.headers.get("content-type") || blob.type || "application/octet-stream",
    };
  },

  updateNode: (
    nodeId: string,
    patch: {
      title?: string;
      description?: string;
      priority?: PriorityLevel;
      track?: ProjectTrack;
      primaryOwnerMemberId?: string | null;
      ownerMemberIds?: string[];
      groupIds?: string[];
      groupVisibility?: NodeGroupVisibility;
      autonomyOverride?: AutonomyLevel | null;
      dependsOn?: string[];
      promotedToCanvas?: boolean;
    },
  ) =>
    apiJson(`/api/v1/nodes/${encodeURIComponent(nodeId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteNode: (nodeId: string) =>
    apiJson<{
      deletedNodeId: string;
      title: string;
      detachedDownstreamCount: number;
      detachedChildCount: number;
    }>(`/api/v1/nodes/${encodeURIComponent(nodeId)}`, {
      method: "DELETE",
    }),

  restoreNode: (nodeId: string) =>
    apiJson<{ node: { id: string; title: string } }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/restore`,
      {
        method: "POST",
      },
    ),

  listDeletedNodes: (projectId: string) =>
    apiJson<{
      nodes: Array<{
        id: string;
        projectId: string;
        title: string;
        track: ProjectTrack;
        priority: PriorityLevel;
        ownerMemberIds: string[];
        deletedAt: string;
        deletedByMemberId?: string;
      }>;
    }>(`/api/v1/projects/${encodeURIComponent(projectId)}/deleted-nodes`),

  assignNode: (input: {
    nodeId: string;
    memberIds: string[];
    actorMemberId: string;
    mode: "assign" | "claim" | "takeover" | "triage";
  }) =>
    apiJson<{ node: { id: string; title: string }; triageOutcome?: { decision: string; reason?: string } }>(
      `/api/v1/nodes/${encodeURIComponent(input.nodeId)}/assign`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
      input.actorMemberId,
    ),

  linkSharedSubNode: (input: {
    targetParentId: string;
    subNodeId: string;
    actorMemberId: string;
  }) =>
    apiJson(
      `/api/v1/nodes/${encodeURIComponent(input.targetParentId)}/link-subnode`,
      {
        method: "POST",
        body: JSON.stringify({
          subNodeId: input.subNodeId,
          actorMemberId: input.actorMemberId,
        }),
      },
      input.actorMemberId,
    ),

  unlinkSharedSubNode: (input: { targetParentId: string; subNodeId: string }) =>
    apiJson(
      `/api/v1/nodes/${encodeURIComponent(input.targetParentId)}/unlink-subnode`,
      {
        method: "POST",
        body: JSON.stringify({ subNodeId: input.subNodeId }),
      },
    ),

  getRecommendations: (nodeId: string) =>
    apiJson<{ recommendations: MemberAssignRecommendation[] }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/recommendations`,
    ),

  checkDuplicate: (projectId: string, text: string, excludeNodeId?: string) =>
    apiJson<{ matches: SimilarItemMatch[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/check-duplicate`,
      {
        method: "POST",
        body: JSON.stringify({ text, excludeNodeId }),
      },
    ),

  autoLayoutProject: (projectId: string) =>
    apiJson(`/api/v1/projects/${encodeURIComponent(projectId)}/auto-layout`, {
      method: "POST",
    }),

  batchUpdateNodePositions: (
    projectId: string,
    positions: Array<{ nodeId: string; posX: number; posY: number }>,
  ) =>
    apiJson(`/api/v1/projects/${encodeURIComponent(projectId)}/positions`, {
      method: "POST",
      body: JSON.stringify({ positions }),
    }),

  addNodeDependency: (nodeId: string, dependsOnNodeId: string) =>
    apiJson(`/api/v1/nodes/${encodeURIComponent(nodeId)}/dependencies`, {
      method: "POST",
      body: JSON.stringify({ dependsOnNodeId }),
    }),

  removeNodeDependency: (nodeId: string, depNodeId: string) =>
    apiJson(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/dependencies/${encodeURIComponent(depNodeId)}`,
      { method: "DELETE" },
    ),

  resolveRequest: (input: {
    requestId: string;
    actorMemberId: string;
    replyBody?: string;
    marksNodeComplete?: boolean;
  }) =>
    apiJson(
      `/api/v1/requests/${encodeURIComponent(input.requestId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify({
          actorMemberId: input.actorMemberId,
          ...(input.replyBody !== undefined ? { replyBody: input.replyBody } : {}),
          ...(input.marksNodeComplete ? { marksNodeComplete: true } : {}),
        }),
      },
      input.actorMemberId,
    ),

  respondHandoffRequest: (input: {
    requestId: string;
    decision: "accept" | "decline" | "cancel";
    reason?: string;
  }) =>
    apiJson<{ node: import("./types").EnrichedWorkNode; requestItem: ThreadItem }>(
      `/api/v1/requests/${encodeURIComponent(input.requestId)}/handoff-response`,
      {
        method: "POST",
        body: JSON.stringify({
          decision: input.decision,
          ...(input.reason ? { reason: input.reason } : {}),
        }),
      },
    ),

  createAgentRun: (
    nodeId: string,
    input: {
      memberId: string;
      agentId?: string;
      agentKind: AgentKind;
      mode: AgentExecutionMode;
      prompt: string;
      repoPath?: string;
      branch?: string;
      worktreePath?: string;
      runnerCli?: string;
    },
  ) =>
    apiJson<{ run: AgentExecutionRun }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/runs`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
      input.memberId,
    ),

  updateAgentRun: (
    runId: string,
    patch: {
      status?: AgentExecutionStatus;
      branch?: string;
      worktreePath?: string;
      runnerCli?: string;
      logTail?: string;
      summary?: string;
      error?: string;
      prUrl?: string;
      artifactId?: string;
    },
  ) =>
    apiJson<{ run: AgentExecutionRun }>(
      `/api/v1/runs/${encodeURIComponent(runId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    ),

  issueSseTicket: (projectId: string) =>
    apiJson<{ ticket: string; expiresInSeconds: number }>("/api/v1/events/ticket", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),

  submitOwnershipVote: (input: {
    requestId: string;
    agentId: string;
    ownerMemberId: string;
    verdict: "mine" | "not_mine" | "unsure" | "partial";
    confidence: number;
    suggestedScope?: string;
    reason: string;
  }) =>
    apiJson(
      `/api/v1/requests/${encodeURIComponent(input.requestId)}/votes`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
      input.ownerMemberId,
    ),

  updateNodePosition: (nodeId: string, posX: number, posY: number) =>
    apiJson(`/api/v1/nodes/${encodeURIComponent(nodeId)}/position`, {
      method: "PATCH",
      body: JSON.stringify({ posX, posY }),
    }),

  overrideNodeStatus: (
    nodeId: string,
    memberId: string,
    status: InferredNodeStatus | null,
    reason?: string,
  ) =>
    apiJson(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/override-status`,
      {
        method: "POST",
        body: JSON.stringify({ memberId, status, reason }),
      },
      memberId,
    ),

  addComment: (nodeId: string, authorMemberId: string, body: string) =>
    apiJson(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/comments`,
      {
        method: "POST",
        body: JSON.stringify({ authorMemberId, body }),
      },
      authorMemberId,
    ),

  createRequest: (input: {
    nodeId: string;
    authorMemberId: string;
    body: string;
    targetMemberIds: string[];
    intent?: "ask" | "handoff" | "accept" | "deliver";
    handoffMode?: "replace_primary" | "add_co_owner";
    handoffBatchId?: string;
    retainPreviousOwner?: boolean;
    priority?: PriorityLevel;
    blocking: boolean;
    requiresBusinessAcceptance?: boolean;
    acceptanceCriteria: string[];
    groundedInEventIds?: string[];
  }) =>
    apiJson(
      `/api/v1/nodes/${encodeURIComponent(input.nodeId)}/requests`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
      input.authorMemberId,
    ),

  simulateMultiAgentTriage: (requestId: string) =>
    apiJson(`/api/v1/demo/requests/${encodeURIComponent(requestId)}/simulate-triage`, {
      method: "POST",
    }),

  resolveElicitation: (input: {
    elicitationId: string;
    resolvedByMemberId: string;
    assignedMemberIds?: string[];
    splitPlan?: Array<{ memberId: string; scope: string }>;
    note?: string;
  }) =>
    apiJson(
      `/api/v1/elicitations/${encodeURIComponent(input.elicitationId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
      input.resolvedByMemberId,
    ),

  submitAgentAction: (input: {
    nodeId: string;
    agentId: string;
    ownerMemberId: string;
    actionType: "reply" | "request" | "reply_and_request";
    inReplyToRequestId?: string;
    replyBody?: string;
    completionPercent?: number;
    marksNodeComplete?: boolean;
    evidence?: string[];
    proposedRequests?: ProposedDownstreamRequest[];
    confidence: number;
    questionsForOwner?: string[];
    riskFlags?: string[];
    baseThreadVersion: number;
  }) =>
    apiJson<{ status: string; gate: { effectiveAutonomy: string; reasons: string[] } }>(
      `/api/v1/nodes/${encodeURIComponent(input.nodeId)}/agent-action`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
      input.ownerMemberId,
    ),

  decideDraft: (input: {
    draftId: string;
    actorMemberId: string;
    decision: "approve" | "dismiss";
    editedReplyBody?: string;
    ownerAnswerNote?: string;
    editedRequests?: import("./types").ProposedDownstreamRequest[];
  }) =>
    apiJson(
      `/api/v1/drafts/${encodeURIComponent(input.draftId)}/decision`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
      input.actorMemberId,
    ),

  reportWorktree: (input: {
    ownerMemberId: string;
    agentId: string;
    nodeId: string;
    repoName: string;
    branch: string;
    worktreePath: string;
    changedFiles: string[];
    latestCommit?: string;
    testStatus: "unknown" | "passing" | "failing";
    githubPr?: GitHubPrInfo;
  }) =>
    apiJson("/api/v1/worktrees", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  syncGitHubPr: (input: {
    nodeId?: string;
    branch: string;
    repoName?: string;
    worktreePath?: string;
    ownerMemberId?: string;
    agentId?: string;
    changedFiles?: string[];
    latestCommit?: string;
    githubPr: GitHubPrInfo;
  }) =>
    apiJson<{ matched: boolean; nodeId?: string; automatedAction?: string }>(
      "/api/v1/integrations/github/sync-pr",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
      input.ownerMemberId,
    ),

  registerAgent: (input: {
    id?: string;
    name: string;
    ownerMemberId: string;
    kind: AgentKind;
    transport: string;
    autonomyCap: AutonomyLevel;
    presence: "online" | "idle" | "offline";
    scopes?: AgentScope[];
    allowedProjectIds?: string[];
    webhookUrl?: string;
    webhookSecret?: string;
  }) =>
    apiJson<{ agent: { id: string; token: string } }>("/api/v1/agents", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateAgentPermissions: (
    agentId: string,
    patch: {
      scopes?: AgentScope[];
      allowedProjectIds?: string[];
      autonomyCap?: AutonomyLevel;
      federatedReviewEnabled?: boolean;
    },
  ) =>
    apiJson(`/api/v1/agents/${encodeURIComponent(agentId)}/permissions`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  rotateAgentToken: (agentId: string) =>
    apiJson<{ agent: { id: string }; token: string }>(
      `/api/v1/agents/${encodeURIComponent(agentId)}/rotate-token`,
      { method: "POST" },
    ),

  revokeAgentToken: (agentId: string) =>
    apiJson(`/api/v1/agents/${encodeURIComponent(agentId)}/revoke`, {
      method: "POST",
    }),

  restoreAgentToken: (agentId: string) =>
    apiJson<{ agent: { id: string }; token: string }>(
      `/api/v1/agents/${encodeURIComponent(agentId)}/restore`,
      { method: "POST" },
    ),

  listAuditLogs: (options: { agentId?: string; status?: McpAuditStatus; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (options.agentId) qs.set("agentId", options.agentId);
    if (options.status) qs.set("status", options.status);
    if (options.limit) qs.set("limit", String(options.limit));
    return apiJson<{ logs: McpAuditLogEntry[] }>(`/api/v1/audit/mcp?${qs.toString()}`);
  },

  testAgentWebhook: (agentId: string) =>
    apiJson(`/api/v1/agents/${encodeURIComponent(agentId)}/test-webhook`, {
      method: "POST",
    }),

  // ---- Graph ChangeSets, Soft Edges, Pending Owner & Metrics ----
  listGraphChangeSets: (
    projectId: string,
    options: { statuses?: GraphChangeSetStatus[]; mineOnly?: boolean } = {},
  ) => {
    const qs = new URLSearchParams();
    if (options.statuses?.length) qs.set("status", options.statuses.join(","));
    if (options.mineOnly) qs.set("mine", "1");
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return apiJson<{ changeSets: GraphChangeSet[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/graph-changesets${suffix}`,
    );
  },

  getGraphChangeSet: (changeSetId: string) =>
    apiJson<{ changeSet: GraphChangeSet }>(
      `/api/v1/graph-changesets/${encodeURIComponent(changeSetId)}`,
    ),

  proposeGraphChangeSet: (
    projectId: string,
    input: {
      source: GraphChangeSetSource;
      summary: string;
      ops: GraphOp[];
      perOpConfidence: number[];
      groundedInEventIds?: string[];
      groundedInArtifactIds?: string[];
      baseGraphVersion?: number;
      idempotencyKey?: string;
    },
  ) =>
    apiJson<{
      changeSet: GraphChangeSet;
      changeSetId: string;
      status: GraphChangeSetStatus;
      reviewerMemberIds: string[];
      hint: string;
    }>(`/api/v1/projects/${encodeURIComponent(projectId)}/graph-changesets`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  applyGraphChangeSet: (
    changeSetId: string,
    input: {
      acceptedOpIndexes?: number[];
      opOverrides?: Record<number, GraphOpOverride>;
      acknowledgeNewWarnings?: boolean;
    } = {},
  ) =>
    apiJson<{
      changeSet: GraphChangeSet;
      batchId: string | null;
      idMap: Record<string, string>;
      createdNodes: Array<{ id: string; title: string }>;
      awaitingOps: number[];
    }>(`/api/v1/graph-changesets/${encodeURIComponent(changeSetId)}/apply`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  rejectGraphChangeSet: (
    changeSetId: string,
    input: { opIndexes?: number[]; reason?: string } = {},
  ) =>
    apiJson<{ changeSet: GraphChangeSet }>(
      `/api/v1/graph-changesets/${encodeURIComponent(changeSetId)}/reject`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  revertGraphChangeSet: (
    changeSetId: string,
    input: { batchId?: string; mode?: "full" | "partial" } = {},
  ) =>
    apiJson<{
      changeSet: GraphChangeSet;
      revertedOpIndexes: number[];
      conflicts?: Array<{ nodeId: string; title: string; reason: string }>;
    }>(`/api/v1/graph-changesets/${encodeURIComponent(changeSetId)}/revert`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  addNodeRelated: (nodeId: string, relatedNodeId: string) =>
    apiJson(`/api/v1/nodes/${encodeURIComponent(nodeId)}/related`, {
      method: "POST",
      body: JSON.stringify({ relatedNodeId }),
    }),

  removeNodeRelated: (nodeId: string, relatedNodeId: string) =>
    apiJson(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/related/${encodeURIComponent(relatedNodeId)}`,
      { method: "DELETE" },
    ),

  flagWrongEdge: (nodeId: string, depNodeId: string, reason?: string) =>
    apiJson(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/dependencies/${encodeURIComponent(depNodeId)}/flag`,
      { method: "POST", body: JSON.stringify({ ...(reason ? { reason } : {}) }) },
    ),

  declinePendingOwner: (nodeId: string) =>
    apiJson(`/api/v1/nodes/${encodeURIComponent(nodeId)}/pending-owner/decline`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  getGraphMetrics: (projectId: string, days = 28) =>
    apiJson<GraphMetricsSummary>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/graph-metrics?days=${days}`,
    ),

  // ---- Bidirectional Enterprise IM App Integrations (Feishu / DingTalk / WeCom) ----
  listProjectImIntegrations: (projectId: string) =>
    apiJson<{ integrations: ProjectImAppIntegration[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/im-integrations`,
    ),

  createProjectImIntegration: (
    projectId: string,
    input: {
      platform: ImChannelPlatform;
      name: string;
      appId: string;
      appSecret: string;
      agentId?: string;
      defaultChatId?: string;
      apiBaseUrl?: string;
      verificationToken?: string;
      encryptKey?: string;
      enableInteractiveCards?: boolean;
      enableInboundIntake?: boolean;
      enableCloudDocSync?: boolean;
      enabled?: boolean;
    },
  ) =>
    apiJson<{ integration: ProjectImAppIntegration }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/im-integrations`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),

  updateProjectImIntegration: (
    projectId: string,
    integrationId: string,
    input: {
      name?: string;
      enabled?: boolean;
      appId?: string;
      appSecret?: string;
      agentId?: string;
      defaultChatId?: string;
      apiBaseUrl?: string;
      verificationToken?: string;
      clearVerificationToken?: boolean;
      encryptKey?: string;
      clearEncryptKey?: boolean;
      enableInteractiveCards?: boolean;
      enableInboundIntake?: boolean;
      enableCloudDocSync?: boolean;
    },
  ) =>
    apiJson<{ integration: ProjectImAppIntegration }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/im-integrations/${encodeURIComponent(integrationId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      },
    ),

  deleteProjectImIntegration: (projectId: string, integrationId: string) =>
    apiJson<{ ok: true }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/im-integrations/${encodeURIComponent(integrationId)}`,
      { method: "DELETE" },
    ),

  testProjectImIntegration: (projectId: string, integrationId: string) =>
    apiJson<{ ok: boolean; detail: string }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/im-integrations/${encodeURIComponent(integrationId)}/test`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  listWorkspaceImBindings: (platform?: ImChannelPlatform) =>
    apiJson<{ bindings: MemberImIdentityBinding[] }>(
      `/api/v1/workspace/im-bindings${platform ? `?platform=${encodeURIComponent(platform)}` : ""}`,
    ),

  upsertWorkspaceImBinding: (input: {
    memberId: string;
    platform: ImChannelPlatform;
    externalUserId: string;
    externalEmail?: string;
    externalDisplayName?: string;
  }) =>
    apiJson<{ binding: MemberImIdentityBinding }>("/api/v1/workspace/im-bindings", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  deleteWorkspaceImBinding: (bindingId: string) =>
    apiJson<{ ok: true }>(`/api/v1/workspace/im-bindings/${encodeURIComponent(bindingId)}`, {
      method: "DELETE",
    }),

  autoMatchImBindingsByEmail: (projectId: string, integrationId?: string) =>
    apiJson<{ matchedCount: number; bindings: MemberImIdentityBinding[] }>(
      "/api/v1/workspace/im-bindings/auto-match",
      {
        method: "POST",
        body: JSON.stringify({
          projectId,
          ...(integrationId ? { integrationId } : {}),
        }),
      },
    ),

  // ---- Project Chat Bot Notification Channels (Feishu / DingTalk / WeCom / Slack) ----
  createProjectChatBot: (
    projectId: string,
    input: {
      platform: ChatBotPlatform;
      name: string;
      webhookUrl: string;
      secret?: string;
      events?: ChatBotEventType[];
      enabled?: boolean;
    },
  ) =>
    apiJson<{ channel: ProjectChatBotChannel }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/chat-bots`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  updateProjectChatBot: (
    projectId: string,
    botId: string,
    input: {
      platform?: ChatBotPlatform;
      name?: string;
      webhookUrl?: string;
      secret?: string;
      clearSecret?: boolean;
      events?: ChatBotEventType[];
      enabled?: boolean;
    },
  ) =>
    apiJson<{ channel: ProjectChatBotChannel }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/chat-bots/${encodeURIComponent(botId)}`,
      { method: "PATCH", body: JSON.stringify(input) },
    ),

  deleteProjectChatBot: (projectId: string, botId: string) =>
    apiJson<{ ok: true }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/chat-bots/${encodeURIComponent(botId)}`,
      { method: "DELETE" },
    ),

  testProjectChatBot: (projectId: string, botId: string) =>
    apiJson<{ ok: boolean; statusCode?: number; error?: string; deliveredAt: string }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/chat-bots/${encodeURIComponent(botId)}/test`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  // ---- Solo Onboarding: Simulated Teammate Handoff & Ghost Graph Drill ----
  simulateTeammateHandoff: (projectId: string, locale?: "zh" | "en") =>
    apiJson<SimulateHandoffResult>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/simulate-handoff`,
      { method: "POST", body: JSON.stringify({ locale: locale ?? getCurrentLocale() }) },
    ),

  clearSimulatedTeammateHandoff: (projectId: string) =>
    apiJson<{ ok: true; removedNodeIds: string[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/simulate-handoff`,
      { method: "DELETE" },
    ),

  pushWeeklyReportToChatBots: (
    projectId: string,
    input: { title: string; headline: string; summary: string; botIds?: string[] },
  ) =>
    apiJson<WeeklyReportPushResult>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/weekly-report/push`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  fetchAdminMetrics: async (
    adminToken: string,
    serverUrlOverride?: string,
  ): Promise<AdminMetricsSnapshot> => {
    const base = (serverUrlOverride || getServerUrl()).replace(/\/+$/, "");
    const res = await fetch(`${base}/api/v1/admin/metrics`, {
      headers: {
        authorization: `Bearer ${adminToken.trim()}`,
        accept: "application/json",
      },
    });
    const text = await res.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { error: text };
    }
    if (!res.ok) {
      const msg =
        parsed &&
        typeof parsed === "object" &&
        "error" in parsed &&
        typeof (parsed as { error?: unknown }).error === "string"
          ? (parsed as { error: string }).error
          : `HTTP ${res.status}`;
      const err = new Error(msg) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return parsed as AdminMetricsSnapshot;
  },

  sendAdminMetricsTestAlert: async (
    adminToken: string,
    serverUrlOverride?: string,
  ): Promise<AdminQuotaTestAlertResult> => {
    const base = (serverUrlOverride || getServerUrl()).replace(/\/+$/, "");
    const res = await fetch(`${base}/api/v1/admin/metrics/test-alert`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${adminToken.trim()}`,
        accept: "application/json",
      },
    });
    const text = await res.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { error: text };
    }
    if (!res.ok) {
      const msg =
        parsed &&
        typeof parsed === "object" &&
        "error" in parsed &&
        typeof (parsed as { error?: unknown }).error === "string"
          ? (parsed as { error: string }).error
          : `HTTP ${res.status}`;
      const err = new Error(msg) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return parsed as AdminQuotaTestAlertResult;
  },

  // ---- Advisory File Leases ----

  listFileLeases: (projectId: string, nodeId?: string) => {
    const qs = nodeId ? `?nodeId=${encodeURIComponent(nodeId)}` : "";
    return apiJson<{ leases: FileLease[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/file-leases${qs}`,
    );
  },

  reserveFiles: (
    nodeId: string,
    input: { patterns: string[]; reason?: string; ttlMinutes?: number; exclusive?: boolean },
  ) =>
    apiJson<{ lease: FileLease; conflicts: FileLeaseConflict[]; advisory: string }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/file-leases`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  releaseFileLease: (leaseId: string) =>
    apiJson<{ releasedCount: number }>(
      `/api/v1/file-leases/${encodeURIComponent(leaseId)}/release`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  // ---- Project Team Lore (Decision Memory) ----

  listProjectLore: (projectId: string, includeArchived = true) =>
    apiJson<{ entries: ProjectLoreEntry[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/lore?includeArchived=${includeArchived ? "true" : "false"}`,
    ),

  createProjectLore: (
    projectId: string,
    input: {
      title: string;
      body: string;
      category?: ProjectLoreCategory;
      scopeGlobs?: string[];
      sourceNodeId?: string;
      sourceThreadItemId?: string;
      sourceDraftId?: string;
      pinned?: boolean;
    },
  ) =>
    apiJson<{ entry: ProjectLoreEntry }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/lore`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  updateProjectLore: (
    projectId: string,
    loreId: string,
    patch: {
      title?: string;
      body?: string;
      category?: ProjectLoreCategory;
      scopeGlobs?: string[];
      pinned?: boolean;
      status?: "active" | "archived";
    },
  ) =>
    apiJson<{ entry: ProjectLoreEntry }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/lore/${encodeURIComponent(loreId)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    ),

  deleteProjectLore: (projectId: string, loreId: string) =>
    apiJson<{ ok: true }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/lore/${encodeURIComponent(loreId)}`,
      { method: "DELETE" },
    ),

  // ---- Live Agent Sessions & Mid-Flight Steering ----

  updateAgentSession: (
    nodeId: string,
    input: {
      state: AgentSessionState;
      currentStep?: string;
      planSummary?: string;
      plannedFiles?: string[];
      agentId?: string;
    },
  ) =>
    apiJson<{ session: AgentSession; pendingSteeringDirectives: SteeringDirective[] }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/agent-session`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  reviewAgentSessionPlan: (
    nodeId: string,
    input: { sessionId: string; decision: "approved" | "changes_requested"; note?: string },
  ) =>
    apiJson<{ session: AgentSession; steeringDirective?: SteeringDirective }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/agent-session/plan-review`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  dismissAgentSession: (sessionId: string) =>
    apiJson<{ ok: true; deleted: boolean }>(
      `/api/v1/agent-sessions/${encodeURIComponent(sessionId)}`,
      { method: "DELETE" },
    ),

  createSteeringDirective: (
    nodeId: string,
    input: {
      body: string;
      targetMemberId?: string;
      targetAgentId?: string;
      priority?: "normal" | "urgent";
      artifactId?: string;
      artifactVersion?: number;
      quote?: string;
    },
  ) =>
    apiJson<{ directive: SteeringDirective }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/steering`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  ackSteeringDirective: (directiveId: string) =>
    apiJson<{ directive: SteeringDirective }>(
      `/api/v1/steering/${encodeURIComponent(directiveId)}/ack`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  dismissSteeringDirective: (directiveId: string) =>
    apiJson<{ directive: SteeringDirective }>(
      `/api/v1/steering/${encodeURIComponent(directiveId)}/dismiss`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  // ---- Multiplayer Presence ----

  heartbeatPresence: (
    projectId: string,
    input: {
      focusedNodeId?: string | null;
      cursorX?: number | null;
      cursorY?: number | null;
      mode?: PresenceActivityMode;
      activeAgentId?: string | null;
      leaving?: boolean;
    },
  ) =>
    apiJson<{ presence: ProjectPresenceMember[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/presence`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  // ---- Collaboration Efficiency & Rework Metrics ----

  getProjectEfficiencyMetrics: (projectId: string, days = 30) =>
    apiJson<{ metrics: ProjectEfficiencyMetrics }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/efficiency-metrics?days=${encodeURIComponent(String(days))}`,
    ),

  // ---- Built-in Lightweight Coordinator Agent (Rossy Steward) ----

  getCoordinatorSettings: (projectId: string) =>
    apiJson<{ settings: CoordinatorSettings }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/coordinator/settings`,
    ),

  updateCoordinatorSettings: (
    projectId: string,
    input: {
      enabled?: boolean;
      mode?: CoordinatorMode;
      fallbackPolicy?: CoordinatorFallbackPolicy;
      federatedTimeoutSeconds?: number;
      maxNegotiationRounds?: number;
      allowMemberAgentReview?: boolean;
      llmProvider?: string;
      apiBaseUrl?: string;
      model?: string;
      compatMode?: CoordinatorCompatMode;
      apiKey?: string;
      clearApiKey?: boolean;
      copyLlmFromProjectId?: string;
      enabledScenarios?: CoordinatorScenario[];
      dailyTokenLimit?: number;
      maxProactiveCardsPerDay?: number;
      quietHours?: Partial<CoordinatorQuietHours>;
    },
  ) =>
    apiJson<{ settings: CoordinatorSettings }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/coordinator/settings`,
      { method: "PUT", body: JSON.stringify(input) },
    ),

  testCoordinatorConnection: (
    projectId: string,
    override?: {
      apiBaseUrl?: string;
      model?: string;
      apiKey?: string;
      compatMode?: CoordinatorCompatMode;
    },
  ) =>
    apiJson<{
      result: {
        ok: boolean;
        latencyMs: number;
        supportsToolCalls: boolean;
        resolvedCompatMode: "tool_calls" | "json_react";
        error?: string;
      };
    }>(`/api/v1/projects/${encodeURIComponent(projectId)}/coordinator/test-connection`, {
      method: "POST",
      body: JSON.stringify(override ?? {}),
    }),

  exchangeCoordinatorOpenRouterPkce: (
    projectId: string,
    input: {
      code: string;
      codeVerifier: string;
      model?: string;
      enabled?: boolean;
      mode?: CoordinatorMode;
    },
  ) =>
    apiJson<{ settings: CoordinatorSettings; keyHint: string }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/coordinator/oauth/openrouter/exchange`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  detectCoordinatorLocalOllama: (projectId: string) =>
    apiJson<{ result: CoordinatorOllamaDetectResult }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/coordinator/detect-ollama`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  listCoordinatorProposals: (
    projectId: string,
    options?: { status?: CoordinatorProposalStatus[]; nodeId?: string },
  ) => {
    const qs = new URLSearchParams();
    if (options?.status && options.status.length > 0) {
      qs.set("status", options.status.join(","));
    }
    if (options?.nodeId) qs.set("nodeId", options.nodeId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return apiJson<{ proposals: CoordinatorProposal[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/coordinator/proposals${suffix}`,
    );
  },

  resolveCoordinatorProposal: (
    proposalId: string,
    input: {
      decision: "accept" | "edit_and_accept" | "dismiss";
      applySteerings?: Array<{
        targetNodeId: string;
        targetMemberId?: string;
        targetAgentId?: string;
        body: string;
        priority?: "normal" | "urgent";
      }>;
      postComment?: boolean;
      commentNodeId?: string;
      commentBody?: string;
      note?: string;
      chosenOptionId?: string;
      saveConsensusToLore?: boolean;
    },
  ) =>
    apiJson<{
      proposal: CoordinatorProposal;
      createdSteerings: SteeringDirective[];
      createdComment?: ThreadItem;
      createdLoreId?: string;
    }>(`/api/v1/coordinator/proposals/${encodeURIComponent(proposalId)}/resolve`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listCoordinatorRuns: (projectId: string, limit = 30) =>
    apiJson<{ runs: CoordinatorRun[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/coordinator/runs?limit=${encodeURIComponent(String(limit))}`,
    ),

  getCoordinatorHealthMetrics: (projectId: string, days = 14) =>
    apiJson<{ metrics: CoordinatorHealthMetrics }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/coordinator/health?days=${encodeURIComponent(String(days))}`,
    ),

  triggerCoordinatorManualCheck: (
    projectId: string,
    input?: { scenario?: CoordinatorScenario; nodeId?: string; artifactId?: string },
  ) =>
    apiJson<{ run: CoordinatorRun | null; message: string }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/coordinator/trigger-patrol`,
      { method: "POST", body: JSON.stringify(input ?? {}) },
    ),

  listCoordinationTickets: (
    projectId: string,
    options?: { status?: CoordinationTicketStatus[]; onlyMine?: boolean },
  ) => {
    const qs = new URLSearchParams();
    if (options?.status && options.status.length > 0) {
      qs.set("status", options.status.join(","));
    }
    if (options?.onlyMine) qs.set("onlyMine", "true");
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return apiJson<{ tickets: CoordinationTicket[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/coordinator/tickets${suffix}`,
    );
  },

  requestCoordinatorAgentReview: (proposalId: string) =>
    apiJson<{ ticket: CoordinationTicket; proposal: CoordinatorProposal }>(
      `/api/v1/coordinator/proposals/${encodeURIComponent(proposalId)}/request-agent-review`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  forceConvergeCoordinationTicket: (ticketId: string) =>
    apiJson<{
      ticket: CoordinationTicket;
      run?: CoordinatorRun;
      proposal?: CoordinatorProposal;
    }>(`/api/v1/coordinator/tickets/${encodeURIComponent(ticketId)}/converge`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  submitCoordinationAssessment: (
    ticketId: string,
    input: {
      verdict: "aligned" | "conflict" | "impacted" | "needs_human" | "abstain";
      confidence: number;
      summary: string;
      conflictKind?: "file_overlap" | "contract_mismatch" | "lore_violation" | "duplicate_work";
      evidence?: Array<{ sourceKind?: string; sourceId?: string; label?: string; quote: string }>;
      suggestedSteeringBody?: string;
      suggestedTargetNodeId?: string;
      suggestedPriority?: "normal" | "urgent";
      suggestedCommentBody?: string;
      localFilesInspected?: string[];
      negotiationAction?: NegotiationActionKind;
      hardConstraints?: string[];
      flexibilities?: string[];
      proposedContract?: StructuredContractSpec;
      acceptedContractHash?: string;
    },
  ) =>
    apiJson<{
      status: string;
      ticket: CoordinationTicket;
      proposal?: CoordinatorProposal;
      pendingMemberIds: string[];
    }>(`/api/v1/coordinator/tickets/${encodeURIComponent(ticketId)}/assessments`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  claimLocalEvalForTicket: (
    ticketId: string,
    input: { deviceId: string; leaseSeconds?: number },
  ) =>
    apiJson<{
      granted: boolean;
      holderDeviceId: string;
      expiresAt: string;
      ticket: CoordinationTicket;
    }>(`/api/v1/coordinator/tickets/${encodeURIComponent(ticketId)}/claim-local-eval`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  releaseLocalEvalForTicket: (ticketId: string, input?: { deviceId?: string }) =>
    apiJson<{ released: boolean }>(
      `/api/v1/coordinator/tickets/${encodeURIComponent(ticketId)}/release-local-eval`,
      { method: "POST", body: JSON.stringify(input ?? {}) },
    ),

  // ---- Phase 1: Engineering -> Non-Dev Acceptance Briefs ----
  listProjectAcceptanceBriefs: (projectId: string) =>
    apiJson<{ briefs: AcceptanceBrief[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/acceptance-briefs`,
    ),

  retestAcceptance: (briefId: string, target: string, itemIds: string[]) =>
    apiJson<{brief: AcceptanceBrief}>(`/api/v1/acceptance-briefs/${encodeURIComponent(briefId)}/retest`,
      {method: "POST", body: JSON.stringify({target, itemIds})}),

  createAcceptanceBrief: (
    nodeId: string,
    input: {
      humanSummary?: string;
      testEntryUrl?: string;
      testCredentialsHint?: string;
      checklist?: Array<{
        title: string;
        expectedBehavior?: string;
        sourceRef?: string;
        evidence?: string;
      }>;
      regressionRisks?: string[];
      caveats?: string[];
      reviewerMemberIds?: string[];
      sendImmediately?: boolean;
      businessRequestId?: string;
    },
  ) =>
    apiJson<{ brief: AcceptanceBrief }>(
      `/api/v1/nodes/${encodeURIComponent(nodeId)}/acceptance-briefs`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  sendAcceptanceBrief: (
    briefId: string,
    patch?: {
      humanSummary?: string;
      testEntryUrl?: string;
      testCredentialsHint?: string;
      reviewerMemberIds?: string[];
    },
  ) =>
    apiJson<{ brief: AcceptanceBrief }>(
      `/api/v1/acceptance-briefs/${encodeURIComponent(briefId)}/send`,
      { method: "POST", body: JSON.stringify(patch ?? {}) },
    ),

  updateAcceptanceCheckItem: (
    briefId: string,
    itemId: string,
    input: { status: AcceptanceCheckItemStatus; note?: string; evidence?: string; verification?: ItemEvidence },
  ) =>
    apiJson<{ brief: AcceptanceBrief }>(
      `/api/v1/acceptance-briefs/${encodeURIComponent(briefId)}/items/${encodeURIComponent(itemId)}`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  decideAcceptanceBrief: (
    briefId: string,
    input: { decision: "accept" | "request_changes"; note?: string; failedItemIds?: string[] },
  ) =>
    apiJson<{ brief: AcceptanceBrief; followUpRequestId?: string }>(
      `/api/v1/acceptance-briefs/${encodeURIComponent(briefId)}/decision`,
      { method: "POST", body: JSON.stringify(input) },
    ),
};

export function subscribeRossyEvents(
  projectId: string,
  memberId: string,
  onEvent: (eventType: string, data: Record<string, unknown>) => void,
  hooks: {
    /** Fired on every (re)connect. `isReconnect` is false only for the very first open. */
    onOpen?: (isReconnect: boolean) => void;
    /** Fired on transport errors. `closed` = EventSource gave up (e.g. 401/404 on the stream). */
    onError?: (closed: boolean) => void;
  } = {},
): () => void {
  let closed = false;
  let es: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let openedOnce = false;
  let disconnectedSinceOpen = false;

  const events = [
    "snapshot.changed",
    "request.created",
    "elicitation.opened",
    "draft.created",
    "worktree.conflict_detected",
    "graph_changeset.created",
    "graph_changeset.awaiting_you",
    "graph_changeset.applied",
    "graph_changeset.rejected",
    "graph_changeset.reverted",
    "graph.edge_downgraded",
    "file_lease.updated",
    "project_lore.updated",
    "agent_session.updated",
    "steering.created",
    "steering.updated",
    "presence.updated",
    "coordinator.proposal_created",
    "coordinator.proposal_updated",
    "coordinator.proposal_resolved",
    "coordinator.ticket_opened",
    "coordinator.round_advanced",
    "acceptance_brief.created",
    "acceptance_brief.sent",
    "acceptance_brief.decided",
    "agent_dispatch.updated",
  ];

  const connect = async () => {
    if (closed) return;
    const qs = new URLSearchParams({ projectId });
    const token = getActiveSessionToken();
    if (token) {
      try {
        // Security: exchange session token for a 60s single-use SSE ticket so long-lived
        // session tokens never appear in URLs or reverse-proxy access logs.
        const issued = await rossyApi.issueSseTicket(projectId);
        if (closed) return;
        qs.set("ticket", issued.ticket);
      } catch (err) {
        if (closed) return;
        const status = (err as { status?: number } | null)?.status;
        if (status === 401) {
          closed = true;
          hooks.onError?.(true);
          return;
        }
        disconnectedSinceOpen = true;
        hooks.onError?.(false);
        reconnectTimer = setTimeout(() => void connect(), 2500);
        return;
      }
    } else {
      qs.set("memberId", memberId);
    }

    const url = `${getServerUrl()}/api/v1/events?${qs.toString()}`;
    const source = new EventSource(url);
    es = source;

    const markOpen = () => {
      if (closed || es !== source) return;
      if (openedOnce && !disconnectedSinceOpen) return;
      const isReconnect = openedOnce;
      openedOnce = true;
      disconnectedSinceOpen = false;
      hooks.onOpen?.(isReconnect);
    };
    source.addEventListener("open", markOpen);
    source.addEventListener("connected", markOpen);
    source.addEventListener("error", () => {
      if (closed || es !== source) return;
      disconnectedSinceOpen = true;
      // Since SSE tickets are single-use, always close and obtain a fresh ticket on reconnect.
      source.close();
      es = null;
      hooks.onError?.(false);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => void connect(), 2200);
    });
    for (const ev of events) {
      source.addEventListener(ev, (msg) => {
        if (closed) return;
        try {
          const parsed = JSON.parse((msg as MessageEvent).data) as Record<string, unknown>;
          onEvent(ev, parsed);
        } catch {
          onEvent(ev, {});
        }
      });
    }
  };

  void connect();

  return () => {
    closed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (es) {
      es.close();
      es = null;
    }
  };
}

// ---- Tauri Native IPC Helpers ----

export const nativeBridge = {
  detectLocalAgents: () =>
    safeTauriInvoke<DetectedLocalAgent[]>("detect_local_agents"),

  getMcpBundleInfo: () =>
    safeTauriInvoke<{ cliPath: string; standalone: boolean; version: string }>(
      "get_mcp_bundle_info",
    ),

  installAgentBridge: (input: {
    kind: AgentKind;
    serverUrl: string;
    agentId: string;
    agentToken: string;
  }) => safeTauriInvoke<string>("install_agent_bridge", input),

  scanLocalWorktrees: (repoPath: string) =>
    safeTauriInvoke<LocalWorktreeEntry[]>("scan_local_worktrees", { repoPath }),

  sendDesktopNotification: (title: string, body: string) =>
    safeTauriInvoke<void>("send_desktop_notification", { title, body }),

  startLocalSyncServer: () =>
    safeTauriInvoke<string>("start_local_sync_server"),

  runTier1Triage: (input: {
    requestText: string;
    memberSummary: string;
    keywords: string[];
    apiBaseUrl?: string;
    apiKey?: string;
    model?: string;
  }) =>
    safeTauriInvoke<{
      verdict: "mine" | "not_mine" | "unsure" | "partial";
      confidence: number;
      reason: string;
      engine: string;
    }>("run_tier1_triage", input),

  startWorktreeWatcher: (repoPath: string, intervalSeconds = 12) =>
    safeTauriInvoke<string>("start_worktree_watcher", { repoPath, intervalSeconds }),

  stopWorktreeWatcher: () => safeTauriInvoke<string>("stop_worktree_watcher"),

  detectGitHubCli: (force = false) =>
    safeTauriInvoke<GitHubCliStatus>("detect_github_cli", { force }),

  scanLocalGitHubPrs: (repoPath: string) =>
    safeTauriInvoke<LocalGitHubPrEntry[]>("scan_local_github_prs", { repoPath }),

  openExternalUrl: async (url: string): Promise<void> => {
    if (isTauriRuntime()) {
      await safeTauriInvoke<void>("open_external_url", { url });
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  },

  listenWorktreeChanges: async (
    handler: (entries: LocalWorktreeEntry[]) => void,
  ): Promise<() => void> => {
    if (!isTauriRuntime()) return () => {};
    try {
      const { listen } = await import("@tauri-apps/api/event");
      const unlisten = await listen<LocalWorktreeEntry[]>("rossy://worktree-changed", (ev) => {
        if (Array.isArray(ev.payload)) {
          handler(ev.payload);
        }
      });
      return unlisten;
    } catch {
      return () => {};
    }
  },

  detectExecutionRunners: () =>
    safeTauriInvoke<ExecutionRunnerInfo[]>("detect_execution_runners"),

  startAgentExecution: (input: {
    runId: string;
    mode: AgentExecutionMode;
    runner: string;
    prompt: string;
    repoPath?: string;
    nodeSlug?: string;
  }) => safeTauriInvoke<ExecutionStartResponse>("start_agent_execution", input),

  cancelAgentExecution: (runId: string) =>
    safeTauriInvoke<boolean>("cancel_agent_execution", { runId }),

  queueCodexSession: (input: { threadId: string; message: string; cwd?: string }) =>
    safeTauriInvoke<string>("queue_codex_session", input),

  runReadonlyAgentEval: (input: {
    runner: string;
    prompt: string;
    repoPath: string;
    timeoutSeconds?: number;
    customBinaryPath?: string;
  }) => safeTauriInvoke<ReadonlyEvalResult>("run_readonly_agent_eval", input),

  parseWorkflowGraphTier1: (input: {
    requestId: string;
    sourceText: string;
    existingNodesJson: string;
    membersJson: string;
    apiBaseUrl: string;
    model: string;
    apiKey?: string;
  }) =>
    safeTauriInvoke<{
      summary: string;
      ops: GraphOp[];
      perOpConfidence: number[];
      truncated: boolean;
      originalLength: number;
      usedLength: number;
      engine: string;
    }>("parse_workflow_graph_tier1", input),

  cancelWorkflowGraphParse: (requestId: string) =>
    safeTauriInvoke<boolean>("cancel_workflow_graph_parse", { requestId }),

  inferSemanticPredecessorsTier1: (input: {
    draftText: string;
    candidateNodesJson: string;
    apiBaseUrl: string;
    model: string;
    apiKey?: string;
  }) =>
    safeTauriInvoke<
      Array<{
        nodeId: string;
        reason: string;
        confidence: "high" | "medium";
        score: number;
      }>
    >("infer_semantic_predecessors_tier1", input),

  listenRunLog: async (
    handler: (ev: { runId: string; chunk: string }) => void,
  ): Promise<() => void> => {
    if (!isTauriRuntime()) return () => {};
    try {
      const { listen } = await import("@tauri-apps/api/event");
      return await listen<{ runId: string; chunk: string }>("rossy://run-log", (e) => {
        if (e.payload?.runId) handler(e.payload);
      });
    } catch {
      return () => {};
    }
  },

  listenRunFinished: async (
    handler: (ev: ExecutionFinishEvent) => void,
  ): Promise<() => void> => {
    if (!isTauriRuntime()) return () => {};
    try {
      const { listen } = await import("@tauri-apps/api/event");
      return await listen<ExecutionFinishEvent>("rossy://run-finished", (e) => {
        if (e.payload?.runId) handler(e.payload);
      });
    } catch {
      return () => {};
    }
  },
};

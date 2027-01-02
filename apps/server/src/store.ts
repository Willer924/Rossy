import type { DeliveryReference, ImpactReview, SessionContinuation } from "../../../packages/protocol/src/delivery.ts";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hashAgentToken } from "./auth.ts";
import {
  ALL_COORDINATOR_SCENARIOS,
  DEFAULT_AGENT_SCOPES,
  DEFAULT_COORDINATOR_QUIET_HOURS,
  normalizeArtifactLogicalKey,
  normalizeProjectCollabPolicy,
  type AcceptanceBrief,
  type AcceptanceBriefPrRef,
  type AcceptanceBriefStatus,
  type AcceptanceCheckItem,
  type AgentDispatchItem,
  type AgentDispatchStatus,
  type AgentDispatchTargetKind,
  type AgentExecutionMode,
  type AgentExecutionRun,
  type AgentExecutionStatus,
  type AgentIdentity,
  type AgentKind,
  type AgentPlanReviewStatus,
  type AgentScope,
  type AgentSession,
  type AgentSessionState,
  type ArtifactRef,
  type AutonomyLevel,
  type ChatBotEventType,
  type ChatBotPlatform,
  type CoordinationAssessment,
  type CoordinationRoundSnapshot,
  type CoordinationTicket,
  type CoordinationTicketStatus,
  type CoordinatorCompatMode,
  type CoordinatorEvidenceItem,
  type CoordinatorFallbackPolicy,
  type CoordinatorJob,
  type CoordinatorJobStatus,
  type CoordinatorMode,
  type CoordinatorProposal,
  type CoordinatorProposalActionPayload,
  type CoordinatorProposalEnrichment,
  type CoordinatorProposalKind,
  type CoordinatorProposalStatus,
  type CoordinatorQuietHours,
  type CoordinatorRun,
  type CoordinatorRunOutcome,
  type CoordinatorRunStep,
  type CoordinatorScenario,
  type CoordinatorSeverity,
  type CoordinatorSourceTier,
  type CoordinatorVisibilityScope,
  type EdgeOriginRecord,
  type EdgeOriginType,
  type FileLease,
  type GitHubPrInfo,
  type GraphApplyBatch,
  type GraphChangeSet,
  type GraphChangeSetSource,
  type GraphChangeSetStatus,
  type GraphEdgeKind,
  type GraphMetricEvent,
  type GraphMetricEventType,
  type GraphOp,
  type GraphOpApproval,
  type GraphOpState,
  type GraphOpValidationIssue,
  type GroupColor,
  type ImCardKind,
  type ImChannelPlatform,
  type ManualStatusOverride,
  type McpAuditLogEntry,
  type McpAuditStatus,
  type Member,
  type MemberImIdentityBinding,
  type NodeGroupVisibility,
  type OwnershipVote,
  type PriorityLevel,
  type ProjectCollabPolicy,
  type PrivateDraft,
  type Project,
  type ProjectGroup,
  type ProjectLoreCategory,
  type ProjectLoreEntry,
  type ProjectTrack,
  type SteeringDirective,
  type SteeringDirectiveStatus,
  type ThreadItem,
  type UnifiedElicitation,
  type WorkNode,
  type Workspace,
  type WorkspaceInvite,
  type WorkspaceRole,
  type WorktreeSnapshot,
} from "../../../packages/protocol/src/index.ts";

export interface StoredProjectChatBot {
  id: string;
  projectId: string;
  platform: ChatBotPlatform;
  name: string;
  webhookUrl: string;
  secret?: string;
  events: ChatBotEventType[];
  enabled: boolean;
  lastStatus?: string;
  lastError?: string;
  lastDeliveredAt?: string;
  createdByMemberId: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredProjectImIntegration {
  id: string;
  workspaceId: string;
  projectId: string;
  platform: ImChannelPlatform;
  name: string;
  enabled: boolean;
  appId: string;
  agentId?: string;
  defaultChatId?: string;
  apiBaseUrl?: string;
  appSecretEnc: string;
  secretHint?: string;
  verificationTokenEnc?: string;
  encryptKeyEnc?: string;
  callbackToken: string;
  enableInteractiveCards: boolean;
  enableInboundIntake: boolean;
  enableCloudDocSync: boolean;
  lastInboundAt?: string;
  lastOutboundAt?: string;
  lastStatus?: "ok" | "error";
  lastError?: string;
  createdByMemberId: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredImCardDispatch {
  id: string;
  integrationId: string;
  workspaceId: string;
  projectId: string;
  platform: ImChannelPlatform;
  cardKind: ImCardKind;
  targetEntityId: string;
  nodeId: string;
  recipientMemberId?: string;
  externalTargetId: string;
  externalMessageId?: string;
  status: "sent" | "resolved" | "failed";
  createdAt: string;
  resolvedAt?: string;
  resolvedByMemberId?: string;
}

export interface NodeDeleteUndoMeta {
  downstreamDepNodeIds: string[];
  downstreamRelatedNodeIds?: string[];
  detachedPrimaryChildIds: string[];
  detachedLinkedChildIds: string[];
  deletedByMemberId: string;
}

export interface StoredWorkNode extends WorkNode {
  priority: PriorityLevel;
  linkedParentIds: string[];
  promotedToCanvas: boolean;
  groundedInEventIds: string[];
  groupIds: string[];
  groupVisibility: NodeGroupVisibility;
  posX: number;
  posY: number;
  deletedAt?: string;
  deleteUndo?: NodeDeleteUndoMeta;
}

export interface StoredUserAccount {
  memberId: string;
  email: string;
  passwordHash: string;
  workspaceId: string;
  workspaceRole: WorkspaceRole;
  githubId?: string;
  githubLogin?: string;
  createdAt: string;
  updatedAt: string;
}

export type UserAccountRecord = StoredUserAccount;

export interface EmailSendLogEntry {
  id?: string;
  purpose: string;
  provider: string;
  ok: boolean;
  createdAt?: string;
}

export interface AdminFunnelMetricsSnapshot {
  overview: {
    totalWorkspaces: number;
    totalUsers: number;
    totalProjects: number;
    activeProjects: number;
    githubLinkedUsers: number;
    signupsLast24h: number;
    signupsLast7d: number;
    workspacesCreatedLast24h: number;
    workspacesCreatedLast7d: number;
  };
  dailyNewWorkspaces: Array<{
    date: string;
    workspaces: number;
    signups: number;
  }>;
  funnel: {
    workspacesCreated: number;
    workspacesWithConnectedAgent: number;
    workspacesWithCompletedHandoff: number;
    workspacesWithSecondTeammate: number;
    workspacesWithFormalProject: number;
    rates: {
      connectedAgentPercent: number;
      completedHandoffPercent: number;
      secondTeammatePercent: number;
      formalProjectPercent: number;
    };
  };
  agentsByKind: {
    totalAgents: number;
    total: Record<string, number>;
    activeLast24h: Record<string, number>;
    shares: Record<string, number>;
  };
  recentWorkspaces: Array<{
    workspaceId: string;
    name: string;
    createdAt: string;
    memberCount: number;
    agentKinds: string[];
    hasFormalProject: boolean;
  }>;
}

export interface StoredEmailVerificationCode {
  id: string;
  email: string;
  purpose: "register" | "reset_password";
  codeHash: string;
  attempts: number;
  expiresAt: string;
  usedAt?: string;
  createdAt: string;
}

export interface StoredUserSession {
  id: string;
  memberId: string;
  workspaceId: string;
  tokenHash: string;
  deviceLabel?: string;
  expiresAt: string;
  revokedAt?: string;
  createdAt: string;
  lastUsedAt: string;
}

export interface StoredAgentIdentity extends AgentIdentity {
  scopes: AgentScope[];
  allowedProjectIds: string[];
  /** Plaintext token ONLY during initial mint/seed/rotate; never persisted at rest in SQLite. */
  token?: string;
  /** SHA-256 digest stored in `agents.token_hash` for indexed authentication. */
  tokenHash?: string;
  webhookSecret?: string;
}

export interface StoredTriageSchedule {
  requestId: string;
  nodeId: string;
  projectId: string;
  dueAt: string;
  createdAt: string;
}

export interface StoredCoordinatorSettings {
  projectId: string;
  workspaceId: string;
  enabled: boolean;
  mode: CoordinatorMode;
  fallbackPolicy: CoordinatorFallbackPolicy;
  federatedTimeoutSeconds: number;
  maxNegotiationRounds: number;
  allowMemberAgentReview: boolean;
  llmProvider: string;
  apiBaseUrl: string;
  model: string;
  compatMode: CoordinatorCompatMode;
  encryptedApiKey: string;
  apiKeyHint: string;
  enabledScenarios: CoordinatorScenario[];
  dailyTokenLimit: number;
  maxProactiveCardsPerDay: number;
  quietHours: CoordinatorQuietHours;
  updatedByMemberId: string;
  updatedAt: string;
}

export interface WebhookDeliveryLog {
  id: string;
  agentId: string;
  eventType: string;
  targetUrl: string;
  statusCode?: number;
  ok: boolean;
  error?: string;
  /** Project the delivered event belonged to (S21: snapshot only shows same-project deliveries). */
  projectId?: string;
  createdAt: string;
}

export interface StoredArtifactBlob {
  artifactId: string;
  nodeId: string;
  projectId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  storagePath: string;
  uploadedByMemberId: string;
  createdAt: string;
}

export class RossyStore {
  readonly db: DatabaseSync;
  readonly dbDir: string | null;
  private transactionDepth = 0;
  private nonDomainWriteCount = 0;
  private readonly memoryArtifacts = new Map<string, Buffer>();

  constructor(dbPath: string = ":memory:") {
    if (dbPath !== ":memory:") {
      this.dbDir = dirname(dbPath);
      mkdirSync(this.dbDir, { recursive: true });
    } else {
      this.dbDir = null;
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  /**
   * Runs `fn` atomically (S16). Nested calls join the outermost transaction.
   * On any thrown error the whole transaction is rolled back and the error re-thrown.
   */
  transaction<T>(fn: () => T): T {
    if (this.transactionDepth > 0) {
      this.transactionDepth++;
      try {
        return fn();
      } finally {
        this.transactionDepth--;
      }
    }
    this.db.exec("BEGIN IMMEDIATE");
    this.transactionDepth = 1;
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback failures (e.g. transaction already aborted by SQLite)
      }
      throw err;
    } finally {
      this.transactionDepth = 0;
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_accounts (
        member_id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        workspace_role TEXT NOT NULL DEFAULT 'member',
        github_login TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_sessions (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        device_label TEXT,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL,
        last_used_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_invites (
        code TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member',
        project_ids_json TEXT NOT NULL DEFAULT '[]',
        max_uses INTEGER NOT NULL DEFAULT 10,
        used_count INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        created_by_member_id TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS project_groups (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT 'terracotta',
        member_ids_json TEXT NOT NULL DEFAULT '[]',
        created_by_member_id TEXT NOT NULL,
        archived_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL DEFAULT 'ws_default',
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        default_track TEXT NOT NULL,
        max_auto_hops INTEGER NOT NULL DEFAULT 2,
        repo_urls_json TEXT NOT NULL DEFAULT '[]',
        admin_member_ids_json TEXT NOT NULL DEFAULT '[]',
        member_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS members (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL DEFAULT 'ws_default',
        display_name TEXT NOT NULL,
        email TEXT,
        workspace_role TEXT NOT NULL DEFAULT 'member',
        github_login TEXT,
        manifest_json TEXT NOT NULL,
        default_autonomy TEXT NOT NULL,
        created_at TEXT
      );

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_member_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        transport TEXT NOT NULL,
        autonomy_cap TEXT NOT NULL,
        presence TEXT NOT NULL,
        scopes_json TEXT NOT NULL DEFAULT '["read","triage","write_progress","write_collab","owner_private"]',
        allowed_project_ids_json TEXT NOT NULL DEFAULT '[]',
        revoked_at TEXT,
        token_issued_at TEXT,
        webhook_url TEXT,
        webhook_secret TEXT,
        token TEXT NOT NULL,
        last_heartbeat_at TEXT
      );

      CREATE TABLE IF NOT EXISTS work_nodes (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        track TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'P2',
        parent_id TEXT,
        linked_parent_ids_json TEXT NOT NULL DEFAULT '[]',
        promoted_to_canvas INTEGER NOT NULL DEFAULT 0,
        grounded_in_event_ids_json TEXT NOT NULL DEFAULT '[]',
        depends_on_json TEXT NOT NULL DEFAULT '[]',
        primary_owner_member_id TEXT,
        owner_member_ids_json TEXT NOT NULL DEFAULT '[]',
        group_ids_json TEXT NOT NULL DEFAULT '[]',
        group_visibility TEXT NOT NULL DEFAULT 'project',
        autonomy_override TEXT,
        artifact_refs_json TEXT NOT NULL DEFAULT '[]',
        manual_status_override_json TEXT,
        thread_version INTEGER NOT NULL DEFAULT 1,
        pos_x REAL NOT NULL DEFAULT 120,
        pos_y REAL NOT NULL DEFAULT 120,
        deleted_at TEXT,
        delete_undo_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS thread_items (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        visibility TEXT NOT NULL,
        author_member_id TEXT NOT NULL,
        author_agent_id TEXT,
        approved_by_owner INTEGER NOT NULL DEFAULT 0,
        body TEXT NOT NULL,
        chain_depth INTEGER NOT NULL DEFAULT 0,
        idempotency_key TEXT NOT NULL UNIQUE,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ownership_votes (
        request_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        owner_member_id TEXT NOT NULL,
        verdict TEXT NOT NULL,
        confidence REAL NOT NULL,
        suggested_scope TEXT,
        reason TEXT NOT NULL,
        submitted_at TEXT NOT NULL,
        PRIMARY KEY (request_id, agent_id)
      );

      CREATE TABLE IF NOT EXISTS unified_elicitations (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL UNIQUE,
        node_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        question TEXT NOT NULL,
        candidates_json TEXT NOT NULL,
        offline_hints_json TEXT NOT NULL,
        status TEXT NOT NULL,
        resolved_by_member_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS private_drafts (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        request_id TEXT,
        owner_member_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        action_type TEXT NOT NULL,
        completion_percent REAL,
        confidence REAL NOT NULL,
        evidence_json TEXT NOT NULL,
        questions_json TEXT NOT NULL,
        proposed_reply_body TEXT,
        marks_node_complete INTEGER NOT NULL DEFAULT 0,
        proposed_requests_json TEXT NOT NULL,
        risk_flags_json TEXT NOT NULL,
        base_thread_version INTEGER NOT NULL,
        chain_depth INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS worktree_snapshots (
        agent_id TEXT NOT NULL,
        owner_member_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        repo_name TEXT NOT NULL,
        branch TEXT NOT NULL,
        worktree_path TEXT NOT NULL,
        changed_files_json TEXT NOT NULL,
        latest_commit TEXT,
        test_status TEXT NOT NULL,
        github_pr_json TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (agent_id, repo_name, branch)
      );

      CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        target_url TEXT NOT NULL,
        status_code INTEGER,
        ok INTEGER NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mcp_audit_logs (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        member_id TEXT NOT NULL,
        method TEXT NOT NULL,
        target TEXT NOT NULL,
        project_id TEXT,
        node_id TEXT,
        status TEXT NOT NULL,
        summary TEXT NOT NULL,
        duration_ms REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS artifact_blobs (
        artifact_id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        storage_path TEXT NOT NULL,
        uploaded_by_member_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        agent_id TEXT,
        agent_kind TEXT NOT NULL,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        prompt TEXT NOT NULL,
        repo_path TEXT,
        branch TEXT,
        worktree_path TEXT,
        runner_cli TEXT,
        log_tail TEXT NOT NULL DEFAULT '',
        summary TEXT,
        error TEXT,
        pr_url TEXT,
        artifact_id TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS delivery_references (
        project_id TEXT NOT NULL, node_id TEXT NOT NULL, source_node_id TEXT NOT NULL,
        output_id TEXT NOT NULL, source_key TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (project_id, output_id, source_node_id, source_key)
      );
      CREATE TABLE IF NOT EXISTS impact_reviews (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, node_id TEXT NOT NULL, source_node_id TEXT NOT NULL,
        artifact_id TEXT NOT NULL, output_id TEXT NOT NULL, payload TEXT NOT NULL,
        UNIQUE(project_id, artifact_id, node_id, output_id)
      );
      CREATE TABLE IF NOT EXISTS session_continuations (
        session_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, member_id TEXT NOT NULL, node_id TEXT NOT NULL, payload TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_dispatches (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        target_kind TEXT NOT NULL,
        node_id TEXT NOT NULL,
        source_node_id TEXT NOT NULL,
        artifact_id TEXT,
        artifact_version INTEGER,
        request_id TEXT,
        recipient_member_id TEXT NOT NULL,
        sender_member_id TEXT NOT NULL,
        sender_agent_id TEXT,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        approved_at TEXT,
        consumed_at TEXT,
        consumed_by_agent_id TEXT,
        consumed_by_agent_name TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_agent_dispatches_recipient
        ON agent_dispatches (recipient_member_id, status, updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_agent_dispatches_project
        ON agent_dispatches (project_id, recipient_member_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS graph_changesets (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        source TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        proposed_by_member_id TEXT NOT NULL,
        proposed_by_agent_id TEXT,
        origin_request_id TEXT,
        idempotency_key TEXT,
        ops_json TEXT NOT NULL,
        per_op_confidence_json TEXT NOT NULL DEFAULT '[]',
        op_states_json TEXT NOT NULL DEFAULT '[]',
        approvals_json TEXT NOT NULL DEFAULT '[]',
        grounded_in_event_ids_json TEXT NOT NULL DEFAULT '[]',
        grounded_in_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
        reviewer_member_ids_json TEXT NOT NULL DEFAULT '[]',
        validation_issues_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'pending',
        base_graph_version INTEGER NOT NULL DEFAULT 1,
        batches_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_graph_changesets_project_status
        ON graph_changesets (project_id, status, created_at DESC);

      CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_changesets_origin_request
        ON graph_changesets (origin_request_id) WHERE origin_request_id IS NOT NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_changesets_idempotency
        ON graph_changesets (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS graph_edge_origins (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        dep_node_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        origin_type TEXT NOT NULL,
        changeset_id TEXT,
        origin_request_id TEXT,
        created_by_member_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_edge_origins_edge
        ON graph_edge_origins (node_id, dep_node_id, kind);

      CREATE INDEX IF NOT EXISTS idx_edge_origins_request
        ON graph_edge_origins (origin_request_id) WHERE origin_request_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS graph_metric_events (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        changeset_id TEXT,
        source TEXT,
        event TEXT NOT NULL,
        op_count INTEGER NOT NULL DEFAULT 0,
        edited_op_count INTEGER NOT NULL DEFAULT 0,
        actor_member_id TEXT,
        detail_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_graph_metric_events_project
        ON graph_metric_events (project_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS project_chat_bots (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        name TEXT NOT NULL,
        webhook_url TEXT NOT NULL,
        secret TEXT,
        events_json TEXT NOT NULL DEFAULT '["request.created","artifact.handoff_delivered","graph_changeset.proposed"]',
        enabled INTEGER NOT NULL DEFAULT 1,
        last_status TEXT,
        last_error TEXT,
        last_delivered_at TEXT,
        created_by_member_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_project_chat_bots_project
        ON project_chat_bots (project_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS email_verification_codes (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        purpose TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_email_codes_lookup
        ON email_verification_codes (email, purpose, created_at DESC);

      CREATE TABLE IF NOT EXISTS email_send_logs (
        id TEXT PRIMARY KEY,
        purpose TEXT NOT NULL,
        provider TEXT NOT NULL,
        ok INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_email_send_logs_created_at
        ON email_send_logs (created_at DESC);

      CREATE TABLE IF NOT EXISTS triage_schedules (
        request_id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        due_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_triage_schedules_due
        ON triage_schedules (due_at ASC);

      CREATE TABLE IF NOT EXISTS file_leases (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        holder_member_id TEXT NOT NULL,
        holder_agent_id TEXT,
        patterns_json TEXT NOT NULL DEFAULT '[]',
        reason TEXT NOT NULL DEFAULT '',
        exclusive INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        released_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_file_leases_project_active
        ON file_leases (project_id, released_at, expires_at);
      CREATE INDEX IF NOT EXISTS idx_file_leases_node_active
        ON file_leases (node_id, released_at);

      CREATE TABLE IF NOT EXISTS project_lore (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'convention',
        scope_globs_json TEXT NOT NULL DEFAULT '[]',
        source_node_id TEXT,
        source_thread_item_id TEXT,
        source_draft_id TEXT,
        created_by_member_id TEXT NOT NULL,
        created_by_agent_id TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_project_lore_project_status
        ON project_lore (project_id, status, pinned DESC, updated_at DESC);

      CREATE TABLE IF NOT EXISTS agent_sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'active',
        current_step TEXT NOT NULL DEFAULT '',
        plan_summary TEXT,
        planned_files_json TEXT NOT NULL DEFAULT '[]',
        plan_status TEXT NOT NULL DEFAULT 'none',
        plan_review_note TEXT,
        started_at TEXT NOT NULL,
        last_heartbeat_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(node_id, agent_id)
      );

      CREATE INDEX IF NOT EXISTS idx_agent_sessions_project
        ON agent_sessions (project_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS steering_directives (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        target_member_id TEXT NOT NULL,
        target_agent_id TEXT,
        author_member_id TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'normal',
        body TEXT NOT NULL,
        artifact_id TEXT,
        artifact_version INTEGER,
        quote TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        delivered_at TEXT,
        acknowledged_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_steering_project_node
        ON steering_directives (project_id, node_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_steering_target_status
        ON steering_directives (target_member_id, status, created_at ASC);

      CREATE TABLE IF NOT EXISTS coordinator_settings (
        project_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        mode TEXT NOT NULL DEFAULT 'federated_agents',
        fallback_policy TEXT NOT NULL DEFAULT 'cloud_then_rules',
        federated_timeout_seconds INTEGER NOT NULL DEFAULT 120,
        llm_provider TEXT NOT NULL DEFAULT 'openai_compat',
        api_base_url TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        compat_mode TEXT NOT NULL DEFAULT 'auto',
        encrypted_api_key TEXT NOT NULL DEFAULT '',
        api_key_hint TEXT NOT NULL DEFAULT '',
        enabled_scenarios_json TEXT NOT NULL DEFAULT '["handoff_drift","plan_alignment","blocker_cascade"]',
        daily_token_limit INTEGER NOT NULL DEFAULT 100000,
        max_proactive_cards_per_day INTEGER NOT NULL DEFAULT 5,
        quiet_hours_json TEXT NOT NULL DEFAULT '{"enabled":false,"start":"22:00","end":"09:00","timezone":"Asia/Shanghai"}',
        updated_by_member_id TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS coordinator_jobs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        scenario TEXT NOT NULL,
        dedupe_key TEXT NOT NULL,
        trigger_event TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        run_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_coordinator_jobs_pending
        ON coordinator_jobs (status, run_at ASC);
      CREATE INDEX IF NOT EXISTS idx_coordinator_jobs_dedupe
        ON coordinator_jobs (project_id, dedupe_key, status);

      CREATE TABLE IF NOT EXISTS coordinator_runs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        job_id TEXT,
        scenario TEXT NOT NULL,
        trigger_summary TEXT NOT NULL,
        engine TEXT NOT NULL,
        outcome TEXT NOT NULL,
        outcome_reason TEXT NOT NULL DEFAULT '',
        steps_json TEXT NOT NULL DEFAULT '[]',
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        proposal_ids_json TEXT NOT NULL DEFAULT '[]',
        visibility_scope_json TEXT NOT NULL DEFAULT '{"groupVisibility":"project","groupIds":[]}',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_coordinator_runs_project_created
        ON coordinator_runs (project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_coordinator_runs_workspace_created
        ON coordinator_runs (workspace_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS coordinator_proposals (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        scenario TEXT NOT NULL,
        kind TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'warn',
        title TEXT NOT NULL,
        rationale TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.85,
        engine TEXT NOT NULL,
        target_member_ids_json TEXT NOT NULL DEFAULT '[]',
        related_node_ids_json TEXT NOT NULL DEFAULT '[]',
        group_visibility TEXT NOT NULL DEFAULT 'project',
        group_ids_json TEXT NOT NULL DEFAULT '[]',
        evidence_json TEXT NOT NULL DEFAULT '[]',
        action_payload_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        resolved_by_member_id TEXT,
        resolved_action_note TEXT,
        created_entity_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_coordinator_proposals_project_status
        ON coordinator_proposals (project_id, status, created_at DESC);

      CREATE TABLE IF NOT EXISTS coordination_tickets (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        scenario TEXT NOT NULL,
        dedupe_key TEXT NOT NULL,
        trigger_summary TEXT NOT NULL,
        involved_node_ids_json TEXT NOT NULL DEFAULT '[]',
        requested_member_ids_json TEXT NOT NULL DEFAULT '[]',
        group_visibility TEXT NOT NULL DEFAULT 'project',
        group_ids_json TEXT NOT NULL DEFAULT '[]',
        chain_dossier_text TEXT NOT NULL DEFAULT '',
        context_payload_json TEXT NOT NULL DEFAULT '{}',
        assessments_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'open',
        proposal_id TEXT,
        run_id TEXT,
        deadline_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_coordination_tickets_status_deadline
        ON coordination_tickets (status, deadline_at ASC);
      CREATE INDEX IF NOT EXISTS idx_coordination_tickets_project_status
        ON coordination_tickets (project_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_coordination_tickets_dedupe
        ON coordination_tickets (project_id, dedupe_key, status);

      CREATE TABLE IF NOT EXISTS project_im_integrations (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        app_id TEXT NOT NULL,
        agent_id TEXT,
        default_chat_id TEXT,
        api_base_url TEXT,
        app_secret_enc TEXT NOT NULL DEFAULT '',
        secret_hint TEXT,
        verification_token_enc TEXT,
        encrypt_key_enc TEXT,
        callback_token TEXT NOT NULL,
        enable_interactive_cards INTEGER NOT NULL DEFAULT 1,
        enable_inbound_intake INTEGER NOT NULL DEFAULT 1,
        enable_cloud_doc_sync INTEGER NOT NULL DEFAULT 1,
        last_inbound_at TEXT,
        last_outbound_at TEXT,
        last_status TEXT,
        last_error TEXT,
        created_by_member_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_project_im_integrations_project
        ON project_im_integrations (project_id, platform, created_at ASC);

      CREATE TABLE IF NOT EXISTS member_im_bindings (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        external_user_id TEXT NOT NULL,
        external_email TEXT,
        external_display_name TEXT,
        bound_by TEXT NOT NULL DEFAULT 'admin_manual',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (workspace_id, platform, external_user_id)
      );

      CREATE INDEX IF NOT EXISTS idx_member_im_bindings_member
        ON member_im_bindings (workspace_id, member_id, platform);

      CREATE TABLE IF NOT EXISTS im_card_dispatches (
        id TEXT PRIMARY KEY,
        integration_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        card_kind TEXT NOT NULL,
        target_entity_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        recipient_member_id TEXT,
        external_target_id TEXT NOT NULL,
        external_message_id TEXT,
        status TEXT NOT NULL DEFAULT 'sent',
        created_at TEXT NOT NULL,
        resolved_at TEXT,
        resolved_by_member_id TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_im_card_dispatches_project
        ON im_card_dispatches (project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_im_card_dispatches_target
        ON im_card_dispatches (target_entity_id, card_kind, created_at DESC);

      CREATE TABLE IF NOT EXISTS im_inbound_dedupe (
        integration_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        node_id TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (integration_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_im_inbound_dedupe_created
        ON im_inbound_dedupe (created_at DESC);

      CREATE TABLE IF NOT EXISTS node_acceptance_briefs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        source_node_id TEXT NOT NULL,
        target_node_ids_json TEXT NOT NULL DEFAULT '[]',
        reviewer_member_ids_json TEXT NOT NULL DEFAULT '[]',
        author_member_id TEXT NOT NULL,
        author_agent_id TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'draft_dev_review',
        human_summary TEXT NOT NULL DEFAULT '',
        test_entry_url TEXT,
        test_credentials_hint TEXT,
        checklist_json TEXT NOT NULL DEFAULT '[]',
        regression_risks_json TEXT NOT NULL DEFAULT '[]',
        caveats_json TEXT NOT NULL DEFAULT '[]',
        pr_refs_json TEXT NOT NULL DEFAULT '[]',
        group_visibility TEXT NOT NULL DEFAULT 'project',
        group_ids_json TEXT NOT NULL DEFAULT '[]',
        follow_up_request_id TEXT,
        decided_by_member_id TEXT,
        decision_note TEXT,
        sent_at TEXT,
        decided_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_node_acceptance_briefs_project
        ON node_acceptance_briefs (project_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_node_acceptance_briefs_source
        ON node_acceptance_briefs (source_node_id, version DESC);

      CREATE TABLE IF NOT EXISTS local_eval_claims (
        entity_key TEXT PRIMARY KEY,
        member_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_local_eval_claims_expires
        ON local_eval_claims (expires_at);
    `);

    // Backward-compatible schema evolution for existing SQLite databases.
    this.ensureColumn("user_accounts", "github_id", "TEXT");
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_user_accounts_github_id
        ON user_accounts (github_id) WHERE github_id IS NOT NULL;
    `);
    this.ensureColumn("projects", "workspace_id", "TEXT NOT NULL DEFAULT 'ws_default'");
    this.ensureColumn("projects", "admin_member_ids_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("projects", "member_ids_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("projects", "graph_version", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("projects", "snapshot_revision", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("projects", "lease_conflicts_prevented", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("projects", "auto_graph_from_blocking_request", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("projects", "archived_at", "TEXT");
    this.ensureColumn("projects", "collab_policy_json", "TEXT");
    this.ensureColumn("workspaces", "autonomy_cap", "TEXT");
    this.ensureColumn("members", "workspace_id", "TEXT NOT NULL DEFAULT 'ws_default'");
    this.ensureColumn("members", "email", "TEXT");
    this.ensureColumn("members", "workspace_role", "TEXT NOT NULL DEFAULT 'member'");
    this.ensureColumn("members", "github_login", "TEXT");
    this.ensureColumn("members", "created_at", "TEXT");
    // Backfill legacy members' workspace_id from user_accounts or the first workspace
    this.db.exec(`
      UPDATE members
      SET workspace_id = COALESCE(
        (SELECT ua.workspace_id FROM user_accounts ua WHERE ua.member_id = members.id),
        (SELECT w.id FROM workspaces w ORDER BY w.created_at ASC LIMIT 1),
        'ws_default'
      )
      WHERE workspace_id = 'ws_default'
        AND (
          EXISTS (SELECT 1 FROM user_accounts ua WHERE ua.member_id = members.id AND ua.workspace_id <> 'ws_default')
          OR EXISTS (SELECT 1 FROM workspaces w WHERE w.id <> 'ws_default')
        );
    `);
    this.ensureColumn("work_nodes", "priority", "TEXT NOT NULL DEFAULT 'P2'");
    this.ensureColumn("work_nodes", "linked_parent_ids_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("work_nodes", "promoted_to_canvas", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("work_nodes", "grounded_in_event_ids_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("work_nodes", "related_to_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("work_nodes", "primary_owner_member_id", "TEXT");
    this.ensureColumn("work_nodes", "pending_owner_member_ids_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("work_nodes", "origin_request_id", "TEXT");
    this.ensureColumn("work_nodes", "created_by_changeset_id", "TEXT");
    this.ensureColumn("work_nodes", "group_ids_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("work_nodes", "group_visibility", "TEXT NOT NULL DEFAULT 'project'");
    this.ensureColumn("work_nodes", "deleted_at", "TEXT");
    this.ensureColumn("work_nodes", "delete_undo_json", "TEXT");
    this.ensureColumn("thread_items", "request_id", "TEXT");
    this.ensureColumn("worktree_snapshots", "github_pr_json", "TEXT");
    this.ensureColumn(
      "agents",
      "scopes_json",
      `TEXT NOT NULL DEFAULT '${JSON.stringify(DEFAULT_AGENT_SCOPES)}'`,
    );
    this.ensureColumn("agents", "allowed_project_ids_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("agent_dispatches", "grant_json", "TEXT");
    this.ensureColumn("agent_dispatches", "released_at", "TEXT");
    this.ensureColumn("node_acceptance_briefs", "decision_mode", "TEXT");
    this.ensureColumn("node_acceptance_briefs", "business_request_id", "TEXT");
    this.ensureColumn("agents", "revoked_at", "TEXT");
    this.ensureColumn("agents", "token_issued_at", "TEXT");
    this.ensureColumn("agents", "token_hash", "TEXT");
    this.ensureColumn("agents", "federated_review_enabled", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("agents", "plugin_version", "TEXT");
    this.ensureColumn("webhook_deliveries", "project_id", "TEXT");
    this.ensureColumn("agent_sessions", "contract_highlights_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("agent_sessions", "upstream_assumptions_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("agent_sessions", "blocker_reason", "TEXT");
    this.ensureColumn("coordinator_settings", "fallback_policy", "TEXT NOT NULL DEFAULT 'cloud_then_rules'");
    this.ensureColumn("coordinator_settings", "federated_timeout_seconds", "INTEGER NOT NULL DEFAULT 120");
    this.ensureColumn("coordinator_settings", "allow_member_agent_review", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("coordinator_settings", "max_negotiation_rounds", "INTEGER NOT NULL DEFAULT 2");
    this.ensureColumn("coordination_tickets", "round", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("coordination_tickets", "max_rounds", "INTEGER NOT NULL DEFAULT 2");
    this.ensureColumn("coordination_tickets", "round_brief_text", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("coordination_tickets", "round_history_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("coordination_tickets", "seen_contract_hashes_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("coordinator_proposals", "source_tier", "TEXT");
    this.ensureColumn("coordinator_proposals", "ticket_id", "TEXT");
    this.ensureColumn("coordinator_proposals", "needs_local_verification", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("coordinator_proposals", "enriched_by_agents_json", "TEXT NOT NULL DEFAULT '[]'");

    // Zero-downtime security migration: hash any legacy plaintext agent tokens & scrub plaintext column.
    const legacyAgents = this.db
      .prepare(
        `SELECT id, token FROM agents
         WHERE (token_hash IS NULL OR token_hash = '')
           AND token IS NOT NULL AND token <> ''`,
      )
      .all() as Array<{ id: string; token: string }>;
    if (legacyAgents.length > 0) {
      const updateAgentHash = this.db.prepare(
        "UPDATE agents SET token_hash = ?, token = '' WHERE id = ?",
      );
      for (const row of legacyAgents) {
        updateAgentHash.run(hashAgentToken(String(row.token)), String(row.id));
      }
    }

    // Backfill indexed `thread_items.request_id` for legacy rows so request lookup is O(log N).
    const legacyRequests = this.db
      .prepare(
        `SELECT id, payload_json FROM thread_items
         WHERE kind = 'request' AND (request_id IS NULL OR request_id = '')`,
      )
      .all() as Array<{ id: string; payload_json: string }>;
    if (legacyRequests.length > 0) {
      const updateReqId = this.db.prepare("UPDATE thread_items SET request_id = ? WHERE id = ?");
      for (const row of legacyRequests) {
        try {
          const parsed = JSON.parse(String(row.payload_json)) as {
            request?: { requestId?: string };
          };
          if (parsed.request?.requestId) {
            updateReqId.run(parsed.request.requestId, String(row.id));
          }
        } catch {
          // ignore malformed legacy payload
        }
      }
    }

    // Performance & multi-tenant secondary indexes (idempotent).
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_projects_workspace_archived
        ON projects (workspace_id, archived_at, created_at);
      CREATE INDEX IF NOT EXISTS idx_members_workspace
        ON members (workspace_id, id);
      CREATE INDEX IF NOT EXISTS idx_user_accounts_workspace
        ON user_accounts (workspace_id);
      CREATE INDEX IF NOT EXISTS idx_user_sessions_member_active
        ON user_sessions (member_id, revoked_at, expires_at);
      CREATE INDEX IF NOT EXISTS idx_workspace_invites_workspace
        ON workspace_invites (workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_project_groups_project
        ON project_groups (project_id, archived_at);
      CREATE INDEX IF NOT EXISTS idx_agents_owner
        ON agents (owner_member_id, id);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_agents_token_hash
        ON agents (token_hash) WHERE token_hash IS NOT NULL AND token_hash <> '';
      CREATE INDEX IF NOT EXISTS idx_work_nodes_project_deleted
        ON work_nodes (project_id, deleted_at, created_at);
      CREATE INDEX IF NOT EXISTS idx_work_nodes_parent
        ON work_nodes (parent_id) WHERE parent_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_thread_items_node_created
        ON thread_items (node_id, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_thread_items_request_id
        ON thread_items (request_id) WHERE request_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_ownership_votes_request
        ON ownership_votes (request_id);
      CREATE INDEX IF NOT EXISTS idx_unified_elicitations_node_status
        ON unified_elicitations (node_id, status);
      CREATE INDEX IF NOT EXISTS idx_private_drafts_node_status
        ON private_drafts (node_id, status);
      CREATE INDEX IF NOT EXISTS idx_private_drafts_owner_status
        ON private_drafts (owner_member_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_worktree_snapshots_node
        ON worktree_snapshots (node_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_agent_created
        ON webhook_deliveries (agent_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_project_created
        ON webhook_deliveries (project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_created
        ON mcp_audit_logs (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_member_created
        ON mcp_audit_logs (member_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_agent_created
        ON mcp_audit_logs (agent_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_artifact_blobs_node
        ON artifact_blobs (node_id);
      CREATE INDEX IF NOT EXISTS idx_artifact_blobs_project
        ON artifact_blobs (project_id);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_project_node
        ON agent_runs (project_id, node_id, updated_at DESC);
    `);
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db
      .prepare(`PRAGMA table_info(${table})`)
      .all() as Array<Record<string, unknown>>;
    if (!cols.some((c) => String(c.name) === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  // ---- Workspaces ----

  private mapWorkspace(r: Record<string, unknown>): Workspace {
    const cap = r.autonomy_cap ? String(r.autonomy_cap) : "";
    const validCap =
      cap === "L1_STRICT_DRAFT" || cap === "L2_SEMI_AUTO" || cap === "L3_AUTONOMOUS"
        ? (cap as AutonomyLevel)
        : undefined;
    return {
      id: String(r.id),
      name: String(r.name),
      slug: String(r.slug),
      description: String(r.description ?? ""),
      ...(validCap ? { autonomyCap: validCap } : {}),
      createdAt: String(r.created_at),
    };
  }

  listWorkspaces(): Workspace[] {
    const rows = this.db
      .prepare("SELECT * FROM workspaces ORDER BY created_at ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapWorkspace(r));
  }

  getWorkspace(id: string): Workspace | undefined {
    const r = this.db
      .prepare("SELECT * FROM workspaces WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapWorkspace(r) : undefined;
  }

  getWorkspaceBySlug(slug: string): Workspace | undefined {
    const r = this.db
      .prepare("SELECT * FROM workspaces WHERE slug = ?")
      .get(slug) as Record<string, unknown> | undefined;
    return r ? this.mapWorkspace(r) : undefined;
  }

  upsertWorkspace(ws: Workspace): void {
    this.db
      .prepare(
        `INSERT INTO workspaces (id, name, slug, description, autonomy_cap, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           slug = excluded.slug,
           description = excluded.description,
           autonomy_cap = excluded.autonomy_cap`,
      )
      .run(ws.id, ws.name, ws.slug, ws.description, ws.autonomyCap ?? null, ws.createdAt);
  }

  // ---- Projects ----

  private mapProject(r: Record<string, unknown>): Project {
    return {
      id: String(r.id),
      workspaceId: r.workspace_id ? String(r.workspace_id) : "ws_default",
      name: String(r.name),
      description: String(r.description),
      defaultTrack: r.default_track as ProjectTrack,
      maxAutoHops: Number(r.max_auto_hops),
      repoUrls: JSON.parse(String(r.repo_urls_json)) as string[],
      adminMemberIds: r.admin_member_ids_json
        ? (JSON.parse(String(r.admin_member_ids_json)) as string[])
        : [],
      memberIds: r.member_ids_json
        ? (JSON.parse(String(r.member_ids_json)) as string[])
        : [],
      graphVersion: r.graph_version !== undefined && r.graph_version !== null ? Number(r.graph_version) : 1,
      autoGraphFromBlockingRequest:
        r.auto_graph_from_blocking_request === undefined || r.auto_graph_from_blocking_request === null
          ? true
          : Boolean(r.auto_graph_from_blocking_request),
      ...(r.archived_at ? { archivedAt: String(r.archived_at) } : {}),
      collabPolicy: normalizeProjectCollabPolicy(
        r.collab_policy_json
          ? this.parseJson<Partial<ProjectCollabPolicy>>(r.collab_policy_json, {})
          : undefined,
      ),
      createdAt: String(r.created_at),
    };
  }

  listProjects(opts?: { includeArchived?: boolean }): Project[] {
    const sql = opts?.includeArchived
      ? "SELECT * FROM projects ORDER BY created_at ASC"
      : "SELECT * FROM projects WHERE archived_at IS NULL ORDER BY created_at ASC";
    const rows = this.db.prepare(sql).all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapProject(r));
  }

  listProjectsForWorkspace(workspaceId: string, opts?: { includeArchived?: boolean }): Project[] {
    const sql = opts?.includeArchived
      ? "SELECT * FROM projects WHERE workspace_id = ? ORDER BY created_at ASC"
      : "SELECT * FROM projects WHERE workspace_id = ? AND archived_at IS NULL ORDER BY created_at ASC";
    const rows = this.db.prepare(sql).all(workspaceId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapProject(r));
  }

  getProject(id: string): Project | undefined {
    const r = this.db
      .prepare("SELECT * FROM projects WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapProject(r) : undefined;
  }

  upsertProject(project: Project): void {
    this.db
      .prepare(
        `INSERT INTO projects (
           id, workspace_id, name, description, default_track, max_auto_hops,
           repo_urls_json, admin_member_ids_json, member_ids_json,
           graph_version, auto_graph_from_blocking_request, archived_at, collab_policy_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           workspace_id = excluded.workspace_id,
           name = excluded.name,
           description = excluded.description,
           default_track = excluded.default_track,
           max_auto_hops = excluded.max_auto_hops,
           repo_urls_json = excluded.repo_urls_json,
           admin_member_ids_json = excluded.admin_member_ids_json,
           member_ids_json = excluded.member_ids_json,
           auto_graph_from_blocking_request = excluded.auto_graph_from_blocking_request,
           archived_at = excluded.archived_at,
           collab_policy_json = excluded.collab_policy_json`,
      )
      .run(
        project.id,
        project.workspaceId ?? "ws_default",
        project.name,
        project.description,
        project.defaultTrack,
        project.maxAutoHops,
        JSON.stringify(project.repoUrls),
        JSON.stringify(project.adminMemberIds ?? []),
        JSON.stringify(project.memberIds ?? []),
        project.graphVersion ?? 1,
        project.autoGraphFromBlockingRequest === false ? 0 : 1,
        project.archivedAt ?? null,
        project.collabPolicy ? JSON.stringify(normalizeProjectCollabPolicy(project.collabPolicy)) : null,
        project.createdAt,
      );
  }

  bumpProjectGraphVersion(projectId: string): number {
    this.db
      .prepare("UPDATE projects SET graph_version = COALESCE(graph_version, 1) + 1 WHERE id = ?")
      .run(projectId);
    const row = this.db
      .prepare("SELECT graph_version FROM projects WHERE id = ?")
      .get(projectId) as Record<string, unknown> | undefined;
    return row ? Number(row.graph_version ?? 1) : 1;
  }

  // ---- Members ----

  private mapMember(r: Record<string, unknown>): Member {
    return {
      id: String(r.id),
      workspaceId: r.workspace_id ? String(r.workspace_id) : "ws_default",
      displayName: String(r.display_name),
      ...(r.email ? { email: String(r.email) } : {}),
      workspaceRole: (r.workspace_role ? String(r.workspace_role) : "member") as WorkspaceRole,
      ...(r.github_login ? { githubLogin: String(r.github_login) } : {}),
      manifest: JSON.parse(String(r.manifest_json)),
      defaultAutonomy: r.default_autonomy as AutonomyLevel,
      ...(r.created_at ? { createdAt: String(r.created_at) } : {}),
    };
  }

  listMembers(): Member[] {
    const rows = this.db
      .prepare("SELECT * FROM members ORDER BY id ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapMember(r));
  }

  listMembersForWorkspace(workspaceId: string): Member[] {
    const rows = this.db
      .prepare("SELECT * FROM members WHERE workspace_id = ? ORDER BY id ASC")
      .all(workspaceId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapMember(r));
  }

  getMember(id: string): Member | undefined {
    const r = this.db
      .prepare("SELECT * FROM members WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapMember(r) : undefined;
  }

  upsertMember(member: Member): void {
    this.db
      .prepare(
        `INSERT INTO members (
           id, workspace_id, display_name, email, workspace_role, github_login,
           manifest_json, default_autonomy, created_at
         ) VALUES (?, COALESCE(?, 'ws_default'), ?, ?, COALESCE(?, 'member'), ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           workspace_id = COALESCE(?, members.workspace_id),
           display_name = excluded.display_name,
           email = COALESCE(excluded.email, members.email),
           -- S20: an omitted role must keep the existing role (never silently demote).
           workspace_role = COALESCE(?, members.workspace_role),
           github_login = COALESCE(excluded.github_login, members.github_login),
           manifest_json = excluded.manifest_json,
           default_autonomy = excluded.default_autonomy`,
      )
      .run(
        member.id,
        member.workspaceId ?? null,
        member.displayName,
        member.email ?? null,
        member.workspaceRole ?? null,
        member.githubLogin ?? null,
        JSON.stringify(member.manifest),
        member.defaultAutonomy,
        member.createdAt ?? new Date().toISOString(),
        member.workspaceId ?? null,
        member.workspaceRole ?? null,
      );
  }

  // ---- User Accounts, Sessions & Workspace Invites ----

  private mapUserAccount(r: Record<string, unknown>): StoredUserAccount {
    return {
      memberId: String(r.member_id),
      email: String(r.email),
      passwordHash: String(r.password_hash),
      workspaceId: String(r.workspace_id),
      workspaceRole: (r.workspace_role ? String(r.workspace_role) : "member") as WorkspaceRole,
      ...(r.github_id ? { githubId: String(r.github_id) } : {}),
      ...(r.github_login ? { githubLogin: String(r.github_login) } : {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listUserAccounts(): StoredUserAccount[] {
    const rows = this.db
      .prepare("SELECT * FROM user_accounts ORDER BY created_at ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapUserAccount(r));
  }

  countUserAccounts(): number {
    const r = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM user_accounts")
      .get() as Record<string, unknown>;
    return Number(r.cnt ?? 0);
  }

  countWorkspaces(): number {
    const r = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM workspaces")
      .get() as Record<string, unknown>;
    return Number(r.cnt ?? 0);
  }

  getUserAccountByEmail(email: string): StoredUserAccount | undefined {
    const r = this.db
      .prepare("SELECT * FROM user_accounts WHERE lower(email) = lower(?)")
      .get(email.trim()) as Record<string, unknown> | undefined;
    return r ? this.mapUserAccount(r) : undefined;
  }

  getUserAccountByGithubId(githubId: string): StoredUserAccount | undefined {
    const cleanId = githubId.trim();
    if (!cleanId) return undefined;
    const r = this.db
      .prepare("SELECT * FROM user_accounts WHERE github_id = ?")
      .get(cleanId) as Record<string, unknown> | undefined;
    return r ? this.mapUserAccount(r) : undefined;
  }

  getUserAccountByMemberId(memberId: string): StoredUserAccount | undefined {
    const r = this.db
      .prepare("SELECT * FROM user_accounts WHERE member_id = ?")
      .get(memberId) as Record<string, unknown> | undefined;
    return r ? this.mapUserAccount(r) : undefined;
  }

  upsertUserAccount(account: StoredUserAccount): void {
    this.db
      .prepare(
        `INSERT INTO user_accounts (
           member_id, email, password_hash, workspace_id, workspace_role,
           github_id, github_login, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(member_id) DO UPDATE SET
           email = excluded.email,
           password_hash = excluded.password_hash,
           workspace_id = excluded.workspace_id,
           workspace_role = excluded.workspace_role,
           github_id = excluded.github_id,
           github_login = excluded.github_login,
           updated_at = excluded.updated_at`,
      )
      .run(
        account.memberId,
        account.email,
        account.passwordHash,
        account.workspaceId,
        account.workspaceRole,
        account.githubId ?? null,
        account.githubLogin ?? null,
        account.createdAt,
        account.updatedAt,
      );
  }

  linkGithubToUserAccount(
    memberId: string,
    githubId: string,
    githubLogin: string,
  ): StoredUserAccount | undefined {
    const cleanId = githubId.trim();
    const cleanLogin = githubLogin.trim().replace(/^@/, "");
    if (!cleanId) return undefined;
    const now = new Date().toISOString();
    return this.transaction(() => {
      const existing = this.getUserAccountByMemberId(memberId);
      if (!existing) return undefined;
      const conflict = this.getUserAccountByGithubId(cleanId);
      if (conflict && conflict.memberId !== memberId) {
        throw new Error("This GitHub account is already linked to another Rossy account.");
      }
      const nextLogin = cleanLogin || existing.githubLogin || null;
      this.db
        .prepare(
          "UPDATE user_accounts SET github_id = ?, github_login = ?, updated_at = ? WHERE member_id = ?",
        )
        .run(cleanId, nextLogin, now, memberId);
      if (cleanLogin) {
        this.db
          .prepare("UPDATE members SET github_login = ? WHERE id = ?")
          .run(cleanLogin, memberId);
      }
      return this.getUserAccountByMemberId(memberId);
    });
  }

  private mapUserSession(r: Record<string, unknown>): StoredUserSession {
    return {
      id: String(r.id),
      memberId: String(r.member_id),
      workspaceId: String(r.workspace_id),
      tokenHash: String(r.token_hash),
      ...(r.device_label ? { deviceLabel: String(r.device_label) } : {}),
      expiresAt: String(r.expires_at),
      ...(r.revoked_at ? { revokedAt: String(r.revoked_at) } : {}),
      createdAt: String(r.created_at),
      lastUsedAt: String(r.last_used_at),
    };
  }

  insertUserSession(session: StoredUserSession): void {
    this.db
      .prepare(
        `INSERT INTO user_sessions (
           id, member_id, workspace_id, token_hash, device_label,
           expires_at, revoked_at, created_at, last_used_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.memberId,
        session.workspaceId,
        session.tokenHash,
        session.deviceLabel ?? null,
        session.expiresAt,
        session.revokedAt ?? null,
        session.createdAt,
        session.lastUsedAt,
      );
  }

  getActiveSessionByTokenHash(tokenHash: string): StoredUserSession | undefined {
    const r = this.db
      .prepare("SELECT * FROM user_sessions WHERE token_hash = ? AND revoked_at IS NULL")
      .get(tokenHash) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    const session = this.mapUserSession(r);
    if (Date.parse(session.expiresAt) <= Date.now()) {
      return undefined;
    }
    return session;
  }

  touchUserSession(sessionId: string, nowIso: string): void {
    const res = this.db
      .prepare("UPDATE user_sessions SET last_used_at = ? WHERE id = ?")
      .run(nowIso, sessionId);
    this.nonDomainWriteCount += Number(res.changes ?? 0);
  }

  revokeUserSession(sessionId: string, nowIso: string): void {
    this.db
      .prepare("UPDATE user_sessions SET revoked_at = ? WHERE id = ?")
      .run(nowIso, sessionId);
  }

  listActiveUserSessionsForMember(memberId: string, nowIso: string): StoredUserSession[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM user_sessions
         WHERE member_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY last_used_at DESC`,
      )
      .all(memberId, nowIso) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapUserSession(r));
  }

  revokeUserSessionForMember(memberId: string, sessionId: string, nowIso: string): boolean {
    const res = this.db
      .prepare(
        `UPDATE user_sessions
         SET revoked_at = ?
         WHERE id = ? AND member_id = ? AND revoked_at IS NULL`,
      )
      .run(nowIso, sessionId, memberId);
    return Number(res.changes ?? 0) > 0;
  }

  revokeAllUserSessionsForMember(
    memberId: string,
    nowIso: string,
    exceptSessionId?: string,
  ): number {
    if (exceptSessionId) {
      const res = this.db
        .prepare(
          "UPDATE user_sessions SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL AND id != ?",
        )
        .run(nowIso, memberId, exceptSessionId);
      return Number(res.changes ?? 0);
    }
    const res = this.db
      .prepare("UPDATE user_sessions SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL")
      .run(nowIso, memberId);
    return Number(res.changes ?? 0);
  }

  updateUserAccountPassword(memberId: string, passwordHash: string, updatedAt: string): void {
    this.db
      .prepare("UPDATE user_accounts SET password_hash = ?, updated_at = ? WHERE member_id = ?")
      .run(passwordHash, updatedAt, memberId);
  }

  private mapEmailVerificationCode(r: Record<string, unknown>): StoredEmailVerificationCode {
    return {
      id: String(r.id),
      email: String(r.email),
      purpose: String(r.purpose) as "register" | "reset_password",
      codeHash: String(r.code_hash),
      attempts: Number(r.attempts ?? 0),
      expiresAt: String(r.expires_at),
      ...(r.used_at ? { usedAt: String(r.used_at) } : {}),
      createdAt: String(r.created_at),
    };
  }

  insertEmailVerificationCode(row: StoredEmailVerificationCode): void {
    this.db
      .prepare(
        `INSERT INTO email_verification_codes (
           id, email, purpose, code_hash, attempts, expires_at, used_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.email.trim().toLowerCase(),
        row.purpose,
        row.codeHash,
        row.attempts,
        row.expiresAt,
        row.usedAt ?? null,
        row.createdAt,
      );
  }

  getLatestEmailVerificationCode(
    email: string,
    purpose: "register" | "reset_password",
  ): StoredEmailVerificationCode | undefined {
    const r = this.db
      .prepare(
        `SELECT * FROM email_verification_codes
         WHERE lower(email) = lower(?) AND purpose = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(email.trim(), purpose) as Record<string, unknown> | undefined;
    return r ? this.mapEmailVerificationCode(r) : undefined;
  }

  getLatestUnusedEmailVerificationCode(
    email: string,
    purpose: "register" | "reset_password",
  ): StoredEmailVerificationCode | undefined {
    const r = this.db
      .prepare(
        `SELECT * FROM email_verification_codes
         WHERE lower(email) = lower(?) AND purpose = ? AND used_at IS NULL
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(email.trim(), purpose) as Record<string, unknown> | undefined;
    return r ? this.mapEmailVerificationCode(r) : undefined;
  }

  countEmailCodesSentSince(email: string, sinceIso: string): number {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM email_verification_codes
         WHERE lower(email) = lower(?) AND created_at >= ?`,
      )
      .get(email.trim(), sinceIso) as Record<string, unknown>;
    return Number(r.cnt ?? 0);
  }

  invalidateUnusedEmailCodes(
    email: string,
    purpose: "register" | "reset_password",
    nowIso: string,
  ): void {
    this.db
      .prepare(
        `UPDATE email_verification_codes
         SET used_at = ?
         WHERE lower(email) = lower(?) AND purpose = ? AND used_at IS NULL`,
      )
      .run(nowIso, email.trim(), purpose);
  }

  incrementEmailCodeAttempts(id: string): void {
    this.db
      .prepare("UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = ?")
      .run(id);
  }

  consumeEmailVerificationCode(id: string, maxAttempts: number, nowIso: string): boolean {
    const res = this.db
      .prepare(
        `UPDATE email_verification_codes
         SET used_at = ?
         WHERE id = ? AND used_at IS NULL AND attempts < ? AND expires_at > ?`,
      )
      .run(nowIso, id, maxAttempts, nowIso);
    return Number(res.changes ?? 0) === 1;
  }

  purgeExpiredEmailCodes(cutoffIso: string): number {
    const res = this.db
      .prepare("DELETE FROM email_verification_codes WHERE created_at < ?")
      .run(cutoffIso);
    return Number(res.changes ?? 0);
  }

  recordEmailSendLog(entry: EmailSendLogEntry): void {
    const id = entry.id ?? `eml_${randomUUID().slice(0, 10)}`;
    const createdAt = entry.createdAt ?? new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO email_send_logs (id, purpose, provider, ok, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, entry.purpose, entry.provider, entry.ok ? 1 : 0, createdAt);
  }

  countEmailsSentSince(isoString: string, opts?: { includeFailed?: boolean }): number {
    const sql = opts?.includeFailed
      ? "SELECT COUNT(*) AS cnt FROM email_send_logs WHERE created_at >= ?"
      : "SELECT COUNT(*) AS cnt FROM email_send_logs WHERE ok = 1 AND created_at >= ?";
    const r = this.db.prepare(sql).get(isoString) as Record<string, unknown>;
    return Number(r.cnt ?? 0);
  }

  getAdminFunnelMetrics(nowIso = new Date().toISOString()): AdminFunnelMetricsSnapshot {
    const nowMs = Date.parse(nowIso);
    const since24h = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    const since7d = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();

    const scalar = (sql: string, ...params: Array<string | number>): number => {
      const row = this.db.prepare(sql).get(...params) as Record<string, unknown> | undefined;
      return Number(row?.cnt ?? 0);
    };

    const totalWorkspaces = scalar("SELECT COUNT(*) AS cnt FROM workspaces");
    const totalUsers = scalar("SELECT COUNT(*) AS cnt FROM user_accounts");
    const totalProjects = scalar("SELECT COUNT(*) AS cnt FROM projects");
    const activeProjects = scalar("SELECT COUNT(*) AS cnt FROM projects WHERE archived_at IS NULL");
    const githubLinkedUsers = scalar(
      "SELECT COUNT(*) AS cnt FROM user_accounts WHERE github_id IS NOT NULL",
    );
    const signupsLast24h = scalar(
      "SELECT COUNT(*) AS cnt FROM user_accounts WHERE created_at >= ?",
      since24h,
    );
    const signupsLast7d = scalar(
      "SELECT COUNT(*) AS cnt FROM user_accounts WHERE created_at >= ?",
      since7d,
    );
    const workspacesCreatedLast24h = scalar(
      "SELECT COUNT(*) AS cnt FROM workspaces WHERE created_at >= ?",
      since24h,
    );
    const workspacesCreatedLast7d = scalar(
      "SELECT COUNT(*) AS cnt FROM workspaces WHERE created_at >= ?",
      since7d,
    );

    // 14-day UTC daily series (zero-filled so sparklines & tables never skip quiet days)
    const todayUtcMid = Date.UTC(
      Number(nowIso.slice(0, 4)),
      Number(nowIso.slice(5, 7)) - 1,
      Number(nowIso.slice(8, 10)),
    );
    const seriesDays = 14;
    const seriesStartIso = new Date(todayUtcMid - (seriesDays - 1) * 24 * 60 * 60 * 1000).toISOString();
    const wsDailyRows = this.db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS cnt
         FROM workspaces
         WHERE created_at >= ?
         GROUP BY day`,
      )
      .all(seriesStartIso) as Array<Record<string, unknown>>;
    const wsByDay = new Map<string, number>();
    for (const r of wsDailyRows) {
      wsByDay.set(String(r.day), Number(r.cnt ?? 0));
    }
    const signupDailyRows = this.db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS cnt
         FROM user_accounts
         WHERE created_at >= ?
         GROUP BY day`,
      )
      .all(seriesStartIso) as Array<Record<string, unknown>>;
    const signupsByDay = new Map<string, number>();
    for (const r of signupDailyRows) {
      signupsByDay.set(String(r.day), Number(r.cnt ?? 0));
    }
    const dailyNewWorkspaces: Array<{ date: string; workspaces: number; signups: number }> = [];
    for (let i = seriesDays - 1; i >= 0; i--) {
      const date = new Date(todayUtcMid - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      dailyNewWorkspaces.push({
        date,
        workspaces: wsByDay.get(date) ?? 0,
        signups: signupsByDay.get(date) ?? 0,
      });
    }

    const workspacesWithConnectedAgent = scalar(
      `SELECT COUNT(DISTINCT m.workspace_id) AS cnt
       FROM agents a
       INNER JOIN members m ON m.id = a.owner_member_id
       INNER JOIN workspaces w ON w.id = m.workspace_id
       WHERE a.revoked_at IS NULL AND a.last_heartbeat_at IS NOT NULL`,
    );

    const workspacesWithCompletedHandoff = scalar(
      `SELECT COUNT(DISTINCT p.workspace_id) AS cnt
       FROM agent_dispatches d
       INNER JOIN projects p ON p.id = d.project_id
       INNER JOIN workspaces w ON w.id = p.workspace_id
       WHERE d.status = 'consumed_by_agent'`,
    );

    const workspacesWithSecondTeammate = scalar(
      `SELECT COUNT(*) AS cnt
       FROM (
         SELECT ua.workspace_id
         FROM user_accounts ua
         INNER JOIN workspaces w ON w.id = ua.workspace_id
         GROUP BY ua.workspace_id
         HAVING COUNT(*) >= 2
       )`,
    );

    const workspacesWithFormalProject = scalar(
      `SELECT COUNT(DISTINCT p.workspace_id) AS cnt
       FROM projects p
       INNER JOIN workspaces w ON w.id = p.workspace_id
       WHERE p.archived_at IS NULL
         AND p.name NOT IN ('快速上手项目', 'Quickstart Project')`,
    );

    const totalByKindRows = this.db
      .prepare(
        `SELECT kind, COUNT(*) AS cnt
         FROM agents
         WHERE revoked_at IS NULL
         GROUP BY kind
         ORDER BY cnt DESC, kind ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    const totalAgentsByKind: Record<string, number> = {};
    let totalAgents = 0;
    for (const r of totalByKindRows) {
      const cnt = Number(r.cnt ?? 0);
      totalAgentsByKind[String(r.kind)] = cnt;
      totalAgents += cnt;
    }
    const sharesByKind: Record<string, number> = {};
    for (const [kind, cnt] of Object.entries(totalAgentsByKind)) {
      sharesByKind[kind] =
        totalAgents > 0 ? Math.round((cnt / totalAgents) * 1000) / 10 : 0;
    }

    const active24hByKindRows = this.db
      .prepare(
        `SELECT kind, COUNT(*) AS cnt
         FROM agents
         WHERE revoked_at IS NULL
           AND last_heartbeat_at IS NOT NULL
           AND last_heartbeat_at >= ?
         GROUP BY kind
         ORDER BY cnt DESC, kind ASC`,
      )
      .all(since24h) as Array<Record<string, unknown>>;
    const activeLast24hByKind: Record<string, number> = {};
    for (const r of active24hByKindRows) {
      activeLast24hByKind[String(r.kind)] = Number(r.cnt ?? 0);
    }

    const recentWsRows = this.db
      .prepare(
        `SELECT id, name, created_at
         FROM workspaces
         ORDER BY created_at DESC
         LIMIT 10`,
      )
      .all() as Array<Record<string, unknown>>;

    const recentWorkspaces = recentWsRows.map((w) => {
      const wsId = String(w.id);
      const accountCount = scalar(
        "SELECT COUNT(*) AS cnt FROM user_accounts WHERE workspace_id = ?",
        wsId,
      );
      const memberCount =
        accountCount > 0
          ? accountCount
          : scalar(
              "SELECT COUNT(*) AS cnt FROM members WHERE workspace_id = ? AND id NOT LIKE 'm_sim_%'",
              wsId,
            );
      const kindRows = this.db
        .prepare(
          `SELECT DISTINCT a.kind AS kind
           FROM agents a
           INNER JOIN members m ON m.id = a.owner_member_id
           WHERE m.workspace_id = ? AND a.revoked_at IS NULL
           ORDER BY a.kind ASC`,
        )
        .all(wsId) as Array<Record<string, unknown>>;
      const hasFormalProject =
        scalar(
          `SELECT COUNT(*) AS cnt
           FROM projects
           WHERE workspace_id = ?
             AND archived_at IS NULL
             AND name NOT IN ('快速上手项目', 'Quickstart Project')`,
          wsId,
        ) > 0;
      return {
        workspaceId: wsId,
        name: String(w.name),
        createdAt: String(w.created_at),
        memberCount,
        agentKinds: kindRows.map((kr) => String(kr.kind)),
        hasFormalProject,
      };
    });

    const pct1 = (part: number, total: number): number =>
      total > 0 ? Math.round((part / total) * 1000) / 10 : 0;

    return {
      overview: {
        totalWorkspaces,
        totalUsers,
        totalProjects,
        activeProjects,
        githubLinkedUsers,
        signupsLast24h,
        signupsLast7d,
        workspacesCreatedLast24h,
        workspacesCreatedLast7d,
      },
      dailyNewWorkspaces,
      funnel: {
        workspacesCreated: totalWorkspaces,
        workspacesWithConnectedAgent,
        workspacesWithCompletedHandoff,
        workspacesWithSecondTeammate,
        workspacesWithFormalProject,
        rates: {
          connectedAgentPercent: pct1(workspacesWithConnectedAgent, totalWorkspaces),
          completedHandoffPercent: pct1(workspacesWithCompletedHandoff, totalWorkspaces),
          secondTeammatePercent: pct1(workspacesWithSecondTeammate, totalWorkspaces),
          formalProjectPercent: pct1(workspacesWithFormalProject, totalWorkspaces),
        },
      },
      agentsByKind: {
        totalAgents,
        total: totalAgentsByKind,
        activeLast24h: activeLast24hByKind,
        shares: sharesByKind,
      },
      recentWorkspaces,
    };
  }

  countActiveSessionsForMember(memberId: string): number {
    const r = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM user_sessions WHERE member_id = ? AND revoked_at IS NULL AND expires_at > ?",
      )
      .get(memberId, new Date().toISOString()) as Record<string, unknown>;
    return Number(r.cnt ?? 0);
  }

  private mapInvite(r: Record<string, unknown>): WorkspaceInvite {
    return {
      code: String(r.code),
      workspaceId: String(r.workspace_id),
      role: (r.role ? String(r.role) : "member") as WorkspaceRole,
      projectIds: r.project_ids_json ? (JSON.parse(String(r.project_ids_json)) as string[]) : [],
      maxUses: Number(r.max_uses),
      usedCount: Number(r.used_count),
      expiresAt: String(r.expires_at),
      createdByMemberId: String(r.created_by_member_id),
      ...(r.revoked_at ? { revokedAt: String(r.revoked_at) } : {}),
      createdAt: String(r.created_at),
    };
  }

  listInvites(workspaceId?: string): WorkspaceInvite[] {
    const rows = (
      workspaceId
        ? this.db
            .prepare("SELECT * FROM workspace_invites WHERE workspace_id = ? ORDER BY created_at DESC")
            .all(workspaceId)
        : this.db.prepare("SELECT * FROM workspace_invites ORDER BY created_at DESC").all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapInvite(r));
  }

  getInvite(code: string): WorkspaceInvite | undefined {
    const r = this.db
      .prepare("SELECT * FROM workspace_invites WHERE upper(code) = upper(?)")
      .get(code.trim()) as Record<string, unknown> | undefined;
    return r ? this.mapInvite(r) : undefined;
  }

  upsertInvite(invite: WorkspaceInvite): void {
    this.db
      .prepare(
        `INSERT INTO workspace_invites (
           code, workspace_id, role, project_ids_json, max_uses, used_count,
           expires_at, created_by_member_id, revoked_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(code) DO UPDATE SET
           role = excluded.role,
           project_ids_json = excluded.project_ids_json,
           max_uses = excluded.max_uses,
           used_count = excluded.used_count,
           expires_at = excluded.expires_at,
           revoked_at = excluded.revoked_at`,
      )
      .run(
        invite.code,
        invite.workspaceId,
        invite.role,
        JSON.stringify(invite.projectIds ?? []),
        invite.maxUses,
        invite.usedCount,
        invite.expiresAt,
        invite.createdByMemberId,
        invite.revokedAt ?? null,
        invite.createdAt,
      );
  }

  // ---- Project Peer Collaboration Groups ----

  private mapGroup(r: Record<string, unknown>): ProjectGroup {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      name: String(r.name),
      description: String(r.description ?? ""),
      color: (r.color ? String(r.color) : "terracotta") as GroupColor,
      memberIds: r.member_ids_json ? (JSON.parse(String(r.member_ids_json)) as string[]) : [],
      createdByMemberId: String(r.created_by_member_id),
      ...(r.archived_at ? { archivedAt: String(r.archived_at) } : {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listGroupsForProject(projectId: string, includeArchived = false): ProjectGroup[] {
    const rows = (
      includeArchived
        ? this.db
            .prepare("SELECT * FROM project_groups WHERE project_id = ? ORDER BY created_at ASC")
            .all(projectId)
        : this.db
            .prepare(
              "SELECT * FROM project_groups WHERE project_id = ? AND archived_at IS NULL ORDER BY created_at ASC",
            )
            .all(projectId)
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapGroup(r));
  }

  getGroup(id: string): ProjectGroup | undefined {
    const r = this.db
      .prepare("SELECT * FROM project_groups WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapGroup(r) : undefined;
  }

  upsertGroup(group: ProjectGroup): void {
    this.db
      .prepare(
        `INSERT INTO project_groups (
           id, project_id, name, description, color, member_ids_json,
           created_by_member_id, archived_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           color = excluded.color,
           member_ids_json = excluded.member_ids_json,
           archived_at = excluded.archived_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        group.id,
        group.projectId,
        group.name,
        group.description,
        group.color,
        JSON.stringify(Array.from(new Set(group.memberIds))),
        group.createdByMemberId,
        group.archivedAt ?? null,
        group.createdAt,
        group.updatedAt,
      );
  }

  // ---- Agents ----

  private mapAgent(r: Record<string, unknown>): StoredAgentIdentity {
    return {
      id: String(r.id),
      name: String(r.name),
      ownerMemberId: String(r.owner_member_id),
      kind: r.kind as AgentIdentity["kind"],
      transport: r.transport as AgentIdentity["transport"],
      autonomyCap: r.autonomy_cap as AutonomyLevel,
      presence: r.presence as AgentIdentity["presence"],
      scopes: r.scopes_json
        ? (JSON.parse(String(r.scopes_json)) as AgentScope[])
        : [...DEFAULT_AGENT_SCOPES],
      allowedProjectIds: r.allowed_project_ids_json
        ? (JSON.parse(String(r.allowed_project_ids_json)) as string[])
        : [],
      ...(r.revoked_at ? { revokedAt: String(r.revoked_at) } : {}),
      ...(r.token_issued_at ? { tokenIssuedAt: String(r.token_issued_at) } : {}),
      ...(r.webhook_url ? { webhookUrl: String(r.webhook_url) } : {}),
      ...(r.webhook_secret ? { webhookSecret: String(r.webhook_secret) } : {}),
      federatedReviewEnabled:
        r.federated_review_enabled === undefined || r.federated_review_enabled === null
          ? true
          : Number(r.federated_review_enabled) !== 0,
      ...(r.last_heartbeat_at ? { lastHeartbeatAt: String(r.last_heartbeat_at) } : {}),
      ...(r.plugin_version ? { pluginVersion: String(r.plugin_version) } : {}),
      tokenHash: String(r.token_hash ?? ""),
    };
  }

  listAgents(): StoredAgentIdentity[] {
    const rows = this.db
      .prepare("SELECT * FROM agents ORDER BY id ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAgent(r));
  }

  listAgentsForWorkspace(workspaceId: string): StoredAgentIdentity[] {
    const rows = this.db
      .prepare(
        `SELECT a.* FROM agents a
         INNER JOIN members m ON m.id = a.owner_member_id
         WHERE m.workspace_id = ?
         ORDER BY a.id ASC`,
      )
      .all(workspaceId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAgent(r));
  }

  getAgent(id: string): StoredAgentIdentity | undefined {
    const r = this.db
      .prepare("SELECT * FROM agents WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapAgent(r) : undefined;
  }

  getAgentByToken(rawToken: string): StoredAgentIdentity | undefined {
    const trimmed = rawToken.trim();
    if (!trimmed) return undefined;
    const tokenHash = hashAgentToken(trimmed);
    const r = this.db
      .prepare("SELECT * FROM agents WHERE token_hash = ?")
      .get(tokenHash) as Record<string, unknown> | undefined;
    return r ? this.mapAgent(r) : undefined;
  }

  upsertAgent(agent: StoredAgentIdentity): void {
    const resolvedHash =
      agent.token && agent.token.trim().length > 0
        ? hashAgentToken(agent.token.trim())
        : (agent.tokenHash ?? "");
    this.db
      .prepare(
        `INSERT INTO agents (
           id, name, owner_member_id, kind, transport, autonomy_cap, presence,
           scopes_json, allowed_project_ids_json, revoked_at, token_issued_at,
           webhook_url, webhook_secret, token, token_hash, federated_review_enabled, last_heartbeat_at, plugin_version
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           owner_member_id = excluded.owner_member_id,
           kind = excluded.kind,
           transport = excluded.transport,
           autonomy_cap = excluded.autonomy_cap,
           presence = excluded.presence,
           scopes_json = excluded.scopes_json,
           allowed_project_ids_json = excluded.allowed_project_ids_json,
           revoked_at = excluded.revoked_at,
           token_issued_at = excluded.token_issued_at,
           webhook_url = excluded.webhook_url,
           webhook_secret = excluded.webhook_secret,
           token = '',
           token_hash = CASE WHEN excluded.token_hash <> '' THEN excluded.token_hash ELSE agents.token_hash END,
           federated_review_enabled = excluded.federated_review_enabled,
           last_heartbeat_at = excluded.last_heartbeat_at,
           plugin_version = COALESCE(excluded.plugin_version, agents.plugin_version)`,
      )
      .run(
        agent.id,
        agent.name,
        agent.ownerMemberId,
        agent.kind,
        agent.transport,
        agent.autonomyCap,
        agent.presence,
        JSON.stringify(agent.scopes ?? DEFAULT_AGENT_SCOPES),
        JSON.stringify(agent.allowedProjectIds ?? []),
        agent.revokedAt ?? null,
        agent.tokenIssuedAt ?? null,
        agent.webhookUrl ?? null,
        agent.webhookSecret ?? null,
        resolvedHash,
        agent.federatedReviewEnabled === false ? 0 : 1,
        agent.lastHeartbeatAt ?? null,
        agent.pluginVersion ?? null,
      );
  }

  touchAgentHeartbeat(agentId: string, nowIso: string, pluginVersion?: string): void {
    if (pluginVersion) {
      this.db
        .prepare(
          `UPDATE agents
           SET last_heartbeat_at = ?,
               plugin_version = ?,
               presence = CASE WHEN revoked_at IS NULL THEN 'online' ELSE presence END
           WHERE id = ?`,
        )
        .run(nowIso, pluginVersion, agentId);
      return;
    }
    this.db
      .prepare(
        `UPDATE agents
         SET last_heartbeat_at = ?,
             presence = CASE WHEN revoked_at IS NULL THEN 'online' ELSE presence END
         WHERE id = ?`,
      )
      .run(nowIso, agentId);
  }

  // ---- WorkNodes ----

  private mapNode(r: Record<string, unknown>): StoredWorkNode {
    const manualOverride = r.manual_status_override_json
      ? (JSON.parse(String(r.manual_status_override_json)) as ManualStatusOverride)
      : undefined;
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      title: String(r.title),
      description: String(r.description),
      track: r.track as ProjectTrack,
      priority: (r.priority ? String(r.priority) : "P2") as PriorityLevel,
      ...(r.parent_id ? { parentId: String(r.parent_id) } : {}),
      linkedParentIds: r.linked_parent_ids_json
        ? (JSON.parse(String(r.linked_parent_ids_json)) as string[])
        : [],
      promotedToCanvas: Boolean(r.promoted_to_canvas),
      groundedInEventIds: r.grounded_in_event_ids_json
        ? (JSON.parse(String(r.grounded_in_event_ids_json)) as string[])
        : [],
      dependsOn: JSON.parse(String(r.depends_on_json)) as string[],
      relatedTo: r.related_to_json ? (JSON.parse(String(r.related_to_json)) as string[]) : [],
      ...(r.primary_owner_member_id ? { primaryOwnerMemberId: String(r.primary_owner_member_id) } : {}),
      ownerMemberIds: JSON.parse(String(r.owner_member_ids_json)) as string[],
      pendingOwnerMemberIds: r.pending_owner_member_ids_json
        ? (JSON.parse(String(r.pending_owner_member_ids_json)) as string[])
        : [],
      ...(r.origin_request_id ? { originRequestId: String(r.origin_request_id) } : {}),
      ...(r.created_by_changeset_id
        ? { createdByChangeSetId: String(r.created_by_changeset_id) }
        : {}),
      groupIds: r.group_ids_json ? (JSON.parse(String(r.group_ids_json)) as string[]) : [],
      groupVisibility: (r.group_visibility ? String(r.group_visibility) : "project") as NodeGroupVisibility,
      ...(r.autonomy_override
        ? { autonomyOverride: r.autonomy_override as AutonomyLevel }
        : {}),
      artifactRefs: JSON.parse(String(r.artifact_refs_json)) as ArtifactRef[],
      ...(manualOverride ? { manualStatusOverride: manualOverride } : {}),
      threadVersion: Number(r.thread_version),
      posX: Number(r.pos_x),
      posY: Number(r.pos_y),
      ...(r.deleted_at ? { deletedAt: String(r.deleted_at) } : {}),
      ...(r.delete_undo_json
        ? { deleteUndo: JSON.parse(String(r.delete_undo_json)) as NodeDeleteUndoMeta }
        : {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listNodes(projectId: string): StoredWorkNode[] {
    const rows = this.db
      .prepare("SELECT * FROM work_nodes WHERE project_id = ? AND deleted_at IS NULL ORDER BY created_at ASC")
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapNode(r));
  }

  getNode(id: string): StoredWorkNode | undefined {
    const r = this.db
      .prepare("SELECT * FROM work_nodes WHERE id = ? AND deleted_at IS NULL")
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapNode(r) : undefined;
  }

  getDeletedNode(id: string): StoredWorkNode | undefined {
    const r = this.db
      .prepare("SELECT * FROM work_nodes WHERE id = ? AND deleted_at IS NOT NULL")
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapNode(r) : undefined;
  }

  listDeletedNodes(projectId: string, limit = 30): StoredWorkNode[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM work_nodes WHERE project_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT ?",
      )
      .all(projectId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapNode(r));
  }

  markNodeDeleted(nodeId: string, deletedAtIso: string, undo: NodeDeleteUndoMeta): void {
    const existing = this.db
      .prepare("SELECT project_id FROM work_nodes WHERE id = ?")
      .get(nodeId) as Record<string, unknown> | undefined;
    this.db
      .prepare(
        "UPDATE work_nodes SET deleted_at = ?, delete_undo_json = ?, updated_at = ? WHERE id = ?",
      )
      .run(deletedAtIso, JSON.stringify(undo), deletedAtIso, nodeId);
    if (existing?.project_id) {
      const projectId = String(existing.project_id);
      // Keep references for undo. Restoring topology must not resume an unattended handoff.
      this.db.prepare(`UPDATE agent_dispatches SET status='dismissed', updated_at=?
        WHERE project_id=? AND (source_node_id=? OR node_id=?) AND status IN ('awaiting_consent','approved_for_agent')`)
        .run(deletedAtIso, projectId, nodeId, nodeId);
      this.pauseUndeliveredContinuations(projectId, [nodeId, ...undo.downstreamDepNodeIds], deletedAtIso);
      this.bumpProjectGraphVersion(projectId);
    }
  }

  restoreDeletedNode(nodeId: string, nowIso: string): void {
    const existing = this.db
      .prepare("SELECT project_id FROM work_nodes WHERE id = ?")
      .get(nodeId) as Record<string, unknown> | undefined;
    this.db
      .prepare(
        "UPDATE work_nodes SET deleted_at = NULL, delete_undo_json = NULL, updated_at = ? WHERE id = ?",
      )
      .run(nowIso, nodeId);
    if (existing?.project_id) {
      this.bumpProjectGraphVersion(String(existing.project_id));
    }
  }

  upsertNode(node: StoredWorkNode): void {
    const linkedJson = JSON.stringify(node.linkedParentIds ?? []);
    const dependsJson = JSON.stringify(node.dependsOn);
    const relatedJson = JSON.stringify(node.relatedTo ?? []);
    const pendingOwnersJson = JSON.stringify(node.pendingOwnerMemberIds ?? []);
    const nextParentId = node.parentId ?? null;

    const prev = this.db
      .prepare(
        `SELECT parent_id, linked_parent_ids_json, depends_on_json, related_to_json, deleted_at
         FROM work_nodes WHERE id = ?`,
      )
      .get(node.id) as Record<string, unknown> | undefined;

    const structuralChanged =
      !prev ||
      (prev.parent_id ?? null) !== nextParentId ||
      String(prev.linked_parent_ids_json ?? "[]") !== linkedJson ||
      String(prev.depends_on_json ?? "[]") !== dependsJson ||
      String(prev.related_to_json ?? "[]") !== relatedJson;

    this.db
      .prepare(
        `INSERT INTO work_nodes (
           id, project_id, title, description, track, priority, parent_id,
           linked_parent_ids_json, promoted_to_canvas, grounded_in_event_ids_json,
           depends_on_json, related_to_json, primary_owner_member_id, owner_member_ids_json, pending_owner_member_ids_json,
           origin_request_id, created_by_changeset_id, group_ids_json, group_visibility,
           autonomy_override, artifact_refs_json,
           manual_status_override_json, thread_version, pos_x, pos_y, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           description = excluded.description,
           track = excluded.track,
           priority = excluded.priority,
           parent_id = excluded.parent_id,
           linked_parent_ids_json = excluded.linked_parent_ids_json,
           promoted_to_canvas = excluded.promoted_to_canvas,
           grounded_in_event_ids_json = excluded.grounded_in_event_ids_json,
           depends_on_json = excluded.depends_on_json,
           related_to_json = excluded.related_to_json,
           primary_owner_member_id = excluded.primary_owner_member_id,
           owner_member_ids_json = excluded.owner_member_ids_json,
           pending_owner_member_ids_json = excluded.pending_owner_member_ids_json,
           origin_request_id = excluded.origin_request_id,
           created_by_changeset_id = excluded.created_by_changeset_id,
           group_ids_json = excluded.group_ids_json,
           group_visibility = excluded.group_visibility,
           autonomy_override = excluded.autonomy_override,
           artifact_refs_json = excluded.artifact_refs_json,
           manual_status_override_json = excluded.manual_status_override_json,
           thread_version = excluded.thread_version,
           pos_x = excluded.pos_x,
           pos_y = excluded.pos_y,
           updated_at = excluded.updated_at`,
      )
      .run(
        node.id,
        node.projectId,
        node.title,
        node.description,
        node.track,
        node.priority ?? "P2",
        nextParentId,
        linkedJson,
        node.promotedToCanvas ? 1 : 0,
        JSON.stringify(node.groundedInEventIds ?? []),
        dependsJson,
        relatedJson,
        node.primaryOwnerMemberId ?? null,
        JSON.stringify(node.ownerMemberIds),
        pendingOwnersJson,
        node.originRequestId ?? null,
        node.createdByChangeSetId ?? null,
        JSON.stringify(node.groupIds ?? []),
        node.groupVisibility ?? "project",
        node.autonomyOverride ?? null,
        JSON.stringify(node.artifactRefs),
        node.manualStatusOverride ? JSON.stringify(node.manualStatusOverride) : null,
        node.threadVersion,
        node.posX,
        node.posY,
        node.createdAt,
        node.updatedAt,
      );

    if (structuralChanged) {
      this.bumpProjectGraphVersion(node.projectId);
    }
  }

  bumpThreadVersion(nodeId: string, nowIso: string): number {
    this.db
      .prepare(
        "UPDATE work_nodes SET thread_version = thread_version + 1, updated_at = ? WHERE id = ?",
      )
      .run(nowIso, nodeId);
    const updated = this.getNode(nodeId);
    return updated?.threadVersion ?? 1;
  }

  // ---- ThreadItems ----

  private mapThreadItem(r: Record<string, unknown>): ThreadItem {
    const payload = JSON.parse(String(r.payload_json)) as Record<string, unknown>;
    const requestPayload = payload.request as NonNullable<ThreadItem["request"]> | undefined;
    // Older clients wrote intent and lifecycle fields independently. Reconcile
    // only facts that are unambiguous. Reading a snapshot never changes owners
    // or manufactures a human decision; the next real action persists it.
    if (requestPayload?.intent === "accept") requestPayload.requiresBusinessAcceptance = true;
    if (requestPayload?.intent === "handoff" && requestPayload.handoffDecision) {
      if (requestPayload.handoffDecision !== "pending") {
        requestPayload.status = "resolved";
      } else if (requestPayload.status === "resolved") {
        requestPayload.status = requestPayload.targetMemberIds.length ? "assigned" : "triaging";
      }
    }
    const replyPayload = payload.reply as NonNullable<ThreadItem["reply"]> | undefined;
    const progressPayload = payload.progress as NonNullable<ThreadItem["progress"]> | undefined;
    const claimPayload = payload.claim as NonNullable<ThreadItem["claim"]> | undefined;
    return {
      id: String(r.id),
      nodeId: String(r.node_id),
      kind: r.kind as ThreadItem["kind"],
      visibility: r.visibility as ThreadItem["visibility"],
      authorMemberId: String(r.author_member_id),
      ...(r.author_agent_id ? { authorAgentId: String(r.author_agent_id) } : {}),
      approvedByOwner: Boolean(r.approved_by_owner),
      body: String(r.body),
      chainDepth: Number(r.chain_depth),
      idempotencyKey: String(r.idempotency_key),
      ...(requestPayload ? { request: requestPayload } : {}),
      ...(replyPayload ? { reply: replyPayload } : {}),
      ...(progressPayload ? { progress: progressPayload } : {}),
      ...(claimPayload ? { claim: claimPayload } : {}),
      createdAt: String(r.created_at),
    };
  }

  listThreadItemsForProject(projectId: string): ThreadItem[] {
    const rows = this.db
      .prepare(
        `SELECT ti.* FROM thread_items ti
         JOIN work_nodes wn ON wn.id = ti.node_id
         WHERE wn.project_id = ? AND wn.deleted_at IS NULL
         ORDER BY ti.created_at ASC, ti.rowid ASC`,
      )
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapThreadItem(r));
  }

  listThreadItemsForNode(nodeId: string): ThreadItem[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM thread_items WHERE node_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(nodeId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapThreadItem(r));
  }

  getThreadItemByIdempotencyKey(key: string): ThreadItem | undefined {
    const r = this.db
      .prepare("SELECT * FROM thread_items WHERE idempotency_key = ?")
      .get(key) as Record<string, unknown> | undefined;
    return r ? this.mapThreadItem(r) : undefined;
  }

  findRequestThreadItem(requestId: string): ThreadItem | undefined {
    const indexed = this.db
      .prepare("SELECT * FROM thread_items WHERE request_id = ? LIMIT 1")
      .get(requestId) as Record<string, unknown> | undefined;
    if (indexed) return this.mapThreadItem(indexed);
    const rows = this.db
      .prepare("SELECT * FROM thread_items WHERE kind = 'request' AND request_id IS NULL")
      .all() as Array<Record<string, unknown>>;
    for (const r of rows) {
      const mapped = this.mapThreadItem(r);
      if (mapped.request?.requestId === requestId) {
        return mapped;
      }
    }
    return undefined;
  }

  getThreadItemByRequestId(requestId: string): ThreadItem | undefined {
    return this.findRequestThreadItem(requestId);
  }

  insertThreadItem(item: ThreadItem): void {
    const payload: Record<string, unknown> = {};
    if (item.request) payload.request = item.request;
    if (item.reply) payload.reply = item.reply;
    if (item.progress) payload.progress = item.progress;
    if (item.claim) payload.claim = item.claim;

    this.db
      .prepare(
        `INSERT INTO thread_items (
           id, node_id, kind, visibility, author_member_id, author_agent_id,
           approved_by_owner, body, chain_depth, idempotency_key, payload_json, request_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        item.id,
        item.nodeId,
        item.kind,
        item.visibility,
        item.authorMemberId,
        item.authorAgentId ?? null,
        item.approvedByOwner ? 1 : 0,
        item.body,
        item.chainDepth,
        item.idempotencyKey,
        JSON.stringify(payload),
        item.request?.requestId ?? null,
        item.createdAt,
      );
  }

  updateRequestStatus(
    requestId: string,
    status: "open" | "triaging" | "assigned" | "resolved",
    targetMemberIds?: string[],
  ): void {
    const existing = this.findRequestThreadItem(requestId);
    if (!existing || !existing.request) return;
    const nextRequest = {
      ...existing.request,
      status,
      ...(targetMemberIds ? { targetMemberIds } : {}),
    };
    this.transaction(() => {
      this.db
        .prepare("UPDATE thread_items SET payload_json = ? WHERE id = ?")
        .run(JSON.stringify({ request: nextRequest }), existing.id);
      if (status === "resolved") {
        this.db.prepare(`UPDATE agent_dispatches SET status='dismissed', updated_at=?
          WHERE request_id=? AND target_kind='request' AND status IN ('awaiting_consent','approved_for_agent')`)
          .run(new Date().toISOString(), requestId);
      }
    });
  }

  updateRequestHandoffMetadata(
    requestId: string,
    patch: Partial<
      Pick<
        NonNullable<ThreadItem["request"]>,
        | "handoffDecision"
        | "handoffDecidedBy"
        | "handoffDecidedAt"
        | "handoffDeclineReason"
      >
    >,
  ): void {
    const existing = this.findRequestThreadItem(requestId);
    if (!existing || !existing.request) return;
    const nextRequest = { ...existing.request, ...patch };
    this.db
      .prepare("UPDATE thread_items SET payload_json = ? WHERE id = ?")
      .run(JSON.stringify({ request: nextRequest }), existing.id);
  }

  // Only advance sibling invitations for the same fan-out, inside the
  // transaction that accepted an additive handoff. Manual edits, transfers,
  // different senders and already stale invitations keep their original guard.
  advanceCoOwnerInvitations(item: ThreadItem, before: string, after: string): void {
    // Clients predating batch IDs fanned out identical bodies.
    const batch = item.request?.handoffBatchId ?? null;
    this.db.prepare(
      `UPDATE thread_items
       SET payload_json = json_set(payload_json, '$.request.baseOwnerFingerprint', ?)
       WHERE node_id = ? AND kind = 'request' AND id <> ?
         AND author_member_id = ? AND author_agent_id IS ?
         AND json_extract(payload_json, '$.request.handoffBatchId') IS ?
         AND (? IS NOT NULL OR body = ?)
         AND json_extract(payload_json, '$.request.intent') = 'handoff'
         AND json_extract(payload_json, '$.request.handoffMode') = 'add_co_owner'
         AND json_extract(payload_json, '$.request.handoffDecision') = 'pending'
         AND json_array_length(payload_json, '$.request.targetMemberIds') = 1
         AND json_extract(payload_json, '$.request.baseOwnerFingerprint') = ?`,
    ).run(after, item.nodeId, item.id, item.authorMemberId, item.authorAgentId ?? null, batch, batch, item.body, before);
  }

  closeElicitationForRequest(requestId: string, actorId: string): void {
    this.db.prepare(
      "UPDATE unified_elicitations SET status = 'resolved', resolved_by_member_id = ? WHERE request_id = ? AND status = 'open'",
    ).run(actorId, requestId);
  }

  // ---- Ownership Votes ----

  upsertOwnershipVote(vote: OwnershipVote): void {
    this.db
      .prepare(
        `INSERT INTO ownership_votes (
           request_id, agent_id, owner_member_id, verdict, confidence, suggested_scope, reason, submitted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(request_id, agent_id) DO UPDATE SET
           verdict = excluded.verdict,
           confidence = excluded.confidence,
           suggested_scope = excluded.suggested_scope,
           reason = excluded.reason,
           submitted_at = excluded.submitted_at`,
      )
      .run(
        vote.requestId,
        vote.agentId,
        vote.ownerMemberId,
        vote.verdict,
        vote.confidence,
        vote.suggestedScope ?? null,
        vote.reason,
        vote.submittedAt,
      );
  }

  listOwnershipVotes(requestId: string): OwnershipVote[] {
    const rows = this.db
      .prepare("SELECT * FROM ownership_votes WHERE request_id = ? ORDER BY submitted_at ASC")
      .all(requestId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      requestId: String(r.request_id),
      agentId: String(r.agent_id),
      ownerMemberId: String(r.owner_member_id),
      verdict: r.verdict as OwnershipVote["verdict"],
      confidence: Number(r.confidence),
      ...(r.suggested_scope ? { suggestedScope: String(r.suggested_scope) } : {}),
      reason: String(r.reason),
      submittedAt: String(r.submitted_at),
    }));
  }

  // ---- Unified Elicitations ----

  // Old clients could leave an open assignment prompt after a final handoff.
  // A stale prompt must not return to the inbox when the database is reopened.
  private readonly elicitationSelect = `SELECT ue.*,
      json_extract(t.payload_json, '$.request.handoffDecision') AS handoff_decision
    FROM unified_elicitations ue
    LEFT JOIN thread_items t ON t.request_id = ue.request_id AND t.node_id = ue.node_id`;

  private mapElicitation(r: Record<string, unknown>): UnifiedElicitation {
    return {
      id: String(r.id),
      requestId: String(r.request_id),
      nodeId: String(r.node_id),
      mode: r.mode as UnifiedElicitation["mode"],
      question: String(r.question),
      candidates: JSON.parse(String(r.candidates_json)),
      offlineHints: JSON.parse(String(r.offline_hints_json)),
      status: r.status === "open" && ["accepted", "declined", "cancelled"].includes(String(r.handoff_decision))
        ? "resolved" : r.status as UnifiedElicitation["status"],
      ...(r.resolved_by_member_id
        ? { resolvedByMemberId: String(r.resolved_by_member_id) }
        : {}),
      createdAt: String(r.created_at),
    };
  }

  upsertElicitation(el: UnifiedElicitation): void {
    this.db
      .prepare(
        `INSERT INTO unified_elicitations (
           id, request_id, node_id, mode, question, candidates_json, offline_hints_json,
           status, resolved_by_member_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(request_id) DO UPDATE SET
           mode = excluded.mode,
           question = excluded.question,
           candidates_json = excluded.candidates_json,
           offline_hints_json = excluded.offline_hints_json,
           status = excluded.status,
           resolved_by_member_id = excluded.resolved_by_member_id`,
      )
      .run(
        el.id,
        el.requestId,
        el.nodeId,
        el.mode,
        el.question,
        JSON.stringify(el.candidates),
        JSON.stringify(el.offlineHints),
        el.status,
        el.resolvedByMemberId ?? null,
        el.createdAt,
      );
  }

  getElicitation(id: string): UnifiedElicitation | undefined {
    const r = this.db
      .prepare(this.elicitationSelect + " WHERE ue.id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapElicitation(r) : undefined;
  }

  listElicitationsForProject(projectId: string): UnifiedElicitation[] {
    const rows = this.db
      .prepare(
        `${this.elicitationSelect}
         JOIN work_nodes wn ON wn.id = ue.node_id
         WHERE wn.project_id = ? AND wn.deleted_at IS NULL
         ORDER BY ue.created_at DESC`,
      )
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapElicitation(r));
  }

  // ---- Private Drafts (Strictly Owner Scoped!) ----

  private mapDraft(r: Record<string, unknown>): PrivateDraft {
    return {
      id: String(r.id),
      nodeId: String(r.node_id),
      ...(r.request_id ? { requestId: String(r.request_id) } : {}),
      ownerMemberId: String(r.owner_member_id),
      agentId: String(r.agent_id),
      actionType: r.action_type as PrivateDraft["actionType"],
      ...(r.completion_percent !== null && r.completion_percent !== undefined
        ? { completionPercent: Number(r.completion_percent) }
        : {}),
      confidence: Number(r.confidence),
      evidence: JSON.parse(String(r.evidence_json)),
      questionsForOwner: JSON.parse(String(r.questions_json)),
      ...(r.proposed_reply_body
        ? { proposedReplyBody: String(r.proposed_reply_body) }
        : {}),
      marksNodeComplete: Boolean(r.marks_node_complete),
      proposedRequests: JSON.parse(String(r.proposed_requests_json)),
      riskFlags: JSON.parse(String(r.risk_flags_json)),
      baseThreadVersion: Number(r.base_thread_version),
      chainDepth: Number(r.chain_depth),
      status: r.status as PrivateDraft["status"],
      createdAt: String(r.created_at),
    };
  }

  upsertDraft(draft: PrivateDraft): void {
    this.db
      .prepare(
        `INSERT INTO private_drafts (
           id, node_id, request_id, owner_member_id, agent_id, action_type,
           completion_percent, confidence, evidence_json, questions_json,
           proposed_reply_body, marks_node_complete, proposed_requests_json,
           risk_flags_json, base_thread_version, chain_depth, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           proposed_reply_body = excluded.proposed_reply_body,
           proposed_requests_json = excluded.proposed_requests_json,
           status = excluded.status`,
      )
      .run(
        draft.id,
        draft.nodeId,
        draft.requestId ?? null,
        draft.ownerMemberId,
        draft.agentId,
        draft.actionType,
        draft.completionPercent ?? null,
        draft.confidence,
        JSON.stringify(draft.evidence),
        JSON.stringify(draft.questionsForOwner),
        draft.proposedReplyBody ?? null,
        draft.marksNodeComplete ? 1 : 0,
        JSON.stringify(draft.proposedRequests),
        JSON.stringify(draft.riskFlags),
        draft.baseThreadVersion,
        draft.chainDepth,
        draft.status,
        draft.createdAt,
      );
  }

  getDraft(id: string): PrivateDraft | undefined {
    const r = this.db
      .prepare("SELECT * FROM private_drafts WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapDraft(r) : undefined;
  }

  /** Used ONLY internally by status derivation (counts pending drafts without exposing private text). */
  listAllDraftsForProjectInternal(projectId: string): PrivateDraft[] {
    const rows = this.db
      .prepare(
        `SELECT pd.* FROM private_drafts pd
         JOIN work_nodes wn ON wn.id = pd.node_id
         WHERE wn.project_id = ? AND wn.deleted_at IS NULL
         ORDER BY pd.created_at DESC`,
      )
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapDraft(r));
  }

  /** Strict owner-scoped draft reader for API & UI responses. */
  listOwnerDrafts(projectId: string, ownerMemberId: string): PrivateDraft[] {
    const rows = this.db
      .prepare(
        `SELECT pd.* FROM private_drafts pd
         JOIN work_nodes wn ON wn.id = pd.node_id
         WHERE wn.project_id = ? AND wn.deleted_at IS NULL AND pd.owner_member_id = ?
         ORDER BY pd.created_at DESC`,
      )
      .all(projectId, ownerMemberId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapDraft(r));
  }

  // ---- Worktrees ----

  upsertWorktree(wt: WorktreeSnapshot): void {
    this.db
      .prepare(
        `INSERT INTO worktree_snapshots (
           agent_id, owner_member_id, node_id, repo_name, branch, worktree_path,
           changed_files_json, latest_commit, test_status, github_pr_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(agent_id, repo_name, branch) DO UPDATE SET
           node_id = excluded.node_id,
           worktree_path = excluded.worktree_path,
           changed_files_json = excluded.changed_files_json,
           latest_commit = excluded.latest_commit,
           test_status = excluded.test_status,
           github_pr_json = COALESCE(excluded.github_pr_json, worktree_snapshots.github_pr_json),
           updated_at = excluded.updated_at`,
      )
      .run(
        wt.agentId,
        wt.ownerMemberId,
        wt.nodeId,
        wt.repoName,
        wt.branch,
        wt.worktreePath,
        JSON.stringify(wt.changedFiles),
        wt.latestCommit ?? null,
        wt.testStatus,
        wt.githubPr ? JSON.stringify(wt.githubPr) : null,
        wt.updatedAt,
      );
  }

  listWorktreesForProject(projectId: string): WorktreeSnapshot[] {
    const rows = this.db
      .prepare(
        `SELECT ws.* FROM worktree_snapshots ws
         JOIN work_nodes wn ON wn.id = ws.node_id
         WHERE wn.project_id = ? AND wn.deleted_at IS NULL
         ORDER BY ws.updated_at DESC`,
      )
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      agentId: String(r.agent_id),
      ownerMemberId: String(r.owner_member_id),
      nodeId: String(r.node_id),
      repoName: String(r.repo_name),
      branch: String(r.branch),
      worktreePath: String(r.worktree_path),
      changedFiles: JSON.parse(String(r.changed_files_json)),
      ...(r.latest_commit ? { latestCommit: String(r.latest_commit) } : {}),
      testStatus: r.test_status as WorktreeSnapshot["testStatus"],
      ...(r.github_pr_json
        ? { githubPr: JSON.parse(String(r.github_pr_json)) as GitHubPrInfo }
        : {}),
      updatedAt: String(r.updated_at),
    }));
  }

  // ---- Webhook Delivery Logs ----

  insertWebhookDelivery(log: WebhookDeliveryLog): void {
    this.db
      .prepare(
        `INSERT INTO webhook_deliveries (id, agent_id, event_type, target_url, status_code, ok, error, project_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        log.id,
        log.agentId,
        log.eventType,
        log.targetUrl,
        log.statusCode ?? null,
        log.ok ? 1 : 0,
        log.error ?? null,
        log.projectId ?? null,
        log.createdAt,
      );
  }

  listRecentWebhookDeliveries(
    limit = 20,
    options: { projectId?: string; agentIds?: string[] } = {},
  ): WebhookDeliveryLog[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (options.projectId) {
      clauses.push("project_id = ?");
      params.push(options.projectId);
    }
    if (options.agentIds) {
      if (options.agentIds.length === 0) return [];
      clauses.push(`agent_id IN (${options.agentIds.map(() => "?").join(", ")})`);
      params.push(...options.agentIds);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    params.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM webhook_deliveries ${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      agentId: String(r.agent_id),
      eventType: String(r.event_type),
      targetUrl: String(r.target_url),
      ...(r.status_code !== null && r.status_code !== undefined
        ? { statusCode: Number(r.status_code) }
        : {}),
      ok: Boolean(r.ok),
      ...(r.error ? { error: String(r.error) } : {}),
      ...(r.project_id ? { projectId: String(r.project_id) } : {}),
      createdAt: String(r.created_at),
    }));
  }

  // ---- MCP Invocation Audit Logs ----

  insertAuditLog(entry: McpAuditLogEntry): void {
    this.db
      .prepare(
        `INSERT INTO mcp_audit_logs (
           id, agent_id, agent_name, member_id, method, target, project_id, node_id,
           status, summary, duration_ms, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.agentId,
        entry.agentName,
        entry.memberId,
        entry.method,
        entry.target,
        entry.projectId ?? null,
        entry.nodeId ?? null,
        entry.status,
        entry.summary,
        entry.durationMs,
        entry.createdAt,
      );
  }

  listAuditLogs(
    options: {
      agentId?: string;
      status?: McpAuditStatus;
      limit?: number;
      projectId?: string;
      memberId?: string;
      memberIds?: string[];
    } = {},
  ): McpAuditLogEntry[] {
    const rawLimit = Number(options.limit ?? 50);
    const limit = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 50));
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (options.projectId) {
      clauses.push("project_id = ?");
      params.push(options.projectId);
    }
    if (options.memberId) {
      clauses.push("member_id = ?");
      params.push(options.memberId);
    }
    if (options.memberIds) {
      if (options.memberIds.length === 0) return [];
      clauses.push(`member_id IN (${options.memberIds.map(() => "?").join(", ")})`);
      params.push(...options.memberIds);
    }
    if (options.agentId) {
      clauses.push("agent_id = ?");
      params.push(options.agentId);
    }
    if (options.status) {
      clauses.push("status = ?");
      params.push(options.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    params.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM mcp_audit_logs ${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      agentId: String(r.agent_id),
      agentName: String(r.agent_name),
      memberId: String(r.member_id),
      method: r.method as McpAuditLogEntry["method"],
      target: String(r.target),
      ...(r.project_id ? { projectId: String(r.project_id) } : {}),
      ...(r.node_id ? { nodeId: String(r.node_id) } : {}),
      status: r.status as McpAuditStatus,
      summary: String(r.summary),
      durationMs: Number(r.duration_ms),
      createdAt: String(r.created_at),
    }));
  }

  // ---- Node Artifact Binary Storage (stored on disk outside SQLite) ----

  saveArtifactBlob(
    meta: Omit<StoredArtifactBlob, "storagePath">,
    ext: string,
    buffer: Buffer,
  ): StoredArtifactBlob {
    const safeExt = ext.replace(/[^a-z0-9.]/gi, "").slice(0, 12);
    let storagePath: string;
    if (this.dbDir) {
      const dir = join(this.dbDir, "attachments", meta.projectId);
      mkdirSync(dir, { recursive: true });
      storagePath = join(dir, `${meta.artifactId}${safeExt}`);
      writeFileSync(storagePath, buffer);
    } else {
      storagePath = `mem://${meta.projectId}/${meta.artifactId}${safeExt}`;
      this.memoryArtifacts.set(storagePath, buffer);
    }
    const full: StoredArtifactBlob = { ...meta, storagePath };
    this.db
      .prepare(
        `INSERT INTO artifact_blobs (
           artifact_id, node_id, project_id, file_name, mime_type,
           size_bytes, storage_path, uploaded_by_member_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(artifact_id) DO UPDATE SET
           file_name = excluded.file_name,
           mime_type = excluded.mime_type,
           size_bytes = excluded.size_bytes,
           storage_path = excluded.storage_path`,
      )
      .run(
        full.artifactId,
        full.nodeId,
        full.projectId,
        full.fileName,
        full.mimeType,
        full.sizeBytes,
        full.storagePath,
        full.uploadedByMemberId,
        full.createdAt,
      );
    return full;
  }

  getArtifactBlob(artifactId: string): { meta: StoredArtifactBlob; buffer: Buffer } | undefined {
    const row = this.db
      .prepare("SELECT * FROM artifact_blobs WHERE artifact_id = ?")
      .get(artifactId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const meta: StoredArtifactBlob = {
      artifactId: String(row.artifact_id),
      nodeId: String(row.node_id),
      projectId: String(row.project_id),
      fileName: String(row.file_name),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      storagePath: String(row.storage_path),
      uploadedByMemberId: String(row.uploaded_by_member_id),
      createdAt: String(row.created_at),
    };
    if (meta.storagePath.startsWith("mem://")) {
      const buf = this.memoryArtifacts.get(meta.storagePath);
      return buf ? { meta, buffer: buf } : undefined;
    }
    if (!existsSync(meta.storagePath)) return undefined;
    return { meta, buffer: readFileSync(meta.storagePath) };
  }

  deleteArtifactBlob(artifactId: string): void {
    const row = this.db
      .prepare("SELECT storage_path FROM artifact_blobs WHERE artifact_id = ?")
      .get(artifactId) as { storage_path?: string } | undefined;
    this.db.prepare("DELETE FROM artifact_blobs WHERE artifact_id = ?").run(artifactId);
    const sp = row?.storage_path;
    if (!sp) return;
    if (sp.startsWith("mem://")) {
      this.memoryArtifacts.delete(sp);
    } else {
      try {
        rmSync(sp, { force: true });
      } catch {
        // ignore missing disk file
      }
    }
  }

  sumArtifactBlobBytesForWorkspace(workspaceId: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(ab.size_bytes), 0) AS total
         FROM artifact_blobs ab
         INNER JOIN projects p ON p.id = ab.project_id
         WHERE p.workspace_id = ?`,
      )
      .get(workspaceId) as Record<string, unknown> | undefined;
    return Number(row?.total ?? 0);
  }

  countActiveNodesForProject(projectId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM work_nodes WHERE project_id = ? AND deleted_at IS NULL")
      .get(projectId) as Record<string, unknown> | undefined;
    return Number(row?.cnt ?? 0);
  }

  // ---- Agent Execution Runs (Wave 2 Local Execution Loop) ----

  private mapAgentRunRow(r: Record<string, unknown>): AgentExecutionRun {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      nodeId: String(r.node_id),
      memberId: String(r.member_id),
      ...(r.agent_id ? { agentId: String(r.agent_id) } : {}),
      agentKind: String(r.agent_kind) as AgentKind,
      mode: String(r.mode) as AgentExecutionMode,
      status: String(r.status) as AgentExecutionStatus,
      prompt: String(r.prompt),
      ...(r.repo_path ? { repoPath: String(r.repo_path) } : {}),
      ...(r.branch ? { branch: String(r.branch) } : {}),
      ...(r.worktree_path ? { worktreePath: String(r.worktree_path) } : {}),
      ...(r.runner_cli ? { runnerCli: String(r.runner_cli) } : {}),
      logTail: String(r.log_tail ?? ""),
      ...(r.summary ? { summary: String(r.summary) } : {}),
      ...(r.error ? { error: String(r.error) } : {}),
      ...(r.pr_url ? { prUrl: String(r.pr_url) } : {}),
      ...(r.artifact_id ? { artifactId: String(r.artifact_id) } : {}),
      startedAt: String(r.started_at),
      ...(r.finished_at ? { finishedAt: String(r.finished_at) } : {}),
      updatedAt: String(r.updated_at),
    };
  }

  upsertAgentRun(run: AgentExecutionRun): void {
    this.db
      .prepare(
        `INSERT INTO agent_runs (
           id, project_id, node_id, member_id, agent_id, agent_kind, mode, status,
           prompt, repo_path, branch, worktree_path, runner_cli, log_tail, summary,
           error, pr_url, artifact_id, started_at, finished_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           branch = excluded.branch,
           worktree_path = excluded.worktree_path,
           runner_cli = excluded.runner_cli,
           log_tail = excluded.log_tail,
           summary = excluded.summary,
           error = excluded.error,
           pr_url = excluded.pr_url,
           artifact_id = excluded.artifact_id,
           finished_at = excluded.finished_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        run.id,
        run.projectId,
        run.nodeId,
        run.memberId,
        run.agentId ?? null,
        run.agentKind,
        run.mode,
        run.status,
        run.prompt,
        run.repoPath ?? null,
        run.branch ?? null,
        run.worktreePath ?? null,
        run.runnerCli ?? null,
        run.logTail,
        run.summary ?? null,
        run.error ?? null,
        run.prUrl ?? null,
        run.artifactId ?? null,
        run.startedAt,
        run.finishedAt ?? null,
        run.updatedAt,
      );
  }

  getAgentRun(runId: string): AgentExecutionRun | undefined {
    const row = this.db
      .prepare("SELECT * FROM agent_runs WHERE id = ?")
      .get(runId) as Record<string, unknown> | undefined;
    return row ? this.mapAgentRunRow(row) : undefined;
  }

  listAgentRunsForProject(projectId: string, limit = 60): AgentExecutionRun[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM agent_runs WHERE project_id = ? ORDER BY started_at DESC LIMIT ?",
      )
      .all(projectId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAgentRunRow(r));
  }

  listAgentRunsForNode(nodeId: string, limit = 20): AgentExecutionRun[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM agent_runs WHERE node_id = ? ORDER BY started_at DESC LIMIT ?",
      )
      .all(nodeId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAgentRunRow(r));
  }

  // ---- Graph ChangeSets ----

  private mapGraphChangeSet(r: Record<string, unknown>): GraphChangeSet {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      source: String(r.source) as GraphChangeSetSource,
      summary: String(r.summary ?? ""),
      proposedByMemberId: String(r.proposed_by_member_id),
      ...(r.proposed_by_agent_id ? { proposedByAgentId: String(r.proposed_by_agent_id) } : {}),
      ...(r.origin_request_id ? { originRequestId: String(r.origin_request_id) } : {}),
      ...(r.idempotency_key ? { idempotencyKey: String(r.idempotency_key) } : {}),
      ops: JSON.parse(String(r.ops_json)) as GraphOp[],
      perOpConfidence: JSON.parse(String(r.per_op_confidence_json ?? "[]")) as number[],
      opStates: JSON.parse(String(r.op_states_json ?? "[]")) as GraphOpState[],
      approvals: JSON.parse(String(r.approvals_json ?? "[]")) as GraphOpApproval[],
      groundedInEventIds: JSON.parse(String(r.grounded_in_event_ids_json ?? "[]")) as string[],
      groundedInArtifactIds: JSON.parse(String(r.grounded_in_artifact_ids_json ?? "[]")) as string[],
      reviewerMemberIds: JSON.parse(String(r.reviewer_member_ids_json ?? "[]")) as string[],
      validationIssues: JSON.parse(String(r.validation_issues_json ?? "[]")) as GraphOpValidationIssue[],
      status: String(r.status) as GraphChangeSetStatus,
      baseGraphVersion: Number(r.base_graph_version ?? 1),
      batches: JSON.parse(String(r.batches_json ?? "[]")) as GraphApplyBatch[],
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  insertGraphChangeSet(cs: GraphChangeSet): void {
    this.db
      .prepare(
        `INSERT INTO graph_changesets (
           id, project_id, source, summary, proposed_by_member_id, proposed_by_agent_id,
           origin_request_id, idempotency_key, ops_json, per_op_confidence_json,
           op_states_json, approvals_json, grounded_in_event_ids_json, grounded_in_artifact_ids_json,
           reviewer_member_ids_json, validation_issues_json, status, base_graph_version,
           batches_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cs.id,
        cs.projectId,
        cs.source,
        cs.summary,
        cs.proposedByMemberId,
        cs.proposedByAgentId ?? null,
        cs.originRequestId ?? null,
        cs.idempotencyKey ?? null,
        JSON.stringify(cs.ops),
        JSON.stringify(cs.perOpConfidence),
        JSON.stringify(cs.opStates),
        JSON.stringify(cs.approvals),
        JSON.stringify(cs.groundedInEventIds),
        JSON.stringify(cs.groundedInArtifactIds),
        JSON.stringify(cs.reviewerMemberIds),
        JSON.stringify(cs.validationIssues),
        cs.status,
        cs.baseGraphVersion,
        JSON.stringify(cs.batches),
        cs.createdAt,
        cs.updatedAt,
      );
  }

  updateGraphChangeSet(cs: GraphChangeSet): void {
    this.db
      .prepare(
        `UPDATE graph_changesets SET
           summary = ?,
           ops_json = ?,
           per_op_confidence_json = ?,
           op_states_json = ?,
           approvals_json = ?,
           reviewer_member_ids_json = ?,
           validation_issues_json = ?,
           status = ?,
           batches_json = ?,
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        cs.summary,
        JSON.stringify(cs.ops),
        JSON.stringify(cs.perOpConfidence),
        JSON.stringify(cs.opStates),
        JSON.stringify(cs.approvals),
        JSON.stringify(cs.reviewerMemberIds),
        JSON.stringify(cs.validationIssues),
        cs.status,
        JSON.stringify(cs.batches),
        cs.updatedAt,
        cs.id,
      );
  }

  getGraphChangeSet(id: string): GraphChangeSet | undefined {
    const r = this.db
      .prepare("SELECT * FROM graph_changesets WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapGraphChangeSet(r) : undefined;
  }

  getGraphChangeSetByOriginRequest(requestId: string): GraphChangeSet | undefined {
    const r = this.db
      .prepare("SELECT * FROM graph_changesets WHERE origin_request_id = ?")
      .get(requestId) as Record<string, unknown> | undefined;
    return r ? this.mapGraphChangeSet(r) : undefined;
  }

  getGraphChangeSetByIdempotencyKey(projectId: string, key: string): GraphChangeSet | undefined {
    const r = this.db
      .prepare("SELECT * FROM graph_changesets WHERE project_id = ? AND idempotency_key = ?")
      .get(projectId, key) as Record<string, unknown> | undefined;
    return r ? this.mapGraphChangeSet(r) : undefined;
  }

  listGraphChangeSets(
    projectId: string,
    options: { statuses?: GraphChangeSetStatus[]; limit?: number } = {},
  ): GraphChangeSet[] {
    const limit = options.limit ?? 100;
    if (options.statuses && options.statuses.length > 0) {
      const placeholders = options.statuses.map(() => "?").join(", ");
      const rows = this.db
        .prepare(
          `SELECT * FROM graph_changesets
           WHERE project_id = ? AND status IN (${placeholders})
           ORDER BY created_at DESC LIMIT ?`,
        )
        .all(projectId, ...options.statuses, limit) as Array<Record<string, unknown>>;
      return rows.map((r) => this.mapGraphChangeSet(r));
    }
    const rows = this.db
      .prepare(
        "SELECT * FROM graph_changesets WHERE project_id = ? ORDER BY created_at DESC LIMIT ?",
      )
      .all(projectId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapGraphChangeSet(r));
  }

  countRecentAgentChangeSets(agentId: string, sinceIso: string): number {
    const r = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM graph_changesets WHERE proposed_by_agent_id = ? AND created_at >= ?",
      )
      .get(agentId, sinceIso) as Record<string, unknown> | undefined;
    return r ? Number(r.cnt ?? 0) : 0;
  }

  countPendingChangeSets(projectId: string): number {
    const r = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM graph_changesets WHERE project_id = ? AND status IN ('pending', 'partially_applied')",
      )
      .get(projectId) as Record<string, unknown> | undefined;
    return r ? Number(r.cnt ?? 0) : 0;
  }

  markStaleChangeSets(olderThanIso: string, nowIso: string): GraphChangeSet[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM graph_changesets WHERE status = 'pending' AND created_at < ?",
      )
      .all(olderThanIso) as Array<Record<string, unknown>>;
    const staleList = rows.map((r) => this.mapGraphChangeSet(r));
    if (staleList.length > 0) {
      this.db
        .prepare(
          "UPDATE graph_changesets SET status = 'stale', updated_at = ? WHERE status = 'pending' AND created_at < ?",
        )
        .run(nowIso, olderThanIso);
    }
    return staleList;
  }

  // ---- Graph Edge Origins ----

  private mapEdgeOrigin(r: Record<string, unknown>): EdgeOriginRecord {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      nodeId: String(r.node_id),
      depNodeId: String(r.dep_node_id),
      kind: String(r.kind) as GraphEdgeKind,
      originType: String(r.origin_type) as EdgeOriginType,
      ...(r.changeset_id ? { changeSetId: String(r.changeset_id) } : {}),
      ...(r.origin_request_id ? { originRequestId: String(r.origin_request_id) } : {}),
      createdByMemberId: String(r.created_by_member_id),
      createdAt: String(r.created_at),
    };
  }

  insertEdgeOrigin(record: EdgeOriginRecord): EdgeOriginRecord {
    const id = record.id ?? `eo_${randomUUID().slice(0, 10)}`;
    this.db
      .prepare(
        `INSERT INTO graph_edge_origins (
           id, project_id, node_id, dep_node_id, kind, origin_type,
           changeset_id, origin_request_id, created_by_member_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        record.projectId,
        record.nodeId,
        record.depNodeId,
        record.kind,
        record.originType,
        record.changeSetId ?? null,
        record.originRequestId ?? null,
        record.createdByMemberId,
        record.createdAt,
      );
    return { ...record, id };
  }

  listEdgeOrigins(filter: {
    projectId?: string;
    nodeId?: string;
    depNodeId?: string;
    kind?: GraphEdgeKind;
    originRequestId?: string;
    changeSetId?: string;
    originTypes?: EdgeOriginType[];
  }): EdgeOriginRecord[] {
    const clauses: string[] = [];
    const params: Array<string> = [];
    if (filter.projectId) {
      clauses.push("project_id = ?");
      params.push(filter.projectId);
    }
    if (filter.nodeId) {
      clauses.push("node_id = ?");
      params.push(filter.nodeId);
    }
    if (filter.depNodeId) {
      clauses.push("dep_node_id = ?");
      params.push(filter.depNodeId);
    }
    if (filter.kind) {
      clauses.push("kind = ?");
      params.push(filter.kind);
    }
    if (filter.originRequestId) {
      clauses.push("origin_request_id = ?");
      params.push(filter.originRequestId);
    }
    if (filter.changeSetId) {
      clauses.push("changeset_id = ?");
      params.push(filter.changeSetId);
    }
    if (filter.originTypes && filter.originTypes.length > 0) {
      clauses.push(`origin_type IN (${filter.originTypes.map(() => "?").join(", ")})`);
      params.push(...filter.originTypes);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM graph_edge_origins ${where} ORDER BY created_at ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapEdgeOrigin(r));
  }

  deleteEdgeOrigins(filter: {
    id?: string;
    nodeId?: string;
    depNodeId?: string;
    kind?: GraphEdgeKind;
    originRequestId?: string;
    changeSetId?: string;
  }): EdgeOriginRecord[] {
    const existing = this.listEdgeOrigins({
      ...(filter.nodeId ? { nodeId: filter.nodeId } : {}),
      ...(filter.depNodeId ? { depNodeId: filter.depNodeId } : {}),
      ...(filter.kind ? { kind: filter.kind } : {}),
      ...(filter.originRequestId ? { originRequestId: filter.originRequestId } : {}),
      ...(filter.changeSetId ? { changeSetId: filter.changeSetId } : {}),
    }).filter((r) => (!filter.id ? true : r.id === filter.id));

    for (const row of existing) {
      if (row.id) {
        this.db.prepare("DELETE FROM graph_edge_origins WHERE id = ?").run(row.id);
      }
    }
    return existing;
  }

  // ---- Graph Metric Events ----

  insertGraphMetricEvent(event: Omit<GraphMetricEvent, "id"> & { id?: string }): GraphMetricEvent {
    const id = event.id ?? `gme_${randomUUID().slice(0, 10)}`;
    this.db
      .prepare(
        `INSERT INTO graph_metric_events (
           id, project_id, changeset_id, source, event, op_count,
           edited_op_count, actor_member_id, detail_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        event.projectId,
        event.changeSetId ?? null,
        event.source ?? null,
        event.event,
        event.opCount,
        event.editedOpCount,
        event.actorMemberId ?? null,
        JSON.stringify(event.detail ?? {}),
        event.createdAt,
      );
    return { ...event, id };
  }

  listGraphMetricEvents(projectId: string, sinceIso: string): GraphMetricEvent[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM graph_metric_events
         WHERE project_id = ? AND created_at >= ?
         ORDER BY created_at DESC`,
      )
      .all(projectId, sinceIso) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      ...(r.changeset_id ? { changeSetId: String(r.changeset_id) } : {}),
      ...(r.source ? { source: String(r.source) } : {}),
      event: String(r.event) as GraphMetricEventType,
      opCount: Number(r.op_count ?? 0),
      editedOpCount: Number(r.edited_op_count ?? 0),
      ...(r.actor_member_id ? { actorMemberId: String(r.actor_member_id) } : {}),
      detail: JSON.parse(String(r.detail_json ?? "{}")) as Record<string, unknown>,
      createdAt: String(r.created_at),
    }));
  }

  // ---- Agent Dispatches (Consent -> Hook/MCP Delivery -> Read Receipt) ----

  private pauseUndeliveredContinuations(projectId: string, nodeIds: string[], now: string): void {
    this.db.prepare(`UPDATE session_continuations
      SET payload=json_set(json_remove(payload, '$.directiveId', '$.targetAgentId'), '$.status','saved', '$.savedAt',?)
      WHERE project_id=? AND node_id IN (SELECT value FROM json_each(?))
        AND json_extract(payload,'$.status')='delegated' AND json_extract(payload,'$.releasedAt') IS NULL`)
      .run(now, projectId, JSON.stringify(nodeIds));
  }

  detachDeliveryEdge(projectId: string, nodeId: string, sourceNodeId: string, now: string): void {
    this.db.prepare("DELETE FROM delivery_references WHERE project_id=? AND node_id=? AND source_node_id=?")
      .run(projectId, nodeId, sourceNodeId);
    this.db.prepare("DELETE FROM impact_reviews WHERE project_id=? AND node_id=? AND source_node_id=?")
      .run(projectId, nodeId, sourceNodeId);
    this.db.prepare(`UPDATE agent_dispatches SET status='dismissed', updated_at=?
      WHERE project_id=? AND node_id=? AND source_node_id=? AND target_kind='artifact'
        AND status IN ('awaiting_consent','approved_for_agent')`).run(now, projectId, nodeId, sourceNodeId);
    this.pauseUndeliveredContinuations(projectId, [nodeId], now);
  }

  dismissArtifactDispatches(projectId: string, artifactIds: string[], now: string): void {
    this.db.prepare(`UPDATE agent_dispatches SET status='dismissed', updated_at=?
      WHERE project_id=? AND artifact_id IN (SELECT value FROM json_each(?))
        AND status IN ('awaiting_consent','approved_for_agent')`).run(now, projectId, JSON.stringify(artifactIds));
  }

  removeArtifactDeliveryState(projectId: string, artifactId: string, now: string): void {
    this.db.prepare(`DELETE FROM delivery_references
      WHERE project_id=? AND (output_id=? OR json_extract(payload,'$.artifactId')=?)`)
      .run(projectId, artifactId, artifactId);
    // previousId is historical. Deleting that version cannot close a review of its successor.
    this.db.prepare(`DELETE FROM impact_reviews
      WHERE project_id=? AND (output_id=? OR artifact_id=? OR json_extract(payload,'$.resultId')=?)`)
      .run(projectId, artifactId, artifactId, artifactId);
    this.dismissArtifactDispatches(projectId, [artifactId], now);
  }

  listDeliveryReferences(projectId: string): DeliveryReference[] {
    return this.db.prepare("SELECT payload FROM delivery_references WHERE project_id=? ORDER BY rowid")
      .all(projectId).map(row => JSON.parse(String(row.payload)) as DeliveryReference);
  }

  setDeliveryReference(key: string, ref: DeliveryReference, remove = false): void {
    if (remove) {
      this.db.prepare("DELETE FROM delivery_references WHERE project_id=? AND output_id=? AND source_node_id=? AND source_key=?")
        .run(ref.projectId, ref.outputId, ref.sourceNodeId, key);
      return;
    }
    this.db.prepare(`INSERT INTO delivery_references(project_id,node_id,source_node_id,output_id,source_key,payload)
      VALUES (?,?,?,?,?,?) ON CONFLICT(project_id,output_id,source_node_id,source_key) DO UPDATE SET payload=excluded.payload`)
      .run(ref.projectId, ref.nodeId, ref.sourceNodeId, ref.outputId, key, JSON.stringify(ref));
  }

  listImpactReviews(projectId: string): ImpactReview[] {
    return this.db.prepare("SELECT payload FROM impact_reviews WHERE project_id=? ORDER BY rowid DESC")
      .all(projectId).map(row => JSON.parse(String(row.payload)) as ImpactReview);
  }

  saveImpactReview(review: ImpactReview): void {
    this.db.prepare(`INSERT INTO impact_reviews(id,project_id,node_id,source_node_id,artifact_id,output_id,payload)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET artifact_id=excluded.artifact_id,payload=excluded.payload`)
      .run(review.id, review.projectId, review.nodeId, review.sourceNodeId, review.artifactId,
        review.outputId ?? "", JSON.stringify(review));
  }

  getSessionContinuation(sessionId: string, memberId: string): SessionContinuation | undefined {
    const row = this.db.prepare("SELECT payload FROM session_continuations WHERE session_id=? AND member_id=?")
      .get(sessionId, memberId);
    return row ? JSON.parse(String(row.payload)) as SessionContinuation : undefined;
  }

  listMemberContinuations(memberId: string): SessionContinuation[] {
    return this.db.prepare("SELECT payload FROM session_continuations WHERE member_id=?")
      .all(memberId).map(r => JSON.parse(String(r.payload)) as SessionContinuation);
  }

  saveSessionContinuation(projectId: string, item: SessionContinuation): void {
    this.db.prepare(`INSERT INTO session_continuations(session_id,project_id,member_id,node_id,payload)
      VALUES (?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET payload=excluded.payload`)
      .run(item.sessionId, projectId, item.memberId, item.nodeId, JSON.stringify(item));
  }

  private mapAgentDispatch(r: Record<string, unknown>): AgentDispatchItem {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      targetKind: String(r.target_kind) as AgentDispatchTargetKind,
      nodeId: String(r.node_id),
      sourceNodeId: String(r.source_node_id),
      ...(r.artifact_id ? { artifactId: String(r.artifact_id) } : {}),
      ...(r.artifact_version !== null && r.artifact_version !== undefined
        ? { artifactVersion: Number(r.artifact_version) }
        : {}),
      ...(r.request_id ? { requestId: String(r.request_id) } : {}),
      recipientMemberId: String(r.recipient_member_id),
      senderMemberId: String(r.sender_member_id),
      ...(r.sender_agent_id ? { senderAgentId: String(r.sender_agent_id) } : {}),
      title: String(r.title),
      summary: String(r.summary ?? ""),
      status: String(r.status) as AgentDispatchStatus,
      ...(r.grant_json ? { grant: JSON.parse(String(r.grant_json)) } : {}),
      ...(r.released_at ? { releasedAt: String(r.released_at) } : {}),
      ...(r.approved_at ? { approvedAt: String(r.approved_at) } : {}),
      ...(r.consumed_at ? { consumedAt: String(r.consumed_at) } : {}),
      ...(r.consumed_by_agent_id ? { consumedByAgentId: String(r.consumed_by_agent_id) } : {}),
      ...(r.consumed_by_agent_name ? { consumedByAgentName: String(r.consumed_by_agent_name) } : {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  upsertAgentDispatch(item: AgentDispatchItem): AgentDispatchItem {
    this.db
      .prepare(
        `INSERT INTO agent_dispatches (
           id, project_id, target_kind, node_id, source_node_id,
           artifact_id, artifact_version, request_id,
           recipient_member_id, sender_member_id, sender_agent_id,
           title, summary, status,
           approved_at, consumed_at, consumed_by_agent_id, consumed_by_agent_name,
           grant_json, released_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           grant_json = excluded.grant_json,
           released_at = excluded.released_at,
           node_id = excluded.node_id,
           title = excluded.title,
           summary = excluded.summary,
           status = excluded.status,
           approved_at = excluded.approved_at,
           consumed_at = excluded.consumed_at,
           consumed_by_agent_id = excluded.consumed_by_agent_id,
           consumed_by_agent_name = excluded.consumed_by_agent_name,
           updated_at = excluded.updated_at`,
      )
      .run(
        item.id,
        item.projectId,
        item.targetKind,
        item.nodeId,
        item.sourceNodeId,
        item.artifactId ?? null,
        item.artifactVersion ?? null,
        item.requestId ?? null,
        item.recipientMemberId,
        item.senderMemberId,
        item.senderAgentId ?? null,
        item.title,
        item.summary,
        item.status,
        item.approvedAt ?? null,
        item.consumedAt ?? null,
        item.consumedByAgentId ?? null,
        item.consumedByAgentName ?? null,
        item.grant ? JSON.stringify(item.grant) : null,
        item.releasedAt ?? null,
        item.createdAt,
        item.updatedAt,
      );
    return item;
  }

  getAgentDispatch(id: string): AgentDispatchItem | null {
    const row = this.db
      .prepare("SELECT * FROM agent_dispatches WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapAgentDispatch(row) : null;
  }

  listAgentDispatches(filter: {
    recipientMemberId?: string;
    projectId?: string;
    artifactId?: string;
    requestId?: string;
    statuses?: AgentDispatchStatus[];
    limit?: number;
  }): AgentDispatchItem[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.recipientMemberId) {
      clauses.push("recipient_member_id = ?");
      params.push(filter.recipientMemberId);
    }
    if (filter.projectId) {
      clauses.push("project_id = ?");
      params.push(filter.projectId);
    }
    if (filter.artifactId) {
      clauses.push("artifact_id = ?");
      params.push(filter.artifactId);
    }
    if (filter.requestId) {
      clauses.push("request_id = ?");
      params.push(filter.requestId);
    }
    if (filter.statuses && filter.statuses.length > 0) {
      clauses.push(`status IN (${filter.statuses.map(() => "?").join(", ")})`);
      params.push(...filter.statuses);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(200, filter.limit ?? 100));
    const rows = this.db
      .prepare(
        `SELECT * FROM agent_dispatches ${where} ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAgentDispatch(r));
  }

  // ---- Project Chat Bot Channels (Feishu / DingTalk / WeCom / Slack) ----

  private mapProjectChatBot(r: Record<string, unknown>): StoredProjectChatBot {
    let events: ChatBotEventType[] = [
      "request.created",
      "artifact.handoff_delivered",
      "graph_changeset.proposed",
    ];
    try {
      const parsed = JSON.parse(String(r.events_json ?? "[]"));
      if (Array.isArray(parsed)) {
        events = parsed.map(String) as ChatBotEventType[];
      }
    } catch {
      // keep default
    }
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      platform: String(r.platform) as ChatBotPlatform,
      name: String(r.name),
      webhookUrl: String(r.webhook_url),
      ...(r.secret ? { secret: String(r.secret) } : {}),
      events,
      enabled: Number(r.enabled ?? 1) === 1,
      ...(r.last_status ? { lastStatus: String(r.last_status) } : {}),
      ...(r.last_error ? { lastError: String(r.last_error) } : {}),
      ...(r.last_delivered_at ? { lastDeliveredAt: String(r.last_delivered_at) } : {}),
      createdByMemberId: String(r.created_by_member_id),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listProjectChatBots(projectId: string): StoredProjectChatBot[] {
    const rows = this.db
      .prepare("SELECT * FROM project_chat_bots WHERE project_id = ? ORDER BY created_at ASC")
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapProjectChatBot(r));
  }

  getProjectChatBot(id: string): StoredProjectChatBot | null {
    const row = this.db
      .prepare("SELECT * FROM project_chat_bots WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapProjectChatBot(row) : null;
  }

  upsertProjectChatBot(bot: StoredProjectChatBot): StoredProjectChatBot {
    this.db
      .prepare(
        `INSERT INTO project_chat_bots (
           id, project_id, platform, name, webhook_url, secret, events_json, enabled,
           last_status, last_error, last_delivered_at,
           created_by_member_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           platform = excluded.platform,
           name = excluded.name,
           webhook_url = excluded.webhook_url,
           secret = excluded.secret,
           events_json = excluded.events_json,
           enabled = excluded.enabled,
           last_status = excluded.last_status,
           last_error = excluded.last_error,
           last_delivered_at = excluded.last_delivered_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        bot.id,
        bot.projectId,
        bot.platform,
        bot.name,
        bot.webhookUrl,
        bot.secret ?? null,
        JSON.stringify(bot.events),
        bot.enabled ? 1 : 0,
        bot.lastStatus ?? null,
        bot.lastError ?? null,
        bot.lastDeliveredAt ?? null,
        bot.createdByMemberId,
        bot.createdAt,
        bot.updatedAt,
      );
    return bot;
  }

  updateProjectChatBotDelivery(
    id: string,
    info: { lastStatus: string; lastError?: string | null; lastDeliveredAt: string },
  ): void {
    this.db
      .prepare(
        `UPDATE project_chat_bots
         SET last_status = ?, last_error = ?, last_delivered_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(info.lastStatus, info.lastError ?? null, info.lastDeliveredAt, info.lastDeliveredAt, id);
  }

  deleteProjectChatBot(id: string): void {
    this.db.prepare("DELETE FROM project_chat_bots WHERE id = ?").run(id);
  }

  /**
   * Hard-deletes all solo-onboarding simulated drill artifacts in a project so
   * users can try handoff + Ghost GraphChangeSet risk-free and wipe all trace.
   */
  hardDeleteSimulatedDrill(projectId: string, demoMemberId: string): { removedNodeIds: string[] } {
    return this.transaction(() => {
      const simChangeSets = this.db
        .prepare(
          `SELECT id FROM graph_changesets
           WHERE project_id = ? AND idempotency_key LIKE 'sim_drill_%'`,
        )
        .all(projectId) as Array<{ id: string }>;
      const simCsIds = simChangeSets.map((r) => String(r.id));

      const nodeRows = this.db
        .prepare(
          `SELECT id FROM work_nodes
           WHERE project_id = ? AND (id LIKE 'node_sim_%' ${
             simCsIds.length > 0
               ? `OR created_by_changeset_id IN (${simCsIds.map(() => "?").join(", ")})`
               : ""
           })`,
        )
        .all(projectId, ...simCsIds) as Array<{ id: string }>;
      const removedNodeIds = Array.from(new Set(nodeRows.map((r) => String(r.id))));

      if (removedNodeIds.length > 0) {
        const ph = removedNodeIds.map(() => "?").join(", ");
        const blobs = this.db
          .prepare(`SELECT artifact_id, storage_path FROM artifact_blobs WHERE node_id IN (${ph})`)
          .all(...removedNodeIds) as Array<{ artifact_id: string; storage_path: string }>;
        for (const b of blobs) {
          this.memoryArtifacts.delete(String(b.artifact_id));
          if (b.storage_path && String(b.storage_path) !== ":memory:" && existsSync(String(b.storage_path))) {
            try {
              rmSync(String(b.storage_path), { force: true });
            } catch {
              // ignore unlink failures
            }
          }
        }
        this.db.prepare(`DELETE FROM artifact_blobs WHERE node_id IN (${ph})`).run(...removedNodeIds);
        this.db.prepare(`DELETE FROM agent_runs WHERE node_id IN (${ph})`).run(...removedNodeIds);
        this.db.prepare(`DELETE FROM thread_items WHERE node_id IN (${ph})`).run(...removedNodeIds);
        this.db.prepare(`DELETE FROM unified_elicitations WHERE node_id IN (${ph})`).run(...removedNodeIds);
        this.db.prepare(`DELETE FROM private_drafts WHERE node_id IN (${ph})`).run(...removedNodeIds);
        this.db
          .prepare(`DELETE FROM agent_dispatches WHERE node_id IN (${ph}) OR source_node_id IN (${ph})`)
          .run(...removedNodeIds, ...removedNodeIds);
        this.db
          .prepare(`DELETE FROM graph_edge_origins WHERE node_id IN (${ph}) OR dep_node_id IN (${ph})`)
          .run(...removedNodeIds, ...removedNodeIds);
        this.db.prepare(`DELETE FROM work_nodes WHERE id IN (${ph})`).run(...removedNodeIds);

        // Strip any dangling references on real user nodes (defensive).
        const removedSet = new Set(removedNodeIds);
        for (const n of this.listNodes(projectId)) {
          const nextDeps = n.dependsOn.filter((d) => !removedSet.has(d));
          const nextRels = (n.relatedTo ?? []).filter((d) => !removedSet.has(d));
          if (nextDeps.length !== n.dependsOn.length || nextRels.length !== (n.relatedTo ?? []).length) {
            this.upsertNode({ ...n, dependsOn: nextDeps, relatedTo: nextRels });
          }
        }
      }

      if (simCsIds.length > 0) {
        const ph = simCsIds.map(() => "?").join(", ");
        this.db.prepare(`DELETE FROM graph_metric_events WHERE changeset_id IN (${ph})`).run(...simCsIds);
        this.db.prepare(`DELETE FROM graph_changesets WHERE id IN (${ph})`).run(...simCsIds);
      }

      // Clean demo member from this project; if unused in any project, remove the virtual member row.
      const proj = this.getProject(projectId);
      if (proj && proj.memberIds && proj.memberIds.includes(demoMemberId)) {
        this.upsertProject({
          ...proj,
          memberIds: proj.memberIds.filter((id) => id !== demoMemberId),
        });
      }
      const stillReferenced = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM work_nodes
           WHERE owner_member_ids_json LIKE ? OR pending_owner_member_ids_json LIKE ?`,
        )
        .get(`%"${demoMemberId}"%`, `%"${demoMemberId}"%`) as { cnt: number };
      if ((stillReferenced?.cnt ?? 0) === 0) {
        this.db.prepare("DELETE FROM members WHERE id = ?").run(demoMemberId);
      }

      return { removedNodeIds };
    });
  }

  /**
   * Permanently deletes a project and all its child nodes, threads, artifacts,
   * graph changesets, dispatches, runs, groups, and chat bots in one transaction.
   */
  hardDeleteProject(projectId: string, demoMemberId?: string): { removedNodeIds: string[] } {
    return this.transaction(() => {
      const nodeRows = this.db
        .prepare("SELECT id FROM work_nodes WHERE project_id = ?")
        .all(projectId) as Array<{ id: string }>;
      const removedNodeIds = nodeRows.map((r) => String(r.id));

      const blobs = this.db
        .prepare("SELECT artifact_id, storage_path FROM artifact_blobs WHERE project_id = ?")
        .all(projectId) as Array<{ artifact_id: string; storage_path: string }>;
      for (const b of blobs) {
        this.memoryArtifacts.delete(String(b.artifact_id));
        if (b.storage_path && String(b.storage_path) !== ":memory:" && existsSync(String(b.storage_path))) {
          try {
            rmSync(String(b.storage_path), { force: true });
          } catch {
            // ignore unlink failures
          }
        }
      }

      if (removedNodeIds.length > 0) {
        const ph = removedNodeIds.map(() => "?").join(", ");
        this.db
          .prepare(
            `DELETE FROM ownership_votes
             WHERE request_id IN (SELECT id FROM thread_items WHERE node_id IN (${ph}))`,
          )
          .run(...removedNodeIds);
        this.db.prepare(`DELETE FROM unified_elicitations WHERE node_id IN (${ph})`).run(...removedNodeIds);
        this.db.prepare(`DELETE FROM private_drafts WHERE node_id IN (${ph})`).run(...removedNodeIds);
        this.db.prepare(`DELETE FROM worktree_snapshots WHERE node_id IN (${ph})`).run(...removedNodeIds);
        this.db.prepare(`DELETE FROM thread_items WHERE node_id IN (${ph})`).run(...removedNodeIds);
      }

      this.db.prepare("DELETE FROM artifact_blobs WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM agent_runs WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM agent_dispatches WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM delivery_references WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM impact_reviews WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM session_continuations WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM graph_metric_events WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM graph_edge_origins WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM graph_changesets WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM project_chat_bots WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM im_card_dispatches WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM node_acceptance_briefs WHERE project_id = ?").run(projectId);
      this.db
        .prepare(
          "DELETE FROM im_inbound_dedupe WHERE integration_id IN (SELECT id FROM project_im_integrations WHERE project_id = ?)",
        )
        .run(projectId);
      this.db.prepare("DELETE FROM project_im_integrations WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM project_groups WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM webhook_deliveries WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM mcp_audit_logs WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM triage_schedules WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM file_leases WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM project_lore WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM agent_sessions WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM steering_directives WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM coordinator_proposals WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM coordinator_runs WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM coordinator_jobs WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM coordination_tickets WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM coordinator_settings WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM work_nodes WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);

      if (demoMemberId) {
        const stillReferenced = this.db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM work_nodes
             WHERE owner_member_ids_json LIKE ? OR pending_owner_member_ids_json LIKE ?`,
          )
          .get(`%"${demoMemberId}"%`, `%"${demoMemberId}"%`) as { cnt: number };
        if ((stillReferenced?.cnt ?? 0) === 0) {
          this.db.prepare("DELETE FROM members WHERE id = ?").run(demoMemberId);
        }
      }

      return { removedNodeIds };
    });
  }

  // ---- Persistent Triage Schedules (restart-safe silent triage recovery) ----

  upsertTriageSchedule(schedule: StoredTriageSchedule): void {
    this.db
      .prepare(
        `INSERT INTO triage_schedules (request_id, node_id, project_id, due_at, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(request_id) DO UPDATE SET
           node_id = excluded.node_id,
           project_id = excluded.project_id,
           due_at = excluded.due_at`,
      )
      .run(
        schedule.requestId,
        schedule.nodeId,
        schedule.projectId,
        schedule.dueAt,
        schedule.createdAt,
      );
  }

  deleteTriageSchedule(requestId: string): void {
    this.db.prepare("DELETE FROM triage_schedules WHERE request_id = ?").run(requestId);
  }

  listPendingTriageSchedules(): StoredTriageSchedule[] {
    const rows = this.db
      .prepare("SELECT * FROM triage_schedules ORDER BY due_at ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      requestId: String(r.request_id),
      nodeId: String(r.node_id),
      projectId: String(r.project_id),
      dueAt: String(r.due_at),
      createdAt: String(r.created_at),
    }));
  }

  // ---- Lightweight DB Revision Helpers (for O(1) Snapshot ETag / 304 Negotiation) ----

  /**
   * Returns a monotonic change fingerprint combining SQLite connection `total_changes()`
   * and cross-process `PRAGMA data_version` plus the project's persisted `snapshot_revision`.
   * Executes in <0.1ms without reading nodes or thread rows.
   */
  getDbChangeFingerprint(projectId: string): {
    totalChanges: number;
    domainChanges: number;
    dataVersion: number;
    snapshotRevision: number;
  } {
    const tc = this.db.prepare("SELECT total_changes() AS tc").get() as { tc: number } | undefined;
    const dv = this.db.prepare("PRAGMA data_version").get() as { data_version: number } | undefined;
    const rev = this.db
      .prepare("SELECT snapshot_revision AS rev FROM projects WHERE id = ?")
      .get(projectId) as { rev: number } | undefined;
    const totalChanges = Number(tc?.tc ?? 0);
    return {
      totalChanges,
      domainChanges: Math.max(0, totalChanges - this.nonDomainWriteCount),
      dataVersion: Number(dv?.data_version ?? 0),
      snapshotRevision: Number(rev?.rev ?? 1),
    };
  }

  bumpProjectSnapshotRevision(projectId: string): number {
    this.db
      .prepare("UPDATE projects SET snapshot_revision = snapshot_revision + 1 WHERE id = ?")
      .run(projectId);
    const row = this.db
      .prepare("SELECT snapshot_revision AS rev FROM projects WHERE id = ?")
      .get(projectId) as { rev: number } | undefined;
    return Number(row?.rev ?? 1);
  }

  incrementProjectLeaseConflictsPrevented(projectId: string, delta = 1): void {
    this.db
      .prepare(
        "UPDATE projects SET lease_conflicts_prevented = lease_conflicts_prevented + ? WHERE id = ?",
      )
      .run(Math.max(1, delta), projectId);
  }

  getProjectLeaseConflictsPrevented(projectId: string): number {
    const row = this.db
      .prepare("SELECT lease_conflicts_prevented AS cnt FROM projects WHERE id = ?")
      .get(projectId) as { cnt: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  // ---- Advisory File & Glob Leases ----

  private parseJson<T>(raw: unknown, fallback: T): T {
    if (typeof raw !== "string" || !raw.trim()) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private mapFileLease(r: Record<string, unknown>): FileLease {
    const patterns = this.parseJson<string[]>(r.patterns_json, []);
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      projectId: String(r.project_id),
      nodeId: String(r.node_id),
      holderMemberId: String(r.holder_member_id),
      ...(r.holder_agent_id ? { holderAgentId: String(r.holder_agent_id) } : {}),
      patterns,
      reason: String(r.reason ?? ""),
      exclusive: Number(r.exclusive ?? 1) === 1,
      createdAt: String(r.created_at),
      expiresAt: String(r.expires_at),
      ...(r.released_at ? { releasedAt: String(r.released_at) } : {}),
    };
  }

  insertFileLease(lease: FileLease): void {
    this.db
      .prepare(
        `INSERT INTO file_leases (
           id, workspace_id, project_id, node_id, holder_member_id, holder_agent_id,
           patterns_json, reason, exclusive, created_at, expires_at, released_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        lease.id,
        lease.workspaceId,
        lease.projectId,
        lease.nodeId,
        lease.holderMemberId,
        lease.holderAgentId ?? null,
        JSON.stringify(lease.patterns),
        lease.reason,
        lease.exclusive ? 1 : 0,
        lease.createdAt,
        lease.expiresAt,
        lease.releasedAt ?? null,
      );
  }

  getFileLease(leaseId: string): FileLease | undefined {
    const row = this.db
      .prepare("SELECT * FROM file_leases WHERE id = ?")
      .get(leaseId) as Record<string, unknown> | undefined;
    return row ? this.mapFileLease(row) : undefined;
  }

  listActiveFileLeases(projectId: string, nowIso: string = new Date().toISOString()): FileLease[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM file_leases
         WHERE project_id = ? AND released_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC`,
      )
      .all(projectId, nowIso) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapFileLease(r));
  }

  releaseFileLease(leaseId: string, releasedAt: string): void {
    this.db
      .prepare("UPDATE file_leases SET released_at = ? WHERE id = ? AND released_at IS NULL")
      .run(releasedAt, leaseId);
  }

  releaseFileLeasesForNodeHolder(
    nodeId: string,
    holderMemberId: string,
    releasedAt: string,
    holderAgentId?: string,
  ): number {
    const stmt = holderAgentId
      ? this.db.prepare(
          `UPDATE file_leases SET released_at = ?
           WHERE node_id = ? AND holder_member_id = ? AND holder_agent_id = ? AND released_at IS NULL`,
        )
      : this.db.prepare(
          `UPDATE file_leases SET released_at = ?
           WHERE node_id = ? AND holder_member_id = ? AND released_at IS NULL`,
        );
    const info = holderAgentId
      ? stmt.run(releasedAt, nodeId, holderMemberId, holderAgentId)
      : stmt.run(releasedAt, nodeId, holderMemberId);
    return Number(info.changes ?? 0);
  }

  // ---- Project Team Lore / Decision Memory ----

  private mapProjectLore(r: Record<string, unknown>): ProjectLoreEntry {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      projectId: String(r.project_id),
      title: String(r.title),
      body: String(r.body),
      category: (String(r.category || "convention") as ProjectLoreCategory),
      scopeGlobs: this.parseJson<string[]>(r.scope_globs_json, []),
      ...(r.source_node_id ? { sourceNodeId: String(r.source_node_id) } : {}),
      ...(r.source_thread_item_id ? { sourceThreadItemId: String(r.source_thread_item_id) } : {}),
      ...(r.source_draft_id ? { sourceDraftId: String(r.source_draft_id) } : {}),
      createdByMemberId: String(r.created_by_member_id),
      ...(r.created_by_agent_id ? { createdByAgentId: String(r.created_by_agent_id) } : {}),
      pinned: Number(r.pinned ?? 0) === 1,
      status: String(r.status) === "archived" ? "archived" : "active",
      version: Number(r.version ?? 1),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  insertProjectLore(entry: ProjectLoreEntry): void {
    this.db
      .prepare(
        `INSERT INTO project_lore (
           id, workspace_id, project_id, title, body, category, scope_globs_json,
           source_node_id, source_thread_item_id, source_draft_id,
           created_by_member_id, created_by_agent_id, pinned, status, version, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.workspaceId,
        entry.projectId,
        entry.title,
        entry.body,
        entry.category,
        JSON.stringify(entry.scopeGlobs),
        entry.sourceNodeId ?? null,
        entry.sourceThreadItemId ?? null,
        entry.sourceDraftId ?? null,
        entry.createdByMemberId,
        entry.createdByAgentId ?? null,
        entry.pinned ? 1 : 0,
        entry.status,
        entry.version,
        entry.createdAt,
        entry.updatedAt,
      );
  }

  getProjectLore(loreId: string): ProjectLoreEntry | undefined {
    const row = this.db
      .prepare("SELECT * FROM project_lore WHERE id = ?")
      .get(loreId) as Record<string, unknown> | undefined;
    return row ? this.mapProjectLore(row) : undefined;
  }

  listProjectLore(projectId: string, includeArchived = true): ProjectLoreEntry[] {
    const rows = (
      includeArchived
        ? this.db
            .prepare(
              `SELECT * FROM project_lore
               WHERE project_id = ?
               ORDER BY status ASC, pinned DESC, updated_at DESC`,
            )
            .all(projectId)
        : this.db
            .prepare(
              `SELECT * FROM project_lore
               WHERE project_id = ? AND status = 'active'
               ORDER BY pinned DESC, updated_at DESC`,
            )
            .all(projectId)
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapProjectLore(r));
  }

  updateProjectLore(entry: ProjectLoreEntry): void {
    this.db
      .prepare(
        `UPDATE project_lore
         SET title = ?, body = ?, category = ?, scope_globs_json = ?,
             pinned = ?, status = ?, version = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        entry.title,
        entry.body,
        entry.category,
        JSON.stringify(entry.scopeGlobs),
        entry.pinned ? 1 : 0,
        entry.status,
        entry.version,
        entry.updatedAt,
        entry.id,
      );
  }

  deleteProjectLore(loreId: string): void {
    this.db.prepare("DELETE FROM project_lore WHERE id = ?").run(loreId);
  }

  // ---- Live Agent Sessions ----

  private mapAgentSession(r: Record<string, unknown>): AgentSession {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      projectId: String(r.project_id),
      nodeId: String(r.node_id),
      memberId: String(r.member_id),
      agentId: String(r.agent_id),
      state: String(r.state || "active") as AgentSessionState,
      currentStep: String(r.current_step ?? ""),
      ...(r.plan_summary ? { planSummary: String(r.plan_summary) } : {}),
      plannedFiles: this.parseJson<string[]>(r.planned_files_json, []),
      ...(this.parseJson<string[]>(r.contract_highlights_json, []).length > 0
        ? { contractHighlights: this.parseJson<string[]>(r.contract_highlights_json, []) }
        : {}),
      ...(this.parseJson<string[]>(r.upstream_assumptions_json, []).length > 0
        ? { upstreamAssumptions: this.parseJson<string[]>(r.upstream_assumptions_json, []) }
        : {}),
      ...(r.blocker_reason ? { blockerReason: String(r.blocker_reason) } : {}),
      planStatus: String(r.plan_status || "none") as AgentPlanReviewStatus,
      ...(r.plan_review_note ? { planReviewNote: String(r.plan_review_note) } : {}),
      startedAt: String(r.started_at),
      lastHeartbeatAt: String(r.last_heartbeat_at),
      updatedAt: String(r.updated_at),
    };
  }

  upsertAgentSession(session: AgentSession): AgentSession {
    this.db
      .prepare(
        `INSERT INTO agent_sessions (
           id, workspace_id, project_id, node_id, member_id, agent_id,
           state, current_step, plan_summary, planned_files_json,
           contract_highlights_json, upstream_assumptions_json, blocker_reason,
           plan_status, plan_review_note,
           started_at, last_heartbeat_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(node_id, agent_id) DO UPDATE SET
           state = excluded.state,
           current_step = excluded.current_step,
           plan_summary = COALESCE(excluded.plan_summary, agent_sessions.plan_summary),
           planned_files_json = CASE
             WHEN excluded.planned_files_json <> '[]' THEN excluded.planned_files_json
             ELSE agent_sessions.planned_files_json
           END,
           contract_highlights_json = CASE
             WHEN excluded.contract_highlights_json <> '[]' THEN excluded.contract_highlights_json
             ELSE agent_sessions.contract_highlights_json
           END,
           upstream_assumptions_json = CASE
             WHEN excluded.upstream_assumptions_json <> '[]' THEN excluded.upstream_assumptions_json
             ELSE agent_sessions.upstream_assumptions_json
           END,
           blocker_reason = COALESCE(excluded.blocker_reason, agent_sessions.blocker_reason),
           plan_status = CASE
             WHEN excluded.plan_status <> 'none' THEN excluded.plan_status
             ELSE agent_sessions.plan_status
           END,
           plan_review_note = COALESCE(excluded.plan_review_note, agent_sessions.plan_review_note),
           last_heartbeat_at = excluded.last_heartbeat_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        session.id,
        session.workspaceId,
        session.projectId,
        session.nodeId,
        session.memberId,
        session.agentId,
        session.state,
        session.currentStep,
        session.planSummary ?? null,
        JSON.stringify(session.plannedFiles),
        JSON.stringify(session.contractHighlights ?? []),
        JSON.stringify(session.upstreamAssumptions ?? []),
        session.blockerReason ?? null,
        session.planStatus,
        session.planReviewNote ?? null,
        session.startedAt,
        session.lastHeartbeatAt,
        session.updatedAt,
      );
    return this.getAgentSessionByNodeAndAgent(session.nodeId, session.agentId) ?? session;
  }

  getAgentSessionByNodeAndAgent(nodeId: string, agentId: string): AgentSession | undefined {
    const row = this.db
      .prepare("SELECT * FROM agent_sessions WHERE node_id = ? AND agent_id = ?")
      .get(nodeId, agentId) as Record<string, unknown> | undefined;
    return row ? this.mapAgentSession(row) : undefined;
  }

  getAgentSession(sessionId: string): AgentSession | undefined {
    const row = this.db
      .prepare("SELECT * FROM agent_sessions WHERE id = ?")
      .get(sessionId) as Record<string, unknown> | undefined;
    return row ? this.mapAgentSession(row) : undefined;
  }

  updateAgentSessionPlanReview(
    sessionId: string,
    planStatus: AgentPlanReviewStatus,
    planReviewNote: string | undefined,
    updatedAt: string,
  ): void {
    this.db
      .prepare(
        `UPDATE agent_sessions
         SET plan_status = ?, plan_review_note = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(planStatus, planReviewNote ?? null, updatedAt, sessionId);
  }

  listProjectAgentSessions(projectId: string): AgentSession[] {
    const rows = this.db
      .prepare("SELECT * FROM agent_sessions WHERE project_id = ? ORDER BY updated_at DESC")
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAgentSession(r));
  }

  deleteAgentSession(sessionId: string): boolean {
    this.db.prepare("DELETE FROM session_continuations WHERE session_id=?").run(sessionId);
    const res = this.db.prepare("DELETE FROM agent_sessions WHERE id = ?").run(sessionId);
    return Number(res.changes ?? 0) > 0;
  }

  // ---- Mid-Flight Steering Directives ----

  private mapSteeringDirective(r: Record<string, unknown>): SteeringDirective {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      projectId: String(r.project_id),
      nodeId: String(r.node_id),
      targetMemberId: String(r.target_member_id),
      ...(r.target_agent_id ? { targetAgentId: String(r.target_agent_id) } : {}),
      authorMemberId: String(r.author_member_id),
      priority: String(r.priority) === "urgent" ? "urgent" : "normal",
      body: String(r.body),
      ...(r.artifact_id ? { artifactId: String(r.artifact_id) } : {}),
      ...(r.artifact_version !== null && r.artifact_version !== undefined
        ? { artifactVersion: Number(r.artifact_version) }
        : {}),
      ...(r.quote ? { quote: String(r.quote) } : {}),
      status: String(r.status || "pending") as SteeringDirectiveStatus,
      createdAt: String(r.created_at),
      ...(r.delivered_at ? { deliveredAt: String(r.delivered_at) } : {}),
      ...(r.acknowledged_at ? { acknowledgedAt: String(r.acknowledged_at) } : {}),
    };
  }

  insertSteeringDirective(d: SteeringDirective): void {
    this.db
      .prepare(
        `INSERT INTO steering_directives (
           id, workspace_id, project_id, node_id, target_member_id, target_agent_id,
           author_member_id, priority, body, artifact_id, artifact_version, quote,
           status, created_at, delivered_at, acknowledged_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.id,
        d.workspaceId,
        d.projectId,
        d.nodeId,
        d.targetMemberId,
        d.targetAgentId ?? null,
        d.authorMemberId,
        d.priority,
        d.body,
        d.artifactId ?? null,
        d.artifactVersion ?? null,
        d.quote ?? null,
        d.status,
        d.createdAt,
        d.deliveredAt ?? null,
        d.acknowledgedAt ?? null,
      );
  }

  getSteeringDirective(directiveId: string): SteeringDirective | undefined {
    const row = this.db
      .prepare("SELECT * FROM steering_directives WHERE id = ?")
      .get(directiveId) as Record<string, unknown> | undefined;
    return row ? this.mapSteeringDirective(row) : undefined;
  }

  listProjectSteeringDirectives(projectId: string, limit = 120): SteeringDirective[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM steering_directives
         WHERE project_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(projectId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSteeringDirective(r));
  }

  listUndeliveredSteeringForMember(
    memberId: string,
    options: { agentId?: string; projectId?: string; nodeId?: string; includeDeliveredUnacked?: boolean } = {},
  ): SteeringDirective[] {
    const statuses = options.includeDeliveredUnacked ? "('pending', 'delivered')" : "('pending')";
    const clauses = [`target_member_id = ?`, `status IN ${statuses}`];
    const params: Array<string | number> = [memberId];
    if (options.projectId) {
      clauses.push("project_id = ?");
      params.push(options.projectId);
    }
    if (options.nodeId) {
      clauses.push("node_id = ?");
      params.push(options.nodeId);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM steering_directives
         WHERE ${clauses.join(" AND ")}
         ORDER BY CASE priority WHEN 'urgent' THEN 0 ELSE 1 END, created_at ASC
         LIMIT 20`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows
      .map((r) => this.mapSteeringDirective(r))
      .filter((d) => !options.agentId || !d.targetAgentId || d.targetAgentId === options.agentId);
  }

  markSteeringStatus(
    directiveId: string,
    status: SteeringDirectiveStatus,
    nowIso: string,
  ): void {
    if (status === "delivered") {
      this.db
        .prepare(
          `UPDATE steering_directives
           SET status = 'delivered', delivered_at = COALESCE(delivered_at, ?)
           WHERE id = ? AND status = 'pending'`,
        )
        .run(nowIso, directiveId);
    } else if (status === "acknowledged") {
      this.db
        .prepare(
          `UPDATE steering_directives
           SET status = 'acknowledged',
               delivered_at = COALESCE(delivered_at, ?),
               acknowledged_at = ?
           WHERE id = ?`,
        )
        .run(nowIso, nowIso, directiveId);
    } else if (status === "dismissed") {
      this.db
        .prepare("UPDATE steering_directives SET status = 'dismissed' WHERE id = ?")
        .run(directiveId);
    }
  }

  // ---- Aggregate Queries for Collaboration Efficiency Metrics (No Private Bodies Exposed) ----

  listProjectDraftSummaries(
    projectId: string,
    sinceIso: string,
  ): Array<{
    id: string;
    nodeId: string;
    ownerMemberId: string;
    agentId: string;
    status: PrivateDraft["status"];
    createdAt: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT d.id, d.node_id, d.owner_member_id, d.agent_id, d.status, d.created_at
         FROM private_drafts d
         JOIN work_nodes n ON n.id = d.node_id
         WHERE n.project_id = ? AND d.created_at >= ?`,
      )
      .all(projectId, sinceIso) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      nodeId: String(r.node_id),
      ownerMemberId: String(r.owner_member_id),
      agentId: String(r.agent_id),
      status: String(r.status) as PrivateDraft["status"],
      createdAt: String(r.created_at),
    }));
  }

  listProjectDispatchTimings(
    projectId: string,
    sinceIso: string,
  ): Array<{
    id: string;
    targetKind: AgentDispatchTargetKind;
    status: AgentDispatchStatus;
    createdAt: string;
    approvedAt?: string;
    readAt?: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, target_kind, status, created_at, approved_at, consumed_at
         FROM agent_dispatches
         WHERE project_id = ? AND created_at >= ?`,
      )
      .all(projectId, sinceIso) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      targetKind: String(r.target_kind) as AgentDispatchTargetKind,
      status: String(r.status) as AgentDispatchStatus,
      ...(r.grant_json ? { grant: JSON.parse(String(r.grant_json)) } : {}),
      ...(r.released_at ? { releasedAt: String(r.released_at) } : {}),
      createdAt: String(r.created_at),
      ...(r.approved_at ? { approvedAt: String(r.approved_at) } : {}),
      ...(r.consumed_at ? { readAt: String(r.consumed_at) } : {}),
    }));
  }

  listProjectAuditCounts(
    projectId: string,
    sinceIso: string,
  ): Array<{ agentId: string; method: string; target: string; status: string }> {
    const rows = this.db
      .prepare(
        `SELECT agent_id, method, target, status
         FROM mcp_audit_logs
         WHERE project_id = ? AND created_at >= ?`,
      )
      .all(projectId, sinceIso) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      agentId: String(r.agent_id),
      method: String(r.method),
      target: String(r.target),
      status: String(r.status),
    }));
  }

  // ---- Built-in Coordinator Agent (Rossy Steward) Persistence ----

  private mapCoordinatorSettingsRow(r: Record<string, unknown>): StoredCoordinatorSettings {
    const rawScenarios = this.parseJson<string[]>(r.enabled_scenarios_json, ALL_COORDINATOR_SCENARIOS);
    const validScenarios = rawScenarios.filter((s): s is CoordinatorScenario =>
      ALL_COORDINATOR_SCENARIOS.includes(s as CoordinatorScenario),
    );
    const rawQuiet = this.parseJson<Partial<CoordinatorQuietHours>>(r.quiet_hours_json, {});
    return {
      projectId: String(r.project_id),
      workspaceId: String(r.workspace_id),
      enabled: Number(r.enabled ?? 1) === 1,
      mode:
        r.mode === "federated_agents" ||
        r.mode === "byok_llm" ||
        r.mode === "trial_llm" ||
        r.mode === "rules_only"
          ? r.mode
          : "federated_agents",
      fallbackPolicy:
        r.fallback_policy === "rules_only" ? "rules_only" : "cloud_then_rules",
      federatedTimeoutSeconds: Math.max(
        5,
        Math.min(900, Math.round(Number(r.federated_timeout_seconds ?? 120) || 120)),
      ),
      maxNegotiationRounds: Math.max(
        1,
        Math.min(3, Math.round(Number(r.max_negotiation_rounds ?? 2) || 2)),
      ),
      allowMemberAgentReview:
        r.allow_member_agent_review === undefined || r.allow_member_agent_review === null
          ? true
          : Number(r.allow_member_agent_review) !== 0,
      llmProvider: String(r.llm_provider || "openai_compat"),
      apiBaseUrl: String(r.api_base_url || ""),
      model: String(r.model || ""),
      compatMode:
        r.compat_mode === "tool_calls" || r.compat_mode === "json_react"
          ? r.compat_mode
          : "auto",
      encryptedApiKey: String(r.encrypted_api_key || ""),
      apiKeyHint: String(r.api_key_hint || ""),
      enabledScenarios: validScenarios.length > 0 ? validScenarios : [...ALL_COORDINATOR_SCENARIOS],
      dailyTokenLimit: Math.max(1000, Number(r.daily_token_limit ?? 100_000)),
      maxProactiveCardsPerDay: Math.max(1, Number(r.max_proactive_cards_per_day ?? 5)),
      quietHours: {
        enabled: Boolean(rawQuiet.enabled ?? DEFAULT_COORDINATOR_QUIET_HOURS.enabled),
        start: String(rawQuiet.start || DEFAULT_COORDINATOR_QUIET_HOURS.start),
        end: String(rawQuiet.end || DEFAULT_COORDINATOR_QUIET_HOURS.end),
        timezone: String(rawQuiet.timezone || DEFAULT_COORDINATOR_QUIET_HOURS.timezone),
      },
      updatedByMemberId: String(r.updated_by_member_id || ""),
      updatedAt: String(r.updated_at),
    };
  }

  getCoordinatorSettings(projectId: string): StoredCoordinatorSettings | undefined {
    const row = this.db
      .prepare("SELECT * FROM coordinator_settings WHERE project_id = ?")
      .get(projectId) as Record<string, unknown> | undefined;
    return row ? this.mapCoordinatorSettingsRow(row) : undefined;
  }

  upsertCoordinatorSettings(settings: StoredCoordinatorSettings): void {
    this.db
      .prepare(
        `INSERT INTO coordinator_settings (
           project_id, workspace_id, enabled, mode, fallback_policy, federated_timeout_seconds,
           max_negotiation_rounds, allow_member_agent_review,
           llm_provider, api_base_url, model,
           compat_mode, encrypted_api_key, api_key_hint, enabled_scenarios_json,
           daily_token_limit, max_proactive_cards_per_day, quiet_hours_json,
           updated_by_member_id, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           workspace_id = excluded.workspace_id,
           enabled = excluded.enabled,
           mode = excluded.mode,
           fallback_policy = excluded.fallback_policy,
           federated_timeout_seconds = excluded.federated_timeout_seconds,
           max_negotiation_rounds = excluded.max_negotiation_rounds,
           allow_member_agent_review = excluded.allow_member_agent_review,
           llm_provider = excluded.llm_provider,
           api_base_url = excluded.api_base_url,
           model = excluded.model,
           compat_mode = excluded.compat_mode,
           encrypted_api_key = excluded.encrypted_api_key,
           api_key_hint = excluded.api_key_hint,
           enabled_scenarios_json = excluded.enabled_scenarios_json,
           daily_token_limit = excluded.daily_token_limit,
           max_proactive_cards_per_day = excluded.max_proactive_cards_per_day,
           quiet_hours_json = excluded.quiet_hours_json,
           updated_by_member_id = excluded.updated_by_member_id,
           updated_at = excluded.updated_at`,
      )
      .run(
        settings.projectId,
        settings.workspaceId,
        settings.enabled ? 1 : 0,
        settings.mode,
        settings.fallbackPolicy,
        settings.federatedTimeoutSeconds,
        Math.max(1, Math.min(3, Math.round(settings.maxNegotiationRounds ?? 2))),
        settings.allowMemberAgentReview ? 1 : 0,
        settings.llmProvider,
        settings.apiBaseUrl,
        settings.model,
        settings.compatMode,
        settings.encryptedApiKey,
        settings.apiKeyHint,
        JSON.stringify(settings.enabledScenarios),
        settings.dailyTokenLimit,
        settings.maxProactiveCardsPerDay,
        JSON.stringify(settings.quietHours),
        settings.updatedByMemberId,
        settings.updatedAt,
      );
  }

  private mapCoordinatorJobRow(r: Record<string, unknown>): CoordinatorJob {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      projectId: String(r.project_id),
      scenario: String(r.scenario) as CoordinatorScenario,
      dedupeKey: String(r.dedupe_key),
      triggerEvent: String(r.trigger_event),
      payload: this.parseJson<Record<string, unknown>>(r.payload_json, {}),
      runAt: String(r.run_at),
      status: String(r.status) as CoordinatorJobStatus,
      attempts: Number(r.attempts ?? 0),
      ...(r.last_error ? { lastError: String(r.last_error) } : {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  findPendingCoordinatorJobByDedupeKey(
    projectId: string,
    dedupeKey: string,
  ): CoordinatorJob | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM coordinator_jobs
         WHERE project_id = ? AND dedupe_key = ? AND status = 'pending'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(projectId, dedupeKey) as Record<string, unknown> | undefined;
    return row ? this.mapCoordinatorJobRow(row) : undefined;
  }

  upsertCoordinatorJob(job: CoordinatorJob): void {
    this.nonDomainWriteCount += 1;
    this.db
      .prepare(
        `INSERT INTO coordinator_jobs (
           id, workspace_id, project_id, scenario, dedupe_key, trigger_event,
           payload_json, run_at, status, attempts, last_error, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           trigger_event = excluded.trigger_event,
           payload_json = excluded.payload_json,
           run_at = excluded.run_at,
           status = excluded.status,
           attempts = excluded.attempts,
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`,
      )
      .run(
        job.id,
        job.workspaceId,
        job.projectId,
        job.scenario,
        job.dedupeKey,
        job.triggerEvent,
        JSON.stringify(job.payload),
        job.runAt,
        job.status,
        job.attempts,
        job.lastError ?? null,
        job.createdAt,
        job.updatedAt,
      );
  }

  getCoordinatorJob(id: string): CoordinatorJob | undefined {
    const row = this.db
      .prepare("SELECT * FROM coordinator_jobs WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapCoordinatorJobRow(row) : undefined;
  }

  listPendingCoordinatorJobs(limit = 200): CoordinatorJob[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM coordinator_jobs
         WHERE status IN ('pending', 'running')
         ORDER BY run_at ASC
         LIMIT ?`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCoordinatorJobRow(r));
  }

  updateCoordinatorJobStatus(
    id: string,
    status: CoordinatorJobStatus,
    patch: { attempts?: number; lastError?: string | null; updatedAt?: string } = {},
  ): void {
    this.nonDomainWriteCount += 1;
    const nowIso = patch.updatedAt ?? new Date().toISOString();
    if (patch.attempts !== undefined) {
      this.db
        .prepare(
          `UPDATE coordinator_jobs
           SET status = ?, attempts = ?, last_error = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(status, patch.attempts, patch.lastError ?? null, nowIso, id);
    } else {
      this.db
        .prepare(
          `UPDATE coordinator_jobs
           SET status = ?, last_error = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(status, patch.lastError ?? null, nowIso, id);
    }
  }

  private mapCoordinatorRunRow(r: Record<string, unknown>): CoordinatorRun {
    const scope = this.parseJson<CoordinatorVisibilityScope>(r.visibility_scope_json, {
      groupVisibility: "project",
      groupIds: [],
    });
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      projectId: String(r.project_id),
      ...(r.job_id ? { jobId: String(r.job_id) } : {}),
      scenario: String(r.scenario) as CoordinatorScenario,
      triggerSummary: String(r.trigger_summary),
      engine: String(r.engine),
      outcome: String(r.outcome) as CoordinatorRunOutcome,
      outcomeReason: String(r.outcome_reason || ""),
      steps: this.parseJson<CoordinatorRunStep[]>(r.steps_json, []),
      promptTokens: Number(r.prompt_tokens ?? 0),
      completionTokens: Number(r.completion_tokens ?? 0),
      durationMs: Number(r.duration_ms ?? 0),
      proposalIds: this.parseJson<string[]>(r.proposal_ids_json, []),
      visibilityScope: {
        groupVisibility: scope.groupVisibility === "group_only" ? "group_only" : "project",
        groupIds: Array.isArray(scope.groupIds) ? scope.groupIds.map(String) : [],
      },
      createdAt: String(r.created_at),
    };
  }

  insertCoordinatorRun(run: CoordinatorRun): void {
    this.nonDomainWriteCount += 1;
    this.db
      .prepare(
        `INSERT INTO coordinator_runs (
           id, workspace_id, project_id, job_id, scenario, trigger_summary,
           engine, outcome, outcome_reason, steps_json, prompt_tokens,
           completion_tokens, duration_ms, proposal_ids_json, visibility_scope_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id,
        run.workspaceId,
        run.projectId,
        run.jobId ?? null,
        run.scenario,
        run.triggerSummary,
        run.engine,
        run.outcome,
        run.outcomeReason,
        JSON.stringify(run.steps),
        run.promptTokens,
        run.completionTokens,
        run.durationMs,
        JSON.stringify(run.proposalIds),
        JSON.stringify(run.visibilityScope),
        run.createdAt,
      );
  }

  getCoordinatorRun(id: string): CoordinatorRun | undefined {
    const row = this.db
      .prepare("SELECT * FROM coordinator_runs WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapCoordinatorRunRow(row) : undefined;
  }

  listCoordinatorRuns(
    projectId: string,
    options: { limit?: number; sinceIso?: string } = {},
  ): CoordinatorRun[] {
    const limit = Math.max(1, Math.min(200, options.limit ?? 50));
    const rows = options.sinceIso
      ? (this.db
          .prepare(
            `SELECT * FROM coordinator_runs
             WHERE project_id = ? AND created_at >= ?
             ORDER BY created_at DESC LIMIT ?`,
          )
          .all(projectId, options.sinceIso, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT * FROM coordinator_runs
             WHERE project_id = ?
             ORDER BY created_at DESC LIMIT ?`,
          )
          .all(projectId, limit) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapCoordinatorRunRow(r));
  }

  sumCoordinatorTokensSince(projectId: string, sinceIso: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total
         FROM coordinator_runs
         WHERE project_id = ? AND created_at >= ?`,
      )
      .get(projectId, sinceIso) as { total: number } | undefined;
    return Number(row?.total ?? 0);
  }

  sumWorkspaceTrialTokensSince(workspaceId: string, sinceIso: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total
         FROM coordinator_runs
         WHERE workspace_id = ? AND created_at >= ? AND engine LIKE 'trial:%'`,
      )
      .get(workspaceId, sinceIso) as { total: number } | undefined;
    return Number(row?.total ?? 0);
  }

  private mapCoordinatorProposalRow(r: Record<string, unknown>): CoordinatorProposal {
    const rawTier = String(r.source_tier || "");
    const sourceTier: CoordinatorSourceTier | undefined =
      rawTier === "federated_agents" ||
      rawTier === "federated_partial" ||
      rawTier === "cloud_llm" ||
      rawTier === "trial_llm" ||
      rawTier === "rules"
        ? rawTier
        : undefined;
    const enriched = this.parseJson<CoordinatorProposalEnrichment[]>(
      r.enriched_by_agents_json,
      [],
    );
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      projectId: String(r.project_id),
      runId: String(r.run_id),
      scenario: String(r.scenario) as CoordinatorScenario,
      kind: String(r.kind) as CoordinatorProposalKind,
      severity:
        r.severity === "info" || r.severity === "urgent" ? r.severity : "warn",
      title: String(r.title),
      rationale: String(r.rationale),
      confidence: Number(r.confidence ?? 0.85),
      engine: String(r.engine),
      ...(sourceTier ? { sourceTier } : {}),
      ...(r.ticket_id ? { ticketId: String(r.ticket_id) } : {}),
      ...(Number(r.needs_local_verification ?? 0) === 1
        ? { needsLocalVerification: true }
        : {}),
      ...(enriched.length > 0 ? { enrichedByAgents: enriched } : {}),
      targetMemberIds: this.parseJson<string[]>(r.target_member_ids_json, []),
      relatedNodeIds: this.parseJson<string[]>(r.related_node_ids_json, []),
      groupVisibility: r.group_visibility === "group_only" ? "group_only" : "project",
      groupIds: this.parseJson<string[]>(r.group_ids_json, []),
      evidence: this.parseJson<CoordinatorEvidenceItem[]>(r.evidence_json, []),
      actionPayload: this.parseJson<CoordinatorProposalActionPayload>(r.action_payload_json, {}),
      status: String(r.status) as CoordinatorProposalStatus,
      ...(r.resolved_by_member_id ? { resolvedByMemberId: String(r.resolved_by_member_id) } : {}),
      ...(r.resolved_action_note ? { resolvedActionNote: String(r.resolved_action_note) } : {}),
      createdEntityIds: this.parseJson<string[]>(r.created_entity_ids_json, []),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      expiresAt: String(r.expires_at),
    };
  }

  insertCoordinatorProposal(proposal: CoordinatorProposal): void {
    this.db
      .prepare(
        `INSERT INTO coordinator_proposals (
           id, workspace_id, project_id, run_id, scenario, kind, severity,
           title, rationale, confidence, engine, source_tier, ticket_id,
           needs_local_verification, enriched_by_agents_json,
           target_member_ids_json,
           related_node_ids_json, group_visibility, group_ids_json,
           evidence_json, action_payload_json, status, resolved_by_member_id,
           resolved_action_note, created_entity_ids_json, created_at, updated_at, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        proposal.id,
        proposal.workspaceId,
        proposal.projectId,
        proposal.runId,
        proposal.scenario,
        proposal.kind,
        proposal.severity,
        proposal.title,
        proposal.rationale,
        proposal.confidence,
        proposal.engine,
        proposal.sourceTier ?? null,
        proposal.ticketId ?? null,
        proposal.needsLocalVerification ? 1 : 0,
        JSON.stringify(proposal.enrichedByAgents ?? []),
        JSON.stringify(proposal.targetMemberIds),
        JSON.stringify(proposal.relatedNodeIds),
        proposal.groupVisibility,
        JSON.stringify(proposal.groupIds),
        JSON.stringify(proposal.evidence),
        JSON.stringify(proposal.actionPayload),
        proposal.status,
        proposal.resolvedByMemberId ?? null,
        proposal.resolvedActionNote ?? null,
        JSON.stringify(proposal.createdEntityIds),
        proposal.createdAt,
        proposal.updatedAt,
        proposal.expiresAt,
      );
  }

  updateCoordinatorProposalEnrichment(
    id: string,
    patch: {
      severity?: CoordinatorSeverity;
      title?: string;
      rationale?: string;
      confidence?: number;
      engine?: string;
      sourceTier?: CoordinatorSourceTier;
      ticketId?: string;
      needsLocalVerification?: boolean;
      enrichedByAgents?: CoordinatorProposalEnrichment[];
      evidence?: CoordinatorEvidenceItem[];
      actionPayload?: CoordinatorProposalActionPayload;
      targetMemberIds?: string[];
      relatedNodeIds?: string[];
      visibilityScope?: CoordinatorVisibilityScope;
      updatedAt?: string;
    },
  ): CoordinatorProposal | undefined {
    const existing = this.getCoordinatorProposal(id);
    if (!existing) return undefined;
    const nowIso = patch.updatedAt ?? new Date().toISOString();
    const next: CoordinatorProposal = {
      ...existing,
      ...(patch.severity ? { severity: patch.severity } : {}),
      ...(patch.title ? { title: patch.title } : {}),
      ...(patch.rationale ? { rationale: patch.rationale } : {}),
      ...(typeof patch.confidence === "number" ? { confidence: patch.confidence } : {}),
      ...(patch.engine ? { engine: patch.engine } : {}),
      ...(patch.sourceTier ? { sourceTier: patch.sourceTier } : {}),
      ...(patch.ticketId ? { ticketId: patch.ticketId } : {}),
      ...(patch.needsLocalVerification !== undefined
        ? { needsLocalVerification: patch.needsLocalVerification }
        : {}),
      ...(patch.enrichedByAgents ? { enrichedByAgents: patch.enrichedByAgents } : {}),
      ...(patch.evidence ? { evidence: patch.evidence } : {}),
      ...(patch.actionPayload ? { actionPayload: patch.actionPayload } : {}),
      ...(patch.targetMemberIds ? { targetMemberIds: patch.targetMemberIds } : {}),
      ...(patch.relatedNodeIds ? { relatedNodeIds: patch.relatedNodeIds } : {}),
      ...patch.visibilityScope,
      updatedAt: nowIso,
    };
    this.db
      .prepare(
        `UPDATE coordinator_proposals
         SET severity = ?,
             title = ?,
             rationale = ?,
             confidence = ?,
             engine = ?,
             source_tier = ?,
             ticket_id = ?,
             needs_local_verification = ?,
             enriched_by_agents_json = ?,
             target_member_ids_json = ?,
             related_node_ids_json = ?,
             group_visibility = ?,
             group_ids_json = ?,
             evidence_json = ?,
             action_payload_json = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        next.severity,
        next.title,
        next.rationale,
        next.confidence,
        next.engine,
        next.sourceTier ?? null,
        next.ticketId ?? null,
        next.needsLocalVerification ? 1 : 0,
        JSON.stringify(next.enrichedByAgents ?? []),
        JSON.stringify(next.targetMemberIds),
        JSON.stringify(next.relatedNodeIds),
        next.groupVisibility,
        JSON.stringify(next.groupIds),
        JSON.stringify(next.evidence),
        JSON.stringify(next.actionPayload),
        nowIso,
        id,
      );
    return this.getCoordinatorProposal(id);
  }

  getCoordinatorProposal(id: string): CoordinatorProposal | undefined {
    const row = this.db
      .prepare("SELECT * FROM coordinator_proposals WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapCoordinatorProposalRow(row) : undefined;
  }

  listCoordinatorProposals(
    projectId: string,
    options: {
      statuses?: CoordinatorProposalStatus[];
      sinceIso?: string;
      limit?: number;
    } = {},
  ): CoordinatorProposal[] {
    const limit = Math.max(1, Math.min(200, options.limit ?? 80));
    const clauses = ["project_id = ?"];
    const params: Array<string | number> = [projectId];
    if (options.statuses && options.statuses.length > 0) {
      clauses.push(`status IN (${options.statuses.map(() => "?").join(", ")})`);
      params.push(...options.statuses);
    }
    if (options.sinceIso) {
      clauses.push("created_at >= ?");
      params.push(options.sinceIso);
    }
    params.push(limit);
    const rows = this.db
      .prepare(
        `SELECT * FROM coordinator_proposals
         WHERE ${clauses.join(" AND ")}
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCoordinatorProposalRow(r));
  }

  updateCoordinatorProposalResolution(
    id: string,
    patch: {
      status: CoordinatorProposalStatus;
      resolvedByMemberId: string;
      resolvedActionNote?: string;
      createdEntityIds?: string[];
      updatedAt?: string;
    },
  ): void {
    const nowIso = patch.updatedAt ?? new Date().toISOString();
    this.db
      .prepare(
        `UPDATE coordinator_proposals
         SET status = ?,
             resolved_by_member_id = ?,
             resolved_action_note = ?,
             created_entity_ids_json = COALESCE(?, created_entity_ids_json),
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.status,
        patch.resolvedByMemberId,
        patch.resolvedActionNote ?? null,
        patch.createdEntityIds ? JSON.stringify(patch.createdEntityIds) : null,
        nowIso,
        id,
      );
  }

  countCoordinatorProposalsSince(projectId: string, sinceIso: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM coordinator_proposals
         WHERE project_id = ? AND created_at >= ?`,
      )
      .get(projectId, sinceIso) as { cnt: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  expireStaleCoordinatorProposals(nowIso: string): number {
    const res = this.db
      .prepare(
        `UPDATE coordinator_proposals
         SET status = 'expired', updated_at = ?
         WHERE status = 'pending' AND expires_at <= ?`,
      )
      .run(nowIso, nowIso);
    return Number(res.changes ?? 0);
  }

  /**
   * Automatically supersedes prior pending `handoff_drift` Steward proposals and pending debounced jobs
   * for the same (projectId, sourceNodeId, logicalKey) when a newer artifact revision is published.
   */
  supersedeHandoffDriftProposals(
    projectId: string,
    sourceNodeId: string,
    logicalKey: string,
    excludeArtifactId: string,
    nowIso: string,
  ): number {
    const normKey = normalizeArtifactLogicalKey(logicalKey);
    const pending = this.listCoordinatorProposals(projectId, { statuses: ["pending"], limit: 200 });
    let changed = 0;
    for (const p of pending) {
      if (p.scenario !== "handoff_drift") continue;
      if (p.actionPayload.sourceNodeId !== sourceNodeId) continue;
      if (p.actionPayload.artifactId === excludeArtifactId) continue;
      const pKey = normalizeArtifactLogicalKey(p.actionPayload.logicalKey);
      if (pKey !== normKey) continue;
      this.updateCoordinatorProposalResolution(p.id, {
        status: "expired",
        resolvedByMemberId: "system",
        resolvedActionNote: `superseded_by_artifact:${excludeArtifactId}`,
        updatedAt: nowIso,
      });
      changed += 1;
    }
    const dedupeKey = `handoff_drift:${projectId}:${sourceNodeId}:${normKey}`;
    const legacyDedupeKey = `handoff_drift:${projectId}:${sourceNodeId}:${logicalKey.trim().toLowerCase()}`;
    this.db
      .prepare(
        `UPDATE coordinator_jobs
         SET status = 'skipped', last_error = 'superseded_by_newer_artifact', updated_at = ?
         WHERE project_id = ? AND status = 'pending' AND (dedupe_key = ? OR dedupe_key = ?)`,
      )
      .run(nowIso, projectId, dedupeKey, legacyDedupeKey);
    return changed;
  }

  /**
   * Auto-converges pending `handoff_drift` Steward proposals when corresponding ImpactReviews are resolved.
   */
  autoResolveHandoffProposalsForReview(
    projectId: string,
    artifactId: string,
    options: {
      scopeResolved?: boolean;
      resolvedNodeId?: string;
      resolvedMemberId?: string;
      resolvedImpactReviewId?: string;
      nowIso?: string;
    },
  ): number {
    const nowIso = options.nowIso ?? new Date().toISOString();
    const pending = this.listCoordinatorProposals(projectId, { statuses: ["pending"], limit: 200 });
    const openReviewsForArtifact = options.resolvedNodeId
      ? this.listImpactReviews(projectId).filter(
          (r) =>
            r.artifactId === artifactId &&
            r.decision === "review" &&
            !r.resolution &&
            r.id !== options.resolvedImpactReviewId,
        )
      : [];
    let changed = 0;
    for (const p of pending) {
      if (p.scenario !== "handoff_drift") continue;
      if (p.actionPayload.artifactId !== artifactId) continue;

      if (options.scopeResolved && p.actionPayload.driftRole === "unknown_scope_assist") {
        this.updateCoordinatorProposalResolution(p.id, {
          status: "dismissed",
          resolvedByMemberId: options.resolvedMemberId ?? "system",
          resolvedActionNote: "auto_resolved_unknown_scope_confirmed",
          updatedAt: nowIso,
        });
        changed += 1;
        continue;
      }

      if (options.resolvedNodeId && p.actionPayload.driftRole !== "unknown_scope_assist") {
        const targets = p.actionPayload.steeringTargets ?? [];
        const hasOtherOpenReviewOnNode = openReviewsForArtifact.some(
          (r) => r.nodeId === options.resolvedNodeId,
        );
        const prevLinked = p.actionPayload.linkedImpactReviewIds;
        const nextLinked =
          options.resolvedImpactReviewId && Array.isArray(prevLinked)
            ? prevLinked.filter((id) => id !== options.resolvedImpactReviewId)
            : prevLinked;

        if (hasOtherOpenReviewOnNode) {
          if (
            Array.isArray(prevLinked) &&
            Array.isArray(nextLinked) &&
            nextLinked.length !== prevLinked.length
          ) {
            const nextPayload = { ...p.actionPayload, linkedImpactReviewIds: nextLinked };
            this.db
              .prepare(
                `UPDATE coordinator_proposals
                 SET action_payload_json = ?, updated_at = ?
                 WHERE id = ?`,
              )
              .run(JSON.stringify(nextPayload), nowIso, p.id);
            changed += 1;
          }
          continue;
        }

        // A review covers an output, not an individual owner. Once the last
        // output on this branch is settled, all its co-owners are done here.
        const remainingTargets = targets.filter(t => t.targetNodeId !== options.resolvedNodeId);
        if (remainingTargets.length === targets.length) continue;
        if (remainingTargets.length === 0) {
          this.updateCoordinatorProposalResolution(p.id, {
            status: "dismissed",
            resolvedByMemberId: options.resolvedMemberId ?? "system",
            resolvedActionNote: "auto_resolved_impact_review_closed",
            updatedAt: nowIso,
          });
        } else {
          const nextTargets = Array.from(new Set(remainingTargets.map((t) => t.targetMemberId)));
          const nextPayload = {
            ...p.actionPayload,
            steeringTargets: remainingTargets,
            ...(nextLinked ? { linkedImpactReviewIds: nextLinked } : {}),
          };
          if (nextPayload.suggestedCommentNodeId === options.resolvedNodeId) {
            delete nextPayload.suggestedCommentNodeId;
            delete nextPayload.suggestedCommentBody;
          }
          this.updateCoordinatorProposalEnrichment(p.id, {
            targetMemberIds: nextTargets,
            relatedNodeIds: p.relatedNodeIds.filter(id => id !== options.resolvedNodeId),
            actionPayload: nextPayload,
            updatedAt: nowIso,
          });
        }
        changed += 1;
      }
    }
    return changed;
  }

  // ---- Federated User-Agent Coordination Tickets ----

  private mapCoordinationTicketRow(r: Record<string, unknown>): CoordinationTicket {
    const roundBrief = String(r.round_brief_text || "");
    const roundHistory = this.parseJson<CoordinationRoundSnapshot[]>(r.round_history_json, []);
    const seenHashes = this.parseJson<string[]>(r.seen_contract_hashes_json, []);
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      projectId: String(r.project_id),
      scenario: String(r.scenario) as CoordinatorScenario,
      dedupeKey: String(r.dedupe_key),
      triggerSummary: String(r.trigger_summary),
      involvedNodeIds: this.parseJson<string[]>(r.involved_node_ids_json, []),
      requestedMemberIds: this.parseJson<string[]>(r.requested_member_ids_json, []),
      groupVisibility: r.group_visibility === "group_only" ? "group_only" : "project",
      groupIds: this.parseJson<string[]>(r.group_ids_json, []),
      chainDossierText: String(r.chain_dossier_text || ""),
      contextPayload: this.parseJson<Record<string, unknown>>(r.context_payload_json, {}),
      round: Math.max(1, Math.round(Number(r.round ?? 1) || 1)),
      maxRounds: Math.max(1, Math.min(3, Math.round(Number(r.max_rounds ?? 2) || 2))),
      ...(roundBrief ? { roundBriefText: roundBrief } : {}),
      ...(roundHistory.length > 0 ? { roundHistory } : {}),
      ...(seenHashes.length > 0 ? { seenContractHashes: seenHashes } : {}),
      assessments: this.parseJson<CoordinationAssessment[]>(r.assessments_json, []),
      status: String(r.status || "open") as CoordinationTicketStatus,
      ...(r.proposal_id ? { proposalId: String(r.proposal_id) } : {}),
      ...(r.run_id ? { runId: String(r.run_id) } : {}),
      deadlineAt: String(r.deadline_at),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  upsertCoordinationTicket(ticket: CoordinationTicket): void {
    this.nonDomainWriteCount += 1;
    this.db
      .prepare(
        `INSERT INTO coordination_tickets (
           id, workspace_id, project_id, scenario, dedupe_key, trigger_summary,
           involved_node_ids_json, requested_member_ids_json,
           group_visibility, group_ids_json, chain_dossier_text, context_payload_json,
           round, max_rounds, round_brief_text, round_history_json, seen_contract_hashes_json,
           assessments_json, status, proposal_id, run_id, deadline_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           trigger_summary = excluded.trigger_summary,
           involved_node_ids_json = excluded.involved_node_ids_json,
           requested_member_ids_json = excluded.requested_member_ids_json,
           group_visibility = excluded.group_visibility,
           group_ids_json = excluded.group_ids_json,
           chain_dossier_text = excluded.chain_dossier_text,
           context_payload_json = excluded.context_payload_json,
           round = excluded.round,
           max_rounds = excluded.max_rounds,
           round_brief_text = excluded.round_brief_text,
           round_history_json = excluded.round_history_json,
           seen_contract_hashes_json = excluded.seen_contract_hashes_json,
           assessments_json = excluded.assessments_json,
           status = excluded.status,
           proposal_id = excluded.proposal_id,
           run_id = excluded.run_id,
           deadline_at = excluded.deadline_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        ticket.id,
        ticket.workspaceId,
        ticket.projectId,
        ticket.scenario,
        ticket.dedupeKey,
        ticket.triggerSummary,
        JSON.stringify(ticket.involvedNodeIds),
        JSON.stringify(ticket.requestedMemberIds),
        ticket.groupVisibility,
        JSON.stringify(ticket.groupIds),
        ticket.chainDossierText,
        JSON.stringify(ticket.contextPayload),
        Math.max(1, Math.round(ticket.round ?? 1)),
        Math.max(1, Math.min(3, Math.round(ticket.maxRounds ?? 2))),
        ticket.roundBriefText ?? "",
        JSON.stringify(ticket.roundHistory ?? []),
        JSON.stringify(ticket.seenContractHashes ?? []),
        JSON.stringify(ticket.assessments),
        ticket.status,
        ticket.proposalId ?? null,
        ticket.runId ?? null,
        ticket.deadlineAt,
        ticket.createdAt,
        ticket.updatedAt,
      );
  }

  getCoordinationTicket(id: string): CoordinationTicket | undefined {
    const row = this.db
      .prepare("SELECT * FROM coordination_tickets WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapCoordinationTicketRow(row) : undefined;
  }

  findOpenCoordinationTicketByDedupeKey(
    projectId: string,
    dedupeKey: string,
  ): CoordinationTicket | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM coordination_tickets
         WHERE project_id = ? AND dedupe_key = ? AND status = 'open'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(projectId, dedupeKey) as Record<string, unknown> | undefined;
    return row ? this.mapCoordinationTicketRow(row) : undefined;
  }

  findCoordinationTicketByProposalId(proposalId: string): CoordinationTicket | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM coordination_tickets
         WHERE proposal_id = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(proposalId) as Record<string, unknown> | undefined;
    return row ? this.mapCoordinationTicketRow(row) : undefined;
  }

  listCoordinationTicketsForProject(
    projectId: string,
    options: { statuses?: CoordinationTicketStatus[]; limit?: number } = {},
  ): CoordinationTicket[] {
    const limit = Math.max(1, Math.min(200, options.limit ?? 50));
    const clauses = ["project_id = ?"];
    const params: Array<string | number> = [projectId];
    if (options.statuses && options.statuses.length > 0) {
      clauses.push(`status IN (${options.statuses.map(() => "?").join(", ")})`);
      params.push(...options.statuses);
    }
    params.push(limit);
    const rows = this.db
      .prepare(
        `SELECT * FROM coordination_tickets
         WHERE ${clauses.join(" AND ")}
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCoordinationTicketRow(r));
  }

  listOpenCoordinationTicketsForRecovery(limit = 200): CoordinationTicket[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM coordination_tickets
         WHERE status = 'open'
         ORDER BY deadline_at ASC LIMIT ?`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCoordinationTicketRow(r));
  }

  listOpenCoordinationTicketsForMember(
    memberId: string,
    options: { projectId?: string; limit?: number } = {},
  ): CoordinationTicket[] {
    const limit = Math.max(1, Math.min(50, options.limit ?? 20));
    const clauses = ["status = 'open'"];
    const params: Array<string | number> = [];
    if (options.projectId) {
      clauses.push("project_id = ?");
      params.push(options.projectId);
    }
    params.push(limit * 4);
    const rows = this.db
      .prepare(
        `SELECT * FROM coordination_tickets
         WHERE ${clauses.join(" AND ")}
         ORDER BY deadline_at ASC LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows
      .map((r) => this.mapCoordinationTicketRow(r))
      .filter((t) => {
        if (!t.requestedMemberIds.includes(memberId)) return false;
        // Hide tickets this member's Agent has already assessed unless still awaiting
        return !t.assessments.some((a) => a.memberId === memberId);
      })
      .slice(0, limit);
  }

  // ---- Enterprise IM App Integrations, Member Identity Bindings & Interactive Card Dispatches ----

  private mapProjectImIntegrationRow(r: Record<string, unknown>): StoredProjectImIntegration {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      projectId: String(r.project_id),
      platform: String(r.platform) as ImChannelPlatform,
      name: String(r.name),
      enabled: Number(r.enabled ?? 1) === 1,
      appId: String(r.app_id),
      ...(r.agent_id ? { agentId: String(r.agent_id) } : {}),
      ...(r.default_chat_id ? { defaultChatId: String(r.default_chat_id) } : {}),
      ...(r.api_base_url ? { apiBaseUrl: String(r.api_base_url) } : {}),
      appSecretEnc: String(r.app_secret_enc ?? ""),
      ...(r.secret_hint ? { secretHint: String(r.secret_hint) } : {}),
      ...(r.verification_token_enc ? { verificationTokenEnc: String(r.verification_token_enc) } : {}),
      ...(r.encrypt_key_enc ? { encryptKeyEnc: String(r.encrypt_key_enc) } : {}),
      callbackToken: String(r.callback_token),
      enableInteractiveCards: Number(r.enable_interactive_cards ?? 1) === 1,
      enableInboundIntake: Number(r.enable_inbound_intake ?? 1) === 1,
      enableCloudDocSync: Number(r.enable_cloud_doc_sync ?? 1) === 1,
      ...(r.last_inbound_at ? { lastInboundAt: String(r.last_inbound_at) } : {}),
      ...(r.last_outbound_at ? { lastOutboundAt: String(r.last_outbound_at) } : {}),
      ...(r.last_status === "ok" || r.last_status === "error"
        ? { lastStatus: r.last_status }
        : {}),
      ...(r.last_error ? { lastError: String(r.last_error) } : {}),
      createdByMemberId: String(r.created_by_member_id),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listProjectImIntegrations(projectId: string): StoredProjectImIntegration[] {
    const rows = this.db
      .prepare("SELECT * FROM project_im_integrations WHERE project_id = ? ORDER BY created_at ASC")
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapProjectImIntegrationRow(r));
  }

  getProjectImIntegration(id: string): StoredProjectImIntegration | null {
    const row = this.db
      .prepare("SELECT * FROM project_im_integrations WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapProjectImIntegrationRow(row) : null;
  }

  upsertProjectImIntegration(item: StoredProjectImIntegration): StoredProjectImIntegration {
    this.db
      .prepare(
        `INSERT INTO project_im_integrations (
           id, workspace_id, project_id, platform, name, enabled,
           app_id, agent_id, default_chat_id, api_base_url,
           app_secret_enc, secret_hint, verification_token_enc, encrypt_key_enc,
           callback_token, enable_interactive_cards, enable_inbound_intake, enable_cloud_doc_sync,
           last_inbound_at, last_outbound_at, last_status, last_error,
           created_by_member_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           platform = excluded.platform,
           name = excluded.name,
           enabled = excluded.enabled,
           app_id = excluded.app_id,
           agent_id = excluded.agent_id,
           default_chat_id = excluded.default_chat_id,
           api_base_url = excluded.api_base_url,
           app_secret_enc = excluded.app_secret_enc,
           secret_hint = excluded.secret_hint,
           verification_token_enc = excluded.verification_token_enc,
           encrypt_key_enc = excluded.encrypt_key_enc,
           callback_token = excluded.callback_token,
           enable_interactive_cards = excluded.enable_interactive_cards,
           enable_inbound_intake = excluded.enable_inbound_intake,
           enable_cloud_doc_sync = excluded.enable_cloud_doc_sync,
           last_inbound_at = excluded.last_inbound_at,
           last_outbound_at = excluded.last_outbound_at,
           last_status = excluded.last_status,
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`,
      )
      .run(
        item.id,
        item.workspaceId,
        item.projectId,
        item.platform,
        item.name,
        item.enabled ? 1 : 0,
        item.appId,
        item.agentId ?? null,
        item.defaultChatId ?? null,
        item.apiBaseUrl ?? null,
        item.appSecretEnc,
        item.secretHint ?? null,
        item.verificationTokenEnc ?? null,
        item.encryptKeyEnc ?? null,
        item.callbackToken,
        item.enableInteractiveCards ? 1 : 0,
        item.enableInboundIntake ? 1 : 0,
        item.enableCloudDocSync ? 1 : 0,
        item.lastInboundAt ?? null,
        item.lastOutboundAt ?? null,
        item.lastStatus ?? null,
        item.lastError ?? null,
        item.createdByMemberId,
        item.createdAt,
        item.updatedAt,
      );
    return item;
  }

  updateProjectImIntegrationTelemetry(
    id: string,
    patch: {
      lastInboundAt?: string;
      lastOutboundAt?: string;
      lastStatus?: "ok" | "error";
      lastError?: string | null;
    },
  ): void {
    const existing = this.getProjectImIntegration(id);
    if (!existing) return;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE project_im_integrations
         SET last_inbound_at = ?, last_outbound_at = ?, last_status = ?, last_error = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.lastInboundAt ?? existing.lastInboundAt ?? null,
        patch.lastOutboundAt ?? existing.lastOutboundAt ?? null,
        patch.lastStatus ?? existing.lastStatus ?? null,
        patch.lastError === undefined ? (existing.lastError ?? null) : patch.lastError,
        now,
        id,
      );
  }

  deleteProjectImIntegration(id: string): void {
    this.db.prepare("DELETE FROM im_card_dispatches WHERE integration_id = ?").run(id);
    this.db.prepare("DELETE FROM im_inbound_dedupe WHERE integration_id = ?").run(id);
    this.db.prepare("DELETE FROM project_im_integrations WHERE id = ?").run(id);
  }

  private mapMemberImBindingRow(r: Record<string, unknown>): MemberImIdentityBinding {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      memberId: String(r.member_id),
      platform: String(r.platform) as ImChannelPlatform,
      externalUserId: String(r.external_user_id),
      ...(r.external_email ? { externalEmail: String(r.external_email) } : {}),
      ...(r.external_display_name ? { externalDisplayName: String(r.external_display_name) } : {}),
      boundBy: String(r.bound_by) as MemberImIdentityBinding["boundBy"],
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listMemberImBindingsForWorkspace(
    workspaceId: string,
    platform?: ImChannelPlatform,
  ): MemberImIdentityBinding[] {
    const rows = platform
      ? (this.db
          .prepare(
            "SELECT * FROM member_im_bindings WHERE workspace_id = ? AND platform = ? ORDER BY created_at ASC",
          )
          .all(workspaceId, platform) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            "SELECT * FROM member_im_bindings WHERE workspace_id = ? ORDER BY created_at ASC",
          )
          .all(workspaceId) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapMemberImBindingRow(r));
  }

  findMemberImBindingByExternalUser(
    workspaceId: string,
    platform: ImChannelPlatform,
    externalUserId: string,
  ): MemberImIdentityBinding | null {
    const row = this.db
      .prepare(
        `SELECT * FROM member_im_bindings
         WHERE workspace_id = ? AND platform = ? AND external_user_id = ? LIMIT 1`,
      )
      .get(workspaceId, platform, externalUserId) as Record<string, unknown> | undefined;
    return row ? this.mapMemberImBindingRow(row) : null;
  }

  findMemberImBindingForMember(
    workspaceId: string,
    memberId: string,
    platform: ImChannelPlatform,
  ): MemberImIdentityBinding | null {
    const row = this.db
      .prepare(
        `SELECT * FROM member_im_bindings
         WHERE workspace_id = ? AND member_id = ? AND platform = ?
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(workspaceId, memberId, platform) as Record<string, unknown> | undefined;
    return row ? this.mapMemberImBindingRow(row) : null;
  }

  getMemberImBinding(id: string): MemberImIdentityBinding | null {
    const row = this.db
      .prepare("SELECT * FROM member_im_bindings WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapMemberImBindingRow(row) : null;
  }

  upsertMemberImBinding(binding: MemberImIdentityBinding): MemberImIdentityBinding {
    // Keep one active external identity per (workspace, member, platform) if re-bound by member,
    // and enforce uniqueness on (workspace, platform, external_user_id).
    this.db
      .prepare(
        `INSERT INTO member_im_bindings (
           id, workspace_id, member_id, platform, external_user_id,
           external_email, external_display_name, bound_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(workspace_id, platform, external_user_id) DO UPDATE SET
           member_id = excluded.member_id,
           external_email = COALESCE(excluded.external_email, member_im_bindings.external_email),
           external_display_name = COALESCE(excluded.external_display_name, member_im_bindings.external_display_name),
           bound_by = excluded.bound_by,
           updated_at = excluded.updated_at`,
      )
      .run(
        binding.id,
        binding.workspaceId,
        binding.memberId,
        binding.platform,
        binding.externalUserId,
        binding.externalEmail ?? null,
        binding.externalDisplayName ?? null,
        binding.boundBy,
        binding.createdAt,
        binding.updatedAt,
      );
    return (
      this.findMemberImBindingByExternalUser(
        binding.workspaceId,
        binding.platform,
        binding.externalUserId,
      ) ?? binding
    );
  }

  deleteMemberImBinding(id: string): void {
    this.db.prepare("DELETE FROM member_im_bindings WHERE id = ?").run(id);
  }

  deleteMemberImBindingsForMemberPlatform(
    workspaceId: string,
    memberId: string,
    platform: ImChannelPlatform,
    exceptExternalUserId?: string,
  ): void {
    if (exceptExternalUserId) {
      this.db
        .prepare(
          `DELETE FROM member_im_bindings
           WHERE workspace_id = ? AND member_id = ? AND platform = ? AND external_user_id != ?`,
        )
        .run(workspaceId, memberId, platform, exceptExternalUserId);
    } else {
      this.db
        .prepare(
          `DELETE FROM member_im_bindings
           WHERE workspace_id = ? AND member_id = ? AND platform = ?`,
        )
        .run(workspaceId, memberId, platform);
    }
  }

  claimImInboundMessage(integrationId: string, messageId: string): boolean {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO im_inbound_dedupe (integration_id, message_id, created_at)
         VALUES (?, ?, ?)`,
      )
      .run(integrationId, messageId, now);
    return Number(res.changes ?? 0) > 0;
  }

  updateImInboundDedupeNode(integrationId: string, messageId: string, nodeId: string): void {
    this.db
      .prepare(
        `UPDATE im_inbound_dedupe SET node_id = ? WHERE integration_id = ? AND message_id = ?`,
      )
      .run(nodeId, integrationId, messageId);
  }

  getImInboundDedupe(
    integrationId: string,
    messageId: string,
  ): { integrationId: string; messageId: string; nodeId?: string; createdAt: string } | null {
    const row = this.db
      .prepare(
        `SELECT integration_id, message_id, node_id, created_at
         FROM im_inbound_dedupe
         WHERE integration_id = ? AND message_id = ?`,
      )
      .get(integrationId, messageId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      integrationId: String(row.integration_id),
      messageId: String(row.message_id),
      ...(row.node_id ? { nodeId: String(row.node_id) } : {}),
      createdAt: String(row.created_at),
    };
  }

  private mapImCardDispatchRow(r: Record<string, unknown>): StoredImCardDispatch {
    return {
      id: String(r.id),
      integrationId: String(r.integration_id),
      workspaceId: String(r.workspace_id),
      projectId: String(r.project_id),
      platform: String(r.platform) as ImChannelPlatform,
      cardKind: String(r.card_kind) as ImCardKind,
      targetEntityId: String(r.target_entity_id),
      nodeId: String(r.node_id),
      ...(r.recipient_member_id ? { recipientMemberId: String(r.recipient_member_id) } : {}),
      externalTargetId: String(r.external_target_id),
      ...(r.external_message_id ? { externalMessageId: String(r.external_message_id) } : {}),
      status: String(r.status) as StoredImCardDispatch["status"],
      createdAt: String(r.created_at),
      ...(r.resolved_at ? { resolvedAt: String(r.resolved_at) } : {}),
      ...(r.resolved_by_member_id
        ? { resolvedByMemberId: String(r.resolved_by_member_id) }
        : {}),
    };
  }

  insertImCardDispatch(record: StoredImCardDispatch): StoredImCardDispatch {
    this.db
      .prepare(
        `INSERT INTO im_card_dispatches (
           id, integration_id, workspace_id, project_id, platform, card_kind,
           target_entity_id, node_id, recipient_member_id, external_target_id,
           external_message_id, status, created_at, resolved_at, resolved_by_member_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.integrationId,
        record.workspaceId,
        record.projectId,
        record.platform,
        record.cardKind,
        record.targetEntityId,
        record.nodeId,
        record.recipientMemberId ?? null,
        record.externalTargetId,
        record.externalMessageId ?? null,
        record.status,
        record.createdAt,
        record.resolvedAt ?? null,
        record.resolvedByMemberId ?? null,
      );
    return record;
  }

  getImCardDispatch(id: string): StoredImCardDispatch | null {
    const row = this.db
      .prepare("SELECT * FROM im_card_dispatches WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapImCardDispatchRow(row) : null;
  }

  findLatestImCardDispatchForTarget(
    targetEntityId: string,
    cardKind: ImCardKind,
  ): StoredImCardDispatch | null {
    const row = this.db
      .prepare(
        `SELECT * FROM im_card_dispatches
         WHERE target_entity_id = ? AND card_kind = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(targetEntityId, cardKind) as Record<string, unknown> | undefined;
    return row ? this.mapImCardDispatchRow(row) : null;
  }

  markImCardDispatchResolved(id: string, resolvedByMemberId?: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE im_card_dispatches
         SET status = 'resolved', resolved_at = ?, resolved_by_member_id = ?
         WHERE id = ?`,
      )
      .run(now, resolvedByMemberId ?? null, id);
  }

  // ---- Phase 1: Engineering -> Non-Dev Acceptance Briefs ----

  // Older retests of a signed-off request lost business_request_id. Recover
  // their scope from the checklist lineage on read. Every item carries the
  // same predecessor, and descending versions on this node rule out cycles.
  private readonly scopedBriefs = `(
    SELECT b.*, COALESCE(b.business_request_id,
      CASE WHEN json_extract(b.checklist_json, '$[0].previous.briefId') IS NOT NULL THEN (
        WITH RECURSIVE chain(version, parent_id, request_id) AS (
          SELECT b.version, json_extract(b.checklist_json, '$[0].previous.briefId'), b.business_request_id
          UNION ALL
          SELECT p.version, json_extract(p.checklist_json, '$[0].previous.briefId'), p.business_request_id
          FROM node_acceptance_briefs p JOIN chain c ON p.id = c.parent_id
          WHERE c.request_id IS NULL AND p.source_node_id = b.source_node_id AND p.version < c.version
        )
        SELECT request_id FROM chain WHERE request_id IS NOT NULL LIMIT 1
      ) END
    ) AS request_scope
    FROM node_acceptance_briefs b
  )`;

  // An unsent draft never invalidates a review already in progress. Separate business
  // requests on the same node must stay independently actionable.
  private readonly acceptanceSelect = `SELECT brief.*,
    brief.status IN ('draft_dev_review','awaiting_acceptance') AND EXISTS (
      SELECT 1 FROM ${this.scopedBriefs} newer
      WHERE newer.source_node_id=brief.source_node_id AND newer.version>brief.version
        AND newer.request_scope IS brief.request_scope AND newer.status!='draft_dev_review'
    ) AS superseded
    FROM ${this.scopedBriefs} brief`;

  private mapAcceptanceBriefRow(r: Record<string, unknown>): AcceptanceBrief {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      projectId: String(r.project_id),
      sourceNodeId: String(r.source_node_id),
      targetNodeIds: this.parseJson<string[]>(r.target_node_ids_json, []),
      reviewerMemberIds: this.parseJson<string[]>(r.reviewer_member_ids_json, []),
      authorMemberId: String(r.author_member_id),
      ...(r.author_agent_id ? { authorAgentId: String(r.author_agent_id) } : {}),
      version: Math.max(1, Math.round(Number(r.version ?? 1) || 1)),
      status: String(r.status || "draft_dev_review") as AcceptanceBriefStatus,
      ...(r.superseded ? { superseded: true } : {}),
      ...(r.decision_mode === "verified" || r.decision_mode === "overall" ? { decisionMode: r.decision_mode } : {}),
      ...(r.request_scope ? { businessRequestId: String(r.request_scope) } : {}),
      humanSummary: String(r.human_summary || ""),
      ...(r.test_entry_url ? { testEntryUrl: String(r.test_entry_url) } : {}),
      ...(r.test_credentials_hint
        ? { testCredentialsHint: String(r.test_credentials_hint) }
        : {}),
      checklist: this.parseJson<AcceptanceCheckItem[]>(r.checklist_json, []),
      regressionRisks: this.parseJson<string[]>(r.regression_risks_json, []),
      caveats: this.parseJson<string[]>(r.caveats_json, []),
      prRefs: this.parseJson<AcceptanceBriefPrRef[]>(r.pr_refs_json, []),
      groupVisibility: r.group_visibility === "group_only" ? "group_only" : "project",
      groupIds: this.parseJson<string[]>(r.group_ids_json, []),
      ...(r.follow_up_request_id ? { followUpRequestId: String(r.follow_up_request_id) } : {}),
      ...(r.decided_by_member_id ? { decidedByMemberId: String(r.decided_by_member_id) } : {}),
      ...(r.decision_note ? { decisionNote: String(r.decision_note) } : {}),
      ...(r.sent_at ? { sentAt: String(r.sent_at) } : {}),
      ...(r.decided_at ? { decidedAt: String(r.decided_at) } : {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  upsertAcceptanceBrief(brief: AcceptanceBrief): AcceptanceBrief {
    this.db
      .prepare(
        `INSERT INTO node_acceptance_briefs (
           id, workspace_id, project_id, source_node_id, target_node_ids_json,
           reviewer_member_ids_json, author_member_id, author_agent_id,
           version, status, human_summary, test_entry_url, test_credentials_hint,
           checklist_json, regression_risks_json, caveats_json, pr_refs_json,
           group_visibility, group_ids_json, follow_up_request_id,
           decided_by_member_id, decision_note, sent_at, decided_at, created_at, updated_at, decision_mode, business_request_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           target_node_ids_json = excluded.target_node_ids_json,
           reviewer_member_ids_json = excluded.reviewer_member_ids_json,
           status = excluded.status,
           human_summary = excluded.human_summary,
           test_entry_url = excluded.test_entry_url,
           test_credentials_hint = excluded.test_credentials_hint,
           checklist_json = excluded.checklist_json,
           regression_risks_json = excluded.regression_risks_json,
           caveats_json = excluded.caveats_json,
           pr_refs_json = excluded.pr_refs_json,
           group_visibility = excluded.group_visibility,
           group_ids_json = excluded.group_ids_json,
           follow_up_request_id = excluded.follow_up_request_id,
           decided_by_member_id = excluded.decided_by_member_id,
           decision_note = excluded.decision_note,
           decision_mode = excluded.decision_mode,
           business_request_id = excluded.business_request_id,
           sent_at = excluded.sent_at,
           decided_at = excluded.decided_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        brief.id,
        brief.workspaceId,
        brief.projectId,
        brief.sourceNodeId,
        JSON.stringify(brief.targetNodeIds),
        JSON.stringify(brief.reviewerMemberIds),
        brief.authorMemberId,
        brief.authorAgentId ?? null,
        brief.version,
        brief.status,
        brief.humanSummary,
        brief.testEntryUrl ?? null,
        brief.testCredentialsHint ?? null,
        JSON.stringify(brief.checklist),
        JSON.stringify(brief.regressionRisks),
        JSON.stringify(brief.caveats),
        JSON.stringify(brief.prRefs),
        brief.groupVisibility,
        JSON.stringify(brief.groupIds),
        brief.followUpRequestId ?? null,
        brief.decidedByMemberId ?? null,
        brief.decisionNote ?? null,
        brief.sentAt ?? null,
        brief.decidedAt ?? null,
        brief.createdAt,
        brief.updatedAt,
        brief.decisionMode ?? null,
        brief.businessRequestId ?? null,
      );
    return brief;
  }

  getAcceptanceBrief(id: string): AcceptanceBrief | undefined {
    const row = this.db
      .prepare(this.acceptanceSelect + " WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapAcceptanceBriefRow(row) : undefined;
  }

  listAcceptanceBriefsForProject(projectId: string, limit = 100): AcceptanceBrief[] {
    const rows = this.db
      .prepare(
        `${this.acceptanceSelect}
         WHERE project_id = ?
         ORDER BY updated_at DESC, version DESC
         LIMIT ?`,
      )
      .all(projectId, Math.max(1, Math.min(300, limit))) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAcceptanceBriefRow(r));
  }

  listAcceptanceBriefsForNode(sourceNodeId: string): AcceptanceBrief[] {
    const rows = this.db
      .prepare(
        `${this.acceptanceSelect}
         WHERE source_node_id = ?
         ORDER BY version DESC, created_at DESC`,
      )
      .all(sourceNodeId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAcceptanceBriefRow(r));
  }

  getMaxAcceptanceBriefVersionForNode(sourceNodeId: string): number {
    const row = this.db
      .prepare(
        "SELECT MAX(version) AS max_v FROM node_acceptance_briefs WHERE source_node_id = ?",
      )
      .get(sourceNodeId) as { max_v?: number | null } | undefined;
    return Number(row?.max_v ?? 0) || 0;
  }

  getMaxAcceptanceBriefVersionForScope(
    sourceNodeId: string,
    businessRequestId?: string,
  ): number {
    const row = this.db
      .prepare(
        `SELECT MAX(version) AS max_v
         FROM ${this.scopedBriefs}
         WHERE source_node_id = ? AND request_scope IS ?`,
      )
      .get(sourceNodeId, businessRequestId ?? null) as { max_v?: number | null } | undefined;
    return Number(row?.max_v ?? 0) || 0;
  }

  // ---- Phase 3: Multi-Device Local Proactive Eval Claim Lease ----

  claimLocalEvalLease(input: {
    entityKey: string;
    memberId: string;
    deviceId: string;
    leaseSeconds: number;
  }): { granted: boolean; holderDeviceId: string; expiresAt: string } {
    this.nonDomainWriteCount += 1;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const ttlSec = Math.max(15, Math.min(300, Math.round(input.leaseSeconds || 90)));
    const expiresAt = new Date(nowMs + ttlSec * 1000).toISOString();

    return this.transaction(() => {
      // Purge expired claim for this entityKey first
      this.db
        .prepare("DELETE FROM local_eval_claims WHERE entity_key = ? AND expires_at <= ?")
        .run(input.entityKey, nowIso);

      const existing = this.db
        .prepare("SELECT member_id, device_id, expires_at FROM local_eval_claims WHERE entity_key = ?")
        .get(input.entityKey) as
        | { member_id: string; device_id: string; expires_at: string }
        | undefined;

      if (existing) {
        if (existing.device_id === input.deviceId && existing.member_id === input.memberId) {
          this.db
            .prepare("UPDATE local_eval_claims SET expires_at = ? WHERE entity_key = ?")
            .run(expiresAt, input.entityKey);
          return { granted: true, holderDeviceId: input.deviceId, expiresAt };
        }
        return {
          granted: false,
          holderDeviceId: existing.device_id,
          expiresAt: existing.expires_at,
        };
      }

      this.db
        .prepare(
          `INSERT INTO local_eval_claims (entity_key, member_id, device_id, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(input.entityKey, input.memberId, input.deviceId, expiresAt, nowIso);
      return { granted: true, holderDeviceId: input.deviceId, expiresAt };
    });
  }

  releaseLocalEvalLease(entityKey: string, memberId: string, deviceId?: string): boolean {
    this.nonDomainWriteCount += 1;
    const res = deviceId
      ? this.db
          .prepare(
            "DELETE FROM local_eval_claims WHERE entity_key = ? AND member_id = ? AND device_id = ?",
          )
          .run(entityKey, memberId, deviceId)
      : this.db
          .prepare("DELETE FROM local_eval_claims WHERE entity_key = ? AND member_id = ?")
          .run(entityKey, memberId);
    return Number(res.changes ?? 0) > 0;
  }
}

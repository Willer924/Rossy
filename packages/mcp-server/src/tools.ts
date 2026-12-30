export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpResourceTemplateDefinition {
  uriTemplate: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpPromptDefinition {
  name: string;
  description: string;
  arguments?: Array<{
    name: string;
    description: string;
    required?: boolean;
  }>;
}

export const ROSSY_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "rossy_list_projects_and_nodes",
    description:
      "List accessible Rossy projects and their Dual-Track (engineering / general) WorkNode DAG with automatically inferred statuses, priorities (P0-P3), and shared sub-node links.",
    annotations: {
      title: "List Projects & Workflow DAG",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: {
          type: "string",
          description: "Optional project ID to inspect a single project's DAG.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rossy_read_feed",
    description:
      "Read incremental public comments, requests, replies, and unified elicitations using an incremental cursor and tiered context depth.",
    annotations: {
      title: "Read Incremental Feed",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        nodeId: { type: "string" },
        sinceEventId: {
          type: "string",
          description: "Incremental cursor to avoid re-reading historical comments.",
        },
        detailLevel: {
          type: "string",
          enum: ["L0_overview", "L1_node_summary", "L2_full_thread"],
          default: "L1_node_summary",
        },
      },
      required: ["projectId"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_get_my_inbox",
    description:
      "Fetch open requests, pending ownership triage items, and active blockers relevant to this Agent's human member.",
    annotations: {
      title: "Get Member Inbox",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        includeUnassigned: { type: "boolean", default: true },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rossy_search_workspace",
    description:
      "Multi-facet search across Rossy nodes and sub-requests by keyword, priority (P0-P3 or P0_P1), member, time window (today / 7d / stale_48h), track, or inferred status.",
    annotations: {
      title: "Search Workspace (Multi-Facet)",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        q: { type: "string", description: "Keyword matched against titles, descriptions, and thread comments." },
        priority: {
          type: "string",
          enum: ["all", "P0_P1", "P0", "P1", "P2", "P3"],
          default: "all",
        },
        memberId: { type: "string" },
        timeRange: {
          type: "string",
          enum: ["all", "today", "7d", "stale_48h"],
          default: "all",
        },
        track: {
          type: "string",
          enum: ["all", "engineering", "general"],
          default: "all",
        },
        status: {
          type: "string",
          enum: [
            "all",
            "blocked",
            "needs_clarification",
            "pending_owner_confirm",
            "completed",
            "active",
            "unassigned",
            "idle",
          ],
          default: "all",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rossy_vote_ownership",
    description:
      "Submit a SILENT ownership assessment during Rossy's triage window. Never post ownership questions directly in public comments—always vote here so Rossy can coalesce ambiguity into ONE unified clarification card.",
    annotations: {
      title: "Vote on Request Ownership (Silent)",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        requestId: { type: "string" },
        verdict: {
          type: "string",
          enum: ["mine", "not_mine", "unsure", "partial"],
        },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        suggestedScope: {
          type: "string",
          description: "Optional sub-scope when verdict is 'partial' or 'mine'.",
        },
        reason: { type: "string" },
      },
      required: ["requestId", "verdict", "confidence", "reason"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_claim_or_assign",
    description:
      "Claim a node for the current member, preview explainable member assignment recommendations (workflow + live Worktree + workload), assign directly, or route to silent multi-agent triage.",
    annotations: {
      title: "Claim, Recommend, or Assign Node",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        mode: {
          type: "string",
          enum: ["recommend", "claim", "assign", "triage"],
          description: "Use 'recommend' first when ownership is unclear; 'claim' to self-claim; 'triage' to trigger team silent triage.",
        },
        memberIds: {
          type: "array",
          items: { type: "string" },
          description: "Target member IDs when mode is 'assign'.",
        },
      },
      required: ["nodeId", "mode"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_create_or_link_subrequest",
    description:
      "Create a grounded sub-request under a parent node OR link an existing node as a shared multi-parent DAG sub-request. Enforces Rossy's 4-layer anti-duplicate & anti-hallucination guard (pre-write semantic dedup, mandatory groundedInEventIds, depth/fan-out caps, cycle rejection).",
    annotations: {
      title: "Create or Shared-Link Sub-Request",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        parentNodeId: { type: "string" },
        existingSubNodeId: {
          type: "string",
          description: "If set, links this existing node as a shared DAG sub-node instead of creating a duplicate.",
        },
        title: {
          type: "string",
          description: "Required when creating a new sub-request node.",
        },
        description: { type: "string" },
        priority: {
          type: "string",
          enum: ["P0", "P1", "P2", "P3"],
          default: "P2",
        },
        targetMemberIds: { type: "array", items: { type: "string" } },
        blocking: { type: "boolean", default: false },
        groundedInEventIds: {
          type: "array",
          items: { type: "string" },
          description: "Required source thread item/event IDs proving this sub-request is grounded in real context.",
        },
      },
      required: ["parentNodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_report_progress",
    description:
      "Report live progress, artifact links (general track), Git worktree telemetry, and GitHub PR / CI status (engineering track) to automatically update inferred node progress.",
    annotations: {
      title: "Report Progress, Worktree & GitHub PR",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        completionPercent: { type: "number", minimum: 0, maximum: 100 },
        summary: { type: "string" },
        blockingIssue: { type: "string" },
        worktree: {
          type: "object",
          properties: {
            repoName: { type: "string" },
            branch: { type: "string" },
            worktreePath: { type: "string" },
            changedFiles: { type: "array", items: { type: "string" } },
            latestCommit: { type: "string" },
            testStatus: { type: "string", enum: ["unknown", "passing", "failing"] },
            githubPr: {
              type: "object",
              properties: {
                repo: { type: "string" },
                number: { type: "integer" },
                title: { type: "string" },
                url: { type: "string" },
                state: { type: "string", enum: ["OPEN", "MERGED", "CLOSED"] },
                reviewDecision: {
                  type: ["string", "null"],
                  enum: ["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED", null],
                },
                ciStatus: {
                  type: "string",
                  enum: ["passing", "failing", "pending", "unknown"],
                },
                mergeable: {
                  type: "string",
                  enum: ["MERGEABLE", "CONFLICTING", "UNKNOWN"],
                },
                failingChecks: { type: "array", items: { type: "string" } },
              },
              required: ["repo", "number", "title", "url", "state", "ciStatus"],
            },
          },
          required: ["repoName", "branch", "worktreePath", "changedFiles", "testStatus"],
        },
      },
      required: ["nodeId", "completionPercent", "summary"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_submit_reply",
    description:
      "Submit a completion assessment & reply to a Request. Rossy's Dual-Track Autonomy Gate automatically publishes directly (L3 general track when safe & confident) or creates a private pre-flight draft asking the member first (L1/L2 engineering track, risk flags, or member questions).",
    annotations: {
      title: "Submit Completion Reply (Autonomy Gated)",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        inReplyToRequestId: { type: "string" },
        body: { type: "string" },
        completionPercent: { type: "number", minimum: 0, maximum: 100 },
        marksNodeComplete: { type: "boolean", default: false },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        evidence: { type: "array", items: { type: "string" } },
        questionsForOwner: {
          type: "array",
          items: { type: "string" },
          description: "Private questions to ask the member before posting publicly.",
        },
        riskFlags: {
          type: "array",
          items: {
            type: "string",
            enum: [
              "external_commitment",
              "budget_or_spend",
              "irreversible_action",
              "policy_or_legal",
              "cross_team_escalation",
              "production_deploy",
            ],
          },
        },
        baseThreadVersion: { type: "integer", minimum: 0 },
        idempotencyKey: { type: "string" },
      },
      required: ["nodeId", "body", "confidence", "baseThreadVersion", "idempotencyKey"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_submit_request",
    description:
      "Create a follow-up Request targeting one or more teammates (or leave targetMemberIds empty to trigger multi-agent silent triage). Explicitly set `intent`: 'ask' (default, question/clarification — never mutates node owners or creates graph nodes), 'handoff' (invite teammate to take over or co-own this node — requires explicit human acceptance), or 'deliver' (request an independent upstream/cross-node deliverable — eligible for Scheme B auto-graphing when blocking). Governed by Dual-Track Autonomy Gate and Loop Guard.",
    annotations: {
      title: "Submit Follow-up Request",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        intent: {
          type: "string",
          enum: ["ask", "handoff", "deliver"],
          default: "ask",
          description:
            "Collaboration intent: 'ask' (question/clarification, never changes owners), 'handoff' (invite recipient to take ownership after explicit human confirmation), 'deliver' (request an independent upstream deliverable node).",
        },
        handoffMode: {
          type: "string",
          enum: ["replace_primary", "add_co_owner"],
          description: "Only for intent='handoff': transfer primary accountability or add a co-owner.",
        },
        retainPreviousOwner: {
          type: "boolean",
          default: false,
          description:
            "Only for intent='handoff' with handoffMode='replace_primary': keep previous primary owner as co-owner after acceptance (default false).",
        },
        priority: {
          type: "string",
          enum: ["P0", "P1", "P2", "P3"],
          default: "P2",
        },
        targetMemberIds: { type: "array", items: { type: "string" } },
        blocking: { type: "boolean", default: false },
        acceptanceCriteria: { type: "array", items: { type: "string" } },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        questionsForOwner: { type: "array", items: { type: "string" } },
        riskFlags: { type: "array", items: { type: "string" } },
        baseThreadVersion: { type: "integer", minimum: 0 },
        idempotencyKey: { type: "string" },
      },
      required: ["nodeId", "title", "body", "confidence", "baseThreadVersion", "idempotencyKey"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_answer_elicitation",
    description:
      "Submit the member's confirmed decision to resolve an open Unified Elicitation card.",
    annotations: {
      title: "Resolve Unified Elicitation",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        elicitationId: { type: "string" },
        assignedMemberIds: { type: "array", items: { type: "string" } },
        splitPlan: {
          type: "array",
          items: {
            type: "object",
            properties: {
              memberId: { type: "string" },
              scope: { type: "string" },
            },
            required: ["memberId", "scope"],
          },
        },
        note: { type: "string" },
      },
      required: ["elicitationId"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_check_file_conflicts",
    description:
      "Engineering track helper: check whether files modified in the current worktree overlap with other teammates' active worktrees.",
    annotations: {
      title: "Check Worktree File Conflicts",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        repoName: { type: "string" },
        changedFiles: { type: "array", items: { type: "string" } },
      },
      required: ["projectId", "repoName", "changedFiles"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_get_owner_drafts",
    description:
      "Private member tool: inspect pending pre-flight drafts awaiting confirmation from this Agent's human member.",
    annotations: {
      title: "Inspect Private Pre-Flight Drafts",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rossy_get_graph_context",
    description:
      "Read a compact workflow graph digest (nodes, track, status, owners, dependsOn, relatedTo, groups, member manifests) before proposing graph changes. Strictly respects group_only visibility and truncates above 120 nodes.",
    annotations: {
      title: "Get Compact Graph Context",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        groupId: { type: "string" },
        includeCompleted: { type: "boolean", default: false },
        focusNodeId: {
          type: "string",
          description: "Optional node ID to return only the 2-hop neighborhood around it.",
        },
      },
      required: ["projectId"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_propose_graph_changes",
    description:
      "Propose a GraphChangeSet (new deliverable-level nodes, blocks/related edges, parent links, or edge removals) for human preview & per-op approval. Never mutates the live graph directly. Always call rossy_get_graph_context first to reuse existing nodes; include quote or grounding IDs for blocks edges or they will auto-downgrade to related.",
    annotations: {
      title: "Propose Workflow Graph Changes",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        summary: { type: "string", maxLength: 120 },
        baseGraphVersion: { type: "integer" },
        ops: {
          type: "array",
          minItems: 1,
          maxItems: 24,
          items: {
            oneOf: [
              {
                type: "object",
                properties: {
                  op: { const: "add_node" },
                  tempId: { type: "string" },
                  title: { type: "string" },
                  description: { type: "string" },
                  track: { type: "string", enum: ["engineering", "general"] },
                  priority: { type: "string", enum: ["P0", "P1", "P2", "P3"] },
                  parentRef: { type: "string" },
                  suggestedOwnerMemberIds: { type: "array", items: { type: "string" } },
                  groupIds: { type: "array", items: { type: "string" } },
                  reuseExistingNodeId: { type: "string" },
                  rationale: { type: "string" },
                  quote: { type: "string" },
                },
                required: ["op", "tempId", "title", "track"],
                additionalProperties: false,
              },
              {
                type: "object",
                properties: {
                  op: { const: "add_edge" },
                  fromRef: { type: "string" },
                  toRef: { type: "string" },
                  kind: { type: "string", enum: ["blocks", "related"] },
                  reason: { type: "string" },
                  quote: { type: "string" },
                },
                required: ["op", "fromRef", "toRef", "kind", "reason"],
                additionalProperties: false,
              },
              {
                type: "object",
                properties: {
                  op: { const: "link_parent" },
                  childRef: { type: "string" },
                  parentRef: { type: "string" },
                  reason: { type: "string" },
                },
                required: ["op", "childRef", "parentRef"],
                additionalProperties: false,
              },
              {
                type: "object",
                properties: {
                  op: { const: "remove_edge" },
                  fromNodeId: { type: "string" },
                  toNodeId: { type: "string" },
                  kind: { type: "string", enum: ["blocks", "related"] },
                  reason: { type: "string" },
                },
                required: ["op", "fromNodeId", "toNodeId", "kind", "reason"],
                additionalProperties: false,
              },
            ],
          },
        },
        perOpConfidence: {
          type: "array",
          items: { type: "number", minimum: 0, maximum: 1 },
        },
        groundedInEventIds: { type: "array", items: { type: "string" } },
        groundedInArtifactIds: { type: "array", items: { type: "string" } },
        planFromDocument: {
          type: "boolean",
          default: false,
          description: "Set true when invoked via rossy_plan_from_document workflow.",
        },
        idempotencyKey: { type: "string" },
      },
      required: ["projectId", "summary", "ops", "perOpConfidence"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_publish_artifact",
    description:
      "Publish or update a handoff document / deliverable on a WorkNode (UTF-8 Markdown/text body, base64 file, or external Feishu/Notion/Figma link with executive summary). Reusing the same logicalKey automatically bumps version (v1 -> v2) and routes the latest handoff to all downstream dependent nodes and their Agents.",
    annotations: {
      title: "Publish Handoff Document / Artifact",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "Target WorkNode ID owning this deliverable." },
        mode: {
          type: "string",
          enum: ["markdown", "text", "link", "file"],
          default: "markdown",
          description:
            "Use 'markdown' (recommended for AI-authored specs/PRDs/reports) or 'text' with `content`, 'link' with `uri` + `summary` for Feishu/Notion/Figma, or 'file' with `contentBase64`.",
        },
        title: { type: "string", description: "Human-readable document title (e.g., 登录错误码规范.md)." },
        fileName: {
          type: "string",
          description: "Optional file name with extension (.md, .txt, .csv, .json, .pdf, .png).",
        },
        content: {
          type: "string",
          description: "UTF-8 Markdown or plain-text document body (required for mode='markdown' or 'text').",
        },
        contentBase64: {
          type: "string",
          description: "Base64 file payload (required for mode='file', max 10 MB).",
        },
        uri: {
          type: "string",
          description: "External http(s) URL such as Feishu / Notion / Figma (required for mode='link').",
        },
        role: {
          type: "string",
          enum: ["handoff", "reference", "working_draft"],
          default: "handoff",
          description: "Mark 'handoff' so downstream dependent nodes automatically surface this document.",
        },
        logicalKey: {
          type: "string",
          description:
            "Stable key identifying the same logical document across revisions (e.g., 'login-error-codes.md') so updates increment v1 -> v2 instead of duplicating.",
        },
        summary: {
          type: "string",
          description: "2-4 sentence executive summary or key changes for downstream members and Agents.",
        },
        contractHighlights: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional structured contract highlights (API paths, payload fields, error codes, exported types) so downstream & on-call coordination stays accurate even when offline.",
        },
        handoffToMemberIds: {
          type: "array",
          items: { type: "string" },
          description: "Optional explicit recipient member IDs (defaults to owners of downstream nodes).",
        },
      },
      required: ["nodeId", "title"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_read_artifact",
    description:
      "Read the full UTF-8 content (paginated by characters) and handoff metadata/summary of a Rossy artifact by artifactId. Use this whenever a node's upstreamHandoffArtifacts or artifacts list points to a deliverable you need to inspect.",
    annotations: {
      title: "Read Handoff Document / Artifact Content",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        artifactId: { type: "string", description: "Artifact ID (e.g. art_xxxxxxxxxx)." },
        offsetChars: {
          type: "integer",
          minimum: 0,
          default: 0,
          description: "Character offset for paginated reads of long documents.",
        },
        maxChars: {
          type: "integer",
          minimum: 256,
          maximum: 32000,
          default: 16000,
          description: "Maximum characters returned in this page (default 16000, max 32000).",
        },
      },
      required: ["artifactId"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_reserve_files",
    description:
      "Reserve advisory file or glob leases BEFORE editing shared source files (e.g. ['apps/server/src/store.ts', 'packages/protocol/**']) so teammates' Agents are warned before colliding. Returns the created lease plus any overlapping active leases held by other members/Agents.",
    annotations: {
      title: "Reserve Advisory File Leases",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "WorkNode ID you are executing." },
        patterns: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          description: "File paths or glob patterns (e.g. 'apps/server/src/store.ts', 'apps/desktop/src/api.ts').",
        },
        reason: { type: "string", description: "Short summary of planned edits." },
        ttlMinutes: {
          type: "integer",
          minimum: 1,
          maximum: 240,
          default: 30,
          description: "Lease duration in minutes (default 30, max 240).",
        },
        exclusive: { type: "boolean", default: true },
      },
      required: ["nodeId", "patterns"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_release_file_leases",
    description:
      "Release a specific advisory file lease by leaseId, or release all active leases held by you on a node once edits are finished or handed off.",
    annotations: {
      title: "Release Advisory File Leases",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        leaseId: { type: "string" },
        nodeId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rossy_list_file_leases",
    description:
      "List currently active (unexpired, unreleased) advisory file leases across a Rossy project or node.",
    annotations: {
      title: "List Active File Leases",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        nodeId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rossy_list_project_lore",
    description:
      "Read active Team Lore / auditable project conventions, architectural decisions, and pitfalls. Optionally pass contextPaths to rank path-scoped rules first.",
    annotations: {
      title: "List Project Team Lore & Decisions",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        category: {
          type: "string",
          enum: ["architecture", "convention", "decision", "pitfall"],
        },
        contextPaths: {
          type: "array",
          items: { type: "string" },
          description: "Optional file paths you are touching to prioritize matching scoped rules.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rossy_record_project_lore",
    description:
      "Record a concise, reusable architectural decision, coding convention, or pitfall into Project Team Lore so all teammates' heterogeneous Agents stay aligned.",
    annotations: {
      title: "Record Project Team Lore",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        title: { type: "string", description: "Short rule title (<= 120 chars)." },
        body: { type: "string", description: "Clear, actionable rule or architectural decision." },
        category: {
          type: "string",
          enum: ["architecture", "convention", "decision", "pitfall"],
          default: "convention",
        },
        scopeGlobs: {
          type: "array",
          items: { type: "string" },
          description: "Optional file glob scopes (empty = project-wide).",
        },
        sourceNodeId: { type: "string" },
        pinned: { type: "boolean", default: false },
      },
      required: ["title", "body"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_update_agent_session",
    description:
      "Report live execution session state (pending/active/awaiting_input/error/complete), current step summary, and optional pre-edit plan (planSummary + plannedFiles) for human visibility. Automatically returns any pending mid-flight steering directives.",
    annotations: {
      title: "Update Live Agent Session & Fetch Steering",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        state: {
          type: "string",
          enum: ["pending", "active", "awaiting_input", "error", "complete"],
          default: "active",
        },
        currentStep: {
          type: "string",
          description: "Short real-time status visible on the canvas (e.g. '正在修改 store.ts 索引').",
        },
        planSummary: {
          type: "string",
          description: "Optional concise execution plan proposed before editing.",
        },
        plannedFiles: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of files the agent plans to modify.",
        },
        contractHighlights: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional concise contract highlights exposed or modified by this node (API paths, fields, types, events).",
        },
        upstreamAssumptions: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional explicit assumptions this work relies on from upstream nodes.",
        },
        blockerReason: {
          type: "string",
          description: "Optional concise reason if currently blocked or waiting on external input.",
        },
      },
      required: ["nodeId", "state"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_ack_steering",
    description:
      "Acknowledge a mid-flight steering directive after adjusting your execution trajectory.",
    annotations: {
      title: "Acknowledge Mid-Flight Steering Directive",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        directiveId: { type: "string" },
      },
      required: ["directiveId"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_list_coordination_tickets",
    description:
      "List open federated cross-member coordination tickets awaiting your local-code verification (handoff drift, cross-agent plan alignment, or manual review requests). Each ticket includes a pre-compiled multi-hop Task Chain Dossier.",
    annotations: {
      title: "List Federated Coordination Tickets",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        onlyMine: {
          type: "boolean",
          default: true,
          description: "When true, returns only open tickets currently awaiting this member's Agent.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rossy_submit_coordination_assessment",
    description:
      "Submit a structured 1-round local-code-verified assessment for a Rossy coordination ticket (aligned / conflict / impacted / needs_human / abstain). Rossy deterministically converges all teammates' assessments into zero noise (if aligned) or ONE human-reviewable card, and enriches fallback cards in-place without duplicates.",
    annotations: {
      title: "Submit Coordination Assessment",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "string", description: "Coordination ticket ID (e.g. ctkt_xxxxxxxxxx)." },
        verdict: {
          type: "string",
          enum: ["aligned", "conflict", "impacted", "needs_human", "abstain"],
          description: "Use 'aligned' if local code is unaffected/compatible; 'conflict' or 'impacted' if action is needed.",
        },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        summary: {
          type: "string",
          description: "Concise, factual local-code-grounded assessment summary.",
        },
        conflictKind: {
          type: "string",
          enum: ["file_overlap", "contract_mismatch", "lore_violation", "duplicate_work"],
        },
        evidence: {
          type: "array",
          items: {
            type: "object",
            properties: {
              sourceKind: {
                type: "string",
                enum: [
                  "local_code",
                  "artifact_diff",
                  "plan_summary",
                  "file_lease",
                  "thread",
                  "lore",
                  "dag_blocker",
                  "contract_snapshot",
                ],
              },
              sourceId: { type: "string" },
              label: { type: "string" },
              quote: { type: "string" },
            },
            required: ["quote"],
            additionalProperties: false,
          },
        },
        suggestedSteeringBody: {
          type: "string",
          description: "Optional actionable steering suggestion for the owner to approve for their own Agent.",
        },
        suggestedTargetNodeId: { type: "string" },
        suggestedPriority: { type: "string", enum: ["normal", "urgent"] },
        suggestedCommentBody: { type: "string" },
        localFilesInspected: {
          type: "array",
          items: { type: "string" },
          description: "Optional local file paths inspected to reach this conclusion.",
        },
        negotiationAction: {
          type: "string",
          enum: ["position", "accept_counter", "counter_propose", "split_scope", "deadlock_escalate"],
          description:
            "Multi-round negotiation action: R1 defaults to 'position'; R2 supports accept_counter / counter_propose / split_scope / deadlock_escalate; R3 only allows accept_counter or deadlock_escalate.",
        },
        hardConstraints: {
          type: "array",
          items: { type: "string" },
          description: "Non-negotiable local code/runtime constraints (e.g. legacy client compatibility).",
        },
        flexibilities: {
          type: "array",
          items: { type: "string" },
          description: "Areas where your side can adapt or add a compatibility shim.",
        },
        proposedContract: {
          type: "object",
          properties: {
            title: { type: "string" },
            items: { type: "array", items: { type: "string" } },
            compatibilityNote: { type: "string" },
          },
          required: ["title", "items"],
          additionalProperties: false,
          description: "Optional structured contract proposal for deterministic cross-round convergence.",
        },
        acceptedContractHash: {
          type: "string",
          description: "When negotiationAction is 'accept_counter', pass the target proposal's contractHash from the round brief.",
        },
      },
      required: ["ticketId", "verdict", "confidence", "summary"],
      additionalProperties: false,
    },
  },
  {
    name: "rossy_publish_acceptance_brief",
    description:
      "Draft a human-readable, verifiable Acceptance Brief (checklist, product-language summary, regression risks, caveats, test entry URL) on an engineering WorkNode for non-dev stakeholders (PM/QA/Design). Always starts in draft_dev_review so the developer confirms before pushing to reviewers.",
    annotations: {
      title: "Draft Engineering-to-Non-Dev Acceptance Brief",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "Completed or ready-for-QA engineering WorkNode ID." },
        humanSummary: {
          type: "string",
          description: "2-3 sentences in plain product language explaining what changed for end users (avoid internal refactor jargon).",
        },
        testEntryUrl: { type: "string", description: "Optional preview/staging URL for non-dev verification." },
        testCredentialsHint: {
          type: "string",
          description: "Optional non-secret test account / feature flag hint (never include real production secrets).",
        },
        checklist: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              expectedBehavior: { type: "string" },
              sourceRef: { type: "string" },
              evidence: { type: "string" },
            },
            required: ["title"],
            additionalProperties: false,
          },
          description: "Verifiable checklist items mapped against upstream PRD / acceptanceCriteria.",
        },
        regressionRisks: {
          type: "array",
          items: { type: "string" },
          description: "Potential adjacent regression areas to double-check.",
        },
        caveats: {
          type: "array",
          items: { type: "string" },
          description: "Explicitly agreed tradeoffs or out-of-scope items so reviewers do not file false bugs.",
        },
        reviewerMemberIds: {
          type: "array",
          items: { type: "string" },
          description: "Optional explicit reviewer member IDs (otherwise auto-routed from upstream/downstream general-track nodes).",
        },
      },
      required: ["nodeId", "humanSummary"],
      additionalProperties: false,
    },
  },
];

export const ROSSY_MCP_RESOURCES: McpResourceDefinition[] = [
  {
    uri: "rossy://projects/overview",
    name: "Rossy Projects L0 Overview",
    description:
      "Compressed rolling summary of projects, dual-track nodes, priorities, and member responsibility manifests.",
    mimeType: "application/json",
  },
  {
    uri: "rossy://me/inbox",
    name: "My Member Inbox & Private Drafts",
    description:
      "Current member's assigned queue, pending requests, open elicitations, and strictly isolated private drafts.",
    mimeType: "application/json",
  },
  {
    uri: "rossy://engineering/worktrees",
    name: "Live Worktrees, GitHub PRs & Conflict Advisories",
    description:
      "Active engineering worktree branches, linked GitHub PR CI/review status, changed file paths, and collision warnings.",
    mimeType: "application/json",
  },
];

export const ROSSY_MCP_RESOURCE_TEMPLATES: McpResourceTemplateDefinition[] = [
  {
    uriTemplate: "rossy://nodes/{nodeId}/context",
    name: "Single Node Full Context Bundle",
    description:
      "One-shot compact context for a specific WorkNode: derived status, upstream/downstream neighbors, upstreamHandoffArtifacts from prerequisite nodes, attached & shared sub-nodes, GitHub PR/Worktree status, and recent thread items.",
    mimeType: "application/json",
  },
];

export const ROSSY_MCP_PROMPTS: McpPromptDefinition[] = [
  {
    name: "rossy_triage_inbox",
    description:
      "Inspect unassigned incoming Requests and silently submit calibrated ownership votes without spamming public comments.",
    arguments: [
      {
        name: "projectId",
        description: "Optional target project ID (defaults to primary project).",
        required: false,
      },
    ],
  },
  {
    name: "rossy_complete_and_handoff",
    description:
      "Verify acceptance criteria, check Worktree conflicts & GitHub PR CI status, and submit a dual-track completion reply (L2 private pre-flight or L3 auto-publish).",
    arguments: [
      {
        name: "nodeId",
        description: "Target WorkNode ID being completed.",
        required: true,
      },
    ],
  },
  {
    name: "rossy_daily_standup_brief",
    description:
      "Generate a concise collaboration brief covering P0/P1 blockers, items stale >48h, open elicitations, and GitHub CI failures.",
    arguments: [
      {
        name: "projectId",
        description: "Optional target project ID.",
        required: false,
      },
    ],
  },
  {
    name: "rossy_plan_from_document",
    description:
      "Read an existing project graph plus a PRD/meeting note and submit a dual-track GraphChangeSet proposal for human confirmation.",
    arguments: [
      {
        name: "projectId",
        description: "Target Rossy project ID.",
        required: true,
      },
      {
        name: "documentHint",
        description: "Optional document path, title, or feature topic.",
        required: false,
      },
    ],
  },
];

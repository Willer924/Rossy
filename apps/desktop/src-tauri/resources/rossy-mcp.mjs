#!/usr/bin/env node

// src/index.ts
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// ../protocol/src/types.ts
var DEFAULT_AGENT_SCOPES = [
  "read",
  "triage",
  "write_progress",
  "write_collab",
  "write_graph",
  "owner_private"
];
var ALL_AGENT_SCOPES = [...DEFAULT_AGENT_SCOPES];
var CURRENT_ROSSY_PLUGIN_VERSION = "0.7.0";

// src/tools.ts
var ROSSY_MCP_TOOLS = [
  {
    name: "rossy_list_projects_and_nodes",
    description: "List accessible Rossy projects and their Dual-Track (engineering / general) WorkNode DAG with automatically inferred statuses, priorities (P0-P3), and shared sub-node links.",
    annotations: {
      title: "List Projects & Workflow DAG",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: {
          type: "string",
          description: "Optional project ID to inspect a single project's DAG."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "rossy_read_feed",
    description: "Read incremental public comments, requests, replies, and unified elicitations using an incremental cursor and tiered context depth.",
    annotations: {
      title: "Read Incremental Feed",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        nodeId: { type: "string" },
        sinceEventId: {
          type: "string",
          description: "Incremental cursor to avoid re-reading historical comments."
        },
        detailLevel: {
          type: "string",
          enum: ["L0_overview", "L1_node_summary", "L2_full_thread"],
          default: "L1_node_summary"
        }
      },
      required: ["projectId"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_get_my_inbox",
    description: "Fetch open requests, pending ownership triage items, and active blockers relevant to this Agent's human member.",
    annotations: {
      title: "Get Member Inbox",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        includeUnassigned: { type: "boolean", default: true }
      },
      additionalProperties: false
    }
  },
  {
    name: "rossy_search_workspace",
    description: "Multi-facet search across Rossy nodes and sub-requests by keyword, priority (P0-P3 or P0_P1), member, time window (today / 7d / stale_48h), track, or inferred status.",
    annotations: {
      title: "Search Workspace (Multi-Facet)",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        q: { type: "string", description: "Keyword matched against titles, descriptions, and thread comments." },
        priority: {
          type: "string",
          enum: ["all", "P0_P1", "P0", "P1", "P2", "P3"],
          default: "all"
        },
        memberId: { type: "string" },
        timeRange: {
          type: "string",
          enum: ["all", "today", "7d", "stale_48h"],
          default: "all"
        },
        track: {
          type: "string",
          enum: ["all", "engineering", "general"],
          default: "all"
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
            "idle"
          ],
          default: "all"
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "rossy_vote_ownership",
    description: "Submit a SILENT ownership assessment during Rossy's triage window. Never post ownership questions directly in public comments\u2014always vote here so Rossy can coalesce ambiguity into ONE unified clarification card.",
    annotations: {
      title: "Vote on Request Ownership (Silent)",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        requestId: { type: "string" },
        verdict: {
          type: "string",
          enum: ["mine", "not_mine", "unsure", "partial"]
        },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        suggestedScope: {
          type: "string",
          description: "Optional sub-scope when verdict is 'partial' or 'mine'."
        },
        reason: { type: "string" }
      },
      required: ["requestId", "verdict", "confidence", "reason"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_claim_or_assign",
    description: "Claim a node for the current member, preview explainable member assignment recommendations (workflow + live Worktree + workload), assign directly, or route to silent multi-agent triage.",
    annotations: {
      title: "Claim, Recommend, or Assign Node",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        mode: {
          type: "string",
          enum: ["recommend", "claim", "assign", "triage"],
          description: "Use 'recommend' first when ownership is unclear; 'claim' to self-claim; 'triage' to trigger team silent triage."
        },
        memberIds: {
          type: "array",
          items: { type: "string" },
          description: "Target member IDs when mode is 'assign'."
        }
      },
      required: ["nodeId", "mode"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_create_or_link_subrequest",
    description: "Create a grounded sub-request under a parent node OR link an existing node as a shared multi-parent DAG sub-request. Enforces Rossy's 4-layer anti-duplicate & anti-hallucination guard (pre-write semantic dedup, mandatory groundedInEventIds, depth/fan-out caps, cycle rejection).",
    annotations: {
      title: "Create or Shared-Link Sub-Request",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        parentNodeId: { type: "string" },
        existingSubNodeId: {
          type: "string",
          description: "If set, links this existing node as a shared DAG sub-node instead of creating a duplicate."
        },
        title: {
          type: "string",
          description: "Required when creating a new sub-request node."
        },
        description: { type: "string" },
        priority: {
          type: "string",
          enum: ["P0", "P1", "P2", "P3"],
          default: "P2"
        },
        targetMemberIds: { type: "array", items: { type: "string" } },
        blocking: { type: "boolean", default: false },
        groundedInEventIds: {
          type: "array",
          items: { type: "string" },
          description: "Required source thread item/event IDs proving this sub-request is grounded in real context."
        }
      },
      required: ["parentNodeId"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_report_progress",
    description: "Report live progress, artifact links (general track), Git worktree telemetry, and GitHub PR / CI status (engineering track) to automatically update inferred node progress.",
    annotations: {
      title: "Report Progress, Worktree & GitHub PR",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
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
                  enum: ["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED", null]
                },
                ciStatus: {
                  type: "string",
                  enum: ["passing", "failing", "pending", "unknown"]
                },
                mergeable: {
                  type: "string",
                  enum: ["MERGEABLE", "CONFLICTING", "UNKNOWN"]
                },
                failingChecks: { type: "array", items: { type: "string" } }
              },
              required: ["repo", "number", "title", "url", "state", "ciStatus"]
            }
          },
          required: ["repoName", "branch", "worktreePath", "changedFiles", "testStatus"]
        }
      },
      required: ["nodeId", "completionPercent", "summary"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_submit_reply",
    description: "Submit a completion assessment & reply to a Request. Rossy's Dual-Track Autonomy Gate automatically publishes directly (L3 general track when safe & confident) or creates a private pre-flight draft asking the member first (L1/L2 engineering track, risk flags, or member questions).",
    annotations: {
      title: "Submit Completion Reply (Autonomy Gated)",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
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
          description: "Private questions to ask the member before posting publicly."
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
              "production_deploy"
            ]
          }
        },
        baseThreadVersion: { type: "integer", minimum: 0 },
        idempotencyKey: { type: "string" }
      },
      required: ["nodeId", "body", "confidence", "baseThreadVersion", "idempotencyKey"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_submit_request",
    description: "Create a follow-up Request targeting one or more teammates (or leave targetMemberIds empty to trigger multi-agent silent triage). Explicitly set `intent`: 'ask' (default, question/clarification \u2014 never mutates node owners or creates graph nodes), 'handoff' (invite teammate to take over or co-own this node \u2014 requires explicit human acceptance), or 'deliver' (request an independent upstream/cross-node deliverable \u2014 eligible for Scheme B auto-graphing when blocking). Governed by Dual-Track Autonomy Gate and Loop Guard.",
    annotations: {
      title: "Submit Follow-up Request",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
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
          description: "Collaboration intent: 'ask' (question/clarification, never changes owners), 'handoff' (invite recipient to take ownership after explicit human confirmation), 'deliver' (request an independent upstream deliverable node)."
        },
        handoffMode: {
          type: "string",
          enum: ["replace_primary", "add_co_owner"],
          description: "Only for intent='handoff': transfer primary accountability or add a co-owner."
        },
        retainPreviousOwner: {
          type: "boolean",
          default: false,
          description: "Only for intent='handoff' with handoffMode='replace_primary': keep previous primary owner as co-owner after acceptance (default false)."
        },
        priority: {
          type: "string",
          enum: ["P0", "P1", "P2", "P3"],
          default: "P2"
        },
        targetMemberIds: { type: "array", items: { type: "string" } },
        blocking: { type: "boolean", default: false },
        acceptanceCriteria: { type: "array", items: { type: "string" } },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        questionsForOwner: { type: "array", items: { type: "string" } },
        riskFlags: { type: "array", items: { type: "string" } },
        baseThreadVersion: { type: "integer", minimum: 0 },
        idempotencyKey: { type: "string" }
      },
      required: ["nodeId", "title", "body", "confidence", "baseThreadVersion", "idempotencyKey"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_answer_elicitation",
    description: "Submit the member's confirmed decision to resolve an open Unified Elicitation card.",
    annotations: {
      title: "Resolve Unified Elicitation",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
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
              scope: { type: "string" }
            },
            required: ["memberId", "scope"]
          }
        },
        note: { type: "string" }
      },
      required: ["elicitationId"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_check_file_conflicts",
    description: "Engineering track helper: check whether files modified in the current worktree overlap with other teammates' active worktrees.",
    annotations: {
      title: "Check Worktree File Conflicts",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        repoName: { type: "string" },
        changedFiles: { type: "array", items: { type: "string" } }
      },
      required: ["projectId", "repoName", "changedFiles"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_get_owner_drafts",
    description: "Private member tool: inspect pending pre-flight drafts awaiting confirmation from this Agent's human member.",
    annotations: {
      title: "Inspect Private Pre-Flight Drafts",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" }
      },
      additionalProperties: false
    }
  },
  {
    name: "rossy_get_graph_context",
    description: "Read a compact workflow graph digest (nodes, track, status, owners, dependsOn, relatedTo, groups, member manifests) before proposing graph changes. Strictly respects group_only visibility and truncates above 120 nodes.",
    annotations: {
      title: "Get Compact Graph Context",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        groupId: { type: "string" },
        includeCompleted: { type: "boolean", default: false },
        focusNodeId: {
          type: "string",
          description: "Optional node ID to return only the 2-hop neighborhood around it."
        }
      },
      required: ["projectId"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_propose_graph_changes",
    description: "Propose a GraphChangeSet (new deliverable-level nodes, blocks/related edges, parent links, or edge removals) for human preview & per-op approval. Never mutates the live graph directly. Always call rossy_get_graph_context first to reuse existing nodes; include quote or grounding IDs for blocks edges or they will auto-downgrade to related.",
    annotations: {
      title: "Propose Workflow Graph Changes",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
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
                  quote: { type: "string" }
                },
                required: ["op", "tempId", "title", "track"],
                additionalProperties: false
              },
              {
                type: "object",
                properties: {
                  op: { const: "add_edge" },
                  fromRef: { type: "string" },
                  toRef: { type: "string" },
                  kind: { type: "string", enum: ["blocks", "related"] },
                  reason: { type: "string" },
                  quote: { type: "string" }
                },
                required: ["op", "fromRef", "toRef", "kind", "reason"],
                additionalProperties: false
              },
              {
                type: "object",
                properties: {
                  op: { const: "link_parent" },
                  childRef: { type: "string" },
                  parentRef: { type: "string" },
                  reason: { type: "string" }
                },
                required: ["op", "childRef", "parentRef"],
                additionalProperties: false
              },
              {
                type: "object",
                properties: {
                  op: { const: "remove_edge" },
                  fromNodeId: { type: "string" },
                  toNodeId: { type: "string" },
                  kind: { type: "string", enum: ["blocks", "related"] },
                  reason: { type: "string" }
                },
                required: ["op", "fromNodeId", "toNodeId", "kind", "reason"],
                additionalProperties: false
              }
            ]
          }
        },
        perOpConfidence: {
          type: "array",
          items: { type: "number", minimum: 0, maximum: 1 }
        },
        groundedInEventIds: { type: "array", items: { type: "string" } },
        groundedInArtifactIds: { type: "array", items: { type: "string" } },
        planFromDocument: {
          type: "boolean",
          default: false,
          description: "Set true when invoked via rossy_plan_from_document workflow."
        },
        idempotencyKey: { type: "string" }
      },
      required: ["projectId", "summary", "ops", "perOpConfidence"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_publish_artifact",
    description: "Publish or update a handoff document / deliverable on a WorkNode (UTF-8 Markdown/text body, base64 file, or external Feishu/Notion/Figma link with executive summary). Reusing the same logicalKey automatically bumps version (v1 -> v2) and routes the latest handoff to all downstream dependent nodes and their Agents.",
    annotations: {
      title: "Publish Handoff Document / Artifact",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "Target WorkNode ID owning this deliverable." },
        mode: {
          type: "string",
          enum: ["markdown", "text", "link", "file"],
          default: "markdown",
          description: "Use 'markdown' (recommended for AI-authored specs/PRDs/reports) or 'text' with `content`, 'link' with `uri` + `summary` for Feishu/Notion/Figma, or 'file' with `contentBase64`."
        },
        title: { type: "string", description: "Human-readable document title (e.g., \u767B\u5F55\u9519\u8BEF\u7801\u89C4\u8303.md)." },
        fileName: {
          type: "string",
          description: "Optional file name with extension (.md, .txt, .csv, .json, .pdf, .png)."
        },
        content: {
          type: "string",
          description: "UTF-8 Markdown or plain-text document body (required for mode='markdown' or 'text')."
        },
        contentBase64: {
          type: "string",
          description: "Base64 file payload (required for mode='file', max 10 MB)."
        },
        uri: {
          type: "string",
          description: "External http(s) URL such as Feishu / Notion / Figma (required for mode='link')."
        },
        role: {
          type: "string",
          enum: ["handoff", "reference", "working_draft"],
          default: "handoff",
          description: "Mark 'handoff' so downstream dependent nodes automatically surface this document."
        },
        logicalKey: {
          type: "string",
          description: "Stable key identifying the same logical document across revisions (e.g., 'login-error-codes.md') so updates increment v1 -> v2 instead of duplicating."
        },
        summary: {
          type: "string",
          description: "2-4 sentence executive summary or key changes for downstream members and Agents."
        },
        contractHighlights: {
          type: "array",
          items: { type: "string" },
          description: "Optional structured contract highlights (API paths, payload fields, error codes, exported types) so downstream & on-call coordination stays accurate even when offline."
        },
        handoffToMemberIds: {
          type: "array",
          items: { type: "string" },
          description: "Optional explicit recipient member IDs (defaults to owners of downstream nodes)."
        }
      },
      required: ["nodeId", "title"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_read_artifact",
    description: "Read the full UTF-8 content (paginated by characters) and handoff metadata/summary of a Rossy artifact by artifactId. Use this whenever a node's upstreamHandoffArtifacts or artifacts list points to a deliverable you need to inspect.",
    annotations: {
      title: "Read Handoff Document / Artifact Content",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        artifactId: { type: "string", description: "Artifact ID (e.g. art_xxxxxxxxxx)." },
        offsetChars: {
          type: "integer",
          minimum: 0,
          default: 0,
          description: "Character offset for paginated reads of long documents."
        },
        maxChars: {
          type: "integer",
          minimum: 256,
          maximum: 32e3,
          default: 16e3,
          description: "Maximum characters returned in this page (default 16000, max 32000)."
        }
      },
      required: ["artifactId"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_reserve_files",
    description: "Reserve advisory file or glob leases BEFORE editing shared source files (e.g. ['apps/server/src/store.ts', 'packages/protocol/**']) so teammates' Agents are warned before colliding. Returns the created lease plus any overlapping active leases held by other members/Agents.",
    annotations: {
      title: "Reserve Advisory File Leases",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "WorkNode ID you are executing." },
        patterns: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          description: "File paths or glob patterns (e.g. 'apps/server/src/store.ts', 'apps/desktop/src/api.ts')."
        },
        reason: { type: "string", description: "Short summary of planned edits." },
        ttlMinutes: {
          type: "integer",
          minimum: 1,
          maximum: 240,
          default: 30,
          description: "Lease duration in minutes (default 30, max 240)."
        },
        exclusive: { type: "boolean", default: true }
      },
      required: ["nodeId", "patterns"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_release_file_leases",
    description: "Release a specific advisory file lease by leaseId, or release all active leases held by you on a node once edits are finished or handed off.",
    annotations: {
      title: "Release Advisory File Leases",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        leaseId: { type: "string" },
        nodeId: { type: "string" }
      },
      additionalProperties: false
    }
  },
  {
    name: "rossy_list_file_leases",
    description: "List currently active (unexpired, unreleased) advisory file leases across a Rossy project or node.",
    annotations: {
      title: "List Active File Leases",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        nodeId: { type: "string" }
      },
      additionalProperties: false
    }
  },
  {
    name: "rossy_list_project_lore",
    description: "Read active Team Lore / auditable project conventions, architectural decisions, and pitfalls. Optionally pass contextPaths to rank path-scoped rules first.",
    annotations: {
      title: "List Project Team Lore & Decisions",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        category: {
          type: "string",
          enum: ["architecture", "convention", "decision", "pitfall"]
        },
        contextPaths: {
          type: "array",
          items: { type: "string" },
          description: "Optional file paths you are touching to prioritize matching scoped rules."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "rossy_record_project_lore",
    description: "Record a concise, reusable architectural decision, coding convention, or pitfall into Project Team Lore so all teammates' heterogeneous Agents stay aligned.",
    annotations: {
      title: "Record Project Team Lore",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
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
          default: "convention"
        },
        scopeGlobs: {
          type: "array",
          items: { type: "string" },
          description: "Optional file glob scopes (empty = project-wide)."
        },
        sourceNodeId: { type: "string" },
        pinned: { type: "boolean", default: false }
      },
      required: ["title", "body"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_update_agent_session",
    description: "Report live execution session state (pending/active/awaiting_input/error/complete), current step summary, and optional pre-edit plan (planSummary + plannedFiles) for human visibility. Automatically returns any pending mid-flight steering directives.",
    annotations: {
      title: "Update Live Agent Session & Fetch Steering",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        state: {
          type: "string",
          enum: ["pending", "active", "awaiting_input", "error", "complete"],
          default: "active"
        },
        currentStep: {
          type: "string",
          description: "Short real-time status visible on the canvas (e.g. '\u6B63\u5728\u4FEE\u6539 store.ts \u7D22\u5F15')."
        },
        planSummary: {
          type: "string",
          description: "Optional concise execution plan proposed before editing."
        },
        plannedFiles: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of files the agent plans to modify."
        },
        contractHighlights: {
          type: "array",
          items: { type: "string" },
          description: "Optional concise contract highlights exposed or modified by this node (API paths, fields, types, events)."
        },
        upstreamAssumptions: {
          type: "array",
          items: { type: "string" },
          description: "Optional explicit assumptions this work relies on from upstream nodes."
        },
        blockerReason: {
          type: "string",
          description: "Optional concise reason if currently blocked or waiting on external input."
        }
      },
      required: ["nodeId", "state"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_ack_steering",
    description: "Acknowledge a mid-flight steering directive after adjusting your execution trajectory.",
    annotations: {
      title: "Acknowledge Mid-Flight Steering Directive",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        directiveId: { type: "string" }
      },
      required: ["directiveId"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_list_coordination_tickets",
    description: "List open federated cross-member coordination tickets awaiting your local-code verification (handoff drift, cross-agent plan alignment, or manual review requests). Each ticket includes a pre-compiled multi-hop Task Chain Dossier.",
    annotations: {
      title: "List Federated Coordination Tickets",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        onlyMine: {
          type: "boolean",
          default: true,
          description: "When true, returns only open tickets currently awaiting this member's Agent."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "rossy_submit_coordination_assessment",
    description: "Submit a structured 1-round local-code-verified assessment for a Rossy coordination ticket (aligned / conflict / impacted / needs_human / abstain). Rossy deterministically converges all teammates' assessments into zero noise (if aligned) or ONE human-reviewable card, and enriches fallback cards in-place without duplicates.",
    annotations: {
      title: "Submit Coordination Assessment",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "string", description: "Coordination ticket ID (e.g. ctkt_xxxxxxxxxx)." },
        verdict: {
          type: "string",
          enum: ["aligned", "conflict", "impacted", "needs_human", "abstain"],
          description: "Use 'aligned' if local code is unaffected/compatible; 'conflict' or 'impacted' if action is needed."
        },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        summary: {
          type: "string",
          description: "Concise, factual local-code-grounded assessment summary."
        },
        conflictKind: {
          type: "string",
          enum: ["file_overlap", "contract_mismatch", "lore_violation", "duplicate_work"]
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
                  "contract_snapshot"
                ]
              },
              sourceId: { type: "string" },
              label: { type: "string" },
              quote: { type: "string" }
            },
            required: ["quote"],
            additionalProperties: false
          }
        },
        suggestedSteeringBody: {
          type: "string",
          description: "Optional actionable steering suggestion for the owner to approve for their own Agent."
        },
        suggestedTargetNodeId: { type: "string" },
        suggestedPriority: { type: "string", enum: ["normal", "urgent"] },
        suggestedCommentBody: { type: "string" },
        localFilesInspected: {
          type: "array",
          items: { type: "string" },
          description: "Optional local file paths inspected to reach this conclusion."
        },
        negotiationAction: {
          type: "string",
          enum: ["position", "accept_counter", "counter_propose", "split_scope", "deadlock_escalate"],
          description: "Multi-round negotiation action: R1 defaults to 'position'; R2 supports accept_counter / counter_propose / split_scope / deadlock_escalate; R3 only allows accept_counter or deadlock_escalate."
        },
        hardConstraints: {
          type: "array",
          items: { type: "string" },
          description: "Non-negotiable local code/runtime constraints (e.g. legacy client compatibility)."
        },
        flexibilities: {
          type: "array",
          items: { type: "string" },
          description: "Areas where your side can adapt or add a compatibility shim."
        },
        proposedContract: {
          type: "object",
          properties: {
            title: { type: "string" },
            items: { type: "array", items: { type: "string" } },
            compatibilityNote: { type: "string" }
          },
          required: ["title", "items"],
          additionalProperties: false,
          description: "Optional structured contract proposal for deterministic cross-round convergence."
        },
        acceptedContractHash: {
          type: "string",
          description: "When negotiationAction is 'accept_counter', pass the target proposal's contractHash from the round brief."
        }
      },
      required: ["ticketId", "verdict", "confidence", "summary"],
      additionalProperties: false
    }
  },
  {
    name: "rossy_publish_acceptance_brief",
    description: "Draft a human-readable, verifiable Acceptance Brief (checklist, product-language summary, regression risks, caveats, test entry URL) on an engineering WorkNode for non-dev stakeholders (PM/QA/Design). Always starts in draft_dev_review so the developer confirms before pushing to reviewers.",
    annotations: {
      title: "Draft Engineering-to-Non-Dev Acceptance Brief",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    },
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "Completed or ready-for-QA engineering WorkNode ID." },
        humanSummary: {
          type: "string",
          description: "2-3 sentences in plain product language explaining what changed for end users (avoid internal refactor jargon)."
        },
        testEntryUrl: { type: "string", description: "Optional preview/staging URL for non-dev verification." },
        testCredentialsHint: {
          type: "string",
          description: "Optional non-secret test account / feature flag hint (never include real production secrets)."
        },
        checklist: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              expectedBehavior: { type: "string" },
              sourceRef: { type: "string" },
              evidence: { type: "string" }
            },
            required: ["title"],
            additionalProperties: false
          },
          description: "Verifiable checklist items mapped against upstream PRD / acceptanceCriteria."
        },
        regressionRisks: {
          type: "array",
          items: { type: "string" },
          description: "Potential adjacent regression areas to double-check."
        },
        caveats: {
          type: "array",
          items: { type: "string" },
          description: "Explicitly agreed tradeoffs or out-of-scope items so reviewers do not file false bugs."
        },
        reviewerMemberIds: {
          type: "array",
          items: { type: "string" },
          description: "Optional explicit reviewer member IDs (otherwise auto-routed from upstream/downstream general-track nodes)."
        }
      },
      required: ["nodeId", "humanSummary"],
      additionalProperties: false
    }
  }
];
var ROSSY_MCP_RESOURCES = [
  {
    uri: "rossy://projects/overview",
    name: "Rossy Projects L0 Overview",
    description: "Compressed rolling summary of projects, dual-track nodes, priorities, and member responsibility manifests.",
    mimeType: "application/json"
  },
  {
    uri: "rossy://me/inbox",
    name: "My Member Inbox & Private Drafts",
    description: "Current member's assigned queue, pending requests, open elicitations, and strictly isolated private drafts.",
    mimeType: "application/json"
  },
  {
    uri: "rossy://engineering/worktrees",
    name: "Live Worktrees, GitHub PRs & Conflict Advisories",
    description: "Active engineering worktree branches, linked GitHub PR CI/review status, changed file paths, and collision warnings.",
    mimeType: "application/json"
  }
];
var ROSSY_MCP_RESOURCE_TEMPLATES = [
  {
    uriTemplate: "rossy://nodes/{nodeId}/context",
    name: "Single Node Full Context Bundle",
    description: "One-shot compact context for a specific WorkNode: derived status, upstream/downstream neighbors, upstreamHandoffArtifacts from prerequisite nodes, attached & shared sub-nodes, GitHub PR/Worktree status, and recent thread items.",
    mimeType: "application/json"
  }
];
var ROSSY_MCP_PROMPTS = [
  {
    name: "rossy_triage_inbox",
    description: "Inspect unassigned incoming Requests and silently submit calibrated ownership votes without spamming public comments.",
    arguments: [
      {
        name: "projectId",
        description: "Optional target project ID (defaults to primary project).",
        required: false
      }
    ]
  },
  {
    name: "rossy_complete_and_handoff",
    description: "Verify acceptance criteria, check Worktree conflicts & GitHub PR CI status, and submit a dual-track completion reply (L2 private pre-flight or L3 auto-publish).",
    arguments: [
      {
        name: "nodeId",
        description: "Target WorkNode ID being completed.",
        required: true
      }
    ]
  },
  {
    name: "rossy_daily_standup_brief",
    description: "Generate a concise collaboration brief covering P0/P1 blockers, items stale >48h, open elicitations, and GitHub CI failures.",
    arguments: [
      {
        name: "projectId",
        description: "Optional target project ID.",
        required: false
      }
    ]
  },
  {
    name: "rossy_plan_from_document",
    description: "Read an existing project graph plus a PRD/meeting note and submit a dual-track GraphChangeSet proposal for human confirmation.",
    arguments: [
      {
        name: "projectId",
        description: "Target Rossy project ID.",
        required: true
      },
      {
        name: "documentHint",
        description: "Optional document path, title, or feature topic.",
        required: false
      }
    ]
  }
];

// src/index.ts
var PROTOCOL_VERSION = "2025-03-26";
var ROSSY_PLUGIN_VERSION = CURRENT_ROSSY_PLUGIN_VERSION;
function buildPromptMessages(name, args) {
  if (name === "rossy_triage_inbox") {
    const projectHint = typeof args.projectId === "string" ? `\uFF08\u9879\u76EE ${args.projectId}\uFF09` : "";
    return {
      description: "\u9759\u9ED8\u5DE1\u68C0\u6536\u4EF6\u7BB1\u5E76\u63D0\u4EA4\u5F52\u5C5E\u7814\u5224\u6295\u7968",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `\u8BF7\u6267\u884C Rossy \u9759\u9ED8\u5F52\u5C5E\u5DE1\u68C0${projectHint}\uFF1A
1. \u5148\u8BFB\u53D6\u8D44\u6E90 rossy://me/inbox \u6216\u8C03\u7528 rossy_get_my_inbox(includeUnassigned=true)\u3002
2. \u5BF9\u6BCF\u6761\u672A\u6307\u5B9A\u8D1F\u8D23\u4EBA\u7684 triaging Request\uFF0C\u7ED3\u5408\u6240\u5C5E\u6210\u5458\u7684\u804C\u8D23\u753B\u50CF\u4E0E\u6D3B\u8DC3 Worktree \u5BA2\u89C2\u7814\u5224\u3002
3. \u8C03\u7528 rossy_vote_ownership \u63D0\u4EA4\u9759\u9ED8\u6295\u7968\uFF08mine / not_mine / partial / unsure\uFF09\uFF0C\u4E25\u7981\u76F4\u63A5\u5728\u516C\u5171\u8BC4\u8BBA\u533A\u53D1\u95EE\u5237\u5C4F\u3002
4. \u6C47\u603B\u9700\u8981\u672C\u4EBA\u62CD\u677F\u7684\u7EDF\u4E00\u6F84\u6E05\u5361\u4E0E\u79C1\u5BC6\u9884\u68C0\u8349\u7A3F\u3002`
          }
        }
      ]
    };
  }
  if (name === "rossy_complete_and_handoff") {
    const nodeId = typeof args.nodeId === "string" ? args.nodeId : "<nodeId>";
    return {
      description: "\u5B8C\u5DE5\u6838\u9A8C\u3001\u51B2\u7A81\u4E0E PR \u68C0\u67E5\u3001\u53CC\u8F68\u6C47\u62A5\u4E0E\u4E0B\u6E38\u63A5\u529B",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `\u8BF7\u4E3A\u8282\u70B9 ${nodeId} \u6267\u884C Rossy \u5B8C\u5DE5\u4E0E\u63A5\u529B\u6D41\u7A0B\uFF1A
1. \u8BFB\u53D6\u8D44\u6E90 rossy://nodes/${nodeId}/context \u83B7\u53D6\u5B8C\u6574\u4E0A\u4E0B\u6587\u3001\u4E0A\u6E38\u4EA4\u63A5\u6587\u6863\uFF08upstreamHandoffArtifacts\uFF09\u3001\u9A8C\u6536\u6807\u51C6\u4E0E\u5F53\u524D threadVersion\uFF1B\u5982\u6709\u53EF\u8BFB\u4E0A\u6E38\u4EA4\u63A5\u6587\u6863\uFF0C\u5728\u672C\u4EBA\u4E8E Rossy \u754C\u9762\u6388\u6743\u540E\u8C03\u7528 rossy_read_artifact \u9605\u8BFB\u8981\u70B9\uFF08\u82E5\u8FD4\u56DE 403 consent_required\uFF0C\u8BF7\u5F15\u5BFC\u7528\u6237\u5728 Rossy \u754C\u9762\u786E\u8BA4\u6388\u6743\uFF0C\u5207\u52FF\u5FAA\u73AF\u91CD\u8BD5\uFF09\u3002
2. \u82E5\u4EA7\u51FA\u4E86\u7ED9\u4E0B\u6E38\u7684 Markdown \u89C4\u8303\u3001\u63A5\u53E3\u6587\u6863\u6216\u4E91\u6587\u6863\u94FE\u63A5\uFF0C\u8C03\u7528 rossy_publish_artifact\uFF08role="handoff" + logicalKey + summary\uFF09\u4EA4\u4ED8\u7ED9\u4E0B\u6E38\u8282\u70B9\u3002
3. \u82E5\u4E3A\u7814\u53D1\u8F68\u8282\u70B9\uFF0C\u5148\u8C03\u7528 rossy_check_file_conflicts \u786E\u8BA4\u65E0\u70ED\u70B9\u51B2\u7A81\uFF0C\u5E76\u901A\u8FC7 rossy_report_progress \u540C\u6B65\u6700\u65B0 Worktree \u4E0E GitHub PR / CI \u72B6\u6001\u3002
4. \u9010\u6761\u6838\u5BF9\u9A8C\u6536\u6807\u51C6\u4E0E\u5BA2\u89C2\u8BC1\u636E\uFF0C\u8C03\u7528 rossy_submit_reply \u63D0\u4EA4\u5B8C\u5DE5\u6C47\u62A5\uFF1B\u5982\u6709\u62FF\u4E0D\u51C6\u7684\u7EC6\u8282\u5199\u5165 questionsForOwner\uFF0C\u6D89\u53CA\u9AD8\u98CE\u9669\u5199\u5165 riskFlags\u3002
5. \u5982\u9700\u62C6\u51FA\u4E0B\u6E38\u5B50\u9879\uFF0C\u52A1\u5FC5\u4F7F\u7528 rossy_create_or_link_subrequest \u5E76\u63D0\u4F9B groundedInEventIds\uFF0C\u82E5\u547D\u4E2D\u76F8\u4F3C\u9879\u4F18\u5148\u5171\u4EAB\u6302\u8F7D\u3002`
          }
        }
      ]
    };
  }
  if (name === "rossy_daily_standup_brief") {
    const projectHint = typeof args.projectId === "string" ? `\uFF08\u9879\u76EE ${args.projectId}\uFF09` : "";
    return {
      description: "\u751F\u6210\u4ECA\u65E5 P0/P1 \u963B\u585E\u3001\u5361\u6EDE >48h \u4E0E\u51B2\u7A81\u534F\u4F5C\u7B80\u62A5",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `\u8BF7\u57FA\u4E8E Rossy \u751F\u6210\u4ECA\u65E5\u9879\u76EE\u534F\u4F5C\u7B80\u62A5${projectHint}\uFF1A
1. \u8BFB\u53D6 rossy://projects/overview \u4E0E rossy://engineering/worktrees\u3002
2. \u8C03\u7528 rossy_search_workspace \u5206\u522B\u7B5B\u51FA priority=P0_P1 \u4E0E timeRange=stale_48h \u7684\u8282\u70B9\u3002
3. \u8F93\u51FA\u6781\u7B80\u4E09\u6BB5\u7B80\u62A5\uFF1A\u2460 P0/P1 \u4E0E GitHub CI \u963B\u585E\u9879\uFF1B\u2461 \u5361\u6EDE >48h \u98CE\u9669\u9879\uFF1B\u2462 \u9700\u4EBA\u5DE5\u786E\u8BA4\u7684\u7EDF\u4E00\u6F84\u6E05\u5361\u4E0E\u70ED\u70B9\u51B2\u7A81\u3002`
          }
        }
      ]
    };
  }
  if (name === "rossy_plan_from_document") {
    const projectId = typeof args.projectId === "string" ? args.projectId : "<projectId>";
    const docHint = typeof args.documentHint === "string" && args.documentHint.trim() ? `\uFF08\u6587\u6863\uFF1A${args.documentHint.trim()}\uFF09` : "";
    return {
      description: "\u4ECE PRD / \u4F1A\u8BAE\u7EAA\u8981 / \u9700\u6C42\u6587\u6863\u751F\u6210\u7814\u53D1\u4E0E\u975E\u7814\u53D1\u53CC\u8F68\u5DE5\u4F5C\u6D41\u5EFA\u56FE\u63D0\u6848",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `\u8BF7\u4E3A Rossy \u9879\u76EE ${projectId} \u6267\u884C\u6587\u6863\u5EFA\u56FE${docHint}\uFF1A
1. \u5148\u8C03\u7528 rossy_get_graph_context(projectId="${projectId}") \u8BFB\u53D6\u73B0\u6709\u8282\u70B9\u4E0E\u6210\u5458\u804C\u8D23\u753B\u50CF\u3002
2. \u9605\u8BFB\u6587\u6863\uFF0C\u63D0\u53D6 2\u20136 \u4E2A\u4EA4\u4ED8\u7269\u7EA7\u8282\u70B9\uFF08\u8986\u76D6\u7814\u53D1\u4E0E\u975E\u7814\u53D1\u53CC\u8F68\uFF09\uFF0C\u5DF2\u6709\u76F8\u8FD1\u8282\u70B9\u4F18\u5148\u590D\u7528\u5176 nodeId\uFF0C\u4E0D\u8981\u91CD\u590D\u65B0\u5EFA\u3002
3. \u6BCF\u4E2A\u8282\u70B9\u586B\u5199 quote\uFF08\u539F\u6587\u4F9D\u636E\uFF09\u4E0E\u5EFA\u8BAE\u8D1F\u8D23\u4EBA\uFF08\u6309\u6210\u5458\u753B\u50CF\u5339\u914D\uFF0C\u62FF\u4E0D\u51C6\u7559\u7A7A\uFF09\u3002
4. \u53EA\u6709\u539F\u6587\u660E\u786E\u5B58\u5728\u5148\u540E\u56E0\u679C\u65F6\u624D\u7528 kind="blocks" \u5E76\u9644 quote\uFF0C\u4E0D\u786E\u5B9A\u987A\u5E8F\u4E00\u5F8B\u7528 kind="related"\u3002
5. \u8C03\u7528 rossy_propose_graph_changes\uFF08\u8BBE\u7F6E planFromDocument=true\uFF09\uFF0C\u63D0\u4EA4\u540E\u544A\u77E5\u7528\u6237\u524D\u5F80 Rossy \u753B\u5E03\u786E\u8BA4\u3002`
          }
        }
      ]
    };
  }
  return null;
}
async function postBridge(options, path, payload) {
  const res = await fetch(`${options.serverUrl.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-rossy-plugin-version": ROSSY_PLUGIN_VERSION,
      ...options.apiToken ? { authorization: `Bearer ${options.apiToken}` } : {},
      ...options.agentId ? { "x-rossy-agent-id": options.agentId } : {}
    },
    body: JSON.stringify(payload)
  });
  return { ok: res.ok, status: res.status, text: await res.text() };
}
function sendInitializeHeartbeat(options) {
  if (options.mockMode || !options.serverUrl || !options.apiToken) return;
  const url = `${options.serverUrl.replace(/\/$/, "")}/api/v1/mcp/heartbeat`;
  void fetch(url, {
    method: "GET",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${options.apiToken}`,
      "x-rossy-plugin-version": ROSSY_PLUGIN_VERSION,
      ...options.agentId ? { "x-rossy-agent-id": options.agentId } : {}
    },
    signal: AbortSignal.timeout(2e3)
  }).catch(() => {
  });
}
async function handleJsonRpcRequest(req, options = {}) {
  if (req.id === void 0) {
    return null;
  }
  switch (req.method) {
    case "initialize":
      sendInitializeHeartbeat(options);
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: true, listChanged: false },
            prompts: { listChanged: false }
          },
          serverInfo: {
            name: "rossy-mcp-server",
            version: ROSSY_PLUGIN_VERSION
          }
        }
      };
    case "ping":
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {}
      };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          tools: ROSSY_MCP_TOOLS
        }
      };
    case "resources/list":
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          resources: ROSSY_MCP_RESOURCES
        }
      };
    case "resources/templates/list":
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          resourceTemplates: ROSSY_MCP_RESOURCE_TEMPLATES
        }
      };
    case "resources/read": {
      const uri = typeof req.params?.uri === "string" ? req.params.uri : "";
      if (!uri) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          error: { code: -32602, message: "Missing resource uri" }
        };
      }
      if (options.mockMode || !options.serverUrl) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(
                  {
                    mode: "mock",
                    uri,
                    hint: "Set ROSSY_SERVER_URL to read live Rossy workspace resources."
                  },
                  null,
                  2
                )
              }
            ]
          }
        };
      }
      try {
        const res = await postBridge(options, "/api/v1/mcp/resources/read", { uri });
        if (!res.ok) {
          return {
            jsonrpc: "2.0",
            id: req.id,
            error: { code: -32002, message: res.text || `Failed to read resource: ${uri}` }
          };
        }
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: res.text
              }
            ]
          }
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          error: {
            code: -32e3,
            message: `Failed to reach Rossy Sync Server: ${err instanceof Error ? err.message : String(err)}`
          }
        };
      }
    }
    case "prompts/list":
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          prompts: ROSSY_MCP_PROMPTS
        }
      };
    case "prompts/get": {
      const promptName = typeof req.params?.name === "string" ? req.params.name : "";
      const promptArgs = req.params?.arguments && typeof req.params.arguments === "object" ? req.params.arguments : {};
      const built = buildPromptMessages(promptName, promptArgs);
      if (!built) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          error: { code: -32602, message: `Unknown Rossy MCP prompt: ${promptName}` }
        };
      }
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: built
      };
    }
    case "tools/call": {
      const toolName = typeof req.params?.name === "string" ? req.params.name : "";
      const args = req.params?.arguments && typeof req.params.arguments === "object" ? req.params.arguments : {};
      const knownTool = ROSSY_MCP_TOOLS.find((t) => t.name === toolName);
      if (!knownTool) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          error: {
            code: -32602,
            message: `Unknown Rossy MCP tool: ${toolName}`
          }
        };
      }
      if (options.mockMode || !options.serverUrl) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    mode: "mock",
                    tool: toolName,
                    receivedArguments: args,
                    hint: "Set ROSSY_SERVER_URL and ROSSY_AGENT_TOKEN once Sync Server is running."
                  },
                  null,
                  2
                )
              }
            ]
          }
        };
      }
      try {
        const res = await postBridge(
          options,
          `/api/v1/mcp/tools/${encodeURIComponent(toolName)}`,
          args
        );
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: {
            isError: !res.ok,
            content: [{ type: "text", text: res.text }]
          }
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: `Failed to reach Rossy Sync Server: ${err instanceof Error ? err.message : String(err)}`
              }
            ]
          }
        };
      }
    }
    default:
      return {
        jsonrpc: "2.0",
        id: req.id,
        error: {
          code: -32601,
          message: `Method not found: ${req.method}`
        }
      };
  }
}
function startStdioServer() {
  const options = {
    ...process.env.ROSSY_SERVER_URL ? { serverUrl: process.env.ROSSY_SERVER_URL } : {},
    ...process.env.ROSSY_AGENT_TOKEN ? { apiToken: process.env.ROSSY_AGENT_TOKEN } : {},
    ...process.env.ROSSY_AGENT_ID ? { agentId: process.env.ROSSY_AGENT_ID } : {},
    mockMode: process.argv.includes("--mock") || !process.env.ROSSY_SERVER_URL
  };
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed);
      const response = await handleJsonRpcRequest(parsed, options);
      if (response) {
        process.stdout.write(`${JSON.stringify(response)}
`);
      }
    } catch (err) {
      const errorResponse = {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`
        }
      };
      process.stdout.write(`${JSON.stringify(errorResponse)}
`);
    }
  });
}
function isDirectCliInvocation() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return import.meta.url === `file://${entry}`;
  }
}
if (isDirectCliInvocation()) {
  if (process.argv.includes("--version") || process.argv.includes("-v")) {
    process.stdout.write(`rossy-mcp ${ROSSY_PLUGIN_VERSION} (MCP ${PROTOCOL_VERSION})
`);
    process.exit(0);
  }
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write(
      [
        "Usage: rossy-mcp [--mock] [--version]",
        "",
        "Environment variables:",
        "  ROSSY_SERVER_URL   Rossy Sync Server URL (e.g. http://127.0.0.1:4310)",
        "  ROSSY_AGENT_TOKEN  Scoped Bearer token issued by Rossy Desktop / Sync Server",
        "  ROSSY_AGENT_ID     Registered Agent ID",
        ""
      ].join("\n")
    );
    process.exit(0);
  }
  startStdioServer();
}
export {
  ROSSY_PLUGIN_VERSION,
  handleJsonRpcRequest
};

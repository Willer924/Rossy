import {
  deriveAgentSessionState,
  normalizeArtifactLogicalKey,
  selectRelevantProjectLore,
  type ArtifactRef,
  type CoordinatorConflictKind,
  type CoordinatorEvidenceItem,
  type CoordinatorEvidenceSourceKind,
  type CoordinatorScenario,
  type CoordinatorSeverity,
  type CoordinatorSteeringTarget,
  type HandoffDriftRole,
} from "../../../../packages/protocol/src/index.ts";
import type { RossyStore, StoredWorkNode } from "../store.ts";
import type { CoordinatorToolExecutor, ToolExecutionOutcome } from "./agent-loop.ts";
import { computeUnifiedTextDiff } from "./diff.ts";
import type { OpenAiToolDefinition } from "./llm-adapter.ts";
import { wrapUntrustedWorkspaceData } from "./prompts.ts";

const MAX_TOOL_OUTPUT_CHARS = 5_000;

export interface CoordinatorSandboxInput {
  store: RossyStore;
  projectId: string;
  workspaceId: string;
  scenario: CoordinatorScenario;
  /** Strictly pre-computed visible nodes for this run (prevents group_only cross-leak). */
  allowedNodeIds: Set<string>;
  /** Trigger-context metadata for enriching proposals cleanly. */
  triggerMeta?: {
    sourceNodeId?: string;
    artifactId?: string;
    artifactVersion?: number;
    logicalKey?: string;
    driftRole?: HandoffDriftRole;
    linkedImpactReviewIds?: string[];
    publisherMemberId?: string;
  };
  /** Pre-compiled trusted corpora (e.g. Task Chain Dossier) so verbatim quotes from it pass grounding. */
  initialCorpora?: string[];
}

function truncateToolText(raw: string, maxChars = MAX_TOOL_OUTPUT_CHARS): string {
  if (raw.length <= maxChars) return raw;
  const head = Math.floor(maxChars * 0.72);
  const tail = maxChars - head - 44;
  return `${raw.slice(0, head)}\n... [truncated ${raw.length - maxChars} chars] ...\n${raw.slice(-Math.max(0, tail))}`;
}

function readArtifactText(store: RossyStore, art: ArtifactRef): string | null {
  const blob = store.getArtifactBlob(art.id);
  if (blob) {
    const isText =
      blob.meta.mimeType.startsWith("text/") ||
      blob.meta.mimeType.includes("json") ||
      /\.(md|txt|csv|json)$/i.test(blob.meta.fileName);
    if (isText) {
      return blob.buffer.toString("utf8");
    }
  }
  if (art.previewText !== undefined) {
    return art.previewText;
  }
  if (art.summary) {
    return `[External link summary] ${art.title}\n${art.summary}`;
  }
  return null;
}

const READ_ONLY_TOOL_DEFS: OpenAiToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "inspect_artifact_diff",
      description:
        "Inspect the exact line-by-line unified diff between two versions of a handoff artifact on a node. Always call this first in handoff_drift.",
      parameters: {
        type: "object",
        properties: {
          sourceNodeId: { type: "string", description: "Node ID holding the artifact." },
          logicalKey: { type: "string", description: "Logical key or title of the artifact." },
          fromVersion: { type: "integer", description: "Earlier version number (e.g. 1)." },
          toVersion: { type: "integer", description: "Newer version number (e.g. 2)." },
        },
        required: ["sourceNodeId", "logicalKey", "fromVersion", "toVersion"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "inspect_downstream_nodes",
      description:
        "List downstream dependent nodes of a source node, including their owners, descriptions, active AgentSessions (planSummary/plannedFiles), and prior artifact read receipts.",
      parameters: {
        type: "object",
        properties: {
          sourceNodeId: { type: "string", description: "Upstream node ID." },
        },
        required: ["sourceNodeId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "inspect_node_execution_context",
      description:
        "Read a node's description, active AgentSessions (planSummary, plannedFiles, currentStep), active FileLeases, Worktree changedFiles, and delivered upstream handoff summaries (zero owner_private access).",
      parameters: {
        type: "object",
        properties: {
          nodeId: { type: "string", description: "Target WorkNode ID." },
        },
        required: ["nodeId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_node_thread",
      description:
        "Read recent public comments/requests/replies on a node to check whether teammates have already aligned on a change.",
      parameters: {
        type: "object",
        properties: {
          nodeId: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 10, default: 6 },
        },
        required: ["nodeId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_project_lore",
      description:
        "Search active Project Team Lore (architecture decisions, conventions, pitfalls) optionally scoped by touched file paths.",
      parameters: {
        type: "object",
        properties: {
          contextPaths: {
            type: "array",
            items: { type: "string" },
            description: "Optional file paths to prioritize scoped rules.",
          },
          category: {
            type: "string",
            enum: ["architecture", "convention", "decision", "pitfall"],
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "inspect_dependency_graph_neighborhood",
      description:
        "Inspect 1-to-2 hop upstream and downstream dependency neighbors of a node within the project DAG.",
      parameters: {
        type: "object",
        properties: {
          nodeId: { type: "string" },
          depth: { type: "integer", minimum: 1, maximum: 2, default: 1 },
        },
        required: ["nodeId"],
        additionalProperties: false,
      },
    },
  },
];

const TERMINAL_TOOL_DEFS: OpenAiToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "finish_noop",
      description:
        "Conclude the investigation silently without notifying humans when there is no substantive cross-person risk, drift, or conflict.",
      parameters: {
        type: "object",
        properties: {
          reason: {
            type: "string",
            description: "Clear, concise reason why no intervention is needed (<= 300 chars).",
          },
          inspectedFacts: {
            type: "array",
            items: { type: "string" },
            description: "Key facts checked before deciding to remain silent.",
          },
        },
        required: ["reason"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "propose_steering_suggestion",
      description:
        "Submit a human-reviewable steering suggestion for downstream nodes genuinely impacted by an upstream handoff/contract change. Only the target node owner can approve sending it to their Agent (Consent-First).",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Short clear title (<= 80 chars)." },
          severity: { type: "string", enum: ["info", "warn", "urgent"] },
          rationale: { type: "string", description: "Why this change impacts downstream work." },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          evidence: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              properties: {
                sourceKind: {
                  type: "string",
                  enum: [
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
                quote: {
                  type: "string",
                  description: "Verbatim quote copied from read-only tool output in this run.",
                },
              },
              required: ["sourceKind", "sourceId", "quote"],
              additionalProperties: false,
            },
          },
          targets: {
            type: "array",
            minItems: 1,
            maxItems: 3,
            items: {
              type: "object",
              properties: {
                targetNodeId: { type: "string" },
                targetMemberId: { type: "string" },
                targetAgentId: { type: "string" },
                suggestedSteeringBody: {
                  type: "string",
                  description: "Actionable steering instruction for the downstream Agent.",
                },
                priority: { type: "string", enum: ["normal", "urgent"] },
              },
              required: ["targetNodeId", "targetMemberId", "suggestedSteeringBody"],
              additionalProperties: false,
            },
          },
          needsLocalVerification: {
            type: "boolean",
            description:
              "Set true if code-level confirmation by the owner's local Agent is recommended before acting.",
          },
        },
        required: ["title", "severity", "rationale", "confidence", "evidence", "targets"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "propose_plan_alignment_alert",
      description:
        "Submit a human-reviewable cross-agent plan alignment alert when two active nodes have a concrete file overlap, contract mismatch, lore violation, or duplicate work.",
      parameters: {
        type: "object",
        properties: {
          conflictKind: {
            type: "string",
            enum: ["file_overlap", "contract_mismatch", "lore_violation", "duplicate_work"],
          },
          title: { type: "string", description: "Short clear title (<= 80 chars)." },
          severity: { type: "string", enum: ["info", "warn", "urgent"] },
          rationale: { type: "string", description: "Exact nature of the conflict across nodes." },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          involvedNodeIds: {
            type: "array",
            minItems: 1,
            maxItems: 4,
            items: { type: "string" },
          },
          evidence: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              properties: {
                sourceKind: {
                  type: "string",
                  enum: [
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
                quote: {
                  type: "string",
                  description: "Verbatim quote copied from read-only tool output in this run.",
                },
              },
              required: ["sourceKind", "sourceId", "quote"],
              additionalProperties: false,
            },
          },
          suggestedSteerings: {
            type: "array",
            maxItems: 3,
            items: {
              type: "object",
              properties: {
                targetNodeId: { type: "string" },
                targetMemberId: { type: "string" },
                targetAgentId: { type: "string" },
                suggestedSteeringBody: { type: "string" },
                priority: { type: "string", enum: ["normal", "urgent"] },
              },
              required: ["targetNodeId", "targetMemberId", "suggestedSteeringBody"],
              additionalProperties: false,
            },
          },
          suggestedCommentNodeId: { type: "string" },
          suggestedCommentBody: { type: "string" },
          needsLocalVerification: {
            type: "boolean",
            description:
              "Set true if code-level confirmation by the owners' local Agents is recommended.",
          },
        },
        required: [
          "conflictKind",
          "title",
          "severity",
          "rationale",
          "confidence",
          "involvedNodeIds",
          "evidence",
        ],
        additionalProperties: false,
      },
    },
  },
];

export interface SandboxToolExecutorBundle {
  executor: CoordinatorToolExecutor;
  getTouchedNodes(): StoredWorkNode[];
}

export function createCoordinatorSandboxExecutor(
  input: CoordinatorSandboxInput,
): SandboxToolExecutorBundle {
  const { store, projectId, workspaceId, scenario, allowedNodeIds, triggerMeta } = input;
  const allNodes = store.listNodes(projectId);
  const nodeMap = new Map<string, StoredWorkNode>(
    allNodes.filter((n) => allowedNodeIds.has(n.id)).map((n) => [n.id, n]),
  );
  const members = store.listMembersForWorkspace(workspaceId);
  const memberNameById = new Map(members.map((m) => [m.id, m.displayName]));
  const agents = store.listAgentsForWorkspace(workspaceId);
  const agentMap = new Map(agents.map((a) => [a.id, a]));

  const touchedNodeMap = new Map<string, StoredWorkNode>();
  const rawCorpora: string[] = [...(input.initialCorpora ?? [])];

  const markTouched = (node: StoredWorkNode) => {
    touchedNodeMap.set(node.id, node);
  };

  const recordCorpus = (raw: string): string => {
    rawCorpora.push(raw);
    return truncateToolText(raw);
  };

  const parseEvidenceList = (raw: unknown): CoordinatorEvidenceItem[] => {
    if (!Array.isArray(raw)) return [];
    const allowedKinds: CoordinatorEvidenceSourceKind[] = [
      "artifact_diff",
      "plan_summary",
      "file_lease",
      "thread",
      "lore",
      "dag_blocker",
      "local_code",
      "contract_snapshot",
    ];
    const out: CoordinatorEvidenceItem[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const sourceKind = allowedKinds.includes(rec.sourceKind as CoordinatorEvidenceSourceKind)
        ? (rec.sourceKind as CoordinatorEvidenceSourceKind)
        : "plan_summary";
      const quote = typeof rec.quote === "string" ? rec.quote.trim() : "";
      if (!quote) continue;
      out.push({
        sourceKind,
        sourceId: typeof rec.sourceId === "string" && rec.sourceId.trim() ? rec.sourceId.trim() : "unknown",
        ...(typeof rec.label === "string" && rec.label.trim() ? { label: rec.label.trim() } : {}),
        quote,
      });
    }
    return out;
  };

  const parseSteeringTargets = (raw: unknown): CoordinatorSteeringTarget[] => {
    if (!Array.isArray(raw)) return [];
    const out: CoordinatorSteeringTarget[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const targetNodeId = typeof rec.targetNodeId === "string" ? rec.targetNodeId.trim() : "";
      const targetMemberId = typeof rec.targetMemberId === "string" ? rec.targetMemberId.trim() : "";
      const suggestedSteeringBody =
        typeof rec.suggestedSteeringBody === "string" ? rec.suggestedSteeringBody.trim() : "";
      if (!targetNodeId || !targetMemberId || !suggestedSteeringBody) continue;
      out.push({
        targetNodeId,
        targetMemberId,
        ...(typeof rec.targetAgentId === "string" && rec.targetAgentId.trim()
          ? { targetAgentId: rec.targetAgentId.trim() }
          : {}),
        suggestedSteeringBody,
        priority: rec.priority === "urgent" ? "urgent" : "normal",
        ...(triggerMeta?.artifactId ? { artifactId: triggerMeta.artifactId } : {}),
        ...(typeof triggerMeta?.artifactVersion === "number"
          ? { artifactVersion: triggerMeta.artifactVersion }
          : {}),
      });
    }
    return out;
  };

  const execute = (name: string, args: Record<string, unknown>): ToolExecutionOutcome => {
    if (name === "inspect_artifact_diff") {
      const sourceNodeId = String(args.sourceNodeId ?? "").trim();
      const rawKey = String(args.logicalKey ?? "").trim();
      const logicalKey = normalizeArtifactLogicalKey(rawKey);
      const fromVersion = Number(args.fromVersion ?? 1);
      const toVersion = Number(args.toVersion ?? 2);
      const node = nodeMap.get(sourceNodeId);
      if (!node) {
        return {
          ok: false,
          outputText: `Error: node ${sourceNodeId} not found or outside visibility scope.`,
          outputSummary: "节点不可访问",
          isTerminal: false,
        };
      }
      markTouched(node);
      const matching = node.artifactRefs.filter((a) => {
        if (a.role === "working_draft" || a.status === "draft") return false;
        const k = normalizeArtifactLogicalKey(a.logicalKey, a.title);
        const titleNorm = normalizeArtifactLogicalKey(a.title);
        return k === logicalKey || titleNorm === logicalKey;
      });
      const oldArt = matching.find((a) => (a.version ?? 1) === fromVersion);
      const newArt = matching.find((a) => (a.version ?? 1) === toVersion);
      if (!oldArt || !newArt) {
        return {
          ok: false,
          outputText: `Error: could not locate versions v${fromVersion} and v${toVersion} for key "${logicalKey}". Available versions: ${matching.map((m) => `v${m.version ?? 1}(${m.id})`).join(", ") || "none"}.`,
          outputSummary: "未找到指定版本产物",
          isTerminal: false,
        };
      }
      const oldText = readArtifactText(store, oldArt);
      const newText = readArtifactText(store, newArt);
      if (oldText === null || newText === null) {
        return {
          ok: false,
          outputText: `Binary or unreadable artifact revisions (${oldArt.id} -> ${newArt.id}). Summaries: old="${oldArt.summary ?? ""}", new="${newArt.summary ?? ""}".`,
          outputSummary: "非文本产物，仅返回摘要",
          isTerminal: false,
        };
      }
      const diff = computeUnifiedTextDiff(oldText, newText, { contextLines: 2, maxChars: 3800 });
      const payload = [
        `Artifact: ${newArt.title} (key=${logicalKey}, ${oldArt.id} v${fromVersion} -> ${newArt.id} v${toVersion})`,
        `Stats: hasChanges=${diff.hasChanges}, whitespaceOnly=${diff.whitespaceOnly}, +${diff.addedLines}/-${diff.removedLines}, truncated=${diff.truncated}`,
        `New Summary: ${newArt.summary ?? "(none)"}`,
        "",
        wrapUntrustedWorkspaceData(
          `artifact_diff:${newArt.id}`,
          diff.diffText || "(no textual difference)",
        ),
      ].join("\n");
      return {
        ok: true,
        outputText: recordCorpus(payload),
        outputSummary: `v${fromVersion}->v${toVersion} (+${diff.addedLines}/-${diff.removedLines}${diff.whitespaceOnly ? ", 仅空白" : ""})`,
        isTerminal: false,
      };
    }

    if (name === "inspect_downstream_nodes") {
      const sourceNodeId = String(args.sourceNodeId ?? "").trim();
      const sourceNode = nodeMap.get(sourceNodeId);
      if (!sourceNode) {
        return {
          ok: false,
          outputText: `Error: source node ${sourceNodeId} not found or outside visibility scope.`,
          outputSummary: "上游节点不可访问",
          isTerminal: false,
        };
      }
      markTouched(sourceNode);
      const downstreamNodes = Array.from(nodeMap.values()).filter((n) =>
        n.dependsOn.includes(sourceNodeId),
      );
      const sessions = store.listProjectAgentSessions(projectId);
      const nowMs = Date.now();
      const blocks: string[] = [];
      for (const dn of downstreamNodes) {
        markTouched(dn);
        const dnSessions = sessions
          .filter((s) => s.nodeId === dn.id)
          .map((s) => {
            const ag = agentMap.get(s.agentId);
            return {
              agentId: s.agentId,
              agentName: ag?.name ?? s.agentId,
              memberId: s.memberId,
              memberName: memberNameById.get(s.memberId) ?? s.memberId,
              state: deriveAgentSessionState(s, nowMs),
              currentStep: s.currentStep,
              planSummary: s.planSummary ?? "",
              plannedFiles: s.plannedFiles,
              ...(s.contractHighlights?.length ? { contractHighlights: s.contractHighlights } : {}),
              ...(s.upstreamAssumptions?.length ? { upstreamAssumptions: s.upstreamAssumptions } : {}),
              ...(s.blockerReason ? { blockerReason: s.blockerReason } : {}),
            };
          });
        const owners = dn.ownerMemberIds.map((id) => ({
          memberId: id,
          displayName: memberNameById.get(id) ?? id,
        }));
        const priorReadReceipts = sourceNode.artifactRefs
          .filter((a) => a.role !== "working_draft")
          .flatMap((a) =>
            dn.ownerMemberIds
              .filter((mid) => Boolean(a.acknowledgedBy?.[mid] || a.agentReadBy?.[mid]))
              .map((mid) => ({
                artifactId: a.id,
                logicalKey: a.logicalKey ?? a.title,
                version: a.version ?? 1,
                memberId: mid,
                agentRead: a.agentReadBy?.[mid]?.agentName ?? null,
                humanAck: Boolean(a.acknowledgedBy?.[mid]),
              })),
          );
        blocks.push(
          JSON.stringify(
            {
              nodeId: dn.id,
              title: dn.title,
              track: dn.track,
              priority: dn.priority ?? "P2",
              description: dn.description.slice(0, 600),
              owners,
              activeSessions: dnSessions,
              priorReadReceipts,
            },
            null,
            2,
          ),
        );
      }
      const wrapped = wrapUntrustedWorkspaceData(
        `downstream_nodes:${sourceNodeId}`,
        blocks.length > 0 ? blocks.join("\n---\n") : "(no visible downstream nodes)",
      );
      return {
        ok: true,
        outputText: recordCorpus(wrapped),
        outputSummary: `读取 ${downstreamNodes.length} 个下游节点上下文`,
        isTerminal: false,
      };
    }

    if (name === "inspect_node_execution_context") {
      const nodeId = String(args.nodeId ?? "").trim();
      const node = nodeMap.get(nodeId);
      if (!node) {
        return {
          ok: false,
          outputText: `Error: node ${nodeId} not found or outside visibility scope.`,
          outputSummary: "节点不可访问",
          isTerminal: false,
        };
      }
      markTouched(node);
      const nowMs = Date.now();
      const sessions = store
        .listProjectAgentSessions(projectId)
        .filter((s) => s.nodeId === node.id)
        .map((s) => {
          const ag = agentMap.get(s.agentId);
          return {
            sessionId: s.id,
            agentId: s.agentId,
            agentName: ag?.name ?? s.agentId,
            memberId: s.memberId,
            memberName: memberNameById.get(s.memberId) ?? s.memberId,
            state: deriveAgentSessionState(s, nowMs),
            currentStep: s.currentStep,
            planStatus: s.planStatus,
            planSummary: s.planSummary ?? "",
            plannedFiles: s.plannedFiles,
            ...(s.contractHighlights?.length ? { contractHighlights: s.contractHighlights } : {}),
            ...(s.upstreamAssumptions?.length ? { upstreamAssumptions: s.upstreamAssumptions } : {}),
            ...(s.blockerReason ? { blockerReason: s.blockerReason } : {}),
          };
        });
      const leases = store
        .listActiveFileLeases(projectId)
        .filter((l) => l.nodeId === node.id)
        .map((l) => ({
          leaseId: l.id,
          holderMemberId: l.holderMemberId,
          holderAgentId: l.holderAgentId ?? null,
          patterns: l.patterns,
          reason: l.reason,
        }));
      const worktrees = store
        .listWorktreesForProject(projectId)
        .filter((w) => w.nodeId === node.id)
        .map((w) => ({
          repoName: w.repoName,
          branch: w.branch,
          changedFiles: w.changedFiles.slice(0, 30),
          testStatus: w.testStatus,
          prNumber: w.githubPr?.number ?? null,
          prCiStatus: w.githubPr?.ciStatus ?? null,
        }));
      // Upstream delivered handoff summaries ONLY (no private drafts, no awaiting_consent full bodies)
      const upstreamSummaries: Array<{
        upstreamNodeId: string;
        artifactId: string;
        title: string;
        version: number;
        summary: string;
        contractHighlights?: string[];
      }> = [];
      for (const depId of node.dependsOn) {
        const dep = nodeMap.get(depId);
        if (!dep) continue;
        for (const art of dep.artifactRefs) {
          if (art.role === "working_draft" || art.status === "draft" || art.status === "superseded") {
            continue;
          }
          upstreamSummaries.push({
            upstreamNodeId: dep.id,
            artifactId: art.id,
            title: art.title,
            version: art.version ?? 1,
            summary: (art.summary ?? "").slice(0, 400),
            ...(art.contractHighlights?.length
              ? { contractHighlights: art.contractHighlights.slice(0, 6) }
              : {}),
          });
        }
      }
      const payload = JSON.stringify(
        {
          nodeId: node.id,
          title: node.title,
          track: node.track,
          priority: node.priority ?? "P2",
          description: node.description.slice(0, 800),
          owners: node.ownerMemberIds.map((id) => ({
            memberId: id,
            displayName: memberNameById.get(id) ?? id,
          })),
          dependsOn: node.dependsOn.filter((id) => allowedNodeIds.has(id)),
          relatedTo: (node.relatedTo ?? []).filter((id) => allowedNodeIds.has(id)),
          sessions,
          activeLeases: leases,
          worktrees,
          upstreamHandoffSummaries: upstreamSummaries,
        },
        null,
        2,
      );
      return {
        ok: true,
        outputText: recordCorpus(wrapUntrustedWorkspaceData(`node_context:${node.id}`, payload)),
        outputSummary: `读取节点“${node.title.slice(0, 20)}”(${sessions.length} 会话, ${leases.length} 租约)`,
        isTerminal: false,
      };
    }

    if (name === "read_node_thread") {
      const nodeId = String(args.nodeId ?? "").trim();
      const limit = Math.max(1, Math.min(10, Number(args.limit ?? 6) || 6));
      const node = nodeMap.get(nodeId);
      if (!node) {
        return {
          ok: false,
          outputText: `Error: node ${nodeId} not found or outside visibility scope.`,
          outputSummary: "节点不可访问",
          isTerminal: false,
        };
      }
      markTouched(node);
      // HARD PRIVACY INVARIANT: strictly filter visibility === "public" (zero owner_private access)
      const publicItems = store
        .listThreadItemsForNode(node.id)
        .filter((t) => t.visibility === "public")
        .slice(-limit)
        .map((t) => ({
          eventId: t.id,
          kind: t.kind,
          authorMemberId: t.authorMemberId,
          authorName: memberNameById.get(t.authorMemberId) ?? t.authorMemberId,
          createdAt: t.createdAt,
          body: t.body.slice(0, 600),
        }));
      const payload = JSON.stringify({ nodeId: node.id, publicItems }, null, 2);
      return {
        ok: true,
        outputText: recordCorpus(wrapUntrustedWorkspaceData(`public_thread:${node.id}`, payload)),
        outputSummary: `读取 ${publicItems.length} 条公开讨论`,
        isTerminal: false,
      };
    }

    if (name === "search_project_lore") {
      const contextPaths = Array.isArray(args.contextPaths)
        ? args.contextPaths.map(String).filter(Boolean).slice(0, 20)
        : [];
      const category = typeof args.category === "string" ? args.category : undefined;
      const activeLore = store
        .listProjectLore(projectId, false)
        .filter((l) => !l.sourceNodeId || allowedNodeIds.has(l.sourceNodeId))
        .filter((l) => !category || l.category === category);
      const selected =
        contextPaths.length > 0
          ? selectRelevantProjectLore(activeLore, contextPaths, 8)
          : activeLore.slice(0, 8);
      const payload = JSON.stringify(
        selected.map((l) => ({
          loreId: l.id,
          title: l.title,
          category: l.category,
          scopeGlobs: l.scopeGlobs,
          body: l.body.slice(0, 600),
        })),
        null,
        2,
      );
      return {
        ok: true,
        outputText: recordCorpus(wrapUntrustedWorkspaceData(`project_lore:${projectId}`, payload)),
        outputSummary: `命中 ${selected.length} 条团队约定`,
        isTerminal: false,
      };
    }

    if (name === "inspect_dependency_graph_neighborhood") {
      const nodeId = String(args.nodeId ?? "").trim();
      const depth = Number(args.depth ?? 1) >= 2 ? 2 : 1;
      const center = nodeMap.get(nodeId);
      if (!center) {
        return {
          ok: false,
          outputText: `Error: node ${nodeId} not found or outside visibility scope.`,
          outputSummary: "节点不可访问",
          isTerminal: false,
        };
      }
      const visited = new Set<string>([center.id]);
      let frontier = [center.id];
      for (let d = 0; d < depth; d++) {
        const next: string[] = [];
        for (const curId of frontier) {
          const cur = nodeMap.get(curId);
          if (!cur) continue;
          for (const up of cur.dependsOn) {
            if (nodeMap.has(up) && !visited.has(up)) {
              visited.add(up);
              next.push(up);
            }
          }
          for (const rel of cur.relatedTo ?? []) {
            if (nodeMap.has(rel) && !visited.has(rel)) {
              visited.add(rel);
              next.push(rel);
            }
          }
          for (const cand of nodeMap.values()) {
            if (cand.dependsOn.includes(curId) && !visited.has(cand.id)) {
              visited.add(cand.id);
              next.push(cand.id);
            }
          }
        }
        frontier = next;
      }
      const neighbors = Array.from(visited)
        .map((id) => nodeMap.get(id)!)
        .map((n) => {
          markTouched(n);
          return {
            nodeId: n.id,
            title: n.title,
            track: n.track,
            priority: n.priority ?? "P2",
            owners: n.ownerMemberIds,
            dependsOn: n.dependsOn.filter((d) => allowedNodeIds.has(d)),
            relatedTo: (n.relatedTo ?? []).filter((r) => allowedNodeIds.has(r)),
          };
        });
      const payload = JSON.stringify({ centerNodeId: center.id, depth, neighbors }, null, 2);
      return {
        ok: true,
        outputText: recordCorpus(wrapUntrustedWorkspaceData(`graph_neighborhood:${center.id}`, payload)),
        outputSummary: `读取 ${neighbors.length} 个邻接图节点`,
        isTerminal: false,
      };
    }

    // ---- Terminal Tools ----

    if (name === "finish_noop") {
      const reason = String(args.reason ?? "未发现需要人类干预的实质问题").trim().slice(0, 300);
      return {
        ok: true,
        outputText: JSON.stringify({ status: "noop_recorded", reason }),
        outputSummary: `静默结束：${reason.slice(0, 60)}`,
        isTerminal: true,
        terminalAction: { kind: "noop", reason },
      };
    }

    if (name === "propose_steering_suggestion") {
      const title = String(args.title ?? "").trim();
      const rationale = String(args.rationale ?? "").trim();
      const severity: CoordinatorSeverity =
        args.severity === "info" || args.severity === "urgent" ? args.severity : "warn";
      const confidence = Number(args.confidence ?? 0);
      const evidence = parseEvidenceList(args.evidence);
      const targets = parseSteeringTargets(args.targets);

      const relatedNodeIds = Array.from(
        new Set(
          [
            ...(triggerMeta?.sourceNodeId ? [triggerMeta.sourceNodeId] : []),
            ...targets.map((t) => t.targetNodeId),
          ].filter(Boolean),
        ),
      );
      for (const nid of relatedNodeIds) {
        const n = nodeMap.get(nid);
        if (n) markTouched(n);
      }

      const isPublisherScopeAssist =
        triggerMeta?.driftRole === "unknown_scope_assist" && Boolean(triggerMeta.publisherMemberId);
      const targetMemberIds = isPublisherScopeAssist
        ? [triggerMeta!.publisherMemberId!]
        : Array.from(new Set(targets.map((t) => t.targetMemberId)));

      return {
        ok: true,
        outputText: JSON.stringify({ status: "proposal_staged", targetCount: targets.length }),
        outputSummary: `提交纠偏建议（${targets.length} 个下游目标，置信度 ${confidence.toFixed(2)}）`,
        isTerminal: true,
        terminalAction: {
          kind: "proposal",
          reason: rationale.slice(0, 240),
          draft: {
            scenario,
            kind: "steering_suggestion",
            severity,
            title,
            rationale,
            confidence,
            targetMemberIds,
            relatedNodeIds,
            evidence,
            ...(args.needsLocalVerification === true ? { needsLocalVerification: true } : {}),
            actionPayload: {
              ...(triggerMeta?.sourceNodeId ? { sourceNodeId: triggerMeta.sourceNodeId } : {}),
              ...(triggerMeta?.artifactId ? { artifactId: triggerMeta.artifactId } : {}),
              ...(typeof triggerMeta?.artifactVersion === "number"
                ? { artifactVersion: triggerMeta.artifactVersion }
                : {}),
              ...(triggerMeta?.logicalKey ? { logicalKey: triggerMeta.logicalKey } : {}),
              ...(triggerMeta?.driftRole ? { driftRole: triggerMeta.driftRole } : {}),
              ...(triggerMeta?.linkedImpactReviewIds && triggerMeta.linkedImpactReviewIds.length > 0
                ? { linkedImpactReviewIds: triggerMeta.linkedImpactReviewIds }
                : {}),
              ...(args.needsLocalVerification === true ? { needsLocalVerification: true } : {}),
              steeringTargets: isPublisherScopeAssist ? [] : targets,
              ...(targets[0] && !isPublisherScopeAssist
                ? {
                    suggestedCommentNodeId: targets[0].targetNodeId,
                    suggestedCommentBody: `【协调提醒】${title}\n${rationale}`,
                  }
                : {}),
            },
          },
        },
      };
    }

    if (name === "propose_plan_alignment_alert") {
      const allowedConflicts: CoordinatorConflictKind[] = [
        "file_overlap",
        "contract_mismatch",
        "lore_violation",
        "duplicate_work",
      ];
      const conflictKind: CoordinatorConflictKind = allowedConflicts.includes(
        args.conflictKind as CoordinatorConflictKind,
      )
        ? (args.conflictKind as CoordinatorConflictKind)
        : "contract_mismatch";
      const title = String(args.title ?? "").trim();
      const rationale = String(args.rationale ?? "").trim();
      const severity: CoordinatorSeverity =
        args.severity === "info" || args.severity === "urgent" ? args.severity : "warn";
      const confidence = Number(args.confidence ?? 0);
      const involvedNodeIds = Array.isArray(args.involvedNodeIds)
        ? Array.from(new Set(args.involvedNodeIds.map(String).filter(Boolean)))
        : [];
      const evidence = parseEvidenceList(args.evidence);
      const suggestedSteerings = parseSteeringTargets(args.suggestedSteerings);

      const relatedNodeIds = Array.from(
        new Set([...involvedNodeIds, ...suggestedSteerings.map((t) => t.targetNodeId)]),
      );
      const ownerIdsFromNodes: string[] = [];
      for (const nid of relatedNodeIds) {
        const n = nodeMap.get(nid);
        if (n) {
          markTouched(n);
          ownerIdsFromNodes.push(...n.ownerMemberIds);
        }
      }
      const targetMemberIds = Array.from(
        new Set([...ownerIdsFromNodes, ...suggestedSteerings.map((t) => t.targetMemberId)]),
      );

      const suggestedCommentNodeId =
        typeof args.suggestedCommentNodeId === "string" && args.suggestedCommentNodeId.trim()
          ? args.suggestedCommentNodeId.trim()
          : relatedNodeIds[0];
      const suggestedCommentBody =
        typeof args.suggestedCommentBody === "string" && args.suggestedCommentBody.trim()
          ? args.suggestedCommentBody.trim()
          : `【跨 Agent 方案对齐提醒】${title}\n${rationale}`;

      return {
        ok: true,
        outputText: JSON.stringify({ status: "plan_alert_staged", conflictKind }),
        outputSummary: `提交方案冲突预警（${conflictKind}，置信度 ${confidence.toFixed(2)}）`,
        isTerminal: true,
        terminalAction: {
          kind: "proposal",
          reason: rationale.slice(0, 240),
          draft: {
            scenario,
            kind: "plan_alignment_alert",
            severity,
            title,
            rationale,
            confidence,
            targetMemberIds,
            relatedNodeIds,
            evidence,
            ...(args.needsLocalVerification === true ? { needsLocalVerification: true } : {}),
            actionPayload: {
              conflictKind,
              ...(args.needsLocalVerification === true ? { needsLocalVerification: true } : {}),
              ...(suggestedSteerings.length > 0 ? { steeringTargets: suggestedSteerings } : {}),
              ...(suggestedCommentNodeId ? { suggestedCommentNodeId } : {}),
              suggestedCommentBody,
            },
          },
        },
      };
    }

    return {
      ok: false,
      outputText: `Unknown tool "${name}". Use one of the declared tools.`,
      outputSummary: `未知工具 ${name}`,
      isTerminal: false,
    };
  };

  return {
    executor: {
      readOnlyTools: READ_ONLY_TOOL_DEFS,
      terminalTools: TERMINAL_TOOL_DEFS,
      execute,
      getRawCorpora: () => [...rawCorpora],
    },
    getTouchedNodes: () => Array.from(touchedNodeMap.values()),
  };
}

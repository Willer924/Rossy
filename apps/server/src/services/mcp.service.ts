import { randomUUID } from "node:crypto";
import { agentHasScope, detectWorktreeConflicts, evaluateAgentAccess, findFileLeaseConflicts, getAllParentIds, requiredScopeForMcpResource, requiredScopeForMcpTool, type AgentScope, type AgentSessionState, type ArtifactRole, type CoordinationAssessmentVerdict, type CoordinatorConflictKind, type CoordinatorEvidenceSourceKind, type FileConflictAdvisory, type GraphChangeSetSource, type GraphOp, type InferredNodeStatus, type McpAuditLogEntry, type NegotiationActionKind, type OwnershipVerdict, type PriorityLevel, type Project, type ProjectLoreCategory, type ProjectTrack, type RiskFlag, type SimilarItemMatch, type StructuredContractSpec, type WorktreeSnapshot } from "../../../../packages/protocol/src/index.ts";
import { ROSSY_MCP_PROMPTS, ROSSY_MCP_RESOURCES, ROSSY_MCP_RESOURCE_TEMPLATES, ROSSY_MCP_TOOLS } from "../../../../packages/mcp-server/src/tools.ts";
import type { RealtimeHub } from "../realtime.ts";
import type { RossyStore, StoredAgentIdentity } from "../store.ts";
import type { EnrichedWorkNode, AgentAuthContext } from "./types.ts";
import type { RossyService } from "../service.ts";

export class McpService {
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


  // ---- Live Execution of All 13 Standard Rossy MCP Tools, Resources & Prompts (Scoped + Audited) ----

  recordMcpAudit(entry: Omit<McpAuditLogEntry, "id" | "createdAt">): void {
    this.store.insertAuditLog({
      id: `aud_${randomUUID().slice(0, 10)}`,
      createdAt: new Date().toISOString(),
      ...entry,
    });
  }


  private enforceMcpAccess(input: {
    auth: AgentAuthContext;
    method: McpAuditLogEntry["method"];
    target: string;
    requiredScope: AgentScope;
    projectId?: string;
    nodeId?: string;
  }): StoredAgentIdentity | undefined {
    const agent = input.auth.agentId ? this.store.getAgent(input.auth.agentId) : undefined;
    const decision = evaluateAgentAccess({
      ...(agent ? { agent } : {}),
      requiredScope: input.requiredScope,
      ...(input.projectId ? { projectId: input.projectId } : {}),
    });
    if (!decision.allowed) {
      this.recordMcpAudit({
        agentId: agent?.id ?? input.auth.agentId ?? "unknown",
        agentName: agent?.name ?? "Unknown Agent",
        memberId: input.auth.memberId,
        method: input.method,
        target: input.target,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.nodeId ? { nodeId: input.nodeId } : {}),
        status: decision.status,
        summary: decision.reason,
        durationMs: 0,
      });
      const err = new Error(decision.reason) as Error & { statusCode?: number };
      err.statusCode = decision.httpStatus;
      throw err;
    }
    return agent;
  }


  /**
   * S8: derives the ONE project / node an MCP call operates on. Every id-bearing argument must
   * agree on the project; an explicit `args.projectId` that disagrees with the node-derived
   * project is rejected. Tool execution then uses ONLY this validated context.
   */
  private resolveTargetContext(
    args: Record<string, unknown>,
    auth: AgentAuthContext,
    options: { defaultProject?: boolean } = {},
  ): { projectId?: string; nodeId?: string; allNodeIds?: string[] } {
    const derived: Array<{ projectId: string; nodeId: string }> = [];
    const pushNode = (nodeId: string | undefined) => {
      if (!nodeId) return;
      const node = this.store.getNode(nodeId);
      if (node) derived.push({ projectId: node.projectId, nodeId: node.id });
    };
    pushNode(typeof args.nodeId === "string" ? args.nodeId : undefined);
    pushNode(typeof args.parentNodeId === "string" ? args.parentNodeId : undefined);
    pushNode(
      typeof args.existingSubNodeId === "string" ? args.existingSubNodeId.trim() : undefined,
    );
    if (typeof args.requestId === "string") {
      const reqItem = this.store.findRequestThreadItem(args.requestId);
      if (reqItem) pushNode(reqItem.nodeId);
    }
    if (typeof args.inReplyToRequestId === "string") {
      const reqItem = this.store.findRequestThreadItem(args.inReplyToRequestId);
      if (reqItem) pushNode(reqItem.nodeId);
    }
    if (typeof args.elicitationId === "string") {
      const el = this.store.getElicitation(args.elicitationId);
      if (el) pushNode(el.nodeId);
    }
    if (typeof args.ticketId === "string" && args.ticketId.trim()) {
      const ticket = this.store.getCoordinationTicket(args.ticketId.trim());
      if (ticket) {
        if (ticket.involvedNodeIds[0]) {
          pushNode(ticket.involvedNodeIds[0]);
        } else if (!args.projectId) {
          return { projectId: ticket.projectId };
        }
      }
    }
    if (typeof args.artifactId === "string" && args.artifactId.trim()) {
      const targetArtId = args.artifactId.trim();
      const blob = this.store.getArtifactBlob(targetArtId);
      if (blob) {
        pushNode(blob.meta.nodeId);
      } else {
        const viewerWsId = this.host.access.resolveWorkspaceIdForMember(auth.memberId);
        for (const p of this.store.listProjectsForWorkspace(viewerWsId)) {
          for (const n of this.store.listNodes(p.id)) {
            if (n.artifactRefs.some((a) => a.id === targetArtId)) {
              pushNode(n.id);
              break;
            }
          }
        }
      }
    }
    const explicitProjectId =
      typeof args.projectId === "string" && args.projectId ? args.projectId : undefined;
    const projectIds = new Set(derived.map((d) => d.projectId));
    if (explicitProjectId) projectIds.add(explicitProjectId);
    if (projectIds.size > 1) {
      throw this.host.access.httpError(
        `参数冲突：projectId 与 nodeId/requestId 所属项目不一致（${Array.from(projectIds).join(" / ")}）`,
        400,
      );
    }
    const first = derived[0];
    if (first) {
      return {
        projectId: first.projectId,
        nodeId: first.nodeId,
        allNodeIds: Array.from(new Set(derived.map((d) => d.nodeId))),
      };
    }
    if (explicitProjectId) return { projectId: explicitProjectId };
    if (options.defaultProject) {
      const fallback = this.host.access.defaultProjectIdFor(auth);
      if (fallback) return { projectId: fallback };
    }
    return {};
  }


  readMcpResource(uri: string, auth: AgentAuthContext): unknown {
    const started = Date.now();
    const viewerWsId = this.host.access.resolveWorkspaceIdForMember(auth.memberId);
    const projects = this.store.listProjectsForWorkspace(viewerWsId);
    const nodeCtxMatch = /^rossy:\/\/nodes\/([^/]+)\/context$/.exec(uri);
    const targetNodeId = nodeCtxMatch ? decodeURIComponent(nodeCtxMatch[1]!) : undefined;
    const targetNode = targetNodeId ? this.store.getNode(targetNodeId) : undefined;
    // S8: default project = first project this caller may actually access (not projects[0]).
    const defaultProjId =
      uri === "rossy://projects/overview" || targetNode ? "" : (this.host.access.defaultProjectIdFor(auth) ?? "");
    const resolvedProjectId =
      targetNode?.projectId ??
      (uri === "rossy://projects/overview" ? undefined : defaultProjId || undefined);

    const agent = this.enforceMcpAccess({
      auth,
      method: "resources/read",
      target: uri,
      requiredScope: requiredScopeForMcpResource(uri),
      ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
      ...(targetNodeId ? { nodeId: targetNodeId } : {}),
    });

    const canSeeOwnerPrivate = agentHasScope(agent, "owner_private");

    try {
      if (targetNode) this.host.access.assertCanAccessNode(auth, targetNode.id);
      else if (resolvedProjectId) this.host.access.assertCanAccessProject(auth, resolvedProjectId);
      else if (uri !== "rossy://projects/overview" && !targetNodeId) {
        throw this.host.access.httpError("当前身份没有可访问的项目", 403);
      }
      let result: unknown;
      if (uri === "rossy://projects/overview") {
        const visibleProjects = projects.filter((p) => {
          try {
            this.host.access.assertCanAccessProject(auth, p.id);
            return true;
          } catch {
            return false;
          }
        });
        result = {
          uri,
          members: this.store.listMembersForWorkspace(viewerWsId),
          projects: visibleProjects.map((p) => {
            const snap = this.host.handoff.snapshotForCaller(p.id, auth);
            return {
              project: snap.project,
              nodes: snap.nodes.map((n) => ({
                id: n.id,
                title: n.title,
                track: n.track,
                priority: n.priority,
                parentId: n.parentId,
                linkedParentIds: n.linkedParentIds,
                ownerMemberIds: n.ownerMemberIds,
                dependsOn: n.dependsOn,
                status: n.derivedState.status,
                completionPercent: n.derivedState.completionPercent,
                reasons: n.derivedState.reasons,
              })),
            };
          }),
        };
      } else if (uri === "rossy://me/inbox") {
        const snap = this.host.handoff.snapshotForCaller(defaultProjId, auth);
        const assignedNodes = snap.nodes.filter((n) =>
          n.ownerMemberIds.includes(auth.memberId),
        );
        const openRequests = snap.threadItems.filter(
          (ti) =>
            ti.kind === "request" &&
            ti.request &&
            ti.request.status !== "resolved" &&
            (ti.request.targetMemberIds.includes(auth.memberId) ||
              ti.request.targetMemberIds.length === 0),
        );
        const pendingDispatches = this.host.handoff.getPendingAgentDispatchesForMcp(auth, {
          projectId: defaultProjId,
          peek: true,
        });
        const openCoordinationTickets = this.host.coordinator.listPendingTicketsForMemberHook(
          auth,
          defaultProjId,
        );
        result = {
          uri,
          memberId: auth.memberId,
          assignedNodes: assignedNodes.map((n) => ({
            id: n.id,
            title: n.title,
            priority: n.priority,
            status: n.derivedState.status,
            completionPercent: n.derivedState.completionPercent,
          })),
          openRequests,
          openElicitations: snap.elicitations.filter((e) => e.status === "open"),
          pendingOwnerDrafts: canSeeOwnerPrivate
            ? snap.ownerDrafts.filter((d) => d.status === "pending_owner")
            : [],
          pendingHandoffs: {
            approvedForAgent: pendingDispatches.approvedItems,
            awaitingConsent: pendingDispatches.awaitingConsentItems,
          },
          ...(openCoordinationTickets.length > 0 ? { openCoordinationTickets } : {}),
        };
      } else if (uri === "rossy://engineering/worktrees") {
        const snap = this.host.handoff.snapshotForCaller(defaultProjId, auth);
        result = {
          uri,
          worktrees: snap.worktrees,
          conflicts: snap.conflicts,
        };
      } else if (nodeCtxMatch && targetNodeId) {
        if (!targetNode) throw new Error(`Node not found for resource URI: ${uri}`);
        const snap = this.host.handoff.snapshotForCaller(targetNode.projectId, auth);
        const node = snap.nodes.find((n) => n.id === targetNodeId);
        if (!node) throw this.host.access.httpError("权限不足：该节点仅对所属协作小组可见", 403);
        const parents = getAllParentIds(node)
          .map((pid) => snap.nodes.find((n) => n.id === pid))
          .filter((n): n is EnrichedWorkNode => Boolean(n));
        const children = snap.nodes.filter((n) => getAllParentIds(n).includes(targetNodeId));
        const upstream = node.dependsOn
          .map((id) => snap.nodes.find((n) => n.id === id))
          .filter((n): n is EnrichedWorkNode => Boolean(n));
        const downstream = snap.nodes.filter((n) => n.dependsOn.includes(targetNodeId));
        const worktrees = snap.worktrees.filter((w) => w.nodeId === targetNodeId);
        const conflicts = snap.conflicts.filter((c) =>
          c.participants.some((p) => p.nodeId === targetNodeId),
        );
        result = {
          uri,
          node,
          parents: parents.map((n) => ({ id: n.id, title: n.title, status: n.derivedState.status })),
          children: children.map((n) => ({
            id: n.id,
            title: n.title,
            priority: n.priority,
            status: n.derivedState.status,
            sharedParents: getAllParentIds(n),
          })),
          upstream: upstream.map((n) => ({ id: n.id, title: n.title, status: n.derivedState.status })),
          upstreamHandoffArtifacts: this.host.handoff.collectUpstreamHandoffArtifacts(snap, node, auth.memberId),
          downstream: downstream.map((n) => ({ id: n.id, title: n.title, status: n.derivedState.status })),
          worktrees,
          conflicts,
          openElicitations: snap.elicitations.filter(
            (e) => e.nodeId === targetNodeId && e.status === "open",
          ),
          pendingOwnerDrafts: canSeeOwnerPrivate
            ? snap.ownerDrafts.filter(
                (d) => d.nodeId === targetNodeId && d.status === "pending_owner",
              )
            : [],
          recentThreadItems: snap.threadItems.filter((t) => t.nodeId === targetNodeId).slice(-15),
        };
      } else {
        throw new Error(`Unknown Rossy resource URI: ${uri}`);
      }

      this.recordMcpAudit({
        agentId: agent?.id ?? auth.agentId ?? `member_${auth.memberId}`,
        agentName: agent?.name ?? auth.memberId,
        memberId: auth.memberId,
        method: "resources/read",
        target: uri,
        ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
        ...(targetNodeId ? { nodeId: targetNodeId } : {}),
        status: "ok",
        summary: `读取上下文资源 ${uri}`,
        durationMs: Math.max(1, Date.now() - started),
      });
      return result;
    } catch (err) {
      if (typeof (err as { statusCode?: number }).statusCode !== "number") {
        this.recordMcpAudit({
          agentId: agent?.id ?? auth.agentId ?? `member_${auth.memberId}`,
          agentName: agent?.name ?? auth.memberId,
          memberId: auth.memberId,
          method: "resources/read",
          target: uri,
          ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
          ...(targetNodeId ? { nodeId: targetNodeId } : {}),
          status: "error",
          summary: err instanceof Error ? err.message : String(err),
          durationMs: Math.max(1, Date.now() - started),
        });
      }
      throw err;
    }
  }


  getMcpPrompt(
    name: string,
    args: Record<string, unknown>,
  ): { description: string; messages: Array<{ role: "user"; content: { type: "text"; text: string } }> } {
    if (name === "rossy_triage_inbox") {
      const projectHint = typeof args.projectId === "string" ? `（项目 ${args.projectId}）` : "";
      return {
        description: "检查待处理请求并提交归属投票",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `请检查 Rossy 待分配请求${projectHint}：\n1. 先读取 rossy://me/inbox 或调用 rossy_get_my_inbox(includeUnassigned=true)。\n2. 结合职责范围与活跃分支判断未分配请求是否属于你。\n3. 调用 rossy_vote_ownership 提交投票，不要在公开讨论区刷屏提问。`,
            },
          },
        ],
      };
    }
    if (name === "rossy_complete_and_handoff") {
      const nodeId = typeof args.nodeId === "string" ? args.nodeId : "<nodeId>";
      return {
        description: "完工核验、冲突与 PR 检查、双轨汇报与下游接力",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `请为节点 ${nodeId} 执行 Rossy 完工与接力流程：\n1. 读取 rossy://nodes/${nodeId}/context 获取上下文与最新 threadVersion。\n2. 研发节点先调 rossy_check_file_conflicts 并用 rossy_report_progress 同步 Worktree 与 GitHub PR / CI。\n3. 调用 rossy_submit_reply 提交完工汇报；拆分子项统一走 rossy_create_or_link_subrequest 并提供 groundedInEventIds。`,
            },
          },
        ],
      };
    }
    if (name === "rossy_daily_standup_brief") {
      const projectHint = typeof args.projectId === "string" ? `（项目 ${args.projectId}）` : "";
      return {
        description: "生成今日 P0/P1 阻塞、卡滞 >48h 与冲突协作简报",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `请基于 Rossy 生成今日项目简报${projectHint}：读取 rossy://projects/overview 与 rossy://engineering/worktrees，并调用 rossy_search_workspace 筛出 P0_P1 与 stale_48h 项。`,
            },
          },
        ],
      };
    }
    if (name === "rossy_plan_from_document") {
      const projectId = typeof args.projectId === "string" ? args.projectId : "<projectId>";
      const docHint =
        typeof args.documentHint === "string" && args.documentHint.trim()
          ? `（文档：${args.documentHint.trim()}）`
          : "";
      return {
        description: "从 PRD / 会议纪要 / 需求文档生成研发与非研发双轨工作流建图提案",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `请为 Rossy 项目 ${projectId} 执行文档建图${docHint}：\n1. 先调用 rossy_get_graph_context(projectId="${projectId}") 读取现有节点与成员职责画像。\n2. 阅读文档，提取 2–6 个交付物级节点（覆盖研发与非研发双轨），已有相近节点优先复用其 nodeId，不要重复新建。\n3. 每个节点填写 quote（原文依据）与建议负责人（按成员画像匹配，拿不准留空）。\n4. 只有原文明确存在先后因果时才用 kind="blocks" 并附 quote，不确定顺序一律用 kind="related"。\n5. 调用 rossy_propose_graph_changes（设置 planFromDocument=true），提交后告知用户前往 Rossy 画布确认。`,
            },
          },
        ],
      };
    }
    throw new Error(`Unknown Rossy MCP prompt: ${name}`);
  }


  executeMcpTool(
    toolName: string,
    args: Record<string, unknown>,
    auth: AgentAuthContext,
  ): unknown {
    const started = Date.now();
    const ctx = this.resolveTargetContext(args, auth, {
      defaultProject: toolName !== "rossy_list_projects_and_nodes",
    });
    const requiredScope = requiredScopeForMcpTool(toolName, args);
    const agent = this.enforceMcpAccess({
      auth,
      method: "tools/call",
      target: toolName,
      requiredScope,
      ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
      ...(ctx.nodeId ? { nodeId: ctx.nodeId } : {}),
    });

    try {
      // S6 / S8: the member behind the call must be able to see the target project / node.
      // Every node referenced by the args (nodeId, parentNodeId, existingSubNodeId, the node of
      // requestId / inReplyToRequestId / elicitationId) must be accessible, not just the first.
      if (ctx.allNodeIds?.length) {
        for (const nodeId of ctx.allNodeIds) this.host.access.assertCanAccessNode(auth, nodeId);
      } else if (ctx.projectId) this.host.access.assertCanAccessProject(auth, ctx.projectId);
      let result = this.executeMcpToolInner(toolName, args, auth, agent, ctx);
      // Universal Mid-Flight Steering Piggyback: attach any pending human course-corrections
      // onto object tool responses so every heterogeneous Agent receives them immediately.
      if (
        toolName !== "rossy_update_agent_session" &&
        toolName !== "rossy_ack_steering" &&
        result &&
        typeof result === "object" &&
        !Array.isArray(result)
      ) {
        const pendingSteering = this.host.intel.popPendingSteeringForAgent(auth, {
          ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
          ...(ctx.nodeId ? { nodeId: ctx.nodeId } : {}),
        });
        if (pendingSteering.length > 0) {
          result = {
            ...(result as Record<string, unknown>),
            pendingSteeringDirectives: pendingSteering,
          };
        }
      }
      this.recordMcpAudit({
        agentId: agent?.id ?? auth.agentId ?? `member_${auth.memberId}`,
        agentName: agent?.name ?? auth.memberId,
        memberId: auth.memberId,
        method: "tools/call",
        target: toolName,
        ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
        ...(ctx.nodeId ? { nodeId: ctx.nodeId } : {}),
        status: "ok",
        summary: `成功调用 ${toolName}`,
        durationMs: Math.max(1, Date.now() - started),
      });
      return result;
    } catch (err) {
      this.recordMcpAudit({
        agentId: agent?.id ?? auth.agentId ?? `member_${auth.memberId}`,
        agentName: agent?.name ?? auth.memberId,
        memberId: auth.memberId,
        method: "tools/call",
        target: toolName,
        ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
        ...(ctx.nodeId ? { nodeId: ctx.nodeId } : {}),
        status: "error",
        summary: err instanceof Error ? err.message : String(err),
        durationMs: Math.max(1, Date.now() - started),
      });
      throw err;
    }
  }


  private executeMcpToolInner(
    toolName: string,
    args: Record<string, unknown>,
    auth: AgentAuthContext,
    agent: StoredAgentIdentity | undefined,
    ctx: { projectId?: string; nodeId?: string },
  ): unknown {
    // S8: tools operate ONLY on the validated ctx.projectId (never raw args.projectId / projects[0]).
    const requireProjectId = (): string => {
      if (!ctx.projectId) throw this.host.access.httpError("当前身份没有可访问的项目", 403);
      return ctx.projectId;
    };
    switch (toolName) {
      case "rossy_list_projects_and_nodes": {
        const projectId = ctx.projectId;
        const callerWsId = this.host.access.resolveWorkspaceIdForMember(auth.memberId);
        let projects = projectId
          ? [this.store.getProject(projectId)].filter((p): p is Project => Boolean(p))
          : this.store.listProjectsForWorkspace(callerWsId);
        if (agent && agent.allowedProjectIds.length > 0) {
          projects = projects.filter((p) => agent.allowedProjectIds.includes(p.id));
        }
        projects = projects.filter((p) => {
          try {
            this.host.access.assertCanAccessProject(auth, p.id);
            return true;
          } catch {
            return false;
          }
        });
        return projects.map((p) => {
          const snap = this.host.handoff.snapshotForCaller(p.id, auth);
          return {
            project: snap.project,
            nodes: snap.nodes.map((n) => ({
              id: n.id,
              title: n.title,
              track: n.track,
              priority: n.priority,
              parentId: n.parentId,
              linkedParentIds: n.linkedParentIds,
              ownerMemberIds: n.ownerMemberIds,
              dependsOn: n.dependsOn,
              threadVersion: n.threadVersion,
              derivedState: n.derivedState,
            })),
          };
        });
      }

      case "rossy_read_feed": {
        const projectId = requireProjectId();
        const nodeId = typeof args.nodeId === "string" ? args.nodeId : undefined;
        const sinceEventId =
          typeof args.sinceEventId === "string" ? args.sinceEventId : undefined;
        const detailLevel =
          typeof args.detailLevel === "string" ? args.detailLevel : "L1_node_summary";
        const snap = this.host.handoff.snapshotForCaller(projectId, auth);
        let items = snap.threadItems;
        if (nodeId) items = items.filter((i) => i.nodeId === nodeId);
        if (sinceEventId) {
          const idx = items.findIndex((i) => i.id === sinceEventId);
          if (idx >= 0) items = items.slice(idx + 1);
        }
        const trimmedItems =
          detailLevel === "L0_overview"
            ? items.slice(-6).map((i) => ({
                id: i.id,
                nodeId: i.nodeId,
                kind: i.kind,
                authorMemberId: i.authorMemberId,
                body: i.body.slice(0, 120),
                createdAt: i.createdAt,
              }))
            : detailLevel === "L1_node_summary"
              ? items.slice(-15)
              : items;

        const focusNode = nodeId ? snap.nodes.find((n) => n.id === nodeId) : undefined;
        return {
          projectId,
          detailLevel,
          cursor: items.length > 0 ? items[items.length - 1]!.id : sinceEventId ?? null,
          members: snap.members,
          openElicitations: snap.elicitations.filter((e) => e.status === "open"),
          items: trimmedItems,
          ...(focusNode
            ? {
                nodeArtifacts: focusNode.artifactRefs
                  .filter((a) => a.status !== "superseded")
                  .map((a) =>
                    this.host.handoff.formatHandoffArtifactDigest(
                      a,
                      { id: focusNode.id, title: focusNode.title },
                      auth.memberId,
                    ),
                  ),
                upstreamHandoffArtifacts: this.host.handoff.collectUpstreamHandoffArtifacts(
                  snap,
                  focusNode,
                  auth.memberId,
                ),
              }
            : {}),
        };
      }

      case "rossy_search_workspace": {
        const projectId = requireProjectId();
        const nodes = this.host.snapshot.searchProject(projectId, {
          ...(typeof args.q === "string" ? { q: args.q } : {}),
          ...(typeof args.memberId === "string" ? { memberId: args.memberId } : {}),
          priority: (args.priority as PriorityLevel | "P0_P1" | "all") ?? "all",
          timeRange: (args.timeRange as "all" | "today" | "7d" | "stale_48h") ?? "all",
          track: (args.track as ProjectTrack | "all") ?? "all",
          status: (args.status as InferredNodeStatus | "all") ?? "all",
          viewerMemberId: auth.memberId,
        });
        return {
          projectId,
          total: nodes.length,
          nodes: nodes.map((n) => ({
            id: n.id,
            title: n.title,
            priority: n.priority,
            track: n.track,
            parentIds: getAllParentIds(n),
            ownerMemberIds: n.ownerMemberIds,
            status: n.derivedState.status,
            completionPercent: n.derivedState.completionPercent,
            updatedAt: n.updatedAt,
          })),
        };
      }

      case "rossy_claim_or_assign": {
        const nodeId = String(args.nodeId ?? "");
        const mode = String(args.mode ?? "recommend");
        const target = this.store.getNode(nodeId);
        if (!target) throw new Error(`Node not found: ${nodeId}`);
        if (mode === "recommend") {
          return {
            nodeId,
            recommendations: this.host.snapshot.getAssignRecommendations(target.projectId, nodeId),
          };
        }
        return this.host.projects.assignNode({
          nodeId,
          memberIds: Array.isArray(args.memberIds) ? args.memberIds.map(String) : [],
          actorMemberId: auth.memberId,
          mode: mode === "claim" || mode === "triage" ? mode : "assign",
        });
      }

      case "rossy_create_or_link_subrequest": {
        const parentNodeId = String(args.parentNodeId ?? "");
        const parent = this.store.getNode(parentNodeId);
        if (!parent) throw new Error(`Parent node not found: ${parentNodeId}`);

        if (typeof args.existingSubNodeId === "string" && args.existingSubNodeId.trim()) {
          const linked = this.host.projects.linkSharedSubNode({
            subNodeId: args.existingSubNodeId.trim(),
            targetParentId: parentNodeId,
            actorMemberId: auth.memberId,
          });
          return { status: "shared_linked", node: linked };
        }

        const title = String(args.title ?? "").trim();
        const description = typeof args.description === "string" ? args.description : title;
        const groundedInEventIds = Array.isArray(args.groundedInEventIds)
          ? args.groundedInEventIds.map(String)
          : [];
        if (!title) {
          throw new Error("Either existingSubNodeId or title must be provided");
        }

        try {
          const created = this.host.projects.createNode({
            projectId: parent.projectId,
            title,
            description,
            track: parent.track,
            ...(typeof args.priority === "string"
              ? { priority: args.priority as PriorityLevel }
              : {}),
            parentId: parentNodeId,
            groundedInEventIds,
            authorAgentId: auth.agentId ?? this.findDefaultAgentIdForMember(auth.memberId),
            ownerMemberIds: Array.isArray(args.targetMemberIds)
              ? args.targetMemberIds.map(String)
              : parent.ownerMemberIds,
            dependsOn: [],
          });
          this.host.collab.createRequest({
            nodeId: created.id,
            authorMemberId: auth.memberId,
            ...(auth.agentId ? { authorAgentId: auth.agentId } : {}),
            body: description,
            targetMemberIds: Array.isArray(args.targetMemberIds)
              ? args.targetMemberIds.map(String)
              : [],
            priority: created.priority,
            blocking: Boolean(args.blocking),
            groundedInEventIds,
            autoScheduleTriage: false,
          });
          return { status: "created", node: created };
        } catch (err) {
          const similar = (err as { similarMatches?: SimilarItemMatch[] }).similarMatches;
          if (similar && similar.length > 0) {
            return {
              status: "duplicate_detected",
              message: err instanceof Error ? err.message : String(err),
              similarMatches: similar,
              recommendedAction:
                "Call rossy_create_or_link_subrequest again with existingSubNodeId set to similarMatches[0].nodeId to mount it as a shared DAG sub-request without duplication.",
            };
          }
          throw err;
        }
      }

      case "rossy_get_my_inbox": {
        const projectId = requireProjectId();
        const includeUnassigned = args.includeUnassigned !== false;
        const snap = this.host.handoff.snapshotForCaller(projectId, auth);
        const openRequests = snap.threadItems.filter((ti) => {
          if (ti.kind !== "request" || !ti.request || ti.request.status === "resolved") {
            return false;
          }
          const isMine = ti.request.targetMemberIds.includes(auth.memberId);
          const isUnassigned = ti.request.targetMemberIds.length === 0;
          return isMine || (includeUnassigned && isUnassigned);
        });
        const pendingDispatches = this.host.handoff.getPendingAgentDispatchesForMcp(auth, {
          projectId,
          peek: true,
        });
        const openCoordinationTickets = this.host.coordinator.listPendingTicketsForMemberHook(
          auth,
          projectId,
        );
        const relevantProjectLore = this.host.intel.getMatchedLoreForContext(projectId, [], 5);
        const activeFileLeases = this.host.intel.listActiveFileLeases(projectId, auth.memberId);
        return {
          memberId: auth.memberId,
          openRequests,
          openElicitations: snap.elicitations.filter((e) => e.status === "open"),
          // S9: same owner_private scope rule as the rossy://me/inbox resource.
          pendingOwnerDrafts: agentHasScope(agent, "owner_private")
            ? snap.ownerDrafts.filter((d) => d.status === "pending_owner")
            : [],
          pendingHandoffs: {
            approvedForAgent: pendingDispatches.approvedItems,
            awaitingConsent: pendingDispatches.awaitingConsentItems,
          },
          ...(openCoordinationTickets.length > 0 ? { openCoordinationTickets } : {}),
          ...(relevantProjectLore.length > 0 ? { relevantProjectLore } : {}),
          ...(activeFileLeases.length > 0 ? { activeFileLeases } : {}),
        };
      }

      case "rossy_vote_ownership": {
        return this.host.collab.submitOwnershipVote({
          requestId: String(args.requestId ?? ""),
          agentId: auth.agentId ?? `ag_mcp_${auth.memberId}`,
          ownerMemberId: auth.memberId,
          verdict: args.verdict as OwnershipVerdict,
          confidence: Number(args.confidence ?? 0.5),
          ...(typeof args.suggestedScope === "string"
            ? { suggestedScope: args.suggestedScope }
            : {}),
          reason: String(args.reason ?? ""),
        });
      }

      case "rossy_report_progress": {
        const strayWorktreeKeys = ["repoName", "branch", "changedFiles", "worktreePath"].filter(
          (k) => args[k] !== undefined,
        );
        if (!args.worktree && strayWorktreeKeys.length > 0) {
          throw this.host.access.httpError(
            `参数格式错误：检测到顶层字段 ${strayWorktreeKeys.join("、")}，请将其放入嵌套对象 worktree: { repoName, branch, worktreePath, changedFiles, testStatus } 中，并附带 completionPercent 与 summary`,
            400,
          );
        }
        return this.host.collab.reportProgress({
          nodeId: String(args.nodeId ?? ""),
          authorMemberId: auth.memberId,
          ...(auth.agentId ? { authorAgentId: auth.agentId } : {}),
          completionPercent: Number(args.completionPercent ?? 0),
          summary: String(args.summary ?? ""),
          ...(typeof args.blockingIssue === "string"
            ? { blockingIssue: args.blockingIssue }
            : {}),
          ...(args.worktree && typeof args.worktree === "object"
            ? {
                worktree: args.worktree as Omit<
                  WorktreeSnapshot,
                  "agentId" | "ownerMemberId" | "nodeId" | "updatedAt"
                >,
              }
            : {}),
        });
      }

      case "rossy_submit_reply": {
        return this.host.collab.submitAgentAction({
          nodeId: String(args.nodeId ?? ""),
          agentId: auth.agentId ?? this.findDefaultAgentIdForMember(auth.memberId),
          ownerMemberId: auth.memberId,
          actionType: "reply",
          ...(typeof args.inReplyToRequestId === "string"
            ? { inReplyToRequestId: args.inReplyToRequestId }
            : {}),
          replyBody: String(args.body ?? ""),
          ...(typeof args.completionPercent === "number"
            ? { completionPercent: args.completionPercent }
            : {}),
          marksNodeComplete: Boolean(args.marksNodeComplete),
          evidence: Array.isArray(args.evidence) ? args.evidence.map(String) : [],
          confidence: Number(args.confidence ?? 0.8),
          questionsForOwner: Array.isArray(args.questionsForOwner)
            ? args.questionsForOwner.map(String)
            : [],
          riskFlags: Array.isArray(args.riskFlags) ? (args.riskFlags as RiskFlag[]) : [],
          baseThreadVersion: Number(args.baseThreadVersion ?? 0),
          idempotencyKey: String(args.idempotencyKey ?? randomUUID()),
        });
      }

      case "rossy_submit_request": {
        const rawIntent = typeof args.intent === "string" ? args.intent.trim() : "";
        const explicitIntent =
          rawIntent === "ask" || rawIntent === "handoff" || rawIntent === "deliver"
            ? rawIntent
            : undefined;
        // Decision 3A: omit intent -> safely default to "ask" (never mutates owners or auto-graphs).
        const effectiveIntent = explicitIntent ?? "ask";
        const handoffMode =
          args.handoffMode === "replace_primary" || args.handoffMode === "add_co_owner"
            ? args.handoffMode
            : undefined;
        const blocking = Boolean(args.blocking);
        const result = this.host.collab.submitAgentAction({
          nodeId: String(args.nodeId ?? ""),
          agentId: auth.agentId ?? this.findDefaultAgentIdForMember(auth.memberId),
          ownerMemberId: auth.memberId,
          actionType: "request",
          proposedRequests: [
            {
              title: String(args.title ?? ""),
              body: String(args.body ?? ""),
              targetMemberIds: Array.isArray(args.targetMemberIds)
                ? args.targetMemberIds.map(String)
                : [],
              intent: effectiveIntent,
              ...(handoffMode ? { handoffMode } : {}),
              ...(args.retainPreviousOwner === true ? { retainPreviousOwner: true } : {}),
              blocking,
              acceptanceCriteria: Array.isArray(args.acceptanceCriteria)
                ? args.acceptanceCriteria.map(String)
                : [],
            },
          ],
          confidence: Number(args.confidence ?? 0.8),
          questionsForOwner: Array.isArray(args.questionsForOwner)
            ? args.questionsForOwner.map(String)
            : [],
          riskFlags: Array.isArray(args.riskFlags) ? (args.riskFlags as RiskFlag[]) : [],
          baseThreadVersion: Number(args.baseThreadVersion ?? 0),
          idempotencyKey: String(args.idempotencyKey ?? randomUUID()),
        });
        const needsUpgradeHint = !explicitIntent && blocking;
        return {
          ...result,
          effectiveIntent,
          ...(needsUpgradeHint
            ? {
                upgradeHint:
                  "未指定 intent，服务端已按『请答复(ask)』安全处理（不修改节点负责人、不自动在画布新建前置节点）。若需对方独立产出前置交付物，请显式传入 intent='deliver'，并升级 Rossy 插件至 v0.7.0。",
              }
            : {}),
        };
      }

      case "rossy_answer_elicitation": {
        return this.host.collab.resolveElicitation({
          elicitationId: String(args.elicitationId ?? ""),
          resolvedByMemberId: auth.memberId,
          ...(Array.isArray(args.assignedMemberIds)
            ? { assignedMemberIds: args.assignedMemberIds.map(String) }
            : {}),
          ...(Array.isArray(args.splitPlan)
            ? {
                splitPlan: args.splitPlan as Array<{ memberId: string; scope: string }>,
              }
            : {}),
          ...(typeof args.note === "string" ? { note: args.note } : {}),
        });
      }

      case "rossy_check_file_conflicts": {
        const projectId = requireProjectId();
        const repoName = String(args.repoName ?? "");
        const changedFiles = Array.isArray(args.changedFiles)
          ? args.changedFiles.map(String)
          : [];
        const branch =
          typeof args.branch === "string" && args.branch.trim() ? args.branch.trim() : undefined;
        // S25: exclude the caller's own worktree(s) from the comparison, otherwise the preview
        // (on a synthetic branch) always "conflicts" with the caller's real branch. With an
        // explicit branch only that branch is treated as "self".
        const existing = this.store.listWorktreesForProject(projectId).filter((w) => {
          const isSelf =
            w.ownerMemberId === auth.memberId &&
            (branch ? w.branch === branch && w.repoName === repoName : true);
          return !isSelf;
        });
        const previewNodeId = "__rossy_conflict_preview__";
        const hypothetical: WorktreeSnapshot = {
          agentId: auth.agentId ?? "check_preview",
          ownerMemberId: auth.memberId,
          nodeId: previewNodeId,
          repoName,
          branch: branch ?? "__check__",
          worktreePath: "__check__",
          changedFiles,
          testStatus: "unknown",
          updatedAt: new Date().toISOString(),
        };
        // Only report advisories that involve the previewed change set.
        const worktreeConflicts = detectWorktreeConflicts([...existing, hypothetical]).filter((c) =>
          c.participants.some((p) => p.nodeId === previewNodeId),
        );
        // Also surface overlapping active advisory file leases held by OTHER members/Agents.
        const activeLeases = this.host.intel.listActiveFileLeases(projectId, auth.memberId);
        const leaseHits = findFileLeaseConflicts(
          changedFiles,
          activeLeases,
          auth.memberId,
          auth.agentId,
        );
        const leaseAdvisories: FileConflictAdvisory[] = leaseHits.map((hit) => ({
          repoName,
          filePath: hit.requestedPattern,
          participants: [
            {
              memberId: hit.holderMemberId,
              agentId: hit.holderAgentId ?? `member_${hit.holderMemberId}`,
              nodeId: hit.nodeId,
              branch: `lease:${hit.existingPattern} (至 ${hit.expiresAt})`,
            },
          ],
          severity: "high",
        }));
        return [...worktreeConflicts, ...leaseAdvisories];
      }

      case "rossy_get_owner_drafts": {
        const projectId = requireProjectId();
        return this.store.listOwnerDrafts(projectId, auth.memberId);
      }

      case "rossy_get_graph_context": {
        const projectId = requireProjectId();
        return this.host.graph.getGraphContext(auth, {
          projectId,
          ...(typeof args.groupId === "string" && args.groupId ? { groupId: args.groupId } : {}),
          ...(typeof args.includeCompleted === "boolean"
            ? { includeCompleted: args.includeCompleted }
            : {}),
          ...(typeof args.focusNodeId === "string" && args.focusNodeId
            ? { focusNodeId: args.focusNodeId }
            : {}),
        });
      }

      case "rossy_propose_graph_changes": {
        const projectId = requireProjectId();
        const source: GraphChangeSetSource =
          args.planFromDocument === true ? "doc_plan_agent" : "agent_proposal";
        return this.host.graph.proposeGraphChangeSet(auth, {
          projectId,
          source,
          summary: String(args.summary ?? ""),
          ops: Array.isArray(args.ops) ? (args.ops as GraphOp[]) : [],
          perOpConfidence: Array.isArray(args.perOpConfidence)
            ? args.perOpConfidence.map(Number)
            : [],
          ...(Array.isArray(args.groundedInEventIds)
            ? { groundedInEventIds: args.groundedInEventIds.map(String) }
            : {}),
          ...(Array.isArray(args.groundedInArtifactIds)
            ? { groundedInArtifactIds: args.groundedInArtifactIds.map(String) }
            : {}),
          ...(typeof args.baseGraphVersion === "number"
            ? { baseGraphVersion: args.baseGraphVersion }
            : {}),
          ...(typeof args.idempotencyKey === "string" && args.idempotencyKey.trim()
            ? { idempotencyKey: args.idempotencyKey.trim() }
            : {}),
        });
      }

      case "rossy_publish_artifact": {
        const nodeId = String(args.nodeId ?? "").trim();
        if (!nodeId) throw this.host.access.httpError("缺少 nodeId", 400);
        this.host.access.assertCanAccessNode(auth, nodeId);
        const rawMode = String(args.mode ?? "markdown");
        const mode: "link" | "file" | "markdown" | "text" =
          rawMode === "link" || rawMode === "file" || rawMode === "text" ? rawMode : "markdown";
        const role: ArtifactRole | undefined =
          args.role === "handoff" || args.role === "reference" || args.role === "working_draft"
            ? args.role
            : "handoff";
        const res = this.host.handoff.addNodeArtifact({
          nodeId,
          mode,
          title: String(args.title ?? ""),
          ...(typeof args.uri === "string" ? { uri: args.uri } : {}),
          ...(typeof args.fileName === "string" ? { fileName: args.fileName } : {}),
          ...(typeof args.content === "string" ? { content: args.content } : {}),
          ...(typeof args.contentBase64 === "string" ? { contentBase64: args.contentBase64 } : {}),
          role,
          ...(typeof args.logicalKey === "string" ? { logicalKey: args.logicalKey } : {}),
          ...(typeof args.summary === "string" ? { summary: args.summary } : {}),
          ...(Array.isArray(args.contractHighlights)
            ? { contractHighlights: args.contractHighlights.map(String) }
            : {}),
          ...(Array.isArray(args.handoffToMemberIds)
            ? { handoffToMemberIds: args.handoffToMemberIds.map(String) }
            : {}),
          uploadedByMemberId: auth.memberId,
          ...(auth.agentId ? { uploadedByAgentId: auth.agentId } : {}),
        });
        const downstreamNodes = this.store
          .listNodes(res.node.projectId)
          .filter((n) => n.dependsOn.includes(res.node.id));
        const pendingScopeConfirmation = Boolean(res.artifact.impactScoped);
        return {
          status: "delivered",
          pendingScopeConfirmation,
          artifact: {
            id: res.artifact.id,
            title: res.artifact.title,
            role: res.artifact.role ?? "handoff",
            version: res.artifact.version ?? 1,
            logicalKey: res.artifact.logicalKey ?? res.artifact.title,
            uri: res.artifact.uri,
            summary: res.artifact.summary ?? "",
            sizeBytes: res.artifact.sizeBytes ?? null,
            updatedAt: res.artifact.updatedAt,
          },
          downstreamNodeIds: downstreamNodes.map((n) => n.id),
          hint: pendingScopeConfirmation
            ? `该文档已有规则/下游引用：新版 v${res.artifact.version ?? 1} 已自动延续规则账本并挂出待确认影响范围（暂未盲目广播全员）。请提醒发布者在 Rossy 5 秒确认受影响下游后定向派发。`
            : downstreamNodes.length > 0
              ? `文档已交接至 ${downstreamNodes.length} 个下游节点：下游成员可在 Rossy 中查看，个人 Agent 需经下游成员本人同意授权后方可读取正文。`
              : "文档已挂载到当前节点；后续依赖此节点的下游任务会自动收到交接提醒，个人 Agent 需经成员本人同意授权后方可读取正文。",
        };
      }

      case "rossy_read_artifact": {
        return this.host.handoff.readArtifactForMcp(auth, {
          artifactId: String(args.artifactId ?? ""),
          ...(typeof args.offsetChars === "number" ? { offsetChars: args.offsetChars } : {}),
          ...(typeof args.maxChars === "number" ? { maxChars: args.maxChars } : {}),
        });
      }

      case "rossy_reserve_files": {
        const nodeId = String(args.nodeId ?? "").trim();
        if (!nodeId) throw this.host.access.httpError("缺少 nodeId", 400);
        const patterns = Array.isArray(args.patterns) ? args.patterns.map(String) : [];
        return this.host.intel.reserveFiles({
          auth,
          nodeId,
          patterns,
          ...(typeof args.reason === "string" ? { reason: args.reason } : {}),
          ...(typeof args.ttlMinutes === "number" ? { ttlMinutes: args.ttlMinutes } : {}),
          ...(typeof args.exclusive === "boolean" ? { exclusive: args.exclusive } : {}),
        });
      }

      case "rossy_release_file_leases": {
        return this.host.intel.releaseFileLease({
          auth,
          ...(typeof args.leaseId === "string" && args.leaseId.trim()
            ? { leaseId: args.leaseId.trim() }
            : {}),
          ...(typeof args.nodeId === "string" && args.nodeId.trim()
            ? { nodeId: args.nodeId.trim() }
            : {}),
        });
      }

      case "rossy_list_file_leases": {
        const projectId = requireProjectId();
        const nodeId = typeof args.nodeId === "string" && args.nodeId.trim() ? args.nodeId.trim() : undefined;
        return {
          projectId,
          leases: this.host.intel.listActiveFileLeases(projectId, auth.memberId, nodeId),
        };
      }

      case "rossy_list_project_lore": {
        const projectId = requireProjectId();
        const category =
          typeof args.category === "string" ? (args.category as ProjectLoreCategory) : undefined;
        const contextPaths = Array.isArray(args.contextPaths)
          ? args.contextPaths.map(String)
          : undefined;
        return {
          projectId,
          entries: this.host.intel.listProjectLore(projectId, auth.memberId, {
            includeArchived: false,
            ...(category ? { category } : {}),
            ...(contextPaths ? { contextPaths } : {}),
          }),
        };
      }

      case "rossy_record_project_lore": {
        const projectId = requireProjectId();
        return this.host.intel.createProjectLore({
          auth,
          projectId,
          title: String(args.title ?? ""),
          body: String(args.body ?? ""),
          ...(typeof args.category === "string"
            ? { category: args.category as ProjectLoreCategory }
            : {}),
          ...(Array.isArray(args.scopeGlobs) ? { scopeGlobs: args.scopeGlobs.map(String) } : {}),
          ...(typeof args.sourceNodeId === "string" && args.sourceNodeId.trim()
            ? { sourceNodeId: args.sourceNodeId.trim() }
            : {}),
          ...(typeof args.pinned === "boolean" ? { pinned: args.pinned } : {}),
        });
      }

      case "rossy_update_agent_session": {
        const nodeId = String(args.nodeId ?? "").trim();
        if (!nodeId) throw this.host.access.httpError("缺少 nodeId", 400);
        return this.host.intel.upsertAgentSession({
          auth,
          nodeId,
          state: String(args.state ?? "active") as AgentSessionState,
          ...(typeof args.currentStep === "string" ? { currentStep: args.currentStep } : {}),
          ...(typeof args.planSummary === "string" ? { planSummary: args.planSummary } : {}),
          ...(Array.isArray(args.plannedFiles)
            ? { plannedFiles: args.plannedFiles.map(String) }
            : {}),
          ...(Array.isArray(args.contractHighlights)
            ? { contractHighlights: args.contractHighlights.map(String) }
            : {}),
          ...(Array.isArray(args.upstreamAssumptions)
            ? { upstreamAssumptions: args.upstreamAssumptions.map(String) }
            : {}),
          ...(typeof args.blockerReason === "string" ? { blockerReason: args.blockerReason } : {}),
        });
      }

      case "rossy_ack_steering": {
        const directiveId = String(args.directiveId ?? "").trim();
        if (!directiveId) throw this.host.access.httpError("缺少 directiveId", 400);
        return this.host.intel.acknowledgeSteeringDirective(directiveId, auth);
      }

      case "rossy_list_coordination_tickets": {
        const projectId = requireProjectId();
        const onlyMine = args.onlyMine !== false;
        const tickets = this.host.coordinator.listCoordinationTickets(auth, projectId, {
          statuses: ["open"],
          onlyMine,
          limit: 20,
        });
        return {
          projectId,
          onlyMine,
          tickets,
        };
      }

      case "rossy_submit_coordination_assessment": {
        const ticketId = String(args.ticketId ?? "").trim();
        if (!ticketId) throw this.host.access.httpError("缺少 ticketId", 400);
        const evidence = Array.isArray(args.evidence)
          ? (args.evidence as Array<Record<string, unknown>>)
              .filter((e) => e && typeof e.quote === "string")
              .map((e) => ({
                ...(typeof e.sourceKind === "string"
                  ? { sourceKind: e.sourceKind as CoordinatorEvidenceSourceKind }
                  : {}),
                ...(typeof e.sourceId === "string" ? { sourceId: e.sourceId } : {}),
                ...(typeof e.label === "string" ? { label: e.label } : {}),
                quote: String(e.quote),
              }))
          : undefined;
        return this.host.coordinator.submitCoordinationAssessment(auth, ticketId, {
          verdict: String(args.verdict ?? "abstain") as CoordinationAssessmentVerdict,
          confidence: Number(args.confidence ?? 0.85),
          summary: String(args.summary ?? ""),
          ...(typeof args.conflictKind === "string"
            ? { conflictKind: args.conflictKind as CoordinatorConflictKind }
            : {}),
          ...(evidence ? { evidence } : {}),
          ...(typeof args.suggestedSteeringBody === "string"
            ? { suggestedSteeringBody: args.suggestedSteeringBody }
            : {}),
          ...(typeof args.suggestedTargetNodeId === "string"
            ? { suggestedTargetNodeId: args.suggestedTargetNodeId }
            : {}),
          ...(args.suggestedPriority === "urgent" || args.suggestedPriority === "normal"
            ? { suggestedPriority: args.suggestedPriority }
            : {}),
          ...(typeof args.suggestedCommentBody === "string"
            ? { suggestedCommentBody: args.suggestedCommentBody }
            : {}),
          ...(Array.isArray(args.localFilesInspected)
            ? { localFilesInspected: args.localFilesInspected.map(String) }
            : {}),
          ...(typeof args.negotiationAction === "string"
            ? { negotiationAction: args.negotiationAction as NegotiationActionKind }
            : {}),
          ...(Array.isArray(args.hardConstraints)
            ? { hardConstraints: args.hardConstraints.map(String) }
            : {}),
          ...(Array.isArray(args.flexibilities)
            ? { flexibilities: args.flexibilities.map(String) }
            : {}),
          ...(args.proposedContract && typeof args.proposedContract === "object"
            ? {
                proposedContract: {
                  title: String((args.proposedContract as Record<string, unknown>).title ?? ""),
                  items: Array.isArray((args.proposedContract as Record<string, unknown>).items)
                    ? ((args.proposedContract as Record<string, unknown>).items as unknown[]).map(
                        String,
                      )
                    : [],
                  ...(typeof (args.proposedContract as Record<string, unknown>).compatibilityNote ===
                  "string"
                    ? {
                        compatibilityNote: String(
                          (args.proposedContract as Record<string, unknown>).compatibilityNote,
                        ),
                      }
                    : {}),
                } as StructuredContractSpec,
              }
            : {}),
          ...(typeof args.acceptedContractHash === "string"
            ? { acceptedContractHash: args.acceptedContractHash }
            : {}),
        });
      }

      case "rossy_publish_acceptance_brief": {
        const nodeId = String(args.nodeId ?? "").trim();
        if (!nodeId) throw this.host.access.httpError("缺少 nodeId", 400);
        const checklist = Array.isArray(args.checklist)
          ? (args.checklist as Array<Record<string, unknown>>)
              .filter((c) => c && typeof c.title === "string")
              .map((c) => ({
                title: String(c.title),
                ...(typeof c.expectedBehavior === "string"
                  ? { expectedBehavior: c.expectedBehavior }
                  : {}),
                ...(typeof c.sourceRef === "string" ? { sourceRef: c.sourceRef } : {}),
                ...(typeof c.evidence === "string" ? { evidence: c.evidence } : {}),
              }))
          : undefined;
        const brief = this.host.acceptance.createAcceptanceBrief(auth, nodeId, {
          ...(typeof args.humanSummary === "string" ? { humanSummary: args.humanSummary } : {}),
          ...(typeof args.testEntryUrl === "string" ? { testEntryUrl: args.testEntryUrl } : {}),
          ...(typeof args.testCredentialsHint === "string"
            ? { testCredentialsHint: args.testCredentialsHint }
            : {}),
          ...(checklist ? { checklist } : {}),
          ...(Array.isArray(args.regressionRisks)
            ? { regressionRisks: args.regressionRisks.map(String) }
            : {}),
          ...(Array.isArray(args.caveats) ? { caveats: args.caveats.map(String) } : {}),
          ...(Array.isArray(args.reviewerMemberIds)
            ? { reviewerMemberIds: args.reviewerMemberIds.map(String) }
            : {}),
        });
        return {
          status: brief.status,
          brief,
          hint: "验收清单草稿已生成（draft_dev_review），待研发负责人 5 秒确认测试环境就绪后即可一键发送给非研发验收方。",
        };
      }

      default:
        throw new Error(`Unknown MCP tool: ${toolName}`);
    }
  }


  /** Handles Streamable HTTP MCP JSON-RPC 2.0 requests (`POST /mcp`). */
  handleMcpJsonRpc(body: Record<string, unknown>, auth: AgentAuthContext) {
    const id = (body.id ?? null) as string | number | null;
    const method = String(body.method ?? "");
    const params = (body.params ?? {}) as Record<string, unknown>;

    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: true, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: { name: "rossy-sync-mcp", version: "0.4.0" },
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: ROSSY_MCP_TOOLS } };
    }

    if (method === "resources/list") {
      return { jsonrpc: "2.0", id, result: { resources: ROSSY_MCP_RESOURCES } };
    }

    if (method === "resources/templates/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { resourceTemplates: ROSSY_MCP_RESOURCE_TEMPLATES },
      };
    }

    if (method === "resources/read") {
      const uri = String(params.uri ?? "");
      try {
        const data = this.readMcpResource(uri, auth);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(data, null, 2),
              },
            ],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32002,
            message: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }

    if (method === "prompts/list") {
      return { jsonrpc: "2.0", id, result: { prompts: ROSSY_MCP_PROMPTS } };
    }

    if (method === "prompts/get") {
      const name = String(params.name ?? "");
      const promptArgs = (params.arguments ?? {}) as Record<string, unknown>;
      try {
        const built = this.getMcpPrompt(name, promptArgs);
        return { jsonrpc: "2.0", id, result: built };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32602,
            message: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }

    if (method === "tools/call") {
      const name = String(params.name ?? "");
      const toolArgs = (params.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = this.executeMcpTool(name, toolArgs, auth);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: err instanceof Error ? err.message : String(err),
              },
            ],
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }


  private findDefaultAgentIdForMember(memberId: string): string {
    const found = this.store.listAgents().find((a) => a.ownerMemberId === memberId);
    if (!found) throw new Error(`No agent registered for member: ${memberId}`);
    return found.id;
  }
}

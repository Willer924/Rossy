import { randomUUID } from "node:crypto";
import {
  canViewNode,
  isProjectAdmin,
  mergeVisibilityScopes,
  resolveNodeAccountability,
  type AcceptanceBrief,
  type AcceptanceBriefPrRef,
  type AcceptanceCheckItem,
  type AcceptanceCheckItemStatus,
  type GitHubPrInfo,
  type Member,
  type ItemEvidence,
  type Project,
} from "../../../../packages/protocol/src/index.ts";
import type { RealtimeHub } from "../realtime.ts";
import type { RossyService } from "../service.ts";
import type { RossyStore, StoredWorkNode } from "../store.ts";
import type { AgentAuthContext } from "./types.ts";

export interface AcceptanceBriefItemDraftInput {
  id?: string;
  title: string;
  expectedBehavior?: string;
  sourceRef?: string;
  evidence?: string;
}

export class AcceptanceBriefService {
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

  private isSafeHttpUrl(raw?: string): string | undefined {
    const clean = (raw ?? "").trim();
    if (!clean) return undefined;
    try {
      const u = new URL(clean);
      if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
      return u.toString();
    } catch {
      return undefined;
    }
  }

  private resolveVisibilityBroadcastRecipients(
    projectId: string,
    scope: { groupVisibility: "project" | "group_only"; groupIds: string[] },
  ): string[] | undefined {
    if (scope.groupVisibility !== "group_only") return undefined;
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const groups = this.store.listGroupsForProject(projectId, false);
    const allowed = new Set<string>(project.adminMemberIds ?? []);
    for (const gid of scope.groupIds) {
      const g = groups.find((item) => item.id === gid && !item.archivedAt);
      for (const mid of g?.memberIds ?? []) allowed.add(mid);
    }
    const wsMembers = this.store.listMembersForWorkspace(project.workspaceId ?? "ws_default");
    for (const m of wsMembers) {
      if (m.workspaceRole === "admin") allowed.add(m.id);
    }
    return Array.from(allowed);
  }

  private canMemberViewBrief(
    brief: AcceptanceBrief,
    project: Project,
    viewer?: Member,
  ): boolean {
    if (!viewer) return true;
    const sourceNode = this.store.getNode(brief.sourceNodeId);
    const groups = this.store.listGroupsForProject(project.id, false);
    if (sourceNode && !canViewNode({ node: sourceNode, project, groups, viewer })) {
      return false;
    }
    if (brief.groupVisibility === "group_only") {
      const synthetic = {
        groupVisibility: brief.groupVisibility,
        groupIds: brief.groupIds,
      } as StoredWorkNode;
      if (!canViewNode({ node: synthetic, project, groups, viewer })) {
        return false;
      }
    }
    // Strict L2 dev pre-flight isolation: draft_dev_review is ONLY visible to source node owners, author, or project admins
    if (brief.status === "draft_dev_review") {
      if (isProjectAdmin(project, viewer)) return true;
      if (brief.authorMemberId === viewer.id) return true;
      if (sourceNode?.ownerMemberIds.includes(viewer.id)) return true;
      return false;
    }
    return true;
  }

  /**
   * Automatically routes non-dev acceptance reviewers from the DAG:
   * 1) Upstream `general`-track nodes (PRD / design / requirement nodes depended on or originRequest parent)
   * 2) Downstream `general`-track nodes depending on this engineering node (QA / launch / ops)
   * 3) Explicit caller overrides (validated against workspace + canViewNode)
   */
  resolveRoutingForNode(
    node: StoredWorkNode,
    explicitReviewerIds?: string[],
  ): {
    targetNodeIds: string[];
    reviewerMemberIds: string[];
    linkedNodes: StoredWorkNode[];
  } {
    const project = this.store.getProject(node.projectId);
    if (!project) return { targetNodeIds: [], reviewerMemberIds: [], linkedNodes: [] };
    const wsId = project.workspaceId ?? "ws_default";
    const allNodes = this.store.listNodes(project.id);
    const nodeById = new Map(allNodes.map((n) => [n.id, n]));
    const groups = this.store.listGroupsForProject(project.id, false);

    const targetNodeIdSet = new Set<string>();
    const linkedNodes: StoredWorkNode[] = [];
    const routedMemberIds = new Set<string>();

    const collectGeneralNode = (candidate?: StoredWorkNode) => {
      if (!candidate || candidate.id === node.id) return;
      if (candidate.track !== "general") return;
      if (!targetNodeIdSet.has(candidate.id)) {
        targetNodeIdSet.add(candidate.id);
        linkedNodes.push(candidate);
      }
      for (const mid of candidate.ownerMemberIds) {
        routedMemberIds.add(mid);
      }
    };

    // 1. Upstream dependsOn general nodes
    for (const depId of node.dependsOn) {
      collectGeneralNode(nodeById.get(depId));
    }
    // 1b. Origin request node if this node was materialized from a blocking request
    if (node.originRequestId) {
      const originReq = this.store.findRequestThreadItem(node.originRequestId);
      if (originReq) {
        const originNode = nodeById.get(originReq.nodeId);
        collectGeneralNode(originNode);
        const primaryOwner = resolveNodeAccountability(node).primaryOwnerId;
        if (originReq.authorMemberId && originReq.authorMemberId !== primaryOwner && !node.ownerMemberIds.includes(originReq.authorMemberId)) {
          routedMemberIds.add(originReq.authorMemberId);
        }
      }
    }
    // 2. Downstream general nodes depending on this engineering node
    for (const candidate of allNodes) {
      if (candidate.dependsOn.includes(node.id)) {
        collectGeneralNode(candidate);
      }
    }
    // 3. Explicit overrides
    for (const mid of explicitReviewerIds ?? []) {
      const clean = mid.trim();
      if (clean) routedMemberIds.add(clean);
    }

    // Filter to valid real workspace members (excluding virtual m_sim_* demo teammates) who pass canViewNode
    const wsMembers = this.store
      .listMembersForWorkspace(wsId)
      .filter((m) => !m.id.startsWith("m_sim_"));
    const memberById = new Map(wsMembers.map((m) => [m.id, m]));
    const validReviewers: string[] = [];
    for (const mid of routedMemberIds) {
      const member = memberById.get(mid);
      if (!member) continue;
      if (!canViewNode({ node, project, groups, viewer: member })) continue;
      validReviewers.push(mid);
    }

    // Prefer non-owner reviewers when available (so the developer doesn't just review their own delivery)
    const nonOwnerReviewers = validReviewers.filter((id) => !node.ownerMemberIds.includes(id));
    const finalReviewers = nonOwnerReviewers.length > 0 ? nonOwnerReviewers : validReviewers;

    return {
      targetNodeIds: Array.from(targetNodeIdSet),
      reviewerMemberIds: Array.from(new Set(finalReviewers)),
      linkedNodes,
    };
  }

  private synthesizeDefaultChecklistAndContext(
    node: StoredWorkNode,
    linkedNodes: StoredWorkNode[],
    extraPr?: GitHubPrInfo,
  ): {
    humanSummary: string;
    checklist: AcceptanceCheckItem[];
    regressionRisks: string[];
    caveats: string[];
    prRefs: AcceptanceBriefPrRef[];
  } {
    const items: AcceptanceCheckItem[] = [];
    const seenTitles = new Set<string>();
    const addCheck = (
      title: string,
      expectedBehavior: string,
      sourceRef?: string,
      evidence?: string,
    ) => {
      const cleanTitle = title.trim().slice(0, 140);
      if (!cleanTitle || seenTitles.has(cleanTitle.toLowerCase())) return;
      seenTitles.add(cleanTitle.toLowerCase());
      items.push({
        id: `chk_${randomUUID().slice(0, 8)}`,
        title: cleanTitle,
        expectedBehavior: expectedBehavior.trim().slice(0, 320) || "符合需求预期表现且无报错",
        ...(sourceRef ? { sourceRef: sourceRef.slice(0, 120) } : {}),
        ...(evidence ? { evidence: evidence.slice(0, 180) } : {}),
        status: "pending",
      });
    };

    // 1. Pull PR references from worktrees (and optional triggering PR)
    const prMap = new Map<string, AcceptanceBriefPrRef>();
    if (extraPr) {
      prMap.set(`${extraPr.repo}#${extraPr.number}`, {
        repo: extraPr.repo,
        number: extraPr.number,
        title: extraPr.title,
        url: extraPr.url,
        ciStatus: extraPr.ciStatus,
      });
    }
    const worktrees = this.store.listWorktreesForProject(node.projectId).filter(
      (wt) => wt.nodeId === node.id,
    );
    const changedFiles = new Set<string>();
    for (const wt of worktrees) {
      for (const f of wt.changedFiles) changedFiles.add(f);
      if (wt.githubPr) {
        prMap.set(`${wt.githubPr.repo}#${wt.githubPr.number}`, {
          repo: wt.githubPr.repo,
          number: wt.githubPr.number,
          title: wt.githubPr.title,
          url: wt.githubPr.url,
          ciStatus: wt.githubPr.ciStatus,
        });
      }
    }
    const prRefs = Array.from(prMap.values());
    const prTag =
      prRefs.length > 0
        ? prRefs.map((p) => `PR #${p.number} (${p.ciStatus})`).join(" / ")
        : undefined;

    // 2. Collect acceptanceCriteria from requests on this node & originRequest
    const nodeThread = this.store.listThreadItemsForNode(node.id);
    for (const ti of nodeThread) {
      if (ti.kind === "request" && ti.request?.acceptanceCriteria) {
        for (const ac of ti.request.acceptanceCriteria) {
          addCheck(ac, `验证“${ac}”在目标环境行为与需求一致`, `请求 ${ti.request.requestId}`, prTag);
        }
      }
    }
    if (node.originRequestId) {
      const originReq = this.store.findRequestThreadItem(node.originRequestId);
      for (const ac of originReq?.request?.acceptanceCriteria ?? []) {
        addCheck(ac, `验证上游阻塞需求“${ac}”已满足`, `上游请求 ${node.originRequestId}`, prTag);
      }
    }

    // 3. Pull contractHighlights from upstream linked general nodes' latest active artifacts
    for (const linked of linkedNodes) {
      const activeArts = linked.artifactRefs.filter((a) => a.status !== "superseded");
      for (const art of activeArts.slice(0, 3)) {
        for (const hl of (art.contractHighlights ?? []).slice(0, 4)) {
          addCheck(
            hl,
            `对照交接文档 ${art.title} (v${art.version ?? 1}) 确认交互/返回结果一致`,
            `${linked.title} · ${art.title}`,
            prTag,
          );
        }
      }
    }

    // 4. Fallback default item so checklist is never empty
    if (items.length === 0) {
      addCheck(
        `主流程功能核验：${node.title}`,
        node.description
          ? `确认“${node.description.slice(0, 120)}”在测试环境中主流程可完整走通`
          : `确认“${node.title}”核心功能在测试环境表现正常且无控制台/接口异常`,
        `节点 ${node.title}`,
        prTag,
      );
    }

    // 5. Infer human-friendly summary & regression reminders
    const prDesc =
      prRefs.length > 0
        ? `（关联 ${prRefs.map((p) => `PR #${p.number}“${p.title}”`).join("、")}）`
        : "";
    const humanSummary = `研发节点“${node.title}”已完成当前阶段开发${prDesc}，共整理 ${items.length} 项待核验要点，请在确认测试环境就绪后逐条验收。`;

    const regressionRisks: string[] = [];
    const project = this.store.getProject(node.projectId);
    const protectedGlobs = project?.collabPolicy?.protectedGlobs ?? [];
    if (changedFiles.size > 0) {
      regressionRisks.push(
        `本次共改动 ${changedFiles.size} 个代码文件，建议快速回归与“${node.title}”相邻的核心主流程。`,
      );
    }
    if (protectedGlobs.length > 0 && changedFiles.size > 0) {
      regressionRisks.push(`项目配置了敏感路径守卫，请重点验证权限、鉴权及存量数据兼容。`);
    }

    const caveats: string[] = [];
    const acceptedProposals = this.store
      .listCoordinatorProposals(node.projectId, { statuses: ["accepted", "edited_and_accepted"], limit: 10 })
      .filter((p) => p.relatedNodeIds.includes(node.id));
    for (const prop of acceptedProposals.slice(0, 2)) {
      if (prop.actionPayload.consensusContract?.compatibilityNote) {
        caveats.push(`协同共识约定：${prop.actionPayload.consensusContract.compatibilityNote}`);
      }
    }

    return {
      humanSummary,
      checklist: items.slice(0, 16),
      regressionRisks: regressionRisks.slice(0, 6),
      caveats: caveats.slice(0, 6),
      prRefs,
    };
  }

  listProjectAcceptanceBriefs(
    projectId: string,
    viewerMemberId?: string,
  ): AcceptanceBrief[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    return this.store
      .listAcceptanceBriefsForProject(projectId)
      .filter((brief) => this.canMemberViewBrief(brief, project, viewer));
  }

  createAcceptanceBrief(
    auth: AgentAuthContext,
    nodeId: string,
    input: {
      humanSummary?: string;
      testEntryUrl?: string;
      testCredentialsHint?: string;
      checklist?: AcceptanceBriefItemDraftInput[];
      regressionRisks?: string[];
      caveats?: string[];
      reviewerMemberIds?: string[];
      prRefs?: AcceptanceBriefPrRef[];
      sendImmediately?: boolean;
      businessRequestId?: string;
      authorAgentId?: string;
    } = {},
  ): AcceptanceBrief {
    const node = this.host.access.assertCanAccessNode(auth, nodeId);
    const project = this.store.getProject(node.projectId);
    if (!project) throw this.host.access.httpError("项目不存在", 404);

    const routing = this.resolveRoutingForNode(node, input.reviewerMemberIds);
    const defaults = this.synthesizeDefaultChecklistAndContext(node, routing.linkedNodes);

    const customChecklist: AcceptanceCheckItem[] = Array.isArray(input.checklist)
      ? input.checklist
          .filter((item) => typeof item?.title === "string" && item.title.trim().length > 0)
          .slice(0, 20)
          .map((item) => ({
            id:
              typeof item.id === "string" && item.id.trim()
                ? item.id.trim().slice(0, 40)
                : `chk_${randomUUID().slice(0, 8)}`,
            title: item.title.trim().slice(0, 140),
            expectedBehavior:
              (item.expectedBehavior ?? "").trim().slice(0, 320) || "符合预期表现",
            ...(item.sourceRef?.trim() ? { sourceRef: item.sourceRef.trim().slice(0, 120) } : {}),
            ...(item.evidence?.trim() ? { evidence: item.evidence.trim().slice(0, 180) } : {}),
            status: "pending" as const,
          }))
      : [];

    const checklist = customChecklist.length > 0 ? customChecklist : defaults.checklist;
    const humanSummary = (input.humanSummary ?? "").trim().slice(0, 800) || defaults.humanSummary;
    const regressionRisks = Array.isArray(input.regressionRisks)
      ? input.regressionRisks.map((s) => String(s).trim().slice(0, 240)).filter(Boolean).slice(0, 8)
      : defaults.regressionRisks;
    const caveats = Array.isArray(input.caveats)
      ? input.caveats.map((s) => String(s).trim().slice(0, 240)).filter(Boolean).slice(0, 8)
      : defaults.caveats;
    const prRefs =
      Array.isArray(input.prRefs) && input.prRefs.length > 0 ? input.prRefs.slice(0, 8) : defaults.prRefs;

    const nextVersion = this.store.getMaxAcceptanceBriefVersionForNode(node.id) + 1;
    const origin = node.originRequestId ? this.store.findRequestThreadItem(node.originRequestId)?.request : undefined;
    const businessRequestId = input.businessRequestId || (origin?.requiresBusinessAcceptance && origin.status !== "resolved" ? origin.requestId : undefined);
    if (businessRequestId) {
      const item = this.store.findRequestThreadItem(businessRequestId);
      if (!item?.request?.requiresBusinessAcceptance || item.request.status === "resolved" ||
        (item.nodeId !== node.id && businessRequestId !== node.originRequestId)) {
        throw this.host.access.httpError("请关联当前节点未完成的业务验收请求", 409);
      }
      if (item.nodeId !== node.id) this.host.access.assertCanAccessNode(auth, item.nodeId);
    }
    if (new Set(checklist.map(x => x.id)).size !== checklist.length) throw this.host.access.httpError("验收项重复", 400);
    const scope = mergeVisibilityScopes([node, ...routing.linkedNodes]);
    const now = new Date().toISOString();

    // Strict L2 dev pre-flight: Agents ALWAYS create `draft_dev_review`; only human sessions may opt into `sendImmediately`.
    const canSendNow =
      auth.principalKind === "user_session" &&
      input.sendImmediately === true &&
      routing.reviewerMemberIds.length > 0;

    const testEntryUrl = this.isSafeHttpUrl(input.testEntryUrl);
    const testCredentialsHint = input.testCredentialsHint?.trim().slice(0, 240) || undefined;

    const brief: AcceptanceBrief = {
      id: `acb_${randomUUID().slice(0, 10)}`,
      workspaceId: project.workspaceId ?? "ws_default",
      projectId: project.id,
      sourceNodeId: node.id,
      targetNodeIds: routing.targetNodeIds,
      reviewerMemberIds: routing.reviewerMemberIds,
      authorMemberId: auth.memberId,
      ...(input.authorAgentId ?? auth.agentId
        ? { authorAgentId: input.authorAgentId ?? auth.agentId }
        : {}),
      version: nextVersion,
      ...(businessRequestId ? { businessRequestId } : {}),
      status: canSendNow ? "awaiting_acceptance" : "draft_dev_review",
      humanSummary,
      ...(testEntryUrl ? { testEntryUrl } : {}),
      ...(testCredentialsHint ? { testCredentialsHint } : {}),
      checklist,
      regressionRisks,
      caveats,
      prRefs,
      groupVisibility: scope.groupVisibility,
      groupIds: scope.groupIds,
      ...(canSendNow ? { sentAt: now } : {}),
      createdAt: now,
      updatedAt: now,
    };

    this.store.upsertAcceptanceBrief(brief);

    const onlyMemberIds =
      brief.status === "draft_dev_review"
        ? Array.from(new Set([brief.authorMemberId, ...node.ownerMemberIds]))
        : this.resolveVisibilityBroadcastRecipients(project.id, scope);

    this.realtime.broadcast({
      event: canSendNow ? "acceptance_brief.sent" : "acceptance_brief.created",
      workspaceId: brief.workspaceId,
      projectId: brief.projectId,
      ...(onlyMemberIds ? { onlyMemberIds } : {}),
      data: {
        briefId: brief.id,
        sourceNodeId: brief.sourceNodeId,
        version: brief.version,
        status: brief.status,
        reviewerMemberIds: brief.reviewerMemberIds,
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: brief.workspaceId,
      projectId: brief.projectId,
      ...(onlyMemberIds ? { onlyMemberIds } : {}),
      data: { reason: "acceptance_brief.created", briefId: brief.id, nodeId: node.id },
    });

    return brief;
  }

  /**
   * Automatically drafts a `draft_dev_review` AcceptanceBrief when an engineering PR is merged
   * on a node linked to non-dev (`general`) stakeholders or explicit `acceptanceCriteria`.
   */
  autoDraftOnPrMerged(input: {
    node: StoredWorkNode;
    ownerMemberId: string;
    pr: GitHubPrInfo;
    agentId?: string;
  }): AcceptanceBrief | null {
    const { node, ownerMemberId, pr, agentId } = input;
    if (node.track !== "engineering") return null;

    // Idempotency: don't create duplicate briefs for the same merged PR on the same node
    const existing = this.store.listAcceptanceBriefsForNode(node.id);
    if (existing.some((b) => b.prRefs.some((p) => p.number === pr.number && (!p.repo || p.repo === pr.repo)))) {
      return null;
    }

    const routing = this.resolveRoutingForNode(node);
    const hasAcceptanceCriteria = this.store
      .listThreadItemsForNode(node.id)
      .some((t) => t.kind === "request" && (t.request?.acceptanceCriteria?.length ?? 0) > 0);
    const origin = node.originRequestId ? this.store.findRequestThreadItem(node.originRequestId)?.request : undefined;
    const pendingBusiness = this.store.listThreadItemsForNode(node.id)
      .flatMap(item => item.request?.requiresBusinessAcceptance && item.request.status !== "resolved" ? [item.request] : []);
    const business = origin?.requiresBusinessAcceptance && origin.status !== "resolved"
      ? origin : pendingBusiness.length === 1 ? pendingBusiness[0] : undefined;
    if (routing.linkedNodes.length === 0 && !hasAcceptanceCriteria && !business) {
      return null;
    }

    const defaults = this.synthesizeDefaultChecklistAndContext(node, routing.linkedNodes, pr);
    const auth: AgentAuthContext = {
      memberId: ownerMemberId,
      ...(agentId ? { agentId } : {}),
      principalKind: "agent_token",
    };
    return this.createAcceptanceBrief(auth, node.id, {
      ...(business ? { businessRequestId: business.requestId } : {}),
      humanSummary: defaults.humanSummary,
      checklist: defaults.checklist.map((c) => ({
        id: c.id,
        title: c.title,
        expectedBehavior: c.expectedBehavior,
        ...(c.sourceRef ? { sourceRef: c.sourceRef } : {}),
        ...(c.evidence ? { evidence: c.evidence } : {}),
      })),
      regressionRisks: defaults.regressionRisks,
      caveats: defaults.caveats,
      prRefs: defaults.prRefs,
      reviewerMemberIds: routing.reviewerMemberIds,
      sendImmediately: false,
      ...(agentId ? { authorAgentId: agentId } : {}),
    });
  }

  sendAcceptanceBrief(
    auth: AgentAuthContext,
    briefId: string,
    patch: {
      humanSummary?: string;
      testEntryUrl?: string;
      testCredentialsHint?: string;
      reviewerMemberIds?: string[];
      checklist?: AcceptanceBriefItemDraftInput[];
    } = {},
  ): AcceptanceBrief {
    const brief = this.store.getAcceptanceBrief(briefId);
    if (!brief) throw this.host.access.httpError("验收清单不存在", 404);
    const node = this.host.access.assertCanAccessNode(auth, brief.sourceNodeId);
    const project = this.store.getProject(brief.projectId);
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    const actor = this.store.getMember(auth.memberId);

    const canSend =
      isProjectAdmin(project, actor) ||
      brief.authorMemberId === auth.memberId ||
      node.ownerMemberIds.includes(auth.memberId);
    if (!canSend) {
      throw this.host.access.httpError("仅该研发节点负责人或管理员可确认发出验收清单", 403);
    }
    if (auth.agentId || auth.principalKind === "agent_token") throw this.host.access.httpError("验收清单需要本人确认发送", 403);
    if (brief.superseded) throw this.host.access.httpError("已有更新的验收清单，本版仅供查阅", 409);
    if (brief.status !== "draft_dev_review") {
      throw this.host.access.httpError(`该验收清单当前状态为 ${brief.status}，无需重复发出`, 409);
    }

    let nextReviewers = brief.reviewerMemberIds;
    if (Array.isArray(patch.reviewerMemberIds)) {
      const routing = this.resolveRoutingForNode(node, patch.reviewerMemberIds);
      nextReviewers = routing.reviewerMemberIds;
    }
    if (nextReviewers.length === 0) {
      // Fall back to real project members (excluding virtual m_sim_* teammates and sender if others exist)
      const wsMembers = this.store
        .listMembersForWorkspace(brief.workspaceId)
        .filter((m) => !m.id.startsWith("m_sim_"));
      const groups = this.store.listGroupsForProject(project.id, false);
      const visible = wsMembers
        .filter((m) => canViewNode({ node, project, groups, viewer: m }))
        .map((m) => m.id);
      const others = visible.filter((id) => id !== auth.memberId);
      nextReviewers = others.length > 0 ? others.slice(0, 3) : [auth.memberId];
    }

    if (patch.checklist?.length && brief.checklist.some(item => item.previous)) {
      throw this.host.access.httpError("复验清单保留原条目关联，无法整体替换", 409);
    }
    const nextChecklist =
      Array.isArray(patch.checklist) && patch.checklist.length > 0
        ? patch.checklist
            .filter((item) => typeof item?.title === "string" && item.title.trim().length > 0)
            .slice(0, 20)
            .map((item) => ({
              id:
                typeof item.id === "string" && item.id.trim()
                  ? item.id.trim().slice(0, 40)
                  : `chk_${randomUUID().slice(0, 8)}`,
              title: item.title.trim().slice(0, 140),
              expectedBehavior:
                (item.expectedBehavior ?? "").trim().slice(0, 320) || "符合预期表现",
              ...(item.sourceRef?.trim() ? { sourceRef: item.sourceRef.trim().slice(0, 120) } : {}),
              ...(item.evidence?.trim() ? { evidence: item.evidence.trim().slice(0, 180) } : {}),
              status: "pending" as const,
            }))
        : brief.checklist;
    if (!nextChecklist.length || new Set(nextChecklist.map(x => x.id)).size !== nextChecklist.length) {
      throw this.host.access.httpError("请检查验收条目是否为空或重复", 400);
    }

    const now = new Date().toISOString();
    const nextTestUrl =
      patch.testEntryUrl !== undefined
        ? this.isSafeHttpUrl(patch.testEntryUrl)
        : brief.testEntryUrl;
    const nextCredHint =
      patch.testCredentialsHint !== undefined
        ? patch.testCredentialsHint.trim().slice(0, 240) || undefined
        : brief.testCredentialsHint;

    const updated: AcceptanceBrief = {
      ...brief,
      status: "awaiting_acceptance",
      humanSummary:
        typeof patch.humanSummary === "string" && patch.humanSummary.trim()
          ? patch.humanSummary.trim().slice(0, 800)
          : brief.humanSummary,
      reviewerMemberIds: Array.from(new Set(nextReviewers)),
      checklist: nextChecklist,
      ...(nextTestUrl ? { testEntryUrl: nextTestUrl } : {}),
      ...(nextCredHint ? { testCredentialsHint: nextCredHint } : {}),
      sentAt: now,
      updatedAt: now,
    };
    if (!nextTestUrl) delete updated.testEntryUrl;
    if (!nextCredHint) delete updated.testCredentialsHint;

    this.store.upsertAcceptanceBrief(updated);

    const onlyMemberIds = this.resolveVisibilityBroadcastRecipients(project.id, {
      groupVisibility: updated.groupVisibility,
      groupIds: updated.groupIds,
    });
    this.realtime.broadcast({
      event: "acceptance_brief.sent",
      workspaceId: updated.workspaceId,
      projectId: updated.projectId,
      ...(onlyMemberIds ? { onlyMemberIds } : {}),
      data: {
        briefId: updated.id,
        sourceNodeId: updated.sourceNodeId,
        version: updated.version,
        reviewerMemberIds: updated.reviewerMemberIds,
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: updated.workspaceId,
      projectId: updated.projectId,
      ...(onlyMemberIds ? { onlyMemberIds } : {}),
      data: { reason: "acceptance_brief.sent", briefId: updated.id, nodeId: updated.sourceNodeId },
    });

    return updated;
  }

  createRetest(auth: AgentAuthContext, id: string, input: Record<string, unknown>): AcceptanceBrief {
    // Test eligibility and reserve the node-wide version in one writer transaction.
    const brief = this.store.transaction(() => this.insertRetest(auth, id, input));
    this.realtime.broadcast({ event: "snapshot.changed", projectId: brief.projectId, onlyMemberIds: [auth.memberId],
      data: { reason: "acceptance_brief.retest" } });
    return brief;
  }

  private insertRetest(auth: AgentAuthContext, id: string, input: Record<string, unknown>): AcceptanceBrief {
    const prior = this.store.getAcceptanceBrief(id);
    if (!prior) throw this.host.access.httpError("验收记录不存在", 404);
    const node = this.host.access.assertCanAccessNode(auth, prior.sourceNodeId);
    const project = this.store.getProject(node.projectId)!;
    const actor = this.store.getMember(auth.memberId);
    if (auth.agentId || auth.principalKind === "agent_token" || !this.canMemberViewBrief(prior, project, actor) ||
        !(node.ownerMemberIds.includes(auth.memberId) || prior.authorMemberId === auth.memberId || isProjectAdmin(project, actor))) {
      throw this.host.access.httpError("请由交付负责人发起复验", 403);
    }
    if (!["accepted", "changes_requested"].includes(prior.status) ||
      this.store.getMaxAcceptanceBriefVersionForScope(node.id, prior.businessRequestId) !== prior.version) {
      throw this.host.access.httpError("该验收请求已有新版清单，请使用最新清单继续或发起复验", 409);
    }
    const target = typeof input.target === "string" ? input.target.trim().slice(0, 200) : "";
    const selected = new Set(Array.isArray(input.itemIds) ? input.itemIds.map(String) : []);
    if (!target || !selected.size || [...selected].some(id => !prior.checklist.some(i => i.id === id))) {
      throw this.host.access.httpError("请指定新版构建或素材版本，并选择需要复验的项目", 400);
    }
    const checklist: AcceptanceCheckItem[] = prior.checklist.map((item): AcceptanceCheckItem => {
      const verified = (prior.status !== "accepted" || prior.decisionMode) && item.reviewedAt &&
        (item.evidence || item.verification?.target || item.reviewerNote);
      const carried = !!verified && !selected.has(item.id) && (item.status === "passed" || item.status === "na");
      const previous = { briefId: prior.id, version: prior.version, itemId: item.id, status: item.status, carried };
      if (carried) return { ...item, previous };
      return {
        id: item.id, title: item.title, expectedBehavior: item.expectedBehavior, previous, status: "pending",
        ...(item.sourceRef ? { sourceRef: item.sourceRef } : {}),
        verification: { target },
      };
    }).sort((a, b) => Number(b.previous?.status === "failed") - Number(a.previous?.status === "failed"));
    const now = new Date().toISOString();
    const nextVersion = this.store.getMaxAcceptanceBriefVersionForNode(node.id) + 1;
    const brief: AcceptanceBrief = {
      id: "acb_" + randomUUID().slice(0, 10), workspaceId: prior.workspaceId, projectId: prior.projectId,
      sourceNodeId: node.id, targetNodeIds: prior.targetNodeIds, reviewerMemberIds: prior.reviewerMemberIds,
      authorMemberId: auth.memberId, version: nextVersion, status: "draft_dev_review",
      // The request is also the stable checklist scope after business sign-off.
      ...(prior.businessRequestId ? { businessRequestId: prior.businessRequestId } : {}),
      humanSummary: "复验 " + target + " · 基于清单 v" + prior.version,
      checklist, regressionRisks: prior.regressionRisks, caveats: [], prRefs: [],
      groupVisibility: prior.groupVisibility, groupIds: prior.groupIds, createdAt: now, updatedAt: now,
    };
    this.store.upsertAcceptanceBrief(brief);
    return brief;
  }

  private evidenceFor(nodeId: string, raw: unknown): ItemEvidence {
    const fail = (): never => { throw this.host.access.httpError("请核对证据版本、截图和批注范围", 400); };
    if (!raw || typeof raw !== "object") return fail();
    const value = raw as ItemEvidence;
    const target = typeof value.target === "string" ? value.target.trim().slice(0, 200) : "";
    if (!target) return fail();
    const imageId = value.imageId;
    if (imageId) {
      const art = this.store.getNode(nodeId)?.artifactRefs.find(a => a.id === imageId);
      if (!art || art.role === "working_draft" || art.status === "draft" ||
        !/^image\/(?:png|jpeg|webp|gif)$/.test(art.mimeType ?? "") || !art.uri.startsWith("/api/v1/artifacts/")) return fail();
    }
    if (value.marks && (!imageId || !Array.isArray(value.marks) || value.marks.length > 12)) return fail();
    const marks = (value.marks ?? []).map(m => {
      if (!m || ![m.x, m.y, m.width, m.height].every(Number.isFinite) ||
        m.x < 0 || m.y < 0 || m.width <= 0 || m.height <= 0 || m.x + m.width > 1.000001 ||
        m.y + m.height > 1.000001 || typeof m.note !== "string" || !m.note.trim()) return fail();
      return { x: m.x, y: m.y, width: m.width, height: m.height, note: m.note.trim().slice(0, 240) };
    });
    return { target, ...(imageId ? { imageId, marks } : {}) };
  }

  updateCheckItem(
    auth: AgentAuthContext,
    briefId: string,
    itemId: string,
    input: { status: AcceptanceCheckItemStatus; note?: string; verification?: unknown; evidence?: string },
  ): AcceptanceBrief {
    const brief = this.store.getAcceptanceBrief(briefId);
    if (!brief) throw this.host.access.httpError("验收清单不存在", 404);
    this.host.access.assertCanAccessNode(auth, brief.sourceNodeId);
    const project = this.store.getProject(brief.projectId);
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    const viewer = this.store.getMember(auth.memberId);
    if (!this.canMemberViewBrief(brief, project, viewer)) {
      throw this.host.access.httpError("无权访问该验收清单", 403);
    }
    if (brief.superseded) throw this.host.access.httpError("已有更新的验收清单，本版仅供查阅", 409);
    if (brief.status !== "awaiting_acceptance") {
      throw this.host.access.httpError("仅待验收状态的清单可勾选核验条目", 409);
    }
    if (auth.agentId || auth.principalKind === "agent_token" || (brief.reviewerMemberIds.length &&
      !brief.reviewerMemberIds.includes(auth.memberId) && !isProjectAdmin(project, viewer))) {
      throw this.host.access.httpError("仅验收人可提交核验结果", 403);
    }
    const validStatuses: AcceptanceCheckItemStatus[] = ["pending", "passed", "failed", "na"];
    if (!validStatuses.includes(input.status)) {
      throw this.host.access.httpError("无效的验收条目状态", 400);
    }
    const exists = brief.checklist.some((c) => c.id === itemId);
    if (!exists) throw this.host.access.httpError("验收条目不存在", 404);

    const now = new Date().toISOString();
    const nextChecklist = brief.checklist.map((item) =>
      item.id === itemId
        ? {
            ...item,
            status: input.status,
            ...(input.verification !== undefined ? { verification: this.evidenceFor(brief.sourceNodeId, input.verification) } : {}),
            ...(input.evidence !== undefined ? { evidence: input.evidence.trim().slice(0, 500) } : {}),
            ...(item.previous ? { previous: { ...item.previous, carried: false } } : {}),
            reviewerMemberId: auth.memberId,
            ...(input.note !== undefined && input.note.trim()
              ? { reviewerNote: input.note.trim().slice(0, 320) }
              : {}),
            reviewedAt: now,
          }
        : item,
    );
    const updated: AcceptanceBrief = {
      ...brief,
      checklist: nextChecklist,
      updatedAt: now,
    };
    this.store.upsertAcceptanceBrief(updated);

    const onlyMemberIds = this.resolveVisibilityBroadcastRecipients(project.id, {
      groupVisibility: updated.groupVisibility,
      groupIds: updated.groupIds,
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: updated.workspaceId,
      projectId: updated.projectId,
      ...(onlyMemberIds ? { onlyMemberIds } : {}),
      data: { reason: "acceptance_brief.item_updated", briefId: updated.id, itemId },
    });
    return updated;
  }

  /** Only an explicit retest links a new verdict to a previous repair request. */
  private resolveRetestRepairs(brief: AcceptanceBrief, actorId: string): void {
    let current = brief;
    while (current.checklist.length) {
      const priorId = current.checklist[0]?.previous?.briefId;
      if (!priorId || current.checklist.some(item => item.previous?.briefId !== priorId)) return;
      const prior = this.store.getAcceptanceBrief(priorId);
      if (!prior || prior.status !== "changes_requested" || prior.version >= current.version ||
          prior.sourceNodeId !== brief.sourceNodeId || prior.projectId !== brief.projectId) return;
      if (prior.followUpRequestId) {
        const repair = this.store.findRequestThreadItem(prior.followUpRequestId);
        if (repair?.nodeId === brief.sourceNodeId && repair.request && repair.request.status !== "resolved") {
          this.host.graph.setRequestStatus(prior.followUpRequestId, "resolved", undefined, actorId);
        }
      }
      current = prior;
    }
  }

  decideAcceptanceBrief(
    auth: AgentAuthContext,
    briefId: string,
    input: {
      decision: "accept" | "request_changes";
      note?: string;
      failedItemIds?: string[];
    },
  ): { brief: AcceptanceBrief; followUpRequestId?: string } {
    const brief = this.store.getAcceptanceBrief(briefId);
    if (!brief) throw this.host.access.httpError("验收清单不存在", 404);
    const sourceNode = this.host.access.assertCanAccessNode(auth, brief.sourceNodeId);
    const project = this.store.getProject(brief.projectId);
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    const actor = this.store.getMember(auth.memberId);
    if (!this.canMemberViewBrief(brief, project, actor)) {
      throw this.host.access.httpError("无权操作该验收清单", 403);
    }
    if (brief.superseded) throw this.host.access.httpError("已有更新的验收清单，本版仅供查阅", 409);
    if (brief.status !== "awaiting_acceptance") {
      throw this.host.access.httpError(`该验收清单当前状态为 ${brief.status}，无法重复提交结论`, 409);
    }
    const isAllowedReviewer =
      brief.reviewerMemberIds.length === 0 ||
      brief.reviewerMemberIds.includes(auth.memberId) ||
      isProjectAdmin(project, actor);
    if (auth.agentId || auth.principalKind === "agent_token" || !isAllowedReviewer) {
      throw this.host.access.httpError("仅指定的验收人或项目管理员可提交验收结论", 403);
    }

    const now = new Date().toISOString();
    const noteClean = input.note?.trim().slice(0, 600) || undefined;
    const onlyMemberIds = this.resolveVisibilityBroadcastRecipients(project.id, {
      groupVisibility: brief.groupVisibility,
      groupIds: brief.groupIds,
    });

    if (input.decision === "accept") {
      if (brief.checklist.some(item => item.status === "failed")) {
        throw this.host.access.httpError("仍有未通过项，请先处理或退回", 409);
      }
      const nextChecklist = brief.checklist;
      const overall = nextChecklist.some(item => item.status === "pending");
      if (overall && (brief.businessRequestId || nextChecklist.some(i => i.previous))) {
        throw this.host.access.httpError("请先逐项核验业务验收或复验清单", 409);
      }
      const updated: AcceptanceBrief = {
        ...brief,
        status: "accepted",
        decisionMode: overall ? "overall" : "verified",
        checklist: nextChecklist,
        decidedByMemberId: auth.memberId,
        ...(noteClean ? { decisionNote: noteClean } : {}),
        decidedAt: now,
        updatedAt: now,
      };
      this.store.transaction(() => {
        this.store.upsertAcceptanceBrief(updated);
        if (!overall) this.resolveRetestRepairs(updated, auth.memberId);
      });

      this.host.collab.addComment({
        nodeId: sourceNode.id,
        authorMemberId: auth.memberId,
        body: `验收清单 v${updated.version} ${overall ? "整体通过，未核验项保持原状" : "已验收通过"}（${nextChecklist.filter((i) => i.status === "passed").length}/${nextChecklist.length} 项通过）${noteClean ? `。说明：${noteClean}` : ""}`,
      });
      // Reverse-unblock origin request and any waiting downstream flow
      const business = brief.businessRequestId && this.store.findRequestThreadItem(brief.businessRequestId)?.request;
      if (!brief.businessRequestId || (business && business.status !== "resolved")) {
        if (brief.businessRequestId && brief.businessRequestId !== sourceNode.originRequestId) {
          this.host.graph.setRequestStatus(brief.businessRequestId, "resolved", undefined, auth.memberId, { businessAccepted: true });
        } else {
          this.host.graph.onOriginRequestNodeCompleted(sourceNode.id, auth.memberId, !!brief.businessRequestId);
        }
      }

      this.realtime.broadcast({
        event: "acceptance_brief.decided",
        workspaceId: updated.workspaceId,
        projectId: updated.projectId,
        ...(onlyMemberIds ? { onlyMemberIds } : {}),
        data: {
          briefId: updated.id,
          sourceNodeId: updated.sourceNodeId,
          decision: "accept",
          decidedByMemberId: auth.memberId,
        },
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        workspaceId: updated.workspaceId,
        projectId: updated.projectId,
        ...(onlyMemberIds ? { onlyMemberIds } : {}),
        data: { reason: "acceptance_brief.accepted", briefId: updated.id, nodeId: sourceNode.id },
      });
      return { brief: updated };
    }

    // decision === "request_changes" -> mark failed items + automatically create blocking follow-up Request on dev node!
    const failedSet = new Set(input.failedItemIds ?? []);
    const nextChecklist = brief.checklist.map((item) =>
      failedSet.has(item.id)
        ? {
            ...item,
            status: "failed" as const,
            reviewerMemberId: auth.memberId,
            ...(noteClean ? { reviewerNote: noteClean } : {}),
            reviewedAt: now,
          }
        : item,
    );
    const failedItems = nextChecklist.filter((i) => i.status === "failed");
    const failedLines = failedItems.map(
      (i, idx) => `${idx + 1}. ${i.title}${i.reviewerNote ? `（${i.reviewerNote}）` : ""}`,
    );
    const reqBody = [
      `验收清单 v${brief.version} 发现问题，请修复后重提验收：`,
      ...(failedLines.length > 0 ? failedLines : []),
      ...(noteClean ? [`补充说明：${noteClean}`] : []),
    ].join("\n");

    const accountability = resolveNodeAccountability(sourceNode);
    const followUp = this.host.collab.createRequest({
      nodeId: sourceNode.id,
      authorMemberId: auth.memberId,
      body: reqBody,
      intent: "ask",
      targetMemberIds:
        accountability.deliveryOwnerIds.length > 0
          ? accountability.deliveryOwnerIds
          : [brief.authorMemberId],
      priority: sourceNode.priority ?? "P1",
      blocking: true,
      acceptanceCriteria:
        failedItems.length > 0
          ? failedItems.map((i) => `修复验收项：${i.title}`)
          : [`处理验收未通过的问题并重新提交 v${brief.version + 1} 验收清单`],
      idempotencyKey: `acb_reject_${brief.id}`,
      autoScheduleTriage: false,
    });
    const followUpRequestId = followUp.request?.requestId;

    const updated: AcceptanceBrief = {
      ...brief,
      status: "changes_requested",
      checklist: nextChecklist,
      decidedByMemberId: auth.memberId,
      ...(noteClean ? { decisionNote: noteClean } : {}),
      ...(followUpRequestId ? { followUpRequestId } : {}),
      decidedAt: now,
      updatedAt: now,
    };
    this.store.upsertAcceptanceBrief(updated);

    this.realtime.broadcast({
      event: "acceptance_brief.decided",
      workspaceId: updated.workspaceId,
      projectId: updated.projectId,
      ...(onlyMemberIds ? { onlyMemberIds } : {}),
      data: {
        briefId: updated.id,
        sourceNodeId: updated.sourceNodeId,
        decision: "request_changes",
        decidedByMemberId: auth.memberId,
        ...(followUpRequestId ? { followUpRequestId } : {}),
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: updated.workspaceId,
      projectId: updated.projectId,
      ...(onlyMemberIds ? { onlyMemberIds } : {}),
      data: {
        reason: "acceptance_brief.changes_requested",
        briefId: updated.id,
        nodeId: sourceNode.id,
      },
    });

    return {
      brief: updated,
      ...(followUpRequestId ? { followUpRequestId } : {}),
    };
  }
}

import { randomUUID } from "node:crypto";
import { DEFAULT_AGENT_SCOPES, canArchivePeerGroup, canEditPeerGroup, canViewNode, canViewProject, getAllParentIds, inferPriorityFromText, isProjectAdmin, normalizeNodeOwnership, resolveNodeAccountability, validateSubNodeCreation, wouldCreateDependencyCycle, wouldCreateParentCycle, type AgentExecutionMode, type AgentExecutionRun, type AgentExecutionStatus, type AgentKind, type AgentScope, type AutonomyLevel, type GroupColor, type HandoffTransferMode, type InferredNodeStatus, type McpAuditStatus, type Member, type NodeGroupVisibility, type PriorityLevel, type Project, type ProjectGroup, type ProjectTrack, type RequestIntent, type SimilarItemMatch, type ThreadItem } from "../../../../packages/protocol/src/index.ts";
import { hashAgentToken } from "../auth.ts";
import type { RealtimeHub } from "../realtime.ts";
import type { RossyStore, StoredAgentIdentity, StoredWorkNode } from "../store.ts";
import { validateWebhookUrl } from "../webhooks.ts";
import type { AgentAuthContext } from "./types.ts";
import type { CollaborationService } from "./collaboration.service.ts";
import type { RossyService } from "../service.ts";

export class ProjectNodeService {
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

  private readonly agentHeartbeatTouchMs = new Map<string, number>();


  // ---- Project / Node / Member / Agent Management ----

  createProject(input: {
    name: string;
    description?: string;
    defaultTrack?: ProjectTrack;
    repoUrls?: string[];
    workspaceId?: string;
    creatorMemberId?: string;
    adminMemberIds?: string[];
    memberIds?: string[];
    skipQuota?: boolean;
  }): Project {
    const wsId = input.workspaceId ?? this.host.access.resolveWorkspaceIdForMember(input.creatorMemberId);
    if (!input.skipQuota && this.host.maxProjectsPerWorkspace > 0) {
      const existingCount = this.store.listProjectsForWorkspace(wsId).length;
      if (existingCount >= this.host.maxProjectsPerWorkspace) {
        throw this.host.access.httpError(
          `当前工作空间项目数量已达上限（${this.host.maxProjectsPerWorkspace} 个）`,
          429,
        );
      }
    }
    const admins = Array.from(
      new Set([
        ...(input.adminMemberIds ?? []),
        ...(input.creatorMemberId ? [input.creatorMemberId] : []),
      ]),
    );
    this.host.access.assertMembersInWorkspace(wsId, [...admins, ...(input.memberIds ?? [])]);
    const project: Project = {
      id: `proj_${randomUUID().slice(0, 8)}`,
      workspaceId: wsId,
      name: input.name.trim(),
      description: input.description?.trim() ?? "",
      defaultTrack: input.defaultTrack ?? "engineering",
      maxAutoHops: 2,
      repoUrls: input.repoUrls ?? [],
      adminMemberIds: admins,
      memberIds: input.memberIds ?? [],
      createdAt: new Date().toISOString(),
    };
    this.store.upsertProject(project);
    this.realtime.broadcast({
      event: "project.created",
      workspaceId: wsId,
      projectId: project.id,
      data: { project },
    });
    return project;
  }


  /** Rejects references (nodes / groups / requests) that live outside `projectId`. */
  assertRefsInProject(
    projectId: string,
    refs: { nodeIds?: string[]; groupIds?: string[]; requestIds?: string[] },
  ): void {
    for (const id of refs.nodeIds ?? []) {
      const n = this.store.getNode(id);
      if (!n || n.projectId !== projectId) {
        throw this.host.access.httpError(`引用的节点不存在或不属于当前项目：${id}`, 400);
      }
    }
    for (const id of refs.groupIds ?? []) {
      const g = this.store.getGroup(id);
      if (!g || g.projectId !== projectId) {
        throw this.host.access.httpError(`引用的小组不存在或不属于当前项目：${id}`, 400);
      }
    }
    for (const id of refs.requestIds ?? []) {
      const r = this.store.findRequestThreadItem(id);
      const rn = r ? this.store.getNode(r.nodeId) : undefined;
      if (!rn || rn.projectId !== projectId) {
        throw this.host.access.httpError(`引用的 Request 不存在或不属于当前项目：${id}`, 400);
      }
    }
  }


  createNode(input: {
    projectId: string;
    title: string;
    description?: string;
    track: ProjectTrack;
    priority?: PriorityLevel;
    parentId?: string;
    linkedParentIds?: string[];
    promotedToCanvas?: boolean;
    groundedInEventIds?: string[];
    authorAgentId?: string;
    forceCreate?: boolean;
    dependsOn?: string[];
    primaryOwnerMemberId?: string;
    ownerMemberIds?: string[];
    groupIds?: string[];
    groupVisibility?: NodeGroupVisibility;
    autonomyOverride?: AutonomyLevel;
    posX?: number;
    posY?: number;
  }): StoredWorkNode {
    const project = this.store.getProject(input.projectId);
    if (!project) throw this.host.access.httpError(`Project not found: ${input.projectId}`, 404);
    const wsId = project.workspaceId ?? "ws_default";
    if (this.host.maxNodesPerProject > 0 && this.store.countActiveNodesForProject(input.projectId) >= this.host.maxNodesPerProject) {
      throw this.host.access.httpError(`当前项目节点数已达上限（${this.host.maxNodesPerProject} 个）`, 429);
    }
    this.host.access.assertMembersInWorkspace(wsId, [
      ...(input.ownerMemberIds ?? []),
      ...(input.primaryOwnerMemberId ? [input.primaryOwnerMemberId] : []),
    ]);
    this.assertRefsInProject(input.projectId, {
      nodeIds: [
        ...(input.parentId ? [input.parentId] : []),
        ...(input.linkedParentIds ?? []),
        ...(input.dependsOn ?? []),
      ],
      groupIds: input.groupIds ?? [],
    });
    const existingNodes = this.store.listNodes(input.projectId);
    const guard = validateSubNodeCreation({
      existingNodes,
      title: input.title,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
      ...(input.linkedParentIds !== undefined ? { linkedParentIds: input.linkedParentIds } : {}),
      ...(input.authorAgentId !== undefined ? { authorAgentId: input.authorAgentId } : {}),
      ...(input.groundedInEventIds !== undefined ? { groundedInEventIds: input.groundedInEventIds } : {}),
      ...(input.forceCreate !== undefined ? { forceCreate: input.forceCreate } : {}),
    });
    if (!guard.allowed) {
      const err = new Error(guard.blockingError ?? "子项创建校验未通过") as Error & {
        statusCode?: number;
        similarMatches?: SimilarItemMatch[];
      };
      err.statusCode = guard.similarMatches.length > 0 ? 409 : 400;
      err.similarMatches = guard.similarMatches;
      throw err;
    }

    const now = new Date().toISOString();
    const cleanDependsOn = Array.from(new Set((input.dependsOn ?? []).filter(Boolean)));
    const primaryParent = input.parentId
      ? existingNodes.find((n) => n.id === input.parentId)
      : undefined;
    const depNodes = cleanDependsOn
      .map((id) => existingNodes.find((n) => n.id === id))
      .filter((n): n is StoredWorkNode => Boolean(n));
    const siblingCount = input.parentId
      ? existingNodes.filter((n) => getAllParentIds(n).includes(input.parentId!)).length
      : existingNodes.filter((n) => !n.parentId).length;

    let defaultX: number;
    let defaultY: number;
    if (primaryParent) {
      defaultX = primaryParent.posX + 40 + (siblingCount % 2) * 230;
      defaultY = primaryParent.posY + 235 + Math.floor(siblingCount / 2) * 140;
    } else if (depNodes.length > 0) {
      // Place dependent nodes neatly to the right of their latest upstream dependency
      // so the left-to-right flow arrow is immediately readable without manual auto-layout.
      defaultX = Math.max(...depNodes.map((d) => d.posX)) + 360;
      defaultY = Math.round(depNodes.reduce((sum, d) => sum + d.posY, 0) / depNodes.length);
      let safety = 0;
      while (
        safety < 20 &&
        existingNodes.some(
          (n) => Math.abs(n.posX - defaultX) < 240 && Math.abs(n.posY - defaultY) < 180,
        )
      ) {
        defaultY += 220;
        safety++;
      }
    } else {
      defaultX = 100 + (siblingCount % 3) * 340;
      defaultY = 80 + Math.floor(siblingCount / 3) * 240;
    }

    const linkedParents = Array.from(
      new Set((input.linkedParentIds ?? []).filter((id) => id && id !== input.parentId)),
    );

    const ownership = normalizeNodeOwnership({
      ownerMemberIds: input.ownerMemberIds ?? [],
      ...(input.primaryOwnerMemberId !== undefined
        ? { primaryOwnerMemberId: input.primaryOwnerMemberId }
        : {}),
    });

    const node: StoredWorkNode = {
      id: `node_${randomUUID().slice(0, 8)}`,
      projectId: input.projectId,
      title: input.title.trim(),
      description: input.description?.trim() ?? "",
      track: input.track,
      priority:
        input.priority ?? inferPriorityFromText(`${input.title} ${input.description ?? ""}`),
      ...(input.parentId ? { parentId: input.parentId } : {}),
      linkedParentIds: linkedParents,
      promotedToCanvas: Boolean(input.promotedToCanvas),
      groundedInEventIds: input.groundedInEventIds ?? [],
      dependsOn: cleanDependsOn,
      relatedTo: [],
      ...(ownership.primaryOwnerMemberId
        ? { primaryOwnerMemberId: ownership.primaryOwnerMemberId }
        : {}),
      ownerMemberIds: ownership.ownerMemberIds,
      pendingOwnerMemberIds: [],
      groupIds: Array.from(new Set(input.groupIds ?? [])),
      groupVisibility: input.groupVisibility ?? "project",
      ...(input.autonomyOverride ? { autonomyOverride: input.autonomyOverride } : {}),
      artifactRefs: [],
      threadVersion: 1,
      posX: input.posX ?? defaultX,
      posY: input.posY ?? defaultY,
      createdAt: now,
      updatedAt: now,
    };
    this.store.upsertNode(node);
    const primaryActor = resolveNodeAccountability(node).primaryOwnerId ?? "system";
    for (const depId of cleanDependsOn) {
      this.store.insertEdgeOrigin({
        projectId: node.projectId,
        nodeId: node.id,
        depNodeId: depId,
        kind: "blocks",
        originType: "manual",
        createdByMemberId: primaryActor,
        createdAt: now,
      });
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.created", nodeId: node.id },
    });
    return node;
  }


  /**
   * F16: Atomically creates a node and an optional initial Request in one SQLite transaction.
   * If request creation fails, the node write is rolled back cleanly (no orphan shell node).
   */
  createNodeWithInitialRequest(
    nodeInput: Parameters<ProjectNodeService["createNode"]>[0],
    initialRequest?: {
      authorMemberId: string;
      authorAgentId?: string;
      body: string;
      targetMemberIds?: string[];
      intent?: RequestIntent;
      handoffMode?: HandoffTransferMode;
      retainPreviousOwner?: boolean;
      blocking?: boolean;
      requiresBusinessAcceptance?: boolean;
      acceptanceCriteria?: string[];
    },
  ): { node: StoredWorkNode; initialRequest?: ThreadItem } {
    if (!initialRequest || !initialRequest.body.trim()) {
      return { node: this.createNode(nodeInput) };
    }
    return this.store.transaction(() => {
      const node = this.createNode(nodeInput);
      const reqItem = this.host.collab.createRequest({
        nodeId: node.id,
        authorMemberId: initialRequest.authorMemberId,
        ...(initialRequest.authorAgentId ? { authorAgentId: initialRequest.authorAgentId } : {}),
        body: initialRequest.body.trim(),
        targetMemberIds: initialRequest.targetMemberIds ?? [],
        ...(initialRequest.intent ? { intent: initialRequest.intent } : {}),
        ...(initialRequest.handoffMode ? { handoffMode: initialRequest.handoffMode } : {}),
        ...(initialRequest.retainPreviousOwner !== undefined
          ? { retainPreviousOwner: initialRequest.retainPreviousOwner }
          : {}),
        blocking: Boolean(initialRequest.blocking),
        ...(initialRequest.requiresBusinessAcceptance ? { requiresBusinessAcceptance: true } : {}),
        ...(initialRequest.acceptanceCriteria
          ? { acceptanceCriteria: initialRequest.acceptanceCriteria }
          : {}),
      });
      return { node: this.store.getNode(node.id) ?? node, initialRequest: reqItem };
    });
  }


  updateNode(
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
  ): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw new Error(`Node not found: ${nodeId}`);
    const project = this.store.getProject(node.projectId);
    if (patch.ownerMemberIds !== undefined || (patch.primaryOwnerMemberId && patch.primaryOwnerMemberId !== null)) {
      this.host.access.assertMembersInWorkspace(project?.workspaceId ?? "ws_default", [
        ...(patch.ownerMemberIds ?? []),
        ...(patch.primaryOwnerMemberId ? [patch.primaryOwnerMemberId] : []),
      ]);
    }
    this.assertRefsInProject(node.projectId, {
      nodeIds: patch.dependsOn ?? [],
      groupIds: patch.groupIds ?? [],
    });
    let validatedDependsOn: string[] | undefined;
    if (patch.dependsOn !== undefined) {
      if (patch.dependsOn.includes(nodeId)) {
        throw this.host.access.httpError("不能把节点设为自己的前置依赖", 400);
      }
      validatedDependsOn = Array.from(new Set(patch.dependsOn.filter(Boolean)));
      const projectNodes = this.store.listNodes(node.projectId);
      if (wouldCreateDependencyCycle(projectNodes, nodeId, validatedDependsOn)) {
        throw this.host.access.httpError("不能形成循环依赖：所选前置节点已经直接或间接依赖当前节点", 400);
      }
    }
    const now = new Date().toISOString();
    const rawNextOwners =
      patch.ownerMemberIds !== undefined
        ? Array.from(new Set(patch.ownerMemberIds))
        : node.ownerMemberIds;
    const desiredPrimary =
      patch.primaryOwnerMemberId !== undefined
        ? patch.primaryOwnerMemberId
        : node.primaryOwnerMemberId && rawNextOwners.includes(node.primaryOwnerMemberId)
          ? node.primaryOwnerMemberId
          : rawNextOwners.length === 1
            ? rawNextOwners[0]!
            : null;
    const ownership = normalizeNodeOwnership({
      ownerMemberIds: rawNextOwners,
      primaryOwnerMemberId: desiredPrimary,
    });
    const updated: StoredWorkNode = {
      ...node,
      ...(patch.title !== undefined ? { title: patch.title.trim() || node.title } : {}),
      ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.track !== undefined ? { track: patch.track } : {}),
      ownerMemberIds: ownership.ownerMemberIds,
      ...(ownership.primaryOwnerMemberId
        ? { primaryOwnerMemberId: ownership.primaryOwnerMemberId }
        : {}),
      ...(patch.groupIds !== undefined
        ? { groupIds: Array.from(new Set(patch.groupIds)) }
        : {}),
      ...(patch.groupVisibility !== undefined
        ? { groupVisibility: patch.groupVisibility }
        : {}),
      ...(validatedDependsOn !== undefined ? { dependsOn: validatedDependsOn } : {}),
      ...(patch.promotedToCanvas !== undefined
        ? { promotedToCanvas: patch.promotedToCanvas }
        : {}),
      updatedAt: now,
    };
    if (!ownership.primaryOwnerMemberId) {
      delete updated.primaryOwnerMemberId;
    }
    if (patch.autonomyOverride === null) {
      delete updated.autonomyOverride;
    } else if (patch.autonomyOverride !== undefined) {
      updated.autonomyOverride = patch.autonomyOverride;
    }
    this.store.transaction(() => {
      this.store.upsertNode(updated);
      if (validatedDependsOn !== undefined) {
        const prevSet = new Set(node.dependsOn);
        const nextSet = new Set(validatedDependsOn);
        const edgeActor = resolveNodeAccountability(updated).primaryOwnerId ?? "system";
        for (const depId of validatedDependsOn) {
          if (!prevSet.has(depId)) {
            this.store.insertEdgeOrigin({
              projectId: node.projectId,
              nodeId,
              depNodeId: depId,
              kind: "blocks",
              originType: "manual",
              createdByMemberId: edgeActor,
              createdAt: now,
            });
          }
        }
        for (const oldDepId of node.dependsOn) {
          if (!nextSet.has(oldDepId)) {
            this.store.deleteEdgeOrigins({ nodeId, depNodeId: oldDepId, kind: "blocks" });
            this.store.detachDeliveryEdge(node.projectId, nodeId, oldDepId, now);
          }
        }
      }
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.updated", nodeId },
    });
    return updated;
  }


  deleteNode(
    auth: AgentAuthContext,
    nodeId: string,
  ): {
    deletedNodeId: string;
    title: string;
    detachedDownstreamCount: number;
    detachedChildCount: number;
  } {
    this.host.access.assertCanAccessNode(auth, nodeId);
    const node = this.store.getNode(nodeId);
    if (!node) throw this.host.access.httpError(`Node not found: ${nodeId}`, 404);
    const project = this.store.getProject(node.projectId);
    const actor = this.store.getMember(auth.memberId);
    const isAdmin = Boolean(project && actor && isProjectAdmin(project, actor));
    const canDelete =
      node.ownerMemberIds.length === 0 ||
      node.ownerMemberIds.includes(auth.memberId) ||
      isAdmin;
    if (!canDelete) {
      throw this.host.access.httpError("只有节点负责人或管理员可以删除已有负责人的节点", 403);
    }

    // Stop any pending triage timers belonging to this node's requests
    for (const ti of this.store.listThreadItemsForNode(nodeId)) {
      if (ti.request?.requestId) {
        this.host.collab.clearTriageTimer(ti.request.requestId);
      }
    }

    const now = new Date().toISOString();
    const downstreamDepNodeIds: string[] = [];
    const downstreamRelatedNodeIds: string[] = [];
    const detachedPrimaryChildIds: string[] = [];
    const detachedLinkedChildIds: string[] = [];

    this.store.transaction(() => {
      const siblings = this.store.listNodes(node.projectId);
      for (const other of siblings) {
        if (other.id === nodeId) continue;
        let changed = false;
        let nextDependsOn = other.dependsOn;
        if (other.dependsOn.includes(nodeId)) {
          downstreamDepNodeIds.push(other.id);
          nextDependsOn = other.dependsOn.filter((id) => id !== nodeId);
          changed = true;
        }
        let nextRelatedTo = other.relatedTo ?? [];
        if (nextRelatedTo.includes(nodeId)) {
          downstreamRelatedNodeIds.push(other.id);
          nextRelatedTo = nextRelatedTo.filter((id) => id !== nodeId);
          changed = true;
        }
        let nextParentId = other.parentId;
        if (other.parentId === nodeId) {
          detachedPrimaryChildIds.push(other.id);
          nextParentId = undefined;
          changed = true;
        }
        let nextLinked = other.linkedParentIds;
        if (other.linkedParentIds.includes(nodeId)) {
          detachedLinkedChildIds.push(other.id);
          nextLinked = other.linkedParentIds.filter((id) => id !== nodeId);
          changed = true;
        }
        if (changed) {
          const nextOther: StoredWorkNode = {
            ...other,
            dependsOn: nextDependsOn,
            relatedTo: nextRelatedTo,
            linkedParentIds: nextLinked,
            updatedAt: now,
          };
          if (nextParentId) nextOther.parentId = nextParentId;
          else delete nextOther.parentId;
          this.store.upsertNode(nextOther);
        }
      }

      this.store.markNodeDeleted(nodeId, now, {
        downstreamDepNodeIds,
        downstreamRelatedNodeIds,
        detachedPrimaryChildIds,
        detachedLinkedChildIds,
        deletedByMemberId: auth.memberId,
      });
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.deleted", nodeId },
    });

    return {
      deletedNodeId: nodeId,
      title: node.title,
      detachedDownstreamCount: downstreamDepNodeIds.length,
      detachedChildCount: new Set([
        ...detachedPrimaryChildIds,
        ...detachedLinkedChildIds,
      ]).size,
    };
  }


  restoreNode(auth: AgentAuthContext, nodeId: string): StoredWorkNode {
    const deleted = this.store.getDeletedNode(nodeId);
    if (!deleted) throw this.host.access.httpError(`Deleted node not found: ${nodeId}`, 404);
    this.host.access.assertCanAccessProject(auth, deleted.projectId);

    const project = this.store.getProject(deleted.projectId);
    if (!project) throw this.host.access.httpError(`Project not found: ${deleted.projectId}`, 404);
    const actor = this.store.getMember(auth.memberId);
    const activeGroups = this.store.listGroupsForProject(deleted.projectId, false);
    if (
      this.host.access.shouldEnforceVisibility(auth) &&
      !canViewNode({ node: deleted, project, groups: activeGroups, ...(actor ? { viewer: actor } : {}) })
    ) {
      throw this.host.access.httpError("权限不足：无法恢复仅限其他小组成员可见的节点", 403);
    }

    const isAdmin = Boolean(actor && isProjectAdmin(project, actor));
    const canRestore =
      deleted.ownerMemberIds.length === 0 ||
      deleted.ownerMemberIds.includes(auth.memberId) ||
      deleted.deleteUndo?.deletedByMemberId === auth.memberId ||
      isAdmin;
    if (!canRestore) {
      throw this.host.access.httpError("只有原节点负责人、删除者或管理员可以恢复该节点", 403);
    }

    const now = new Date().toISOString();
    const undo = deleted.deleteUndo;
    const restored = this.store.transaction(() => {
      this.store.restoreDeletedNode(nodeId, now);
      const activeIds = new Set(this.store.listNodes(deleted.projectId).map((n) => n.id));
      const cleanNode: StoredWorkNode = {
        ...deleted,
        dependsOn: deleted.dependsOn.filter((id) => id !== nodeId && activeIds.has(id)),
        relatedTo: (deleted.relatedTo ?? []).filter((id) => id !== nodeId && activeIds.has(id)),
        linkedParentIds: deleted.linkedParentIds.filter((id) => id !== nodeId && activeIds.has(id)),
        updatedAt: now,
      };
      delete cleanNode.deletedAt;
      delete cleanNode.deleteUndo;
      if (cleanNode.parentId && !activeIds.has(cleanNode.parentId)) {
        delete cleanNode.parentId;
      }
      this.store.upsertNode(cleanNode);

      if (undo) {
        for (const dsId of undo.downstreamDepNodeIds) {
          const ds = this.store.getNode(dsId);
          if (!ds || ds.dependsOn.includes(nodeId)) continue;
          const allNow = this.store.listNodes(deleted.projectId);
          const candidateDeps = [...ds.dependsOn, nodeId];
          if (!wouldCreateDependencyCycle(allNow, dsId, candidateDeps)) {
            this.store.upsertNode({ ...ds, dependsOn: candidateDeps, updatedAt: now });
          }
        }
        for (const relId of undo.downstreamRelatedNodeIds ?? []) {
          const relNode = this.store.getNode(relId);
          if (!relNode || (relNode.relatedTo ?? []).includes(nodeId)) continue;
          this.store.upsertNode({
            ...relNode,
            relatedTo: [...(relNode.relatedTo ?? []), nodeId],
            updatedAt: now,
          });
        }
        for (const cid of undo.detachedPrimaryChildIds) {
          const child = this.store.getNode(cid);
          if (!child || child.parentId) continue;
          this.store.upsertNode({ ...child, parentId: nodeId, updatedAt: now });
        }
        for (const cid of undo.detachedLinkedChildIds) {
          const child = this.store.getNode(cid);
          if (!child || child.linkedParentIds.includes(nodeId)) continue;
          this.store.upsertNode({
            ...child,
            linkedParentIds: [...child.linkedParentIds, nodeId],
            updatedAt: now,
          });
        }
      }
      return this.store.getNode(nodeId) ?? cleanNode;
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: deleted.projectId,
      data: { reason: "node.restored", nodeId },
    });
    return restored;
  }


  assignNode(input: {
    nodeId: string;
    memberIds: string[];
    actorMemberId: string;
    mode: "assign" | "claim" | "takeover" | "triage";
  }): { node: StoredWorkNode; triageOutcome?: ReturnType<CollaborationService["finalizeTriage"]> } {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw new Error(`Node not found: ${input.nodeId}`);
    const project = this.store.getProject(node.projectId);
    const wsId = project?.workspaceId ?? this.host.access.resolveWorkspaceIdForMember(input.actorMemberId);
    this.host.access.assertMembersInWorkspace(wsId, input.memberIds);
    const now = new Date().toISOString();
    const members = this.store.listMembersForWorkspace(wsId);
    const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? id;

    if (input.mode === "triage") {
      const updated: StoredWorkNode = {
        ...node,
        ownerMemberIds: [],
        updatedAt: now,
      };
      delete updated.primaryOwnerMemberId;
      this.store.upsertNode(updated);
      const reqItem = this.host.collab.createRequest({
        nodeId: node.id,
        authorMemberId: input.actorMemberId,
        body: `待分配：请各 Agent 判断 ${node.title} 应由谁负责（${node.description || node.title}）`,
        targetMemberIds: [],
        intent: "handoff",
        handoffMode: "replace_primary",
        priority: node.priority,
        blocking: false,
        acceptanceCriteria: [],
        autoScheduleTriage: false,
      });
      const triageOutcome = this.host.collab.simulateMultiAgentTriage(reqItem.request!.requestId);
      const refreshed = this.store.getNode(node.id) ?? updated;
      return { node: refreshed, triageOutcome };
    }

    const originalOwnerIds = [...node.ownerMemberIds];
    const finalOwners =
      input.mode === "claim"
        ? Array.from(new Set([...node.ownerMemberIds, input.actorMemberId, ...input.memberIds]))
        : input.mode === "takeover"
          ? [input.actorMemberId]
          : Array.from(new Set(input.memberIds));

    const prevPending = node.pendingOwnerMemberIds ?? [];
    const claimedFromPending = prevPending.filter((id) => finalOwners.includes(id));
    const nextPending = prevPending.filter((id) => !finalOwners.includes(id));

    const nextPrimaryCandidate =
      input.mode === "takeover"
        ? input.actorMemberId
        : input.mode === "claim"
          ? node.primaryOwnerMemberId && finalOwners.includes(node.primaryOwnerMemberId)
            ? node.primaryOwnerMemberId
            : node.ownerMemberIds.length === 0
              ? input.actorMemberId
              : null
          : node.primaryOwnerMemberId && finalOwners.includes(node.primaryOwnerMemberId)
            ? node.primaryOwnerMemberId
            : finalOwners.length === 1
              ? finalOwners[0]!
              : null;
    const ownership = normalizeNodeOwnership({
      ownerMemberIds: finalOwners,
      primaryOwnerMemberId: nextPrimaryCandidate,
    });

    const updated: StoredWorkNode = {
      ...node,
      ownerMemberIds: ownership.ownerMemberIds,
      ...(ownership.primaryOwnerMemberId
        ? { primaryOwnerMemberId: ownership.primaryOwnerMemberId }
        : {}),
      pendingOwnerMemberIds: nextPending,
      updatedAt: now,
    };
    if (!ownership.primaryOwnerMemberId) {
      delete updated.primaryOwnerMemberId;
    }
    this.store.upsertNode(updated);

    for (const claimedId of claimedFromPending) {
      const createdMs = Date.parse(node.createdAt);
      const hoursToClaim = Number.isFinite(createdMs)
        ? Math.max(0, Math.round(((Date.now() - createdMs) / 3_600_000) * 100) / 100)
        : 0;
      this.store.insertGraphMetricEvent({
        projectId: node.projectId,
        ...(node.createdByChangeSetId ? { changeSetId: node.createdByChangeSetId } : {}),
        event: "pending_owner_claimed",
        opCount: 1,
        editedOpCount: 0,
        actorMemberId: claimedId,
        detail: { nodeId: node.id, hoursToClaim, via: input.mode },
        createdAt: now,
      });
    }

    // Resolve any open elicitation on this node if someone explicitly claimed/assigned it.
    if (finalOwners.length > 0) {
      const openElicitations = this.store
        .listElicitationsForProject(node.projectId)
        .filter((e) => e.nodeId === node.id && e.status === "open");
      for (const el of openElicitations) {
        this.host.collab.clearTriageTimer(el.requestId);
        this.store.upsertElicitation({
          ...el,
          status: "resolved",
          resolvedByMemberId: input.actorMemberId,
        });
        this.host.graph.setRequestStatus(el.requestId, "assigned", finalOwners, input.actorMemberId, {
          originalNodeOwnerIds: originalOwnerIds,
        });
      }
    }

    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      kind: "claim",
      visibility: "public",
      authorMemberId: input.actorMemberId,
      approvedByOwner: true,
      body:
        input.mode === "claim"
          ? `${nameOf(input.actorMemberId)} 加入负责 ${node.title}`
          : input.mode === "takeover"
            ? `${nameOf(input.actorMemberId)} 接手了 ${node.title}`
            : finalOwners.length === 0
              ? `${nameOf(input.actorMemberId)} 清空了 ${node.title} 的负责人`
              : `${nameOf(input.actorMemberId)} 将 ${node.title} 分派给 ${finalOwners.map(nameOf).join("、")}`,
      chainDepth: 0,
      idempotencyKey: `assign_${node.id}_${finalOwners.join("_")}_${Date.now()}`,
      claim: {
        requestId: `node_assign_${node.id}`,
        claimedByMemberId: finalOwners[0] ?? input.actorMemberId,
      },
      createdAt: now,
    });
    this.store.bumpThreadVersion(node.id, now);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: `node.${input.mode}`, nodeId: node.id, owners: finalOwners },
    });
    return { node: updated };
  }


  linkSharedSubNode(input: {
    subNodeId: string;
    targetParentId: string;
    actorMemberId: string;
  }): StoredWorkNode {
    const subNode = this.store.getNode(input.subNodeId);
    const targetParent = this.store.getNode(input.targetParentId);
    if (!subNode) throw new Error(`Sub-node not found: ${input.subNodeId}`);
    if (!targetParent) throw new Error(`Target parent not found: ${input.targetParentId}`);
    if (subNode.projectId !== targetParent.projectId) {
      throw new Error("不能跨项目挂载子项");
    }

    const allNodes = this.store.listNodes(subNode.projectId);
    const existingParents = getAllParentIds(subNode);
    if (existingParents.includes(targetParent.id)) {
      const err = new Error(
        `${subNode.title} 已挂在 ${targetParent.title} 下`,
      ) as Error & { statusCode?: number };
      err.statusCode = 409;
      throw err;
    }

    if (wouldCreateParentCycle(allNodes, subNode.id, targetParent.id)) {
      const err = new Error(
        `不能把 ${subNode.title} 挂到 ${targetParent.title} 下，会形成循环`,
      ) as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }

    const now = new Date().toISOString();
    const updated: StoredWorkNode = {
      ...subNode,
      ...(subNode.parentId
        ? { linkedParentIds: Array.from(new Set([...subNode.linkedParentIds, targetParent.id])) }
        : { parentId: targetParent.id }),
      updatedAt: now,
    };
    this.store.upsertNode(updated);

    const members = this.store.listMembers();
    const actorName =
      members.find((m) => m.id === input.actorMemberId)?.displayName ?? input.actorMemberId;
    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: targetParent.id,
      kind: "comment",
      visibility: "public",
      authorMemberId: input.actorMemberId,
      approvedByOwner: true,
      body: `${actorName} 将 ${subNode.title} 关联为本节点的共享子项`,
      chainDepth: 0,
      idempotencyKey: `link_${subNode.id}_${targetParent.id}_${Date.now()}`,
      createdAt: now,
    });
    this.store.bumpThreadVersion(targetParent.id, now);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: subNode.projectId,
      data: { reason: "subnode.linked", subNodeId: subNode.id, targetParentId: targetParent.id },
    });
    return updated;
  }


  unlinkSharedSubNode(input: {
    subNodeId: string;
    targetParentId: string;
  }): StoredWorkNode {
    const subNode = this.store.getNode(input.subNodeId);
    if (!subNode) throw new Error(`Sub-node not found: ${input.subNodeId}`);
    const now = new Date().toISOString();
    const remainingLinked = subNode.linkedParentIds.filter((id) => id !== input.targetParentId);
    let nextParentId = subNode.parentId;
    if (nextParentId === input.targetParentId) {
      nextParentId = remainingLinked.shift();
    }
    const updated: StoredWorkNode = {
      ...subNode,
      linkedParentIds: remainingLinked,
      updatedAt: now,
    };
    if (nextParentId) {
      updated.parentId = nextParentId;
    } else {
      delete updated.parentId;
    }
    this.store.upsertNode(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: subNode.projectId,
      data: { reason: "subnode.unlinked", subNodeId: subNode.id, targetParentId: input.targetParentId },
    });
    return updated;
  }


  autoLayoutProject(projectId: string): StoredWorkNode[] {
    const nodes = this.store.listNodes(projectId);
    const rootNodes = nodes.filter((n) => !n.parentId);
    const childNodes = nodes.filter((n) => Boolean(n.parentId));
    const rootById = new Map(rootNodes.map((n) => [n.id, n]));

    // Compute longest-path topological column for each root node
    const depthCache = new Map<string, number>();
    const visiting = new Set<string>();
    const computeCol = (id: string): number => {
      if (depthCache.has(id)) return depthCache.get(id)!;
      if (visiting.has(id)) return 0;
      const n = rootById.get(id);
      if (!n || n.dependsOn.length === 0) {
        depthCache.set(id, 0);
        return 0;
      }
      visiting.add(id);
      let col = 0;
      for (const dep of n.dependsOn) {
        if (rootById.has(dep)) {
          col = Math.max(col, computeCol(dep) + 1);
        }
      }
      visiting.delete(id);
      depthCache.set(id, col);
      return col;
    };

    const byCol = new Map<number, StoredWorkNode[]>();
    for (const rn of rootNodes) {
      const col = computeCol(rn.id);
      const list = byCol.get(col) ?? [];
      list.push(rn);
      byCol.set(col, list);
    }

    const posById = new Map<string, { x: number; y: number }>();

    // Count direct children per root so stacked roots never collide with child satellites.
    const childCountByRoot = new Map<string, number>();
    for (const cn of childNodes) {
      const parents = getAllParentIds(cn).filter((pid) => rootById.has(pid));
      if (parents.length === 1) {
        const pid = parents[0]!;
        childCountByRoot.set(pid, (childCountByRoot.get(pid) ?? 0) + 1);
      }
    }

    for (const [col, list] of Array.from(byCol.entries()).sort((a, b) => a[0] - b[0])) {
      const rowHeights = list.map((rn) => {
        const cc = childCountByRoot.get(rn.id) ?? 0;
        const childRows = cc > 0 ? Math.ceil(cc / 2) : 0;
        return 260 + childRows * 145 + (childRows > 0 ? 110 : 70);
      });
      const totalHeight = rowHeights.reduce((sum, h) => sum + h, 0);
      let cursorY = Math.max(20, 320 - totalHeight / 2);
      list.forEach((rn, idx) => {
        const x = 36 + col * 420;
        const y = Math.round(cursorY);
        posById.set(rn.id, { x, y });
        // S24: layout is cosmetic -> keep updatedAt so "stale >48h" filters stay meaningful.
        this.store.upsertNode({ ...rn, posX: x, posY: y });
        cursorY += rowHeights[idx] ?? 330;
      });
    }

    // Orbit child / shared sub-nodes neatly below their parent(s) with guaranteed clearance.
    const childSlotByAnchor = new Map<string, number>();
    for (const cn of childNodes) {
      const parents = getAllParentIds(cn)
        .map((pid) => posById.get(pid))
        .filter((p): p is { x: number; y: number } => Boolean(p));
      if (parents.length === 0) continue;

      const avgX = parents.reduce((s, p) => s + p.x, 0) / parents.length;
      const avgY = parents.reduce((s, p) => s + p.y, 0) / parents.length;
      const anchorKey = `${Math.round(avgX / 120)}_${Math.round(avgY / 120)}`;
      const slot = childSlotByAnchor.get(anchorKey) ?? 0;
      childSlotByAnchor.set(anchorKey, slot + 1);

      const x =
        parents.length >= 2
          ? Math.round(avgX + 24)
          : Math.round(avgX + 16 + (slot % 2) * 248);
      const y =
        parents.length >= 2
          ? Math.round(avgY + 95 + slot * 140)
          : Math.round(avgY + 285 + Math.floor(slot / 2) * 140);
      posById.set(cn.id, { x, y });
      this.store.upsertNode({ ...cn, posX: x, posY: y });
    }

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "project.auto_layout" },
    });
    return this.store.listNodes(projectId);
  }


  addNodeDependency(nodeId: string, depNodeId: string, actorMemberId = "system"): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw this.host.access.httpError(`Node not found: ${nodeId}`, 404);
    const dep = this.store.getNode(depNodeId);
    if (!dep || dep.projectId !== node.projectId) {
      throw this.host.access.httpError("前置节点不存在或不在同一项目中", 400);
    }
    if (depNodeId === nodeId) {
      throw this.host.access.httpError("不能把节点设为自己的前置依赖", 400);
    }
    if (node.dependsOn.includes(depNodeId)) {
      return node;
    }
    const nextDeps = [...node.dependsOn, depNodeId];
    const allNodes = this.store.listNodes(node.projectId);
    if (wouldCreateDependencyCycle(allNodes, nodeId, nextDeps)) {
      throw this.host.access.httpError("不能形成循环依赖：目标前置节点已在当前节点的下游", 400);
    }
    const updated = this.store.transaction(() => {
      this.host.graph.addEdgeInternal({
        nodeId,
        depNodeId,
        kind: "blocks",
        originType: "manual",
        actorMemberId,
      });
      return this.store.getNode(nodeId)!;
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.dependency_added", nodeId, depNodeId },
    });
    return updated;
  }


  removeNodeDependency(nodeId: string, depNodeId: string, actorMemberId = "system"): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw this.host.access.httpError(`Node not found: ${nodeId}`, 404);
    if (!node.dependsOn.includes(depNodeId)) {
      return node;
    }
    const updated = this.store.transaction(() => {
      this.host.graph.removeEdgeInternal({
        nodeId,
        depNodeId,
        kind: "blocks",
        actorMemberId,
      });
      return this.store.getNode(nodeId)!;
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.dependency_removed", nodeId, depNodeId },
    });
    return updated;
  }


  batchUpdateNodePositions(
    projectId: string,
    positions: Array<{ nodeId: string; posX: number; posY: number }>,
  ): StoredWorkNode[] {
    const updated: StoredWorkNode[] = [];
    this.store.transaction(() => {
      for (const item of positions) {
        if (!Number.isFinite(item.posX) || !Number.isFinite(item.posY)) {
          throw this.host.access.httpError("posX / posY 必须是有效数值", 400);
        }
        const node = this.store.getNode(item.nodeId);
        if (!node || node.projectId !== projectId) continue;
        const next: StoredWorkNode = { ...node, posX: item.posX, posY: item.posY };
        this.store.upsertNode(next);
        updated.push(next);
      }
    });
    return updated;
  }


  resolveRequest(input: {
    requestId: string;
    actorMemberId: string;
    replyBody?: string;
    marksNodeComplete?: boolean;
  }): { requestItem: ThreadItem; replyItem?: ThreadItem } {
    const reqItem = this.store.findRequestThreadItem(input.requestId);
    if (!reqItem || !reqItem.request) {
      throw this.host.access.httpError(`请求不存在：${input.requestId}`, 404);
    }
    const node = this.store.getNode(reqItem.nodeId);
    if (!node) {
      throw this.host.access.httpError("关联节点不存在", 404);
    }
    const now = new Date().toISOString();
    if (reqItem.request.intent === "handoff" && reqItem.request.status !== "resolved") {
      throw this.host.access.httpError("该请求是接手邀请，请使用“接受接手 / 拒绝 / 撤回”操作处理", 409);
    }
    if (reqItem.request.requiresBusinessAcceptance && reqItem.request.status !== "resolved") {
      throw this.host.access.httpError("该请求需要业务验收，请先在关联节点完成验收", 409);
    }
    const trimmedReply = input.replyBody?.trim() ?? "";

    const replyItem = this.store.transaction(() => {
      this.host.graph.setRequestStatus(input.requestId, "resolved", undefined, input.actorMemberId);
      this.host.collab.clearTriageTimer(input.requestId);
      const openEl = this.store
        .listElicitationsForProject(node.projectId)
        .find((e) => e.requestId === input.requestId && e.status === "open");
      if (openEl) {
        this.store.upsertElicitation({
          ...openEl,
          status: "resolved",
          resolvedByMemberId: input.actorMemberId,
        });
      }
      // If a materialized node M exists for this request and actor was pending owner, promote actor.
      const materialized = this.store
        .listNodes(node.projectId)
        .find((n) => n.originRequestId === input.requestId);
      if (materialized) {
        this.host.graph.promotePendingOwnerInternal(materialized.id, input.actorMemberId, "request_reply");
      }
      let createdReply: ThreadItem | undefined;
      if (trimmedReply.length > 0 || input.marksNodeComplete) {
        createdReply = {
          id: `ti_${randomUUID().slice(0, 8)}`,
          nodeId: node.id,
          kind: "reply",
          visibility: "public",
          authorMemberId: input.actorMemberId,
          approvedByOwner: true,
          body: trimmedReply || "已处理并标记完成",
          chainDepth: 0,
          idempotencyKey: `human_resolve_${input.requestId}_${Date.now()}`,
          reply: {
            inReplyToRequestId: input.requestId,
            ...(input.marksNodeComplete ? { marksNodeComplete: true, completionPercent: 100 } : {}),
            evidence: [],
          },
          createdAt: now,
        };
        this.store.insertThreadItem(createdReply);
      }
      this.store.bumpThreadVersion(node.id, now);
      if (input.marksNodeComplete) {
        this.host.graph.onOriginRequestNodeCompleted(node.id, input.actorMemberId);
      }
      return createdReply;
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "request.resolved", nodeId: node.id, requestId: input.requestId },
    });
    const refreshed = this.store.findRequestThreadItem(input.requestId) ?? reqItem;
    return { requestItem: refreshed, ...(replyItem ? { replyItem } : {}) };
  }


  updateNodePosition(nodeId: string, posX: number, posY: number): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw new Error(`Node not found: ${nodeId}`);
    if (!Number.isFinite(posX) || !Number.isFinite(posY)) {
      throw this.host.access.httpError("posX / posY 必须是有效数值", 400);
    }
    // S24: dragging a card is cosmetic -> do NOT bump updatedAt.
    const updated: StoredWorkNode = {
      ...node,
      posX,
      posY,
    };
    this.store.upsertNode(updated);
    return updated;
  }


  setManualStatusOverride(
    nodeId: string,
    memberId: string,
    status: InferredNodeStatus | null,
    reason?: string,
  ): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw new Error(`Node not found: ${nodeId}`);
    if (status === "completed") {
      const origin = node.originRequestId ? this.store.findRequestThreadItem(node.originRequestId) : undefined;
      const requests = this.store.listThreadItemsForNode(nodeId);
      if (origin) requests.push(origin);
      if (requests.some(item => item.request?.requiresBusinessAcceptance && item.request.status !== "resolved")) {
        throw this.host.access.httpError("此节点仍有待验收的业务请求，请先完成逐项验收", 409);
      }
    }
    const now = new Date().toISOString();
    const updated: StoredWorkNode = {
      ...node,
      updatedAt: now,
    };
    if (status === null) {
      delete updated.manualStatusOverride;
    } else {
      updated.manualStatusOverride = {
        status,
        reason: reason?.trim() || "人工手动纠偏",
        overriddenByMemberId: memberId,
        overriddenAt: now,
      };
    }
    this.store.upsertNode(updated);
    if (status === "completed") {
      this.host.graph.onOriginRequestNodeCompleted(nodeId, memberId);
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.status_override", nodeId },
    });
    return updated;
  }


  upsertMember(member: Member): Member {
    this.store.upsertMember(member);
    this.realtime.broadcast({
      event: "snapshot.changed",
      data: { reason: "member.updated", memberId: member.id },
    });
    return member;
  }


  registerAgent(input: {
    id?: string;
    name: string;
    ownerMemberId: string;
    kind: StoredAgentIdentity["kind"];
    transport: StoredAgentIdentity["transport"];
    autonomyCap?: AutonomyLevel;
    presence?: StoredAgentIdentity["presence"];
    scopes?: AgentScope[];
    allowedProjectIds?: string[];
    webhookUrl?: string;
    webhookSecret?: string;
    reuseExisting?: boolean;
  }): StoredAgentIdentity {
    let existing = input.id ? this.store.getAgent(input.id) : undefined;
    if (!existing && input.reuseExisting) {
      existing = this.store
        .listAgents()
        .find(
          (a) =>
            a.ownerMemberId === input.ownerMemberId &&
            a.kind === input.kind &&
            a.transport === input.transport &&
            !a.revokedAt,
        );
    }
    if (input.webhookUrl && input.webhookUrl.trim()) {
      const urlError = validateWebhookUrl(input.webhookUrl, this.host.access.webhookPolicy());
      if (urlError) throw this.host.access.httpError(urlError, 400);
    }
    // S2: re-registering an existing id can never transfer ownership.
    if (existing && existing.ownerMemberId !== input.ownerMemberId) {
      throw this.host.access.httpError("权限不足：不能接管或转移其他成员名下的 Agent", 403);
    }
    const now = new Date().toISOString();
    const freshToken = existing
      ? undefined
      : `rossy_tok_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const agent: StoredAgentIdentity = {
      id: existing?.id ?? input.id ?? `ag_${input.kind}_${randomUUID().slice(0, 6)}`,
      name: input.name.trim(),
      ownerMemberId: existing?.ownerMemberId ?? input.ownerMemberId,
      kind: input.kind,
      transport: input.transport,
      autonomyCap: input.autonomyCap ?? existing?.autonomyCap ?? "L3_AUTONOMOUS",
      presence: input.presence ?? "online",
      scopes: input.scopes ?? existing?.scopes ?? [...DEFAULT_AGENT_SCOPES],
      allowedProjectIds: input.allowedProjectIds ?? existing?.allowedProjectIds ?? [],
      tokenIssuedAt: existing?.tokenIssuedAt ?? now,
      ...(input.webhookUrl
        ? { webhookUrl: input.webhookUrl.trim() }
        : existing?.webhookUrl
          ? { webhookUrl: existing.webhookUrl }
          : {}),
      ...(input.webhookSecret
        ? { webhookSecret: input.webhookSecret.trim() }
        : existing?.webhookSecret
          ? { webhookSecret: existing.webhookSecret }
          : {}),
      // Re-registration must not silently un-revoke a revoked token.
      ...(existing?.revokedAt ? { revokedAt: existing.revokedAt } : {}),
      tokenHash: freshToken ? hashAgentToken(freshToken) : (existing?.tokenHash ?? ""),
      ...(freshToken ? { token: freshToken } : {}),
      ...(existing?.lastHeartbeatAt ? { lastHeartbeatAt: existing.lastHeartbeatAt } : {}),
      ...(existing?.pluginVersion ? { pluginVersion: existing.pluginVersion } : {}),
    };
    this.store.upsertAgent(agent);
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: this.host.access.resolveWorkspaceIdForMember(agent.ownerMemberId),
      data: { reason: "agent.registered", agentId: agent.id },
    });
    return agent;
  }


  updateAgentPermissions(
    agentId: string,
    patch: {
      scopes?: AgentScope[];
      allowedProjectIds?: string[];
      autonomyCap?: AutonomyLevel;
      federatedReviewEnabled?: boolean;
    },
  ): Omit<StoredAgentIdentity, "token" | "tokenHash" | "webhookSecret"> {
    const existing = this.store.getAgent(agentId);
    if (!existing) throw new Error(`Agent not found: ${agentId}`);
    const updated: StoredAgentIdentity = {
      ...existing,
      ...(patch.scopes ? { scopes: Array.from(new Set(patch.scopes)) } : {}),
      ...(patch.allowedProjectIds
        ? { allowedProjectIds: Array.from(new Set(patch.allowedProjectIds)) }
        : {}),
      ...(patch.autonomyCap ? { autonomyCap: patch.autonomyCap } : {}),
      ...(typeof patch.federatedReviewEnabled === "boolean"
        ? { federatedReviewEnabled: patch.federatedReviewEnabled }
        : {}),
    };
    this.store.upsertAgent(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: this.host.access.resolveWorkspaceIdForMember(existing.ownerMemberId),
      data: { reason: "agent.permissions_updated", agentId },
    });
    return this.host.access.sanitizeAgent(updated);
  }


  rotateAgentToken(agentId: string): {
    agent: Omit<StoredAgentIdentity, "token" | "tokenHash" | "webhookSecret">;
    token: string;
  } {
    const existing = this.store.getAgent(agentId);
    if (!existing) throw new Error(`Agent not found: ${agentId}`);
    const now = new Date().toISOString();
    const freshToken = `rossy_tok_${randomUUID().replace(/-/g, "").slice(0, 22)}`;
    const updated: StoredAgentIdentity = {
      ...existing,
      token: freshToken,
      tokenHash: hashAgentToken(freshToken),
      tokenIssuedAt: now,
      presence: existing.lastHeartbeatAt ? "online" : "offline",
      ...(existing.lastHeartbeatAt ? { lastHeartbeatAt: existing.lastHeartbeatAt } : {}),
      ...(existing.pluginVersion ? { pluginVersion: existing.pluginVersion } : {}),
    };
    delete updated.revokedAt;
    this.store.upsertAgent(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: this.host.access.resolveWorkspaceIdForMember(existing.ownerMemberId),
      data: { reason: "agent.token_rotated", agentId },
    });
    return { agent: this.host.access.sanitizeAgent(updated), token: freshToken };
  }


  revokeAgentToken(agentId: string): Omit<StoredAgentIdentity, "token" | "tokenHash" | "webhookSecret"> {
    const existing = this.store.getAgent(agentId);
    if (!existing) throw new Error(`Agent not found: ${agentId}`);
    const updated: StoredAgentIdentity = {
      ...existing,
      revokedAt: new Date().toISOString(),
      presence: "offline",
    };
    this.store.upsertAgent(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: this.host.access.resolveWorkspaceIdForMember(existing.ownerMemberId),
      data: { reason: "agent.revoked", agentId },
    });
    return this.host.access.sanitizeAgent(updated);
  }


  restoreAgentToken(agentId: string): {
    agent: Omit<StoredAgentIdentity, "token" | "tokenHash" | "webhookSecret">;
    token: string;
  } {
    return this.rotateAgentToken(agentId);
  }


  /**
   * Records a genuine authenticated MCP/REST call from an Agent token.
   * Throttles redundant SQLite writes within 15s and emits a single SSE update
   * when an agent transitions from unconfigured/standby into active.
   */
  recordAgentHeartbeat(agent: StoredAgentIdentity, pluginVersion?: string): void {
    if (agent.revokedAt) return;
    const nowMs = Date.now();
    const lastMemo = this.agentHeartbeatTouchMs.get(agent.id) ?? 0;
    const prevMs = agent.lastHeartbeatAt ? Date.parse(agent.lastHeartbeatAt) : NaN;
    const wasInactive = !Number.isFinite(prevMs) || nowMs - prevMs >= 15 * 60_000;
    const cleanVer = pluginVersion?.trim() ? pluginVersion.trim().slice(0, 32) : undefined;
    const versionChanged = Boolean(cleanVer && cleanVer !== agent.pluginVersion);
    if (!wasInactive && !versionChanged && nowMs - lastMemo < 15_000) return;

    this.agentHeartbeatTouchMs.set(agent.id, nowMs);
    this.store.touchAgentHeartbeat(agent.id, new Date(nowMs).toISOString(), cleanVer);
    if (wasInactive || versionChanged) {
      this.realtime.broadcast({
        event: "snapshot.changed",
        workspaceId: this.host.access.resolveWorkspaceIdForMember(agent.ownerMemberId),
        data: { reason: "agent.heartbeat", agentId: agent.id },
      });
    }
  }


  listAuditLogs(
    options: {
      agentId?: string;
      status?: McpAuditStatus;
      limit?: number;
      memberId?: string;
      workspaceId?: string;
    } = {},
  ) {
    if (options.workspaceId && !options.memberId) {
      const memberIds = this.store.listMembersForWorkspace(options.workspaceId).map((m) => m.id);
      return this.store.listAuditLogs({
        ...(options.agentId ? { agentId: options.agentId } : {}),
        ...(options.status ? { status: options.status } : {}),
        ...(options.limit !== undefined ? { limit: options.limit } : {}),
        memberIds,
      });
    }
    return this.store.listAuditLogs(options);
  }


  // ---- Agent Execution Runs (Wave 2 Dual-Track Execution Loop) ----

  createAgentRun(input: {
    nodeId: string;
    memberId: string;
    agentId?: string;
    agentKind: AgentKind;
    mode: AgentExecutionMode;
    prompt: string;
    repoPath?: string;
    branch?: string;
    worktreePath?: string;
    runnerCli?: string;
  }): AgentExecutionRun {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw this.host.access.httpError("节点不存在", 404);
    const now = new Date().toISOString();
    const run: AgentExecutionRun = {
      id: `run_${randomUUID().slice(0, 8)}`,
      projectId: node.projectId,
      nodeId: node.id,
      memberId: input.memberId,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      agentKind: input.agentKind,
      mode: input.mode,
      status: "running",
      prompt: input.prompt.trim() || node.title,
      ...(input.repoPath ? { repoPath: input.repoPath } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.worktreePath ? { worktreePath: input.worktreePath } : {}),
      ...(input.runnerCli ? { runnerCli: input.runnerCli } : {}),
      logTail: "",
      startedAt: now,
      updatedAt: now,
    };
    this.store.upsertAgentRun(run);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "run.started", nodeId: node.id, runId: run.id },
    });
    return run;
  }


  updateAgentRun(
    runId: string,
    actorMemberId: string,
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
  ): AgentExecutionRun {
    const existing = this.store.getAgentRun(runId);
    if (!existing) throw this.host.access.httpError("执行记录不存在", 404);
    if (this.host.authMode === "strict" && existing.memberId !== actorMemberId) {
      throw this.host.access.httpError("权限不足：仅发起人可更新该执行会话", 403);
    }
    const now = new Date().toISOString();
    const nextStatus = patch.status ?? existing.status;
    const isTerminal =
      nextStatus === "completed" || nextStatus === "failed" || nextStatus === "cancelled";
    const nextLog =
      patch.logTail !== undefined
        ? patch.logTail.slice(-8000)
        : existing.logTail;
    const updated: AgentExecutionRun = {
      ...existing,
      status: nextStatus,
      logTail: nextLog,
      ...(patch.branch !== undefined ? { branch: patch.branch } : {}),
      ...(patch.worktreePath !== undefined ? { worktreePath: patch.worktreePath } : {}),
      ...(patch.runnerCli !== undefined ? { runnerCli: patch.runnerCli } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      ...(patch.prUrl !== undefined ? { prUrl: patch.prUrl } : {}),
      ...(patch.artifactId !== undefined ? { artifactId: patch.artifactId } : {}),
      ...(isTerminal && !existing.finishedAt ? { finishedAt: now } : {}),
      updatedAt: now,
    };
    this.store.upsertAgentRun(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: existing.projectId,
      data: { reason: "run.updated", nodeId: existing.nodeId, runId: existing.id, status: nextStatus },
    });
    return updated;
  }


  listAgentRunsForNode(nodeId: string): AgentExecutionRun[] {
    return this.store.listAgentRunsForNode(nodeId);
  }


  // ---- Project Peer Collaboration Groups (Flat Peer Membership, Admin Oversight) ----

  createPeerGroup(
    actorMemberId: string,
    input: {
      projectId: string;
      name: string;
      description?: string;
      color?: GroupColor;
      memberIds?: string[];
    },
  ): ProjectGroup {
    const project = this.store.getProject(input.projectId);
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    const actor = this.store.getMember(actorMemberId);
    if (actor && !canViewProject(project, actor)) {
      throw this.host.access.httpError("你尚未加入此项目，无法创建协作小组", 403);
    }
    const name = input.name.trim();
    if (!name) throw this.host.access.httpError("小组名称不能为空", 400);

    const existing = this.store
      .listGroupsForProject(input.projectId, false)
      .find((g) => g.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      throw this.host.access.httpError(`小组 ${name} 已存在`, 409);
    }

    const palette: GroupColor[] = ["terracotta", "sage", "ochre", "slate", "plum", "stone"];
    const activeCount = this.store.listGroupsForProject(input.projectId, false).length;
    const now = new Date().toISOString();
    const memberIds = Array.from(
      new Set([actorMemberId, ...(input.memberIds ?? [])].filter(Boolean)),
    );
    this.host.access.assertMembersInWorkspace(project.workspaceId ?? "ws_default", memberIds);

    const group: ProjectGroup = {
      id: `grp_${randomUUID().slice(0, 8)}`,
      projectId: input.projectId,
      name,
      description: input.description?.trim() ?? "",
      color: input.color ?? palette[activeCount % palette.length]!,
      memberIds,
      createdByMemberId: actorMemberId,
      createdAt: now,
      updatedAt: now,
    };
    this.store.upsertGroup(group);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: input.projectId,
      data: { reason: "group.created", groupId: group.id },
    });
    return group;
  }


  updatePeerGroup(
    actorMemberId: string,
    groupId: string,
    patch: {
      name?: string;
      description?: string;
      color?: GroupColor;
      memberIds?: string[];
    },
  ): ProjectGroup {
    const group = this.store.getGroup(groupId);
    if (!group) throw this.host.access.httpError("协作小组不存在", 404);
    const project = this.store.getProject(group.projectId);
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    const actor = this.store.getMember(actorMemberId);
    if (!canEditPeerGroup(group, project, actor)) {
      throw this.host.access.httpError("仅小组成员或项目管理员可编辑小组信息", 403);
    }
    if (patch.memberIds !== undefined) {
      this.host.access.assertMembersInWorkspace(project.workspaceId ?? "ws_default", patch.memberIds);
    }
    const updated: ProjectGroup = {
      ...group,
      ...(patch.name?.trim() ? { name: patch.name.trim() } : {}),
      ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
      ...(patch.color ? { color: patch.color } : {}),
      ...(patch.memberIds !== undefined
        ? { memberIds: Array.from(new Set(patch.memberIds)) }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    this.store.upsertGroup(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: group.projectId,
      data: { reason: "group.updated", groupId: group.id },
    });
    return updated;
  }


  joinOrLeavePeerGroup(
    actorMemberId: string,
    groupId: string,
    mode: "join" | "leave",
  ): ProjectGroup {
    const group = this.store.getGroup(groupId);
    if (!group) throw this.host.access.httpError("协作小组不存在", 404);
    const project = this.store.getProject(group.projectId);
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    const actor = this.store.getMember(actorMemberId);
    if (actor && !canViewProject(project, actor)) {
      throw this.host.access.httpError("你尚未加入此项目", 403);
    }
    const nextMembers =
      mode === "join"
        ? Array.from(new Set([...group.memberIds, actorMemberId]))
        : group.memberIds.filter((id) => id !== actorMemberId);
    const updated: ProjectGroup = {
      ...group,
      memberIds: nextMembers,
      updatedAt: new Date().toISOString(),
    };
    this.store.upsertGroup(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: group.projectId,
      data: { reason: `group.${mode}`, groupId: group.id, memberId: actorMemberId },
    });
    return updated;
  }


  archivePeerGroup(
    actorMemberId: string,
    groupId: string,
    archive: boolean,
  ): ProjectGroup {
    const group = this.store.getGroup(groupId);
    if (!group) throw this.host.access.httpError("协作小组不存在", 404);
    const project = this.store.getProject(group.projectId);
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    const actor = this.store.getMember(actorMemberId);
    if (!canArchivePeerGroup(group, project, actor)) {
      throw this.host.access.httpError("仅项目管理员、工作空间管理员或小组创建者可归档/恢复小组", 403);
    }
    const now = new Date().toISOString();
    const updated: ProjectGroup = {
      ...group,
      updatedAt: now,
    };
    if (archive) {
      updated.archivedAt = now;
    } else {
      delete updated.archivedAt;
    }
    this.store.upsertGroup(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: group.projectId,
      data: { reason: archive ? "group.archived" : "group.restored", groupId: group.id },
    });
    return updated;
  }


  assignNodeToGroup(input: {
    nodeId: string;
    groupId: string;
    actorMemberId: string;
    triggerTriage?: boolean;
  }): { node: StoredWorkNode; group: ProjectGroup } {
    const node = this.store.getNode(input.nodeId);
    const group = this.store.getGroup(input.groupId);
    if (!node) throw this.host.access.httpError(`Node not found: ${input.nodeId}`, 404);
    if (!group || group.projectId !== node.projectId) {
      throw this.host.access.httpError("协作小组不存在或不属于当前项目", 404);
    }
    const now = new Date().toISOString();
    const nextGroupIds = Array.from(new Set([...node.groupIds, group.id]));
    const updated: StoredWorkNode = {
      ...node,
      groupIds: nextGroupIds,
      updatedAt: now,
    };
    this.store.upsertNode(updated);
    const actorName =
      this.store.getMember(input.actorMemberId)?.displayName ?? input.actorMemberId;
    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      kind: "comment",
      visibility: "public",
      authorMemberId: input.actorMemberId,
      approvedByOwner: true,
      body: `${actorName} 将本节点加入小组 ${group.name}`,
      chainDepth: 0,
      idempotencyKey: `grp_attach_${node.id}_${group.id}_${Date.now()}`,
      createdAt: now,
    });
    this.store.bumpThreadVersion(node.id, now);
    if (input.triggerTriage && node.ownerMemberIds.length === 0) {
      this.assignNode({
        nodeId: node.id,
        memberIds: [],
        actorMemberId: input.actorMemberId,
        mode: "triage",
      });
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.group_attached", nodeId: node.id, groupId: group.id },
    });
    return { node: this.store.getNode(node.id) ?? updated, group };
  }
}

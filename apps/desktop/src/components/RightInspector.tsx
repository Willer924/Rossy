import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  Check,
  Clock,
  GitFork,
  HelpCircle,
  Lock,
  PanelRightClose,
  Plus,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { rossyApi } from "../api";
import type {
  AutonomyLevel,
  EnrichedWorkNode,
  InferredNodeStatus,
  PriorityLevel,
  PrivateDraft,
  ProjectGroup,
  ProjectSnapshot,
  UnifiedElicitation,
} from "../types";
import {
  GROUP_COLOR_TOKENS,
  PRIORITY_ORDER,
  classifySubNodeVisibility,
  findSimilarNodesLocal,
  formatRelativeTime,
  getAllParentIds,
  getGroupLensSets,
  isSharedSubNode,
  isSubNode,
  isWaitingOnPredecessorsOnly,
  recommendMembersForNodeLocal,
  suggestPredecessorNodes,
  wouldCreateDependencyCycleLocal,
} from "../utils/workflow";
import { Avatar, GroupSwatch, IdentityDot } from "./Identity";
import { MentionTextarea } from "./MentionTextarea";
import { NodeArtifactsSection } from "./NodeArtifactsSection";
import { PredecessorPicker } from "./PredecessorPicker";
import { InferredStatusBadge, PriorityBadge, TrackBadge } from "./StatusBadge";

type FocusTab = "stream" | "structure" | "context";

const PR_WORD: Record<string, string> = {
  OPEN: "未合并",
  MERGED: "已合并",
  CLOSED: "已关闭",
  APPROVED: "已批准",
  CHANGES_REQUESTED: "要求修改",
  REVIEW_REQUIRED: "等 Review",
  MERGEABLE: "可以合并",
  CONFLICTING: "有冲突",
  UNKNOWN: "未知",
  ci_passing: "CI 通过",
  ci_failing: "CI 失败",
  ci_pending: "CI 运行中",
  ci_unknown: "CI 未知",
};
type StreamFilter = "all" | "open_requests" | "replies";

export function RightInspector({
  snapshot,
  node,
  activeGroupId,
  currentMemberId,
  expandAllSubNodes,
  isItemRead,
  onMarkItemRead,
  onToggleItemRead,
  onSelectNode,
  onSelectGroup,
  onCollapse,
  onRefresh,
  onOpenPreFlight,
  onOpenFollowUpModal,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  node: EnrichedWorkNode | null;
  activeGroupId: string | null;
  currentMemberId: string;
  expandAllSubNodes: boolean;
  isItemRead?: (itemKey: string, fingerprint: string) => boolean;
  onMarkItemRead?: (itemKey: string, fingerprint: string) => void;
  onToggleItemRead?: (itemKey: string, fingerprint: string) => void;
  onSelectNode: (nodeId: string | null) => void;
  onSelectGroup: (groupId: string | null) => void;
  onCollapse: () => void;
  onRefresh: () => void;
  onOpenPreFlight: () => void;
  onOpenFollowUpModal?: (node: EnrichedWorkNode) => void;
  onToast: (msg: string) => void;
}) {
  const [focusTab, setFocusTab] = useState<FocusTab>("stream");
  const [streamFilter, setStreamFilter] = useState<StreamFilter>("all");
  const [composerMode, setComposerMode] = useState<"request" | "subnode" | "comment">("request");
  const [text, setText] = useState("");
  const [selectedTargetsState, setSelectedTargets] = useState<string[]>([]);
  const selectedTargets = selectedTargetsState;
  const [globalMentionTargets, setGlobalMentionTargets] = useState<string[]>([]);
  const [priority, setPriority] = useState<PriorityLevel>("P2");
  const [blocking, setBlocking] = useState(false);
  const [groundingEventIdState, setGroundingEventId] = useState<string | null>(null);
  const groundingEventId = groundingEventIdState;
  const [globalTargetNodeId, setGlobalTargetNodeId] = useState<string>("");
  const [groupComposerText, setGroupComposerText] = useState("");
  const [groupComposerPrivate, setGroupComposerPrivate] = useState(false);
  const [groupManualDepIds, setGroupManualDepIds] = useState<string[]>([]);
  const [groupDismissedAutoDepIds, setGroupDismissedAutoDepIds] = useState<string[]>([]);
  const [groupMentionTargets, setGroupMentionTargets] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [showOverrideMenu, setShowOverrideMenu] = useState(false);
  const [showReassignMenu, setShowReassignMenu] = useState(false);
  const [showGroupMenu, setShowGroupMenu] = useState(false);
  const [linkCandidateId, setLinkCandidateId] = useState("");
  const [depCandidateId, setDepCandidateId] = useState("");

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const agentOf = (id?: string) => snapshot.agents.find((a) => a.id === id);
  const nodeOf = (id: string) => snapshot.nodes.find((n) => n.id === id);

  // Instant 0ms pre-write semantic duplicate guard while typing!
  const similarDraftMatches = useMemo(() => {
    if (composerMode === "comment") return [];
    return findSimilarNodesLocal(snapshot.nodes, text, node?.id);
  }, [snapshot.nodes, text, composerMode, node?.id]);

  // Smart member recommendations when reassigning this node
  const nodeRecommendations = useMemo(() => {
    if (!node) return [];
    return recommendMembersForNodeLocal(snapshot, node);
  }, [snapshot, node]);

  // Instant 0ms predecessor inference for the Group Quick Composer
  const groupPredecessorSuggestions = useMemo(
    () =>
      suggestPredecessorNodes(snapshot.nodes, groupComposerText, {
        activeGroupId,
      }),
    [snapshot.nodes, groupComposerText, activeGroupId],
  );
  const groupAutoDepIds = useMemo(
    () =>
      groupPredecessorSuggestions
        .filter(
          (s) =>
            s.autoSelect &&
            !groupDismissedAutoDepIds.includes(s.nodeId) &&
            !groupManualDepIds.includes(s.nodeId),
        )
        .map((s) => s.nodeId),
    [groupPredecessorSuggestions, groupDismissedAutoDepIds, groupManualDepIds],
  );
  const groupEffectiveDepIds = useMemo(
    () => Array.from(new Set([...groupManualDepIds, ...groupAutoDepIds])),
    [groupManualDepIds, groupAutoDepIds],
  );

  function toggleTarget(memberId: string) {
    setSelectedTargets((prev) =>
      prev.includes(memberId)
        ? prev.filter((id) => id !== memberId)
        : [...prev, memberId],
    );
  }

  async function handleQuickApproveDraft(draft: PrivateDraft) {
    setBusy(true);
    try {
      await rossyApi.decideDraft({
        draftId: draft.id,
        actorMemberId: currentMemberId,
        decision: "approve",
      });
      onToast("已发布。Agent 以你的名义发出了回复和附带的请求。");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleResolveElicitationSplit(el: UnifiedElicitation) {
    setBusy(true);
    try {
      await rossyApi.resolveElicitation({
        elicitationId: el.id,
        resolvedByMemberId: currentMemberId,
        splitPlan: el.candidates.map((c) => ({
          memberId: c.memberId,
          scope: c.suggestedScope || c.reason,
        })),
      });
      onToast("已按建议分好了");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleResolveSingle(el: UnifiedElicitation, memberId: string) {
    setBusy(true);
    try {
      await rossyApi.resolveElicitation({
        elicitationId: el.id,
        resolvedByMemberId: currentMemberId,
        assignedMemberIds: [memberId],
      });
      onToast(`已交给 ${memberName(memberId)}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleClaimCurrentNode(targetNode: EnrichedWorkNode) {
    setBusy(true);
    try {
      await rossyApi.assignNode({
        nodeId: targetNode.id,
        memberIds: [currentMemberId],
        actorMemberId: currentMemberId,
        mode: "claim",
      });
      onToast(`已认领「${targetNode.title}」`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleReassignNode(targetNode: EnrichedWorkNode, memberId: string) {
    setBusy(true);
    try {
      await rossyApi.assignNode({
        nodeId: targetNode.id,
        memberIds: [memberId],
        actorMemberId: currentMemberId,
        mode: "assign",
      });
      setShowReassignMenu(false);
      onToast(`已把「${targetNode.title}」转给 ${memberName(memberId)}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleMountExistingAsSubNode(targetParentId: string, subNodeId: string) {
    setBusy(true);
    try {
      await rossyApi.linkSharedSubNode({
        targetParentId,
        subNodeId,
        actorMemberId: currentMemberId,
      });
      setText("");
      setLinkCandidateId("");
      onToast("已挂上已有的那一项，没有重复创建");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlinkSubNode(targetParentId: string, subNodeId: string) {
    setBusy(true);
    try {
      await rossyApi.unlinkSharedSubNode({ targetParentId, subNodeId });
      onToast("已从这个节点下移走");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePromoteToCanvas(sub: EnrichedWorkNode) {
    setBusy(true);
    try {
      await rossyApi.updateNode(sub.id, { promotedToCanvas: !sub.promotedToCanvas });
      onToast(
        !sub.promotedToCanvas
          ? `「${sub.title}」会一直画在画布上`
          : `「${sub.title}」恢复为自动决定是否画在画布上`,
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitComposer(
    targetNode: EnrichedWorkNode,
    forceCreate = false,
    // F3: callers that switch mode right before submitting pass the intended mode (and
    // inputs) explicitly instead of relying on not-yet-committed state.
    override?: {
      mode?: "request" | "subnode" | "comment";
      targetMemberIds?: string[];
      groundingEventId?: string | null;
    },
  ) {
    if (!text.trim()) return;
    const mode = override?.mode ?? composerMode;
    const selectedTargets = override?.targetMemberIds ?? selectedTargetsState;
    const groundingEventId =
      override && "groundingEventId" in override
        ? (override.groundingEventId ?? null)
        : groundingEventIdState;
    setBusy(true);
    try {
      if (mode === "comment") {
        await rossyApi.addComment(targetNode.id, currentMemberId, text.trim());
        onToast("已发表评论");
      } else if (mode === "subnode") {
        // F16: atomic single-transaction node + initial Request creation on server.
        await rossyApi.createNode({
          projectId: snapshot.project.id,
          title: text.trim().slice(0, 48),
          description: text.trim(),
          track: targetNode.track,
          priority,
          parentId: targetNode.id,
          groundedInEventIds: groundingEventId ? [groundingEventId] : [],
          forceCreate,
          dependsOn: [],
          ownerMemberIds:
            selectedTargets.length > 0 ? selectedTargets : targetNode.ownerMemberIds,
          initialRequest: {
            authorMemberId: currentMemberId,
            body: text.trim(),
            targetMemberIds: selectedTargets,
            blocking,
            acceptanceCriteria: [],
          },
        });
        onToast(`已在「${targetNode.title}」下拆出子项`);
      } else {
        await rossyApi.createRequest({
          nodeId: targetNode.id,
          authorMemberId: currentMemberId,
          body: text.trim(),
          targetMemberIds: selectedTargets,
          priority,
          blocking,
          acceptanceCriteria: [],
        });
        onToast(
          selectedTargets.length === 0
            ? "请求已发出，各成员的 Agent 正在判断该谁接"
            : "请求已发出，对方的 Agent 也收到了",
        );
      }
      setText("");
      setSelectedTargets([]);
      setGlobalMentionTargets([]);
      setBlocking(false);
      setGroundingEventId(null);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitGroupComposer(group: ProjectGroup) {
    const body = groupComposerText.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      const deps = groupEffectiveDepIds;
      const mentioned = groupMentionTargets;
      // F16: atomic single-transaction node + initial Request creation on server.
      await rossyApi.createNode({
        projectId: snapshot.project.id,
        title: body.slice(0, 48),
        description: body,
        track: snapshot.project.defaultTrack,
        priority: "P2",
        dependsOn: deps,
        ownerMemberIds: [],
        groupIds: [group.id],
        groupVisibility: groupComposerPrivate ? "group_only" : "project",
        initialRequest: {
          authorMemberId: currentMemberId,
          body,
          targetMemberIds: mentioned,
          blocking: false,
          acceptanceCriteria: [],
        },
      });
      setGroupComposerText("");
      setGroupManualDepIds([]);
      setGroupDismissedAutoDepIds([]);
      setGroupMentionTargets([]);
      onToast(
        deps.length > 0
          ? `已在「${group.name}」新建节点，并自动关联 ${deps.length} 个前置依赖`
          : `已在「${group.name}」新建节点，组内的 Agent 会判断该谁接`,
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSimulateTriage(requestId: string) {
    setBusy(true);
    try {
      const outcome = (await rossyApi.simulateMultiAgentTriage(requestId)) as {
        decision: string;
        reason?: string;
      };
      onToast(
        outcome.decision === "auto_assigned"
          ? `已分配：${outcome.reason}`
          : "几个人都可能接，已合并成一个问题等你回答",
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const hasActiveOwnAgent = snapshot.agents.some(
    (a) => a.ownerMemberId === currentMemberId && !a.revokedAt,
  );

  async function handleTestDualTrackCompletion(targetNode: EnrichedWorkNode) {
    setBusy(true);
    try {
      // F17: never act through someone else's agent.
      const myAgent = snapshot.agents.find(
        (a) => a.ownerMemberId === currentMemberId && !a.revokedAt,
      );
      if (!myAgent) {
        onToast("你还没有接入可用的 Agent。先在左侧「Agent 接入和权限」里接入一个，再让它汇报完成。");
        return;
      }
      const openReq = snapshot.threadItems.find(
        (i) =>
          i.nodeId === targetNode.id &&
          i.kind === "request" &&
          i.request &&
          i.request.status !== "resolved",
      );

      const res = await rossyApi.submitAgentAction({
        nodeId: targetNode.id,
        agentId: myAgent.id,
        ownerMemberId: myAgent.ownerMemberId,
        actionType: "reply",
        ...(openReq?.request ? { inReplyToRequestId: openReq.request.requestId } : {}),
        replyBody:
          targetNode.track === "general"
            ? "已自动汇总本节点交付物并核对验收标准，无风险项，直接发布更新并推进流程。"
            : "代码实现与单元测试已跑通，准备标记本节点完工并通知联调。",
        completionPercent: 100,
        marksNodeComplete: true,
        evidence:
          targetNode.track === "general"
            ? ["文档与交付物校验通过"]
            : ["本地分支单测全部通过", "没有阻塞的冲突"],
        confidence: 0.93,
        questionsForOwner:
          targetNode.track === "engineering"
            ? ["本次改动涉及接口返回结构，确认对外同步并标记完工吗？"]
            : [],
        riskFlags: [],
        baseThreadVersion: targetNode.threadVersion,
      });

      if (res.status === "auto_published") {
        onToast(`${myAgent.name} 已直接发布完成汇报（L3）`);
      } else if (res.status === "pending_owner_preflight") {
        onToast(`${myAgent.name} 起草了完成汇报，等你确认后才会发出（L2）`);
      }
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  // =========================================================================
  // STATE A: OVERVIEW MODE ("今日协作简报" — when no node is focused)
  // =========================================================================
  if (!node) {
    const pendingDrafts = snapshot.ownerDrafts.filter((d) => d.status === "pending_owner");
    const openElicitations = snapshot.elicitations.filter((e) => e.status === "open");
    const myQueue = snapshot.nodes
      .filter((n) => n.ownerMemberIds.includes(currentMemberId))
      .sort((a, b) => {
        const pDiff =
          (PRIORITY_ORDER[a.priority ?? "P2"] ?? 2) -
          (PRIORITY_ORDER[b.priority ?? "P2"] ?? 2);
        if (pDiff !== 0) return pDiff;
        if (a.derivedState.status === "completed" && b.derivedState.status !== "completed") {
          return 1;
        }
        return 0;
      });
    const recentPulse = [...snapshot.threadItems].slice(-6).reverse();
    const defaultGlobalNode =
      snapshot.nodes.find((n) => n.id === globalTargetNodeId) ??
      myQueue[0] ??
      snapshot.nodes[0];

    // ---- GROUP BRIEF STATE (node === null && activeGroup !== null) ----
    const activeGroup: ProjectGroup | null = activeGroupId
      ? snapshot.groups.find((g) => g.id === activeGroupId && !g.archivedAt) ?? null
      : null;

    if (activeGroup) {
      const gt = GROUP_COLOR_TOKENS[activeGroup.color] ?? GROUP_COLOR_TOKENS.terracotta;
      const lensSets = getGroupLensSets(snapshot.nodes, activeGroup.id);
      const groupNodes = snapshot.nodes.filter((n) => lensSets.primaryIds.has(n.id));
      const externalNeighbors = snapshot.nodes.filter((n) => lensSets.neighborIds.has(n.id));
      const isInGroup = activeGroup.memberIds.includes(currentMemberId);
      const viewer = snapshot.members.find((m) => m.id === currentMemberId);
      const canArchive =
        viewer?.workspaceRole === "admin" ||
        Boolean(snapshot.project.adminMemberIds?.includes(currentMemberId)) ||
        activeGroup.createdByMemberId === currentMemberId;
      const groupAgents = snapshot.agents.filter((a) =>
        activeGroup.memberIds.includes(a.ownerMemberId),
      );

      return (
        <aside className="flex h-full flex-col border-l border-rule bg-paper">
          <div className="border-b border-rule px-5 py-3.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onSelectGroup(null)}
                className="inline-flex items-center gap-1 rounded-btn px-1.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                退出小组视图
              </button>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      if (isInGroup) {
                        await rossyApi.leaveGroup(activeGroup.id);
                        onToast(`已退出「${activeGroup.name}」`);
                      } else {
                        await rossyApi.joinGroup(activeGroup.id);
                        onToast(`已加入「${activeGroup.name}」`);
                      }
                      onRefresh();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : String(err));
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
                >
                  {isInGroup ? "退出小组" : "加入小组"}
                </button>
                {canArchive && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await rossyApi.archiveGroup(activeGroup.id, true);
                        onSelectGroup(null);
                        onToast(`已归档「${activeGroup.name}」，节点和历史记录都还在`);
                        onRefresh();
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                    title="归档小组，节点和历史记录都会保留"
                    aria-label="归档小组"
                    className="rounded-btn p-1 text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                  >
                    <Archive className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={onCollapse}
                  title="收起右侧栏（⌘\）"
                  aria-label="收起右侧栏"
                  className="rounded-btn p-1 text-ink-2 hover:bg-sunken hover:text-ink"
                >
                  <PanelRightClose className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="mt-2.5 flex items-center gap-2">
              <GroupSwatch color={gt.spine} className="h-2.5 w-2.5" />
              <h2 className="text-title font-semibold text-ink">{activeGroup.name}</h2>
            </div>
            <p className="mt-1 text-caption text-ink-2">
              {activeGroup.description || "成员地位平等，没有组长。和整个项目共用一张图。"}
            </p>
          </div>

          <div className="flex-1 divide-y divide-rule overflow-y-auto px-5">
            {/* Members */}
            <section className="py-5">
              <h3 className="mb-2 text-section font-semibold text-ink">
                成员（{activeGroup.memberIds.length}）
              </h3>
              <ul className="space-y-1.5">
                {activeGroup.memberIds.map((mid) => {
                  const ag = groupAgents.find((a) => a.ownerMemberId === mid);
                  return (
                    <li key={mid} className="flex items-center gap-2 text-body text-ink">
                      <Avatar memberId={mid} name={memberName(mid)} isMe={mid === currentMemberId} />
                      <span>{memberName(mid)}</span>
                      {ag && (
                        <span className="inline-flex items-center gap-1.5 text-caption text-ink-3">
                          <IdentityDot memberId={mid} agent />
                          {ag.name}
                          {ag.presence === "online" ? "，在线" : ""}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>

            {/* Group nodes */}
            <section className="py-5">
              <h3 className="mb-2 text-section font-semibold text-ink">
                小组的节点（{groupNodes.length}）
              </h3>
              {groupNodes.length === 0 ? (
                <p className="text-body text-ink-2">
                  还没有节点。在下方新建一个，或者把画布上的节点拖到左侧的小组名上。
                </p>
              ) : (
                <div className="-mx-2">
                  {groupNodes.map((gn) => (
                    <button
                      key={gn.id}
                      type="button"
                      onClick={() => onSelectNode(gn.id)}
                      className="flex w-full items-start justify-between gap-3 rounded-btn px-2 py-2 text-left hover:bg-sunken"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-body font-medium text-ink">{gn.title}</span>
                          {gn.groupVisibility === "group_only" && (
                            <Lock className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                          )}
                        </div>
                        <div className="mt-0.5 flex min-w-0 items-center gap-3 text-caption text-ink-3">
                          <PriorityBadge priority={gn.priority} />
                          <span className="shrink-0">
                            {gn.ownerMemberIds.map(memberName).join("、") || "没人负责"}
                          </span>
                          {gn.derivedState.reasons[0] && (
                            <span className="truncate">{gn.derivedState.reasons[0]}</span>
                          )}
                        </div>
                      </div>
                      <InferredStatusBadge
                        status={gn.derivedState.status}
                        isManualOverride={gn.derivedState.isManualOverride}
                        waitingOnPredecessor={isWaitingOnPredecessorsOnly(gn)}
                      />
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* Cross-group dependencies */}
            {externalNeighbors.length > 0 && (
              <section className="py-5">
                <h3 className="mb-1 text-section font-semibold text-ink">
                  其他组的上下游（{externalNeighbors.length}）
                </h3>
                <p className="mb-2 text-caption text-ink-3">画布上以淡色显示。</p>
                <div className="-mx-2">
                  {externalNeighbors.map((en) => (
                    <button
                      key={en.id}
                      type="button"
                      onClick={() => onSelectNode(en.id)}
                      className="flex w-full items-center justify-between gap-2 rounded-btn px-2 py-1.5 text-left text-body text-ink-2 hover:bg-sunken hover:text-ink"
                    >
                      <span className="truncate">{en.title}</span>
                      <span className="shrink-0 font-mono text-caption">
                        {en.derivedState.completionPercent}%
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* Group composer */}
          <div className="space-y-2 border-t border-rule bg-surface px-4 py-3">
            <div className="flex items-center justify-between gap-2 text-caption">
              <span className="font-medium text-ink-2">在「{activeGroup.name}」里新建节点</span>
              <label className="inline-flex cursor-pointer items-center gap-1 text-ink-2">
                <input
                  type="checkbox"
                  checked={groupComposerPrivate}
                  onChange={(e) => setGroupComposerPrivate(e.target.checked)}
                  className="accent-ink"
                />
                只让组内和管理员看到
              </label>
            </div>

            <PredecessorPicker
              compact
              nodes={snapshot.nodes}
              groups={snapshot.groups}
              activeGroupId={activeGroup.id}
              selectedIds={groupEffectiveDepIds}
              autoSelectedIds={groupAutoDepIds}
              suggestions={groupPredecessorSuggestions}
              onAdd={(nid) => {
                setGroupDismissedAutoDepIds((prev) => prev.filter((id) => id !== nid));
                setGroupManualDepIds((prev) => (prev.includes(nid) ? prev : [...prev, nid]));
              }}
              onRemove={(nid) => {
                setGroupManualDepIds((prev) => prev.filter((id) => id !== nid));
                setGroupDismissedAutoDepIds((prev) =>
                  prev.includes(nid) ? prev : [...prev, nid],
                );
              }}
            />

            {groupMentionTargets.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 text-caption text-ink-2">
                <span>将提醒：</span>
                {groupMentionTargets.map((mid) => (
                  <button
                    key={mid}
                    type="button"
                    onClick={() =>
                      setGroupMentionTargets((prev) => prev.filter((id) => id !== mid))
                    }
                    className="inline-flex items-center gap-1 rounded-tag border border-rule bg-paper px-1.5 py-0.5 text-ink hover:bg-sunken"
                    title="点击移除提醒"
                  >
                    <IdentityDot memberId={mid} />
                    {memberName(mid)}
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-end gap-1.5">
              <MentionTextarea
                value={groupComposerText}
                onChange={setGroupComposerText}
                members={snapshot.members}
                groups={snapshot.groups}
                nodes={snapshot.nodes}
                activeGroupId={activeGroup.id}
                submitOnEnter
                onMentionMemberIds={(ids) =>
                  setGroupMentionTargets((prev) => Array.from(new Set([...prev, ...ids])))
                }
                onReferenceNodeId={(nid) => {
                  setGroupDismissedAutoDepIds((prev) => prev.filter((id) => id !== nid));
                  setGroupManualDepIds((prev) => (prev.includes(nid) ? prev : [...prev, nid]));
                }}
                onSubmitShortcut={() => {
                  if (groupComposerText.trim() && !busy) {
                    void submitGroupComposer(activeGroup);
                  }
                }}
                rows={2}
                placeholder="要做什么？写「在…之后」自动识别前置，输入 # 选前置节点，回车创建"
                className="w-full resize-none rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
              />
              <button
                type="button"
                disabled={busy || !groupComposerText.trim()}
                onClick={() => void submitGroupComposer(activeGroup)}
                className="shrink-0 rounded-btn bg-ink px-3 py-1.5 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
              >
                创建
              </button>
            </div>
          </div>
        </aside>
      );
    }

    const incomingRequests = snapshot.threadItems
      .filter(
        (ti) =>
          ti.kind === "request" &&
          ti.request?.status !== "resolved" &&
          (ti.request?.targetMemberIds ?? []).includes(currentMemberId),
      )
      .sort((a, b) => {
        const aBlock = a.request?.blocking ? 1 : 0;
        const bBlock = b.request?.blocking ? 1 : 0;
        if (aBlock !== bBlock) return bBlock - aBlock;
        return b.createdAt.localeCompare(a.createdAt);
      });

    const actionCount =
      pendingDrafts.length +
      openElicitations.length +
      incomingRequests.length +
      snapshot.conflicts.length;

    return (
      <aside className="flex h-full flex-col border-l border-rule bg-paper">
        {/* Overview header */}
        <div className="flex items-center justify-between border-b border-rule px-5 py-3.5">
          <h2 className="text-title font-semibold text-ink">今天</h2>
          <button
            type="button"
            onClick={onCollapse}
            title="收起右侧栏（⌘\）"
            aria-label="收起右侧栏"
            className="rounded-btn p-1.5 text-ink-2 hover:bg-sunken hover:text-ink"
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 divide-y divide-rule overflow-y-auto px-5">
          {/* 1. Needs you */}
          <section className="py-5">
            <div className="mb-2.5 flex items-center justify-between">
              <h3 className="text-section font-semibold text-ink">
                需要你处理
                {actionCount > 0 && (
                  <span className="ml-1.5 tabular-nums text-wait">{actionCount}</span>
                )}
              </h3>
              {pendingDrafts.length > 0 && (
                <button
                  type="button"
                  onClick={onOpenPreFlight}
                  className="text-caption font-medium text-ink-2 hover:text-ink hover:underline"
                >
                  全部草稿
                </button>
              )}
            </div>

            {actionCount === 0 ? (
              <p className="text-body text-ink-2">没有等你确认或回答的事。</p>
            ) : (
              <div className="space-y-3">
                {pendingDrafts.slice(0, 2).map((draft) => {
                  const ag = agentOf(draft.agentId);
                  const dn = nodeOf(draft.nodeId);
                  const readKey = `draft:${draft.id}`;
                  const readFp = draft.createdAt;
                  const read = isItemRead?.(readKey, readFp) ?? false;
                  return (
                    <div key={draft.id} className="rounded-card border border-rule bg-surface p-3.5">
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-caption font-medium text-wait">
                          <Clock className="h-3.5 w-3.5" />
                          等你确认
                        </span>
                        <div className="flex min-w-0 items-center gap-2 text-caption">
                          <span className="truncate text-ink-2">
                            {ag?.name ?? "Agent"} 代你起草
                          </span>
                          <button
                            type="button"
                            onClick={() => onToggleItemRead?.(readKey, readFp)}
                            className={`inline-flex shrink-0 items-center gap-1 rounded-tag px-1 py-0.5 hover:bg-sunken ${
                              read ? "text-ink-3" : "font-medium text-ink"
                            }`}
                            title={read ? "标为未读" : "标为已读"}
                          >
                            {!read && <span className="h-1.5 w-1.5 rounded-full bg-ink" />}
                            {read ? "已读" : "未读"}
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onMarkItemRead?.(readKey, readFp);
                          onSelectNode(draft.nodeId);
                        }}
                        className="text-left text-body font-medium text-ink hover:underline"
                      >
                        {dn?.title ?? draft.nodeId}
                      </button>
                      {(draft.proposedReplyBody || draft.questionsForOwner[0]) && (
                        <p className="mt-1 line-clamp-3 text-body text-ink-2">
                          {draft.questionsForOwner[0] ?? draft.proposedReplyBody}
                        </p>
                      )}
                      <div className="mt-3 flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            onMarkItemRead?.(readKey, readFp);
                            void handleQuickApproveDraft(draft);
                          }}
                          className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
                        >
                          发布
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onMarkItemRead?.(readKey, readFp);
                            onOpenPreFlight();
                          }}
                          className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken"
                        >
                          修改后发布
                        </button>
                      </div>
                    </div>
                  );
                })}

                {openElicitations.slice(0, 2).map((el) => {
                  const en = nodeOf(el.nodeId);
                  const readKey = `el:${el.id}`;
                  const readFp = el.createdAt;
                  const read = isItemRead?.(readKey, readFp) ?? false;
                  return (
                    <div key={el.id} className="rounded-card border border-rule bg-surface p-3.5">
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-caption font-medium text-wait">
                          <HelpCircle className="h-3.5 w-3.5" />
                          需要你回答
                        </span>
                        <div className="flex min-w-0 items-center gap-2 text-caption">
                          <button
                            type="button"
                            onClick={() => {
                              onMarkItemRead?.(readKey, readFp);
                              onSelectNode(el.nodeId);
                            }}
                            className="min-w-0 truncate text-ink-2 hover:text-ink hover:underline"
                          >
                            {en?.title ?? "查看节点"}
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleItemRead?.(readKey, readFp)}
                            className={`inline-flex shrink-0 items-center gap-1 rounded-tag px-1 py-0.5 hover:bg-sunken ${
                              read ? "text-ink-3" : "font-medium text-ink"
                            }`}
                            title={read ? "标为未读" : "标为已读"}
                          >
                            {!read && <span className="h-1.5 w-1.5 rounded-full bg-ink" />}
                            {read ? "已读" : "未读"}
                          </button>
                        </div>
                      </div>
                      <p className="line-clamp-3 text-section text-ink">{el.question}</p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {el.candidates.length > 1 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              onMarkItemRead?.(readKey, readFp);
                              void handleResolveElicitationSplit(el);
                            }}
                            className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
                          >
                            按建议分给 {el.candidates.length} 人
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            onMarkItemRead?.(readKey, readFp);
                            void handleResolveSingle(el, currentMemberId);
                          }}
                          className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken disabled:opacity-50"
                        >
                          我来做
                        </button>
                      </div>
                    </div>
                  );
                })}

                {incomingRequests.slice(0, 5).map((req) => {
                  const rn = nodeOf(req.nodeId);
                  const isConflict = req.body.startsWith("【文件冲突】");
                  const isBlocking = Boolean(req.request?.blocking);
                  const otherTargets = (req.request?.targetMemberIds ?? [])
                    .filter((id) => id !== currentMemberId)
                    .map((id) => memberName(id));
                  const readKey = `req:${req.id}`;
                  const readFp = req.createdAt;
                  const read = isItemRead?.(readKey, readFp) ?? false;
                  return (
                    <div
                      key={req.id}
                      className={`rounded-card border bg-surface p-3.5 ${
                        isBlocking ? "border-collide" : "border-rule"
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-caption">
                        <span
                          className={`inline-flex items-center gap-1.5 font-medium ${
                            isBlocking ? "text-collide" : "text-wait"
                          }`}
                        >
                          {isBlocking ? (
                            <AlertTriangle className="h-3.5 w-3.5" />
                          ) : (
                            <Clock className="h-3.5 w-3.5" />
                          )}
                          {isConflict ? "冲突对齐请求" : isBlocking ? "阻塞请求" : "待你回复"}
                        </span>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="text-ink-3">{memberName(req.authorMemberId)}</span>
                          <button
                            type="button"
                            onClick={() => onToggleItemRead?.(readKey, readFp)}
                            className={`inline-flex items-center gap-1 rounded-tag px-1 py-0.5 hover:bg-sunken ${
                              read ? "text-ink-3" : "font-medium text-ink"
                            }`}
                            title={read ? "标为未读" : "标为已读"}
                          >
                            {!read && <span className="h-1.5 w-1.5 rounded-full bg-ink" />}
                            {read ? "已读" : "未读"}
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onMarkItemRead?.(readKey, readFp);
                          onSelectNode(req.nodeId);
                        }}
                        className="block w-full text-left hover:opacity-90"
                      >
                        <div className="truncate text-body font-medium text-ink">
                          {rn?.title ?? req.nodeId}
                        </div>
                        <p className="mt-1 line-clamp-2 text-body text-ink-2">{req.body}</p>
                        <div className="mt-2 flex items-center justify-between gap-2 text-caption text-ink-3">
                          <span>
                            {otherTargets.length > 0
                              ? `同时抄送 ${otherTargets.join("、")}`
                              : formatRelativeTime(req.createdAt)}
                          </span>
                          <span className="inline-flex items-center gap-1 font-medium text-ink">
                            去回复
                            <ArrowRight className="h-3.5 w-3.5" />
                          </span>
                        </div>
                      </button>
                    </div>
                  );
                })}

                {snapshot.conflicts.slice(0, 1).map((c) => {
                  const readKey = `conflict:${c.repoName}:${c.filePath}`;
                  const readFp = c.participants.map((p) => `${p.memberId}:${p.branch}`).sort().join("|");
                  const read = isItemRead?.(readKey, readFp) ?? false;
                  return (
                    <div
                      key={`${c.repoName}_${c.filePath}`}
                      className={`rounded-card border bg-surface p-3.5 ${
                        c.severity === "high" ? "border-collide" : "border-rule"
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-caption">
                        <span
                          className={`inline-flex items-center gap-1.5 font-medium ${
                            c.severity === "high" ? "text-collide" : "text-wait"
                          }`}
                        >
                          <AlertTriangle className="h-3.5 w-3.5" />
                          {c.severity === "high"
                            ? `${new Set(c.participants.map((p) => p.memberId)).size} 人同时修改`
                            : "有重叠修改"}
                        </span>
                        <button
                          type="button"
                          onClick={() => onToggleItemRead?.(readKey, readFp)}
                          className={`inline-flex shrink-0 items-center gap-1 rounded-tag px-1 py-0.5 hover:bg-sunken ${
                            read ? "text-ink-3" : "font-medium text-ink"
                          }`}
                          title={read ? "标为未读" : "标为已读"}
                        >
                          {!read && <span className="h-1.5 w-1.5 rounded-full bg-ink" />}
                          {read ? "已读" : "未读"}
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onMarkItemRead?.(readKey, readFp);
                          const targetId = c.participants[0]?.nodeId;
                          if (targetId) onSelectNode(targetId);
                        }}
                        className="block w-full text-left hover:opacity-90"
                      >
                        <div className="break-all font-mono text-body text-ink">{c.filePath}</div>
                        <div className="mt-1.5 space-y-0.5">
                          {c.participants.map((p) => (
                            <div
                              key={`${p.memberId}:${p.branch}`}
                              className="flex items-center gap-2 text-caption text-ink-2"
                            >
                              <IdentityDot memberId={p.memberId} />
                              <span className="text-ink">{memberName(p.memberId)}</span>
                              <span className="truncate font-mono">{p.branch}</span>
                            </div>
                          ))}
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 2. My queue */}
          <section className="py-5">
            <h3 className="mb-2 text-section font-semibold text-ink">
              我负责的（{myQueue.length}）
            </h3>
            {myQueue.length === 0 ? (
              <p className="text-body text-ink-2">
                还没有分给你的节点。在画布上点「认领」可以接手没人负责的事。
              </p>
            ) : (
              <div className="-mx-2">
                {myQueue.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectNode(item.id)}
                    className="flex w-full items-center justify-between gap-3 rounded-btn px-2 py-2 text-left hover:bg-sunken"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-body font-medium text-ink">{item.title}</div>
                      <div className="mt-0.5 flex items-center gap-3 text-caption text-ink-2">
                        <InferredStatusBadge
                          status={item.derivedState.status}
                          isManualOverride={item.derivedState.isManualOverride}
                          waitingOnPredecessor={isWaitingOnPredecessorsOnly(item)}
                        />
                        <PriorityBadge priority={item.priority} />
                        {isSharedSubNode(item) && (
                          <span className="inline-flex items-center gap-1">
                            <GitFork className="h-3.5 w-3.5" />
                            共享
                          </span>
                        )}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-caption text-ink-3">
                      {item.derivedState.completionPercent}%
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* 3. Recent activity */}
          <section className="py-5">
            <h3 className="mb-2 text-section font-semibold text-ink">最近动态</h3>
            <div className="-mx-2">
              {recentPulse.map((item) => {
                const targetNode = nodeOf(item.nodeId);
                const ag = agentOf(item.authorAgentId);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectNode(item.nodeId)}
                    className="flex w-full gap-2.5 rounded-btn px-2 py-2 text-left hover:bg-sunken"
                  >
                    <span className="pt-0.5">
                      <Avatar
                        memberId={item.authorMemberId}
                        name={ag ? ag.name : memberName(item.authorMemberId)}
                        agent={Boolean(ag)}
                        size={18}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2 text-caption">
                        <span className="truncate font-medium text-ink">
                          {ag ? `${ag.name}（代 ${memberName(item.authorMemberId)}）` : memberName(item.authorMemberId)}
                        </span>
                        <span className="shrink-0 text-ink-3">{formatRelativeTime(item.createdAt)}</span>
                      </span>
                      <span className="mt-0.5 line-clamp-2 block text-body text-ink-2">{item.body}</span>
                      {targetNode && (
                        <span className="mt-0.5 block truncate text-caption text-ink-3">
                          {targetNode.title}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {/* 4. Quick request composer */}
        {defaultGlobalNode && (
          <div className="border-t border-rule bg-surface p-3.5">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-caption">
              <span className="font-medium text-ink-2">发请求</span>
              <select
                value={defaultGlobalNode.id}
                onChange={(e) => setGlobalTargetNodeId(e.target.value)}
                aria-label="发到哪个节点"
                className="max-w-[200px] truncate rounded-tag border border-rule bg-surface px-2 py-0.5 text-caption text-ink outline-none focus:border-ink"
              >
                {snapshot.nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    发到：{n.title}
                  </option>
                ))}
              </select>
            </div>
            {globalMentionTargets.length > 0 && (
              <div className="mb-1.5 flex flex-wrap items-center gap-1 text-caption text-ink-2">
                <span>将提醒：</span>
                {globalMentionTargets.map((mid) => (
                  <button
                    key={mid}
                    type="button"
                    onClick={() =>
                      setGlobalMentionTargets((prev) => prev.filter((id) => id !== mid))
                    }
                    className="inline-flex items-center gap-1 rounded-tag border border-rule bg-paper px-1.5 py-0.5 text-ink hover:bg-sunken"
                    title="点击移除提醒"
                  >
                    <IdentityDot memberId={mid} />
                    {memberName(mid)}
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-end gap-2">
              <MentionTextarea
                value={text}
                onChange={setText}
                members={snapshot.members}
                groups={snapshot.groups}
                onMentionMemberIds={(ids) =>
                  setGlobalMentionTargets((prev) => Array.from(new Set([...prev, ...ids])))
                }
                onSubmitShortcut={() => {
                  if (!text.trim() || busy) return;
                  setComposerMode("request");
                  void handleSubmitComposer(defaultGlobalNode, false, {
                    mode: "request",
                    targetMemberIds: globalMentionTargets,
                    groundingEventId: null,
                  });
                }}
                rows={2}
                placeholder="输入 @ 可提及成员或小组；不指定人时各成员的 Agent 会判断该谁接"
                className="w-full resize-none rounded-tag border border-rule bg-surface px-3 py-2 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
              />
              <button
                type="button"
                disabled={busy || !text.trim()}
                onClick={() => {
                  setComposerMode("request");
                  // F3: pass the mode explicitly; state updates aren't visible in this closure.
                  void handleSubmitComposer(defaultGlobalNode, false, {
                    mode: "request",
                    targetMemberIds: globalMentionTargets,
                    groundingEventId: null,
                  });
                }}
                className="rounded-btn bg-ink px-3 py-1.5 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
              >
                发出
              </button>
            </div>
          </div>
        )}
      </aside>
    );
  }

  // =========================================================================
  // STATE B: NODE FOCUS MODE ("节点协作工作台" — 3-Tab Adaptive Inspector)
  // =========================================================================
  const nodeItems = snapshot.threadItems.filter((ti) => ti.nodeId === node.id);
  const filteredNodeItems = nodeItems.filter((ti) => {
    if (streamFilter === "open_requests") {
      return ti.kind === "request" && ti.request?.status !== "resolved";
    }
    if (streamFilter === "replies") {
      return ti.kind === "reply" || ti.kind === "progress_signal";
    }
    return true;
  });
  const openElicitations = snapshot.elicitations.filter(
    (e) => e.nodeId === node.id && e.status === "open",
  );
  const nodeOwnerDrafts = snapshot.ownerDrafts.filter(
    (d) => d.nodeId === node.id && d.status === "pending_owner",
  );

  const upstreamNodes = node.dependsOn
    .map(nodeOf)
    .filter((n): n is EnrichedWorkNode => Boolean(n));
  const downstreamNodes = snapshot.nodes.filter((n) => n.dependsOn.includes(node.id));
  const parentNodes = getAllParentIds(node)
    .map(nodeOf)
    .filter((n): n is EnrichedWorkNode => Boolean(n));
  const childSubNodes = snapshot.nodes.filter((n) => getAllParentIds(n).includes(node.id));
  const linkableCandidates = snapshot.nodes.filter(
    (n) => n.id !== node.id && !getAllParentIds(n).includes(node.id),
  );
  const addableDepCandidates = snapshot.nodes
    .filter(
      (n) =>
        n.id !== node.id &&
        !node.dependsOn.includes(n.id) &&
        !wouldCreateDependencyCycleLocal(snapshot.nodes, node.id, [...node.dependsOn, n.id]),
    )
    .sort((a, b) => {
      const nodeGroupsSet = new Set(node.groupIds ?? []);
      const aShare = (a.groupIds ?? []).some((gid) => nodeGroupsSet.has(gid)) ? 1 : 0;
      const bShare = (b.groupIds ?? []).some((gid) => nodeGroupsSet.has(gid)) ? 1 : 0;
      if (aShare !== bShare) return bShare - aShare;
      return b.createdAt.localeCompare(a.createdAt);
    });
  const nodeWorktrees = snapshot.worktrees.filter((w) => w.nodeId === node.id);
  const nodeConflicts = snapshot.conflicts.filter((c) =>
    c.participants.some((p) => p.nodeId === node.id),
  );
  const isMine = node.ownerMemberIds.includes(currentMemberId);
  const effectiveAutonomy: AutonomyLevel =
    node.autonomyOverride ??
    (node.track === "general" ? "L3_AUTONOMOUS" : "L2_SEMI_AUTO");

  // F13: every async handler surfaces failures via toast instead of an unhandled rejection.
  const toastError = (err: unknown) => onToast(err instanceof Error ? err.message : String(err));

  async function handleOverride(status: InferredNodeStatus | null) {
    if (!node) return;
    try {
      await rossyApi.overrideNodeStatus(node.id, currentMemberId, status, "人工纠偏");
      setShowOverrideMenu(false);
      onToast(
        status
          ? `已手动标为「${({ active: "进行中", blocked: "已阻塞", completed: "已完成" } as Record<string, string>)[status] ?? status}」`
          : "状态交回系统自动判断",
      );
      onRefresh();
    } catch (err) {
      toastError(err);
    }
  }

  async function handleUpdatePriority(nextP: PriorityLevel) {
    if (!node) return;
    try {
      await rossyApi.updateNode(node.id, { priority: nextP });
      onToast(`优先级改为 ${nextP}`);
      onRefresh();
    } catch (err) {
      toastError(err);
    }
  }

  async function handleUpdateAutonomy(nextLevel: AutonomyLevel) {
    if (!node) return;
    try {
      await rossyApi.updateNode(node.id, { autonomyOverride: nextLevel });
      onToast(`Agent 权限改为 ${nextLevel.slice(0, 2)}`);
      onRefresh();
    } catch (err) {
      toastError(err);
    }
  }

  async function handleAddUpstreamDep(targetNode: EnrichedWorkNode, depNodeId: string) {
    if (!depNodeId || busy) return;
    const nextDeps = Array.from(new Set([...targetNode.dependsOn, depNodeId]));
    if (wouldCreateDependencyCycleLocal(snapshot.nodes, targetNode.id, nextDeps)) {
      onToast("不能添加：会形成循环依赖");
      return;
    }
    setBusy(true);
    try {
      await rossyApi.updateNode(targetNode.id, { dependsOn: nextDeps });
      setDepCandidateId("");
      onToast(`已关联前置「${nodeOf(depNodeId)?.title ?? depNodeId}」`);
      onRefresh();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveUpstreamDep(targetNode: EnrichedWorkNode, depNodeId: string) {
    if (busy) return;
    setBusy(true);
    try {
      const nextDeps = targetNode.dependsOn.filter((id) => id !== depNodeId);
      await rossyApi.updateNode(targetNode.id, { dependsOn: nextDeps });
      onToast(`已移除前置「${nodeOf(depNodeId)?.title ?? depNodeId}」`);
      onRefresh();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  }

  const STATUS_WORD: Partial<Record<InferredNodeStatus, string>> = {
    active: "进行中",
    blocked: "已阻塞",
    completed: "已完成",
  };
  const tabs: Array<{ id: FocusTab; label: string }> = [
    { id: "stream", label: `讨论（${nodeItems.length}）` },
    {
      id: "structure",
      label: `子项和依赖（${childSubNodes.length + upstreamNodes.length + downstreamNodes.length}）`,
    },
    {
      id: "context",
      label:
        node.track === "engineering"
          ? `分支和文档（${nodeWorktrees.length + node.artifactRefs.length}）`
          : `交付物（${node.artifactRefs.length}）`,
    },
  ];

  return (
    <aside className="flex h-full flex-col border-l border-rule bg-paper">
      {/* Node header */}
      <div className="border-b border-rule px-4 pt-3.5">
        {/* Row 1: back + status controls + collapse */}
        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={() => onSelectNode(null)}
            title="返回概览（Esc）"
            className="inline-flex items-center gap-1 rounded-btn px-1.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            概览
          </button>

          <div className="flex items-center gap-1">
            <div title={`判断依据：${node.derivedState.reasons.join("；")}`} className="mr-1">
              <InferredStatusBadge
                status={node.derivedState.status}
                isManualOverride={node.derivedState.isManualOverride}
                waitingOnPredecessor={isWaitingOnPredecessorsOnly(node)}
              />
            </div>
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowOverrideMenu((v) => !v)}
                aria-expanded={showOverrideMenu}
                className="rounded-btn px-1.5 py-0.5 text-caption text-ink-2 hover:bg-sunken hover:text-ink"
              >
                改状态
              </button>
              {showOverrideMenu && (
                <div className="absolute right-0 top-7 z-30 w-40 rounded-card border border-rule bg-surface p-1 text-body shadow-pop">
                  <button
                    type="button"
                    onClick={() => void handleOverride(null)}
                    className="block w-full rounded-btn px-2.5 py-1.5 text-left font-medium text-ink hover:bg-sunken"
                  >
                    交给系统自动判断
                  </button>
                  {(["active", "blocked", "completed"] as InferredNodeStatus[]).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => void handleOverride(s)}
                      className="block w-full rounded-btn px-2.5 py-1.5 text-left text-ink-2 hover:bg-sunken hover:text-ink"
                    >
                      标为{STATUS_WORD[s] ?? s}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onCollapse}
              title="收起右侧栏（⌘\）"
              aria-label="收起右侧栏"
              className="rounded-btn p-1 text-ink-2 hover:bg-sunken hover:text-ink"
            >
              <PanelRightClose className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Row 2: title + claim / reassign */}
        <div className="mt-2 flex items-start justify-between gap-2">
          <h2 className="min-w-0 text-title font-semibold text-ink">{node.title}</h2>
          <div className="relative flex shrink-0 items-center gap-1 pt-0.5">
            {!isMine && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleClaimCurrentNode(node)}
                className="rounded-btn bg-ink px-2.5 py-0.5 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
              >
                认领
              </button>
            )}
            {onOpenFollowUpModal && (
              <button
                type="button"
                onClick={() => onOpenFollowUpModal(node)}
                title="以当前节点为前置，直接创建下一步节点"
                className="inline-flex items-center gap-0.5 rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
              >
                <Plus className="h-3.5 w-3.5" />
                后续节点
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowReassignMenu((v) => !v)}
              aria-expanded={showReassignMenu}
              title="按匹配度推荐，转给别人"
              className="rounded-btn border border-rule bg-surface px-2.5 py-0.5 text-body font-medium text-ink hover:bg-sunken"
            >
              转给…
            </button>
            {showReassignMenu && (
              <div className="absolute right-0 top-8 z-30 w-64 rounded-card border border-rule bg-surface p-1.5 shadow-pop">
                <div className="mb-1 px-2 pt-1 text-caption text-ink-3">
                  按匹配度排序，参考了工作流和 Agent 上下文
                </div>
                {nodeRecommendations.map((rec) => (
                  <button
                    key={rec.memberId}
                    type="button"
                    onClick={() => void handleReassignNode(node, rec.memberId)}
                    className="flex w-full items-start gap-2 rounded-btn px-2 py-1.5 text-left hover:bg-sunken"
                  >
                    <Avatar memberId={rec.memberId} name={rec.displayName} size={18} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between text-body">
                        <span className="font-medium text-ink">{rec.displayName}</span>
                        <span className="font-mono text-caption text-ink-2">{rec.score}%</span>
                      </span>
                      <span className="block truncate text-caption text-ink-2">{rec.reasons[0]}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Row 3: meta (owners, priority, track, groups) */}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-2">
          <span className="inline-flex items-center gap-1.5">
            {node.ownerMemberIds.length > 0 ? (
              node.ownerMemberIds.map((id) => (
                <span key={id} className="inline-flex items-center gap-1">
                  <Avatar memberId={id} name={memberName(id)} isMe={id === currentMemberId} size={16} />
                  {memberName(id)}
                </span>
              ))
            ) : (
              <span className="text-ink-3">没人负责</span>
            )}
          </span>
          <select
            value={node.priority ?? "P2"}
            onChange={(e) => void handleUpdatePriority(e.target.value as PriorityLevel)}
            aria-label="优先级"
            className="rounded-tag border border-rule bg-surface px-1 text-caption font-medium text-ink outline-none focus:border-ink"
          >
            <option value="P0">P0</option>
            <option value="P1">P1</option>
            <option value="P2">P2</option>
            <option value="P3">P3</option>
          </select>
          <TrackBadge track={node.track} />
          <span className="font-mono">{node.derivedState.completionPercent}%</span>
          {(node.groupIds ?? []).map((gid) => {
            const grp = snapshot.groups.find((g) => g.id === gid && !g.archivedAt);
            if (!grp) return null;
            const gt = GROUP_COLOR_TOKENS[grp.color] ?? GROUP_COLOR_TOKENS.terracotta;
            return (
              <button
                key={gid}
                type="button"
                onClick={() => {
                  onSelectNode(null);
                  onSelectGroup(grp.id);
                }}
                title={`只看「${grp.name}」小组`}
                className="inline-flex items-center gap-1 rounded-tag hover:text-ink"
              >
                <GroupSwatch color={gt.spine} />
                {grp.name}
              </button>
            );
          })}
          <div className="relative inline-block">
            <button
              type="button"
              onClick={() => setShowGroupMenu((v) => !v)}
              aria-expanded={showGroupMenu}
              className="rounded-tag px-1 text-ink-3 hover:bg-sunken hover:text-ink"
            >
              设置小组
            </button>
            {showGroupMenu && (
              <div className="absolute left-0 top-6 z-30 w-60 rounded-card border border-rule bg-surface p-1.5 shadow-pop">
                <div className="mb-1 px-2 pt-1 text-caption text-ink-3">这个节点属于哪些小组</div>
                {snapshot.groups
                  .filter((g) => !g.archivedAt)
                  .map((g) => {
                    const assigned = (node.groupIds ?? []).includes(g.id);
                    const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        aria-pressed={assigned}
                        onClick={async () => {
                          const nextIds = assigned
                            ? (node.groupIds ?? []).filter((id) => id !== g.id)
                            : [...(node.groupIds ?? []), g.id];
                          try {
                            await rossyApi.updateNode(node.id, { groupIds: nextIds });
                            onToast(
                              assigned
                                ? `已把这个节点移出「${g.name}」`
                                : `已把这个节点加入「${g.name}」`,
                            );
                            onRefresh();
                          } catch (err) {
                            toastError(err);
                          }
                        }}
                        className={`flex w-full items-center justify-between rounded-btn px-2 py-1 text-left text-body hover:bg-sunken ${
                          assigned ? "font-medium text-ink" : "text-ink-2"
                        }`}
                      >
                        <span className="inline-flex items-center gap-2">
                          <GroupSwatch color={gt.spine} />
                          {g.name}
                        </span>
                        {assigned && <Check className="h-3.5 w-3.5 text-ink" />}
                      </button>
                    );
                  })}
                <div className="mt-1 border-t border-rule px-2 pb-1 pt-2">
                  <label className="flex cursor-pointer items-center justify-between gap-2 text-caption text-ink-2">
                    <span>只让小组成员和管理员看到</span>
                    <input
                      type="checkbox"
                      checked={node.groupVisibility === "group_only"}
                      onChange={async (e) => {
                        const toGroupOnly = e.target.checked;
                        try {
                          await rossyApi.updateNode(node.id, {
                            groupVisibility: toGroupOnly ? "group_only" : "project",
                          });
                          onToast(
                            toGroupOnly
                              ? "现在只有小组成员和管理员能看到这个节点"
                              : "现在项目里所有人都能看到这个节点",
                          );
                          onRefresh();
                        } catch (err) {
                          toastError(err);
                        }
                      }}
                      className="accent-ink"
                    />
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Row 4: context jumps */}
        {(parentNodes.length > 0 || upstreamNodes.length > 0 || downstreamNodes.length > 0) && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption">
            {parentNodes.map((p) => (
              <button
                key={`p_${p.id}`}
                type="button"
                onClick={() => onSelectNode(p.id)}
                className="inline-flex max-w-full items-center gap-1 text-ink-2 hover:text-ink hover:underline"
              >
                <span className="text-ink-3">属于</span>
                <span className="truncate">{p.title}</span>
              </button>
            ))}
            {upstreamNodes.map((u) => (
              <button
                key={`u_${u.id}`}
                type="button"
                onClick={() => onSelectNode(u.id)}
                className="inline-flex max-w-full items-center gap-1 text-ink-2 hover:text-ink hover:underline"
              >
                <ArrowLeft className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                <span className="truncate">{u.title}</span>
              </button>
            ))}
            {downstreamNodes.map((d) => (
              <button
                key={`d_${d.id}`}
                type="button"
                onClick={() => onSelectNode(d.id)}
                className="inline-flex max-w-full items-center gap-1 text-ink-2 hover:text-ink hover:underline"
              >
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                <span className="truncate">{d.title}</span>
              </button>
            ))}
          </div>
        )}

        {/* Tabs */}
        <div role="tablist" className="mt-3 flex gap-5 text-body">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={focusTab === t.id}
              onClick={() => setFocusTab(t.id)}
              className={`-mb-px border-b-2 pb-2 ${
                focusTab === t.id
                  ? "border-ink font-medium text-ink"
                  : "border-transparent text-ink-2 hover:text-ink"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tab body */}
      <div className="flex-1 overflow-y-auto px-4">
        {/* ==================== TAB 1: DISCUSSION ==================== */}
        {focusTab === "stream" && (
          <div className="space-y-3 py-4">
            {node.track === "general" && node.artifactRefs.length > 0 && (
              <div className="flex items-center justify-between gap-2 rounded-card border border-rule bg-surface px-3 py-2 text-caption">
                <span className="min-w-0 truncate text-ink-2">
                  已关联 {node.artifactRefs.length} 份交付物：
                  <span className="font-medium text-ink">{node.artifactRefs[0]!.title}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setFocusTab("context")}
                  className="shrink-0 font-medium text-ink hover:underline"
                >
                  预览文档
                </button>
              </div>
            )}
            {/* Pinned private drafts */}
            {nodeOwnerDrafts.map((draft) => {
              const ag = agentOf(draft.agentId);
              return (
                <div key={draft.id} className="rounded-card border border-rule bg-surface p-3.5">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-caption font-medium text-wait">
                      <Clock className="h-3.5 w-3.5" />
                      等你确认
                    </span>
                    <span className="inline-flex items-center gap-1 text-caption text-ink-2">
                      <Lock className="h-3.5 w-3.5" />
                      {ag?.name ?? "Agent"} 代 {memberName(draft.ownerMemberId)} 起草，自评完成{" "}
                      <span className="font-mono">{draft.completionPercent ?? 0}%</span>
                    </span>
                  </div>
                  {draft.questionsForOwner.length > 0 && (
                    <p className="mb-1.5 text-section text-ink">{draft.questionsForOwner[0]}</p>
                  )}
                  {draft.proposedReplyBody && (
                    <p className="text-body text-ink-2">{draft.proposedReplyBody}</p>
                  )}
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleQuickApproveDraft(draft)}
                      className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
                    >
                      发布
                    </button>
                    <button
                      type="button"
                      onClick={onOpenPreFlight}
                      className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken"
                    >
                      修改后发布
                    </button>
                  </div>
                </div>
              );
            })}

            {/* Pinned open elicitations */}
            {openElicitations.map((el) => (
              <div key={el.id} className="rounded-card border border-rule bg-surface p-3.5">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-caption font-medium text-wait">
                    <HelpCircle className="h-3.5 w-3.5" />
                    需要你回答
                  </span>
                  <span className="text-caption text-ink-3">几个 Agent 的判断合并成了这一个问题</span>
                </div>
                <p className="text-section text-ink">{el.question}</p>

                {el.candidates.length > 0 && (
                  <div className="mt-2.5 divide-y divide-rule border-y border-rule">
                    {el.candidates.map((c) => (
                      <div
                        key={`${c.memberId}_${c.agentId ?? ""}`}
                        className="flex items-center justify-between gap-2 py-1.5 text-body"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <IdentityDot memberId={c.memberId} />
                          <span className="shrink-0 font-medium text-ink">{memberName(c.memberId)}</span>
                          <span className="truncate text-caption text-ink-2">
                            {c.suggestedScope || c.reason}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="font-mono text-caption text-ink-3">
                            {Math.round(c.confidence * 100)}%
                          </span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveSingle(el, c.memberId)}
                            className="rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
                          >
                            只给 {memberName(c.memberId)}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {el.offlineHints.length > 0 && (
                  <div className="mt-2 text-caption text-ink-3">
                    不在线：{el.offlineHints.map((h) => h.reason).join("；")}
                  </div>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  {el.candidates.length > 1 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleResolveElicitationSplit(el)}
                      className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
                    >
                      按建议分给 {el.candidates.length} 人
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResolveSingle(el, currentMemberId)}
                    className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken disabled:opacity-50"
                  >
                    我来做
                  </button>
                </div>
              </div>
            ))}

            {/* Filter + agent completion trigger */}
            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="inline-flex gap-3 text-caption">
                {(
                  [
                    ["all", "全部"],
                    ["open_requests", "未解决的请求"],
                    ["replies", "交付和汇报"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={streamFilter === key}
                    onClick={() => setStreamFilter(key)}
                    className={
                      streamFilter === key
                        ? "font-medium text-ink underline underline-offset-4"
                        : "text-ink-2 hover:text-ink"
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={busy || !hasActiveOwnAgent}
                onClick={() => void handleTestDualTrackCompletion(node)}
                className="rounded-btn px-2 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                title={
                  !hasActiveOwnAgent
                    ? "先接入一个属于你的 Agent 才能使用"
                    : node.track === "general"
                    ? "非研发节点默认 L3：Agent 直接发布完成汇报"
                    : "研发节点默认 L2：Agent 的完成汇报先放进你的草稿等你确认"
                }
              >
                {node.track === "general" ? "让 Agent 汇报完成" : "让 Agent 起草完成汇报"}
              </button>
            </div>

            {/* Thread */}
            {filteredNodeItems.length === 0 ? (
              <p className="py-6 text-center text-body text-ink-2">
                还没有讨论。在下方发请求或拆子项。
              </p>
            ) : (
              <ol className="relative before:absolute before:bottom-2 before:left-[9px] before:top-2 before:w-px before:bg-rule before:content-['']">
                {filteredNodeItems.map((item) => {
                  const ag = agentOf(item.authorAgentId);
                  const isReq = item.kind === "request";
                  const isReply = item.kind === "reply";
                  return (
                    <li key={item.id} className="relative flex gap-3 pb-4">
                      <span className="relative z-[1] shrink-0 rounded-full bg-paper">
                        <Avatar
                          memberId={item.authorMemberId}
                          name={ag ? ag.name : memberName(item.authorMemberId)}
                          agent={Boolean(ag)}
                          size={20}
                        />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2 text-caption">
                          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                            <span className="font-medium text-ink">
                              {memberName(item.authorMemberId)}
                            </span>
                            {ag && (
                              <span className="text-ink-3">
                                经 {ag.name}，{item.approvedByOwner ? "本人确认过" : "自动发布"}
                              </span>
                            )}
                            {isReq && <span className="text-ink-2">发起请求</span>}
                            {isReply && <span className="text-ink-2">回复</span>}
                            {isReq && item.request?.priority && (
                              <PriorityBadge priority={item.request.priority} />
                            )}
                          </div>
                          <span className="shrink-0 text-ink-3">{formatRelativeTime(item.createdAt)}</span>
                        </div>

                        <div className="mt-0.5 whitespace-pre-wrap text-body text-ink">{item.body}</div>

                        {item.request && (
                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-caption text-ink-2">
                            <div>
                              {item.request.targetMemberIds.length > 0
                                ? `给 ${item.request.targetMemberIds.map(memberName).join("、")}`
                                : "没指定人，由各 Agent 判断该谁接"}
                            </div>
                            <div className="flex items-center gap-1">
                              {item.request.status === "triaging" && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleSimulateTriage(item.request!.requestId)}
                                  className="rounded-btn px-1.5 py-0.5 font-medium text-wait hover:bg-wait-soft disabled:opacity-50"
                                >
                                  现在判断该谁接
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setComposerMode("subnode");
                                  setGroundingEventId(item.id);
                                  onToast("已引用这条请求。在下方写子项标题即可拆分");
                                }}
                                className="rounded-btn px-1.5 py-0.5 font-medium text-ink-2 hover:bg-sunken hover:text-ink"
                              >
                                拆成子项
                              </button>
                            </div>
                          </div>
                        )}

                        {item.reply && item.reply.evidence.length > 0 && (
                          <ul className="mt-1.5 space-y-0.5 text-caption text-ink-2">
                            {item.reply.evidence.map((ev, i) => (
                              <li key={i} className="flex items-start gap-1.5">
                                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-done" />
                                {ev}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}

        {/* ==================== TAB 2: SUB-ITEMS & DEPENDENCIES ==================== */}
        {focusTab === "structure" && (
          <div className="divide-y divide-rule">
            <section className="py-5">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-section font-semibold text-ink">子项（{childSubNodes.length}）</h3>
                <button
                  type="button"
                  onClick={() => {
                    setComposerMode("subnode");
                    onToast("在下方写子项标题即可拆分");
                  }}
                  className="rounded-btn px-1.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
                >
                  新建子项
                </button>
              </div>

              {childSubNodes.length === 0 ? (
                <p className="text-body text-ink-2">
                  还没有子项。在下方拆分，或者挂上一个已有的节点。
                </p>
              ) : (
                <div className="divide-y divide-rule">
                  {childSubNodes.map((sub) => {
                    const vis = classifySubNodeVisibility({
                      node: sub,
                      allNodes: snapshot.nodes,
                      viewerMemberId: currentMemberId,
                      expandAll: expandAllSubNodes,
                    });
                    const parents = getAllParentIds(sub);
                    const shared = parents.length >= 2;
                    return (
                      <div key={sub.id} className="py-3 text-caption">
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectNode(sub.id)}
                            className="min-w-0 text-left text-body font-medium text-ink hover:underline"
                          >
                            {sub.title}
                          </button>
                          <InferredStatusBadge
                            status={sub.derivedState.status}
                            isManualOverride={sub.derivedState.isManualOverride}
                            waitingOnPredecessor={isWaitingOnPredecessorsOnly(sub)}
                          />
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-2">
                          <PriorityBadge priority={sub.priority} />
                          <span>
                            {sub.ownerMemberIds.length > 0
                              ? sub.ownerMemberIds.map(memberName).join("、")
                              : "没人负责"}
                          </span>
                          <span className="text-ink-3">
                            {vis.displayMode === "satellite"
                              ? `画在画布上：${vis.reasons[0]}`
                              : "收在父节点里"}
                          </span>
                        </div>

                        {shared && (
                          <div className="mt-1 flex items-start gap-1 text-ink-2">
                            <GitFork className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>
                              同时挂在：{parents.map((pid) => nodeOf(pid)?.title ?? pid).join("、")}
                            </span>
                          </div>
                        )}

                        {sub.groundedInEventIds.length > 0 && (
                          <div className="mt-1 text-ink-3">
                            引用来源：<span className="font-mono">{sub.groundedInEventIds.join(", ")}</span>
                          </div>
                        )}

                        <div className="mt-1.5 flex items-center gap-3">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleTogglePromoteToCanvas(sub)}
                            className="text-ink-2 hover:text-ink hover:underline disabled:opacity-50"
                          >
                            {sub.promotedToCanvas ? "不再固定在画布上" : "固定画在画布上"}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleUnlinkSubNode(node.id, sub.id)}
                            className="text-ink-2 hover:text-collide hover:underline disabled:opacity-50"
                          >
                            从这里移走
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Link existing node (anti-duplicate) */}
              {linkableCandidates.length > 0 && (
                <div className="mt-3">
                  <div className="mb-1.5 text-caption text-ink-2">
                    挂上一个已有的节点。同一件事只保留一份，不重复创建。
                  </div>
                  <div className="flex gap-1.5">
                    <select
                      value={linkCandidateId}
                      onChange={(e) => setLinkCandidateId(e.target.value)}
                      aria-label="选择已有节点"
                      className="min-w-0 flex-1 rounded-tag border border-rule bg-surface px-2 py-1 text-body text-ink outline-none focus:border-ink"
                    >
                      <option value="">选择已有的节点或子项</option>
                      {linkableCandidates.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.priority ?? "P2"}　{c.title}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy || !linkCandidateId}
                      onClick={() => void handleMountExistingAsSubNode(node.id, linkCandidateId)}
                      className="shrink-0 rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-40"
                    >
                      挂到这里
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Dependencies */}
            <section className="py-5">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-section font-semibold text-ink">上下游</h3>
                <span className="text-caption text-ink-3">画布上也可拖左右圆点连线</span>
              </div>
              <div className="mb-4">
                <div className="mb-1 text-caption text-ink-3">要先等这些完成</div>
                {upstreamNodes.length === 0 ? (
                  <p className="text-body text-ink-2">不用等，这是起点。</p>
                ) : (
                  <div className="-mx-2 space-y-0.5">
                    {upstreamNodes.map((u) => (
                      <div
                        key={u.id}
                        className="flex items-center justify-between gap-1.5 rounded-btn px-2 py-1.5 hover:bg-sunken"
                      >
                        <button
                          type="button"
                          onClick={() => onSelectNode(u.id)}
                          className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                        >
                          <span className="truncate text-body text-ink">{u.title}</span>
                          <InferredStatusBadge
                            status={u.derivedState.status}
                            isManualOverride={u.derivedState.isManualOverride}
                            waitingOnPredecessor={isWaitingOnPredecessorsOnly(u)}
                          />
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRemoveUpstreamDep(node, u.id)}
                          title="移除这项前置依赖"
                          aria-label={`移除前置「${u.title}」`}
                          className="shrink-0 rounded-tag p-1 text-ink-3 hover:bg-surface hover:text-collide disabled:opacity-50"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {addableDepCandidates.length > 0 && (
                  <div className="mt-2 flex gap-1.5">
                    <select
                      value={depCandidateId}
                      onChange={(e) => setDepCandidateId(e.target.value)}
                      aria-label="添加前置节点"
                      className="min-w-0 flex-1 rounded-tag border border-rule bg-surface px-2 py-1 text-body text-ink outline-none focus:border-ink"
                    >
                      <option value="">+ 添加一个前置节点…</option>
                      {addableDepCandidates.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.priority ?? "P2"}　{c.title}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy || !depCandidateId}
                      onClick={() => void handleAddUpstreamDep(node, depCandidateId)}
                      className="shrink-0 rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-40"
                    >
                      关联
                    </button>
                  </div>
                )}
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-caption text-ink-3">在等这个节点的</span>
                  {onOpenFollowUpModal && (
                    <button
                      type="button"
                      onClick={() => onOpenFollowUpModal(node)}
                      className="inline-flex items-center gap-0.5 rounded-btn px-1.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      新建后续节点
                    </button>
                  )}
                </div>
                {downstreamNodes.length === 0 ? (
                  <p className="text-body text-ink-2">没有，这是终点。</p>
                ) : (
                  <div className="-mx-2">
                    {downstreamNodes.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => onSelectNode(d.id)}
                        className="flex w-full items-center justify-between gap-2 rounded-btn px-2 py-1.5 text-left hover:bg-sunken"
                      >
                        <span className="truncate text-body text-ink">{d.title}</span>
                        <InferredStatusBadge
                          status={d.derivedState.status}
                          isManualOverride={d.derivedState.isManualOverride}
                          waitingOnPredecessor={isWaitingOnPredecessorsOnly(d)}
                        />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {/* ==================== TAB 3: BRANCH / DELIVERABLES ==================== */}
        {focusTab === "context" && (
          <div className="divide-y divide-rule text-caption">
            <section className="py-5">
              <h3 className="mb-1.5 text-section font-semibold text-ink">为什么是这个状态</h3>
              <ul className="list-inside list-disc space-y-1 text-body text-ink-2">
                {node.derivedState.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </section>

            {node.track === "engineering" && (
              <section className="py-5">
                <h3 className="mb-2 text-section font-semibold text-ink">分支</h3>
                {nodeWorktrees.length === 0 ? (
                  <p className="text-body text-ink-2">
                    还没有关联的分支。在「分支和冲突」页扫描本机仓库，或者让本机 Agent 上报分支，就会自动关联。
                  </p>
                ) : (
                  <div className="space-y-4">
                    {nodeWorktrees.map((wt) => (
                      <div key={`${wt.repoName}::${wt.agentId}::${wt.branch}`} className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="break-all font-mono text-body font-medium text-ink">{wt.branch}</span>
                          <span
                            className={`shrink-0 font-medium ${
                              wt.testStatus === "passing"
                                ? "text-done"
                                : wt.testStatus === "failing"
                                  ? "text-collide"
                                  : "text-ink-3"
                            }`}
                          >
                            {wt.testStatus === "passing"
                              ? "测试通过"
                              : wt.testStatus === "failing"
                                ? "测试失败"
                                : "未测试"}
                          </span>
                        </div>
                        {wt.githubPr && (
                          <div className="rounded-tag border border-rule bg-surface p-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-ink">
                                <span className="font-mono font-medium">#{wt.githubPr.number}</span>
                                <span className="ml-2 text-ink-2">
                                  {PR_WORD[wt.githubPr.state] ?? wt.githubPr.state}
                                </span>
                              </span>
                              <span
                                className={`font-medium ${
                                  wt.githubPr.ciStatus === "failing" ||
                                  wt.githubPr.mergeable === "CONFLICTING"
                                    ? "text-collide"
                                    : wt.githubPr.ciStatus === "passing"
                                      ? "text-done"
                                      : "text-wait"
                                }`}
                              >
                                {PR_WORD[`ci_${wt.githubPr.ciStatus}`] ?? `CI ${wt.githubPr.ciStatus}`}
                              </span>
                            </div>
                            <div className="mt-1 text-body text-ink-2">{wt.githubPr.title}</div>
                            <div className="mt-1 flex flex-wrap items-center gap-3 text-ink-3">
                              {wt.githubPr.reviewDecision && (
                                <span>
                                  Review：{PR_WORD[wt.githubPr.reviewDecision] ?? wt.githubPr.reviewDecision}
                                </span>
                              )}
                              {wt.githubPr.mergeable && (
                                <span>合并：{PR_WORD[wt.githubPr.mergeable] ?? wt.githubPr.mergeable}</span>
                              )}
                            </div>
                            {wt.githubPr.failingChecks && wt.githubPr.failingChecks.length > 0 && (
                              <div className="mt-1 text-collide">
                                没通过：{wt.githubPr.failingChecks.join("、")}
                              </div>
                            )}
                          </div>
                        )}
                        {wt.latestCommit && (
                          <div className="text-ink-2">
                            最新提交 <span className="font-mono">{wt.latestCommit}</span>
                          </div>
                        )}
                        <div>
                          <div className="mb-1 text-ink-3">
                            改动的文件。只同步路径，不上传源码。
                          </div>
                          <div className="space-y-0.5">
                            {wt.changedFiles.map((f) => (
                              <div key={f} className="break-all font-mono text-ink-2">
                                {f}
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {nodeConflicts.length > 0 && (
                  <div className="mt-4 rounded-card border border-collide p-3">
                    <div className="mb-1 inline-flex items-center gap-1.5 font-medium text-collide">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      和别人改到了同一个文件
                    </div>
                    {nodeConflicts.map((c) => (
                      <div key={`${c.repoName}::${c.filePath}`} className="mt-1.5">
                        <div className="break-all font-mono text-ink">{c.filePath}</div>
                        <div className="mt-0.5 flex flex-wrap gap-x-3 text-ink-2">
                          {c.participants.map((p) => (
                            <span key={`${p.memberId}:${p.branch}`} className="inline-flex items-center gap-1">
                              <IdentityDot memberId={p.memberId} />
                              {memberName(p.memberId)}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            <NodeArtifactsSection
              node={node}
              currentMemberId={currentMemberId}
              memberName={memberName}
              onRefresh={onRefresh}
              onToast={onToast}
            />

            {/* Autonomy */}
            <section className="py-5">
              <h3 className="mb-2 text-section font-semibold text-ink">Agent 能自己做多少</h3>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ["L1_STRICT_DRAFT", "L1 都先问我"],
                    ["L2_SEMI_AUTO", "L2 完成时问我"],
                    ["L3_AUTONOMOUS", "L3 直接推进"],
                  ] as const
                ).map(([lvl, label]) => (
                  <button
                    key={lvl}
                    type="button"
                    aria-pressed={effectiveAutonomy === lvl}
                    onClick={() => void handleUpdateAutonomy(lvl)}
                    className={`rounded-btn border px-2 py-1.5 text-center text-caption font-medium ${
                      effectiveAutonomy === lvl
                        ? "border-ink bg-surface text-ink outline-1 outline-ink"
                        : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-caption text-ink-2">
                {effectiveAutonomy === "L3_AUTONOMOUS"
                  ? "没有风险标记、把握在 85% 以上时，Agent 直接发布回复并推进。连续自动回复最多 2 轮，防止 Agent 之间来回循环。"
                  : effectiveAutonomy === "L2_SEMI_AUTO"
                    ? "日常进度自动同步。要标记完成或给别人派活时，先放进负责人的草稿等确认。"
                    : "Agent 的所有公开发言都先放进负责人的草稿，确认后才发出。"}
              </p>
            </section>
          </div>
        )}
      </div>

      {/* Composer, pinned to bottom */}
      <div className="border-t border-rule bg-surface p-3.5">
        {similarDraftMatches.length > 0 && (
          <div className="mb-2.5 rounded-tag border border-wait/40 px-3 py-2 text-caption">
            <div className="text-ink">
              <span className="font-medium text-wait">可能重复：</span>和「{similarDraftMatches[0]!.title}」相似{" "}
              <span className="font-mono">{Math.round(similarDraftMatches[0]!.score * 100)}%</span>
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void handleMountExistingAsSubNode(node.id, similarDraftMatches[0]!.nodeId)
                }
                className="rounded-btn bg-ink px-2.5 py-0.5 font-medium text-white hover:bg-ink-hover disabled:opacity-50"
              >
                改为挂上那一项
              </button>
              {similarDraftMatches[0]!.severity === "block" && composerMode === "subnode" && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSubmitComposer(node, true)}
                  className="rounded-btn border border-rule bg-surface px-2.5 py-0.5 font-medium text-ink hover:bg-sunken disabled:opacity-50"
                >
                  还是新建
                </button>
              )}
            </div>
          </div>
        )}

        <div className="mb-2 flex items-center justify-between gap-2">
          <div role="tablist" className="inline-flex gap-3 text-caption">
            {(
              [
                ["request", "发请求"],
                ["subnode", "拆子项"],
                ["comment", "评论"],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={composerMode === m}
                onClick={() => setComposerMode(m)}
                className={
                  composerMode === m
                    ? "font-medium text-ink underline underline-offset-4"
                    : "text-ink-2 hover:text-ink"
                }
              >
                {label}
              </button>
            ))}
          </div>

          {composerMode !== "comment" && (
            <div className="flex items-center gap-2">
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as PriorityLevel)}
                aria-label="优先级"
                className="rounded-tag border border-rule bg-surface px-1 text-caption font-medium text-ink outline-none focus:border-ink"
              >
                <option value="P0">P0</option>
                <option value="P1">P1</option>
                <option value="P2">P2</option>
                <option value="P3">P3</option>
              </select>
              <label className="flex items-center gap-1 text-caption text-ink-2">
                <input
                  type="checkbox"
                  checked={blocking}
                  onChange={(e) => setBlocking(e.target.checked)}
                  className="accent-ink"
                />
                不解决就卡住
              </label>
            </div>
          )}
        </div>

        {composerMode !== "comment" && (
          <div className="mb-2 flex flex-wrap gap-1">
            {snapshot.members.map((m) => {
              const active = selectedTargets.includes(m.id);
              return (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleTarget(m.id)}
                  className={`inline-flex items-center gap-1 rounded-tag border px-1.5 py-0.5 text-caption ${
                    active
                      ? "border-ink font-medium text-ink"
                      : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                  }`}
                >
                  <IdentityDot memberId={m.id} />
                  {m.displayName}
                </button>
              );
            })}
          </div>
        )}

        <div className="flex items-end gap-2">
          <MentionTextarea
            value={text}
            onChange={setText}
            members={snapshot.members}
            groups={snapshot.groups}
            onMentionMemberIds={(ids) => {
              if (composerMode !== "comment") {
                setSelectedTargets((prev) => Array.from(new Set([...prev, ...ids])));
              }
            }}
            onSubmitShortcut={() => {
              if (!text.trim() || busy) return;
              void handleSubmitComposer(node);
            }}
            rows={2}
            placeholder={
              composerMode === "subnode"
                ? `在「${node.title}」下拆一个子项，输入 @ 可指派成员或小组`
                : composerMode === "request"
                  ? "输入 @ 提及成员或小组；不选人时各成员的 Agent 会判断该谁接"
                  : "写评论，输入 @ 可提及成员或小组"
            }
            className="w-full resize-none rounded-tag border border-rule bg-surface px-3 py-2 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
          <button
            type="button"
            disabled={busy || !text.trim()}
            onClick={() => void handleSubmitComposer(node)}
            className="rounded-btn bg-ink px-3 py-1.5 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
          >
            {composerMode === "subnode" ? "拆出" : composerMode === "comment" ? "发表" : "发出"}
          </button>
        </div>
      </div>
    </aside>
  );
}

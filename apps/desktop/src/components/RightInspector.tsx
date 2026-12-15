import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FileText,
  GitBranch,
  GitFork,
  Hand,
  Link2,
  Lock,
  PanelRightClose,
  Send,
  Sparkles,
  Unlink,
  UserMinus,
  UserPlus,
  Users,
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
  recommendMembersForNodeLocal,
} from "../utils/workflow";
import { InferredStatusBadge, PriorityBadge, TrackBadge } from "./StatusBadge";

type FocusTab = "stream" | "structure" | "context";
type StreamFilter = "all" | "open_requests" | "replies";

export function RightInspector({
  snapshot,
  node,
  activeGroupId,
  currentMemberId,
  expandAllSubNodes,
  onSelectNode,
  onSelectGroup,
  onCollapse,
  onRefresh,
  onOpenPreFlight,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  node: EnrichedWorkNode | null;
  activeGroupId: string | null;
  currentMemberId: string;
  expandAllSubNodes: boolean;
  onSelectNode: (nodeId: string | null) => void;
  onSelectGroup: (groupId: string | null) => void;
  onCollapse: () => void;
  onRefresh: () => void;
  onOpenPreFlight: () => void;
  onToast: (msg: string) => void;
}) {
  const [focusTab, setFocusTab] = useState<FocusTab>("stream");
  const [streamFilter, setStreamFilter] = useState<StreamFilter>("all");
  const [composerMode, setComposerMode] = useState<"request" | "subnode" | "comment">("request");
  const [text, setText] = useState("");
  const [selectedTargets, setSelectedTargets] = useState<string[]>([]);
  const [priority, setPriority] = useState<PriorityLevel>("P2");
  const [blocking, setBlocking] = useState(false);
  const [groundingEventId, setGroundingEventId] = useState<string | null>(null);
  const [globalTargetNodeId, setGlobalTargetNodeId] = useState<string>("");
  const [groupComposerText, setGroupComposerText] = useState("");
  const [groupComposerPrivate, setGroupComposerPrivate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showOverrideMenu, setShowOverrideMenu] = useState(false);
  const [showReassignMenu, setShowReassignMenu] = useState(false);
  const [showGroupMenu, setShowGroupMenu] = useState(false);
  const [linkCandidateId, setLinkCandidateId] = useState("");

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
      onToast("已确认！Agent 已代表你发布公开 Reply 与下游 Request。");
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
      onToast("已按统一澄清卡完成一键拆分指派");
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
      onToast(`已统一指派给 ${memberName(memberId)}`);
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
      onToast(`已由你认领「${targetNode.title}」`);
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
      onToast(`已将「${targetNode.title}」转派给 ${memberName(memberId)}`);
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
      onToast("已改为单实体共享挂载，避免重复创建！");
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
      onToast("已解除本父节点的共享挂载");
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
          ? `已将「${sub.title}」固定外显为画布卫星节点`
          : `已恢复「${sub.title}」的智能分级显露`,
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitComposer(targetNode: EnrichedWorkNode, forceCreate = false) {
    if (!text.trim()) return;
    setBusy(true);
    try {
      if (composerMode === "comment") {
        await rossyApi.addComment(targetNode.id, currentMemberId, text.trim());
        onToast("评论已发布");
      } else if (composerMode === "subnode") {
        const res = await rossyApi.createNode({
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
        });
        await rossyApi.createRequest({
          nodeId: res.node.id,
          authorMemberId: currentMemberId,
          body: text.trim(),
          targetMemberIds: selectedTargets,
          priority,
          blocking,
          acceptanceCriteria: [],
          ...(groundingEventId ? { groundedInEventIds: [groundingEventId] } : {}),
        });
        onToast(`已在「${targetNode.title}」下拆出子 Request`);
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
            ? "Request 已发布，已开启多 Agent 静默归属研判"
            : "Request 已发布并同步至目标成员的 Agent",
        );
      }
      setText("");
      setSelectedTargets([]);
      setBlocking(false);
      setGroundingEventId(null);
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
          ? `静默研判收敛：${outcome.reason}`
          : "检测到分工交叉/不确定，已聚合为唯一澄清卡片",
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleTestDualTrackCompletion(targetNode: EnrichedWorkNode) {
    setBusy(true);
    try {
      const myAgent =
        snapshot.agents.find((a) => a.ownerMemberId === currentMemberId) ??
        snapshot.agents[0];
      if (!myAgent) return;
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
            : ["本地 Worktree 单测全绿", "无阻塞冲突"],
        confidence: 0.93,
        questionsForOwner:
          targetNode.track === "engineering"
            ? ["本次改动涉及接口返回结构，确认对外同步并标记完工吗？"]
            : [],
        riskFlags: [],
        baseThreadVersion: targetNode.threadVersion,
      });

      if (res.status === "auto_published") {
        onToast(`非研发 L3 高自主生效：${myAgent.name} 已直接发布并推进节点`);
      } else if (res.status === "pending_owner_preflight") {
        onToast(`研发 L2 门禁生效：${myAgent.name} 已将完工草稿放入你的私密预检`);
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
        <aside className="flex h-full flex-col border-l border-[#E5DFD3] bg-[#F6F4EE]">
          <div
            className="border-b border-[#E5DFD3] px-5 py-3.5"
            style={{ borderTop: `3px solid ${gt.spine}` }}
          >
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onSelectGroup(null)}
                className="inline-flex items-center gap-1 rounded-md border border-[#E5DFD3] bg-white px-2 py-0.5 text-[10.5px] font-medium text-[#625E55] hover:bg-[#FAF9F5] hover:text-[#1B1A18]"
              >
                <ArrowLeft className="h-3 w-3" />
                退出小组透镜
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
                        onToast(`已退出协作小组「#${activeGroup.name}」`);
                      } else {
                        await rossyApi.joinGroup(activeGroup.id);
                        onToast(`已平等加入协作小组「#${activeGroup.name}」`);
                      }
                      onRefresh();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : String(err));
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-[#E5DFD3] bg-white px-2 py-0.5 text-[10.5px] font-medium text-[#625E55] hover:border-[#C96442] hover:text-[#1B1A18]"
                >
                  {isInGroup ? (
                    <>
                      <UserMinus className="h-3 w-3" /> 退出小组
                    </>
                  ) : (
                    <>
                      <UserPlus className="h-3 w-3" /> 加入小组
                    </>
                  )}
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
                        onToast(`已归档「#${activeGroup.name}」（节点与历史记录完整保留）`);
                        onRefresh();
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                    title="归档小组（保留全部历史节点）"
                    className="rounded-md border border-[#E5DFD3] bg-white p-1 text-[#938E82] hover:text-[#B83B3B]"
                  >
                    <Archive className="h-3 w-3" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={onCollapse}
                  title="收起右侧栏 (⌘\)"
                  className="rounded-md border border-[#E5DFD3] bg-white p-1 text-[#625E55] hover:bg-[#FAF9F5]"
                >
                  <PanelRightClose className="h-3 w-3" />
                </button>
              </div>
            </div>

            <div className="mt-2.5 flex items-center gap-2">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: gt.spine }}
              />
              <h2 className="font-editorial text-[18px] font-semibold text-[#1B1A18]">
                #{activeGroup.name}
              </h2>
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-[#625E55]">
              {activeGroup.description || "成员平等协作小组（无组长层级 · 共享主工作流 DAG 上下文）"}
            </p>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {/* Group Peer Members & Their Personal Agents */}
            <section className="rounded-[12px] border border-[#E5DFD3] bg-white p-3.5">
              <div className="mb-2 flex items-center justify-between text-[11px] font-semibold text-[#1B1A18]">
                <span className="inline-flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 text-[#C96442]" />
                  小组成员与私人 Agent ({activeGroup.memberIds.length} 人)
                </span>
                <span className="font-tech text-[10px] font-normal text-[#938E82]">
                  平等协作 · 无组长
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {activeGroup.memberIds.map((mid) => {
                  const ag = groupAgents.find((a) => a.ownerMemberId === mid);
                  return (
                    <span
                      key={mid}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-1 text-[11px] text-[#1B1A18]"
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          ag?.presence === "online" ? "bg-[#2D6A4F]" : "bg-[#C4BEB2]"
                        }`}
                      />
                      <span>{memberName(mid)}</span>
                      {ag && (
                        <span className="font-tech text-[9.5px] text-[#938E82]">{ag.kind}</span>
                      )}
                    </span>
                  );
                })}
              </div>
            </section>

            {/* Group Nodes */}
            <section>
              <div className="mb-2 text-[11px] font-semibold tracking-[0.04em] text-[#938E82] uppercase">
                本小组工作流节点 ({groupNodes.length})
              </div>
              {groupNodes.length === 0 ? (
                <div className="rounded-[12px] border border-dashed border-[#DDD6C8] bg-white p-4 text-center text-xs text-[#938E82]">
                  暂无关联节点。可在下方快速创建，或直接把画布卡片拖到左侧小组名上。
                </div>
              ) : (
                <div className="space-y-1.5">
                  {groupNodes.map((gn) => (
                    <button
                      key={gn.id}
                      type="button"
                      onClick={() => onSelectNode(gn.id)}
                      className="flex w-full items-center justify-between gap-2 rounded-[11px] border border-[#E5DFD3] bg-white px-3 py-2 text-left transition hover:border-[#C96442]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <PriorityBadge priority={gn.priority} />
                          <span className="truncate text-[12px] font-semibold text-[#1B1A18]">
                            {gn.title}
                          </span>
                          {gn.groupVisibility === "group_only" && (
                            <Lock className="h-3 w-3 shrink-0 text-[#938E82]" />
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[10.5px] text-[#938E82]">
                          {gn.ownerMemberIds.map(memberName).join("、") || "待认领"} ·{" "}
                          {gn.derivedState.reasons[0]}
                        </div>
                      </div>
                      <InferredStatusBadge
                        status={gn.derivedState.status}
                        isManualOverride={gn.derivedState.isManualOverride}
                      />
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* Cross-Group Direct Dependencies (Never lose sight of blockers!) */}
            {externalNeighbors.length > 0 && (
              <section>
                <div className="mb-2 text-[11px] font-semibold tracking-[0.04em] text-[#938E82] uppercase">
                  跨组直接上下游依赖（画布 65% 半高亮保留）
                </div>
                <div className="space-y-1">
                  {externalNeighbors.map((en) => (
                    <button
                      key={en.id}
                      type="button"
                      onClick={() => onSelectNode(en.id)}
                      className="flex w-full items-center justify-between rounded-lg border border-[#ECE7DC] bg-[#FAF8F3] px-3 py-1.5 text-left text-[11px] text-[#625E55] hover:border-[#D1C9BA] hover:bg-white hover:text-[#1B1A18]"
                    >
                      <span className="truncate">{en.title}</span>
                      <span className="font-tech shrink-0 pl-2 text-[10px]">
                        {en.derivedState.completionPercent}%
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* Inline Group Quick Composer */}
          <div className="border-t border-[#E5DFD3] bg-[#F3F0E8] px-4 py-3">
            <div className="mb-1.5 flex items-center justify-between text-[11px]">
              <span className="font-semibold text-[#1B1A18]">
                在 #{activeGroup.name} 内发起新节点 / Request
              </span>
              <label className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] text-[#625E55]">
                <input
                  type="checkbox"
                  checked={groupComposerPrivate}
                  onChange={(e) => setGroupComposerPrivate(e.target.checked)}
                  className="accent-[#C96442]"
                />
                仅组内与管理员可见
              </label>
            </div>
            <div className="flex gap-1.5">
              <input
                value={groupComposerText}
                onChange={(e) => setGroupComposerText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && groupComposerText.trim() && !busy) {
                    e.preventDefault();
                    void (async () => {
                      setBusy(true);
                      try {
                        const created = await rossyApi.createNode({
                          projectId: snapshot.project.id,
                          title: groupComposerText.trim().slice(0, 48),
                          description: groupComposerText.trim(),
                          track: snapshot.project.defaultTrack,
                          priority: "P2",
                          dependsOn: [],
                          ownerMemberIds: [],
                          groupIds: [activeGroup.id],
                          groupVisibility: groupComposerPrivate ? "group_only" : "project",
                        });
                        await rossyApi.createRequest({
                          nodeId: created.node.id,
                          authorMemberId: currentMemberId,
                          body: groupComposerText.trim(),
                          targetMemberIds: [],
                          blocking: false,
                          acceptanceCriteria: [],
                        });
                        setGroupComposerText("");
                        onToast(`已在「#${activeGroup.name}」发起节点并同步组内 Agent 研判`);
                        onRefresh();
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusy(false);
                      }
                    })();
                  }
                }}
                placeholder="输入需求或任务标题，回车自动归属本小组…"
                className="min-w-0 flex-1 rounded-lg border border-[#E5DFD3] bg-white px-2.5 py-1.5 text-xs text-[#1B1A18] outline-none focus:border-[#C96442]"
              />
              <button
                type="button"
                disabled={busy || !groupComposerText.trim()}
                onClick={async () => {
                  if (!groupComposerText.trim()) return;
                  setBusy(true);
                  try {
                    const created = await rossyApi.createNode({
                      projectId: snapshot.project.id,
                      title: groupComposerText.trim().slice(0, 48),
                      description: groupComposerText.trim(),
                      track: snapshot.project.defaultTrack,
                      priority: "P2",
                      dependsOn: [],
                      ownerMemberIds: [],
                      groupIds: [activeGroup.id],
                      groupVisibility: groupComposerPrivate ? "group_only" : "project",
                    });
                    await rossyApi.createRequest({
                      nodeId: created.node.id,
                      authorMemberId: currentMemberId,
                      body: groupComposerText.trim(),
                      targetMemberIds: [],
                      blocking: false,
                      acceptanceCriteria: [],
                    });
                    setGroupComposerText("");
                    onToast(`已在「#${activeGroup.name}」发起节点并同步组内 Agent 研判`);
                    onRefresh();
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : String(err));
                  } finally {
                    setBusy(false);
                  }
                }}
                className="rounded-lg bg-[#C96442] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#B55535] disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </aside>
      );
    }

    return (
      <aside className="flex h-full flex-col border-l border-[#E5DFD3] bg-[#F6F4EE]">
        {/* Overview Header */}
        <div className="flex items-center justify-between border-b border-[#E5DFD3] px-5 py-3.5">
          <div>
            <div className="font-tech text-[10px] font-medium tracking-[0.05em] text-[#938E82] uppercase">
              TODAY BRIEF · 全景简报
            </div>
            <h2 className="font-editorial mt-0.5 text-[17px] font-semibold text-[#1B1A18]">
              {memberName(currentMemberId)} 的协作驾驶舱
            </h2>
          </div>
          <button
            type="button"
            onClick={onCollapse}
            title="收起右侧栏 (⌘\)"
            className="rounded-lg border border-[#E5DFD3] bg-white p-1.5 text-[#625E55] hover:bg-[#FAF9F5] hover:text-[#1B1A18]"
          >
            <PanelRightClose className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Overview Scroll Feed */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* 1. Action Needed (Top Priority!) */}
          <section>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold tracking-[0.04em] text-[#938E82] uppercase">
                待你拍板 ({pendingDrafts.length + openElicitations.length + snapshot.conflicts.length})
              </span>
              {pendingDrafts.length > 0 && (
                <button
                  type="button"
                  onClick={onOpenPreFlight}
                  className="text-[11px] font-medium text-[#C96442] hover:underline"
                >
                  全部草稿 →
                </button>
              )}
            </div>

            {pendingDrafts.length === 0 &&
            openElicitations.length === 0 &&
            snapshot.conflicts.length === 0 ? (
              <div className="rounded-[12px] border border-[#E5DFD3] bg-white p-3.5 text-xs text-[#625E55]">
                <CheckCircle2 className="mr-1.5 inline h-3.5 w-3.5 text-[#2D6A4F]" />
                目前没有阻塞你的待确认草稿或澄清卡，项目正在自动推进中。
              </div>
            ) : (
              <div className="space-y-2.5">
                {pendingDrafts.slice(0, 2).map((draft) => {
                  const ag = agentOf(draft.agentId);
                  const dn = nodeOf(draft.nodeId);
                  return (
                    <div
                      key={draft.id}
                      className="rounded-[12px] border border-[#E5DFD3] border-l-[3px] border-l-[#C96442] bg-white p-3 shadow-[0_1px_2px_rgba(27,26,24,0.04)]"
                    >
                      <div className="mb-1 flex items-center justify-between text-[10.5px] font-semibold text-[#C96442]">
                        <span className="inline-flex items-center gap-1">
                          <Lock className="h-3 w-3" />
                          仅本人可见 · {ag?.name ?? "Agent"}
                        </span>
                        <button
                          type="button"
                          onClick={() => onSelectNode(draft.nodeId)}
                          className="font-normal text-[#625E55] hover:text-[#1B1A18]"
                        >
                          定位节点 →
                        </button>
                      </div>
                      <div className="text-[12px] font-semibold text-[#1B1A18]">
                        {dn?.title ?? draft.nodeId}
                      </div>
                      {draft.questionsForOwner[0] && (
                        <div className="mt-1 text-[11.5px] leading-relaxed text-[#625E55]">
                          {draft.questionsForOwner[0]}
                        </div>
                      )}
                      <div className="mt-2.5 flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleQuickApproveDraft(draft)}
                          className="rounded-lg bg-[#C96442] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#B55535]"
                        >
                          确认并发布
                        </button>
                        <button
                          type="button"
                          onClick={onOpenPreFlight}
                          className="rounded-lg border border-[#E5DFD3] bg-white px-2.5 py-1 text-[11px] text-[#625E55] hover:bg-[#FAF9F5]"
                        >
                          修改详情
                        </button>
                      </div>
                    </div>
                  );
                })}

                {openElicitations.slice(0, 2).map((el) => {
                  const en = nodeOf(el.nodeId);
                  return (
                    <div
                      key={el.id}
                      className="rounded-[12px] border border-[#E5DFD3] border-l-[3px] border-l-[#A86411] bg-white p-3 shadow-[0_1px_2px_rgba(27,26,24,0.04)]"
                    >
                      <div className="mb-1 flex items-center justify-between text-[10.5px] font-semibold text-[#A86411]">
                        <span>统一澄清卡 · 零刷屏聚合</span>
                        <button
                          type="button"
                          onClick={() => onSelectNode(el.nodeId)}
                          className="font-normal text-[#625E55] hover:text-[#1B1A18]"
                        >
                          {en?.title ?? "查看"} →
                        </button>
                      </div>
                      <p className="line-clamp-2 text-[11.5px] leading-relaxed text-[#1B1A18]">
                        {el.question}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {el.candidates.length > 1 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveElicitationSplit(el)}
                            className="rounded-md bg-[#C96442] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#B55535]"
                          >
                            一键拆分指派
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleResolveSingle(el, currentMemberId)}
                          className="rounded-md border border-[#E5DFD3] bg-white px-2.5 py-1 text-[11px] text-[#625E55] hover:bg-[#FAF9F5]"
                        >
                          由我认领
                        </button>
                      </div>
                    </div>
                  );
                })}

                {snapshot.conflicts.slice(0, 1).map((c) => (
                  <button
                    key={`${c.repoName}_${c.filePath}`}
                    type="button"
                    onClick={() => {
                      const targetId = c.participants[0]?.nodeId;
                      if (targetId) onSelectNode(targetId);
                    }}
                    className="flex w-full items-start gap-2 rounded-[12px] border border-[#F0CBCB] bg-[#FCECEC]/70 p-3 text-left transition hover:bg-[#FCECEC]"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B83B3B]" />
                    <div className="min-w-0 text-[11.5px]">
                      <div className="font-semibold text-[#B83B3B]">
                        Worktree 热点冲突 · {c.filePath.split("/").slice(-1)[0]}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[#625E55]">
                        {c.participants
                          .map((p) => `${memberName(p.memberId)}(${p.branch})`)
                          .join(" × ")}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* 2. Assigned To Me Queue (Click -> Fly Zoom on Map!) */}
          <section>
            <div className="mb-2 text-[11px] font-semibold tracking-[0.04em] text-[#938E82] uppercase">
              指派给我的队列 ({myQueue.length})
            </div>
            <div className="space-y-1.5">
              {myQueue.length === 0 ? (
                <div className="rounded-[12px] border border-dashed border-[#DDD6C8] p-4 text-center text-xs text-[#938E82]">
                  暂无指派给你的节点，可点击左侧地图上的「认领」接手待分配事项。
                </div>
              ) : (
                myQueue.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectNode(item.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-[11px] border border-[#E5DFD3] bg-white px-3 py-2.5 text-left transition hover:border-[#C96442]/60 hover:bg-[#FFFDFA]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <PriorityBadge priority={item.priority} />
                        <span className="truncate text-[12.5px] font-semibold text-[#1B1A18]">
                          {item.title}
                        </span>
                        {isSharedSubNode(item) && (
                          <span className="font-tech shrink-0 rounded bg-[#FBF1DF] px-1 text-[9.5px] text-[#A86411]">
                            ↗共享
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <InferredStatusBadge status={item.derivedState.status} />
                        <span className="font-tech text-[10.5px] text-[#938E82]">
                          {item.derivedState.completionPercent}%
                        </span>
                      </div>
                    </div>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#938E82]" />
                  </button>
                ))
              )}
            </div>
          </section>

          {/* 3. Live Project Activity Pulse */}
          <section>
            <div className="mb-2 text-[11px] font-semibold tracking-[0.04em] text-[#938E82] uppercase">
              项目实时脉搏
            </div>
            <div className="space-y-2">
              {recentPulse.map((item) => {
                const targetNode = nodeOf(item.nodeId);
                const ag = agentOf(item.authorAgentId);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectNode(item.nodeId)}
                    className="block w-full rounded-[11px] border border-[#ECE7DC] bg-white/85 px-3 py-2 text-left transition hover:border-[#D1C9BA] hover:bg-white"
                  >
                    <div className="flex items-center justify-between gap-2 text-[10.5px] text-[#938E82]">
                      <span className="truncate font-medium text-[#1B1A18]">
                        {memberName(item.authorMemberId)}
                        {ag ? ` · ${ag.name}` : ""}
                      </span>
                      <span className="font-tech shrink-0">
                        {formatRelativeTime(item.createdAt)}
                      </span>
                    </div>
                    <div className="mt-0.5 line-clamp-2 text-[11.5px] text-[#625E55]">
                      {item.body}
                    </div>
                    {targetNode && (
                      <div className="mt-1 text-[10px] text-[#C96442]">
                        位于「{targetNode.title}」→
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {/* 4. Quick Global Request Composer */}
        {defaultGlobalNode && (
          <div className="border-t border-[#E5DFD3] bg-[#F6F4EE] p-3.5">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-[#625E55]">快捷发起 Request</span>
              <select
                value={defaultGlobalNode.id}
                onChange={(e) => setGlobalTargetNodeId(e.target.value)}
                className="max-w-[180px] truncate rounded-md border border-[#E5DFD3] bg-white px-2 py-0.5 text-[10.5px] text-[#1B1A18] outline-none"
              >
                {snapshot.nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    归属：{n.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end gap-2">
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={2}
                placeholder="随时记下一条 Request（留空人员将由各 Agent 静默认领）…"
                className="flex-1 resize-none rounded-[9px] border border-[#E5DFD3] bg-white px-3 py-2 text-xs text-[#1B1A18] placeholder-[#938E82] outline-none focus:border-[#C96442]"
              />
              <button
                type="button"
                disabled={busy || !text.trim()}
                onClick={() => {
                  setComposerMode("request");
                  void handleSubmitComposer(defaultGlobalNode);
                }}
                className="inline-flex h-9 items-center gap-1 rounded-[9px] bg-[#C96442] px-3 text-xs font-medium text-white hover:bg-[#B55535] disabled:opacity-45"
              >
                <Send className="h-3.5 w-3.5" />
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
  const nodeWorktrees = snapshot.worktrees.filter((w) => w.nodeId === node.id);
  const nodeConflicts = snapshot.conflicts.filter((c) =>
    c.participants.some((p) => p.nodeId === node.id),
  );
  const isMine = node.ownerMemberIds.includes(currentMemberId);
  const effectiveAutonomy: AutonomyLevel =
    node.autonomyOverride ??
    (node.track === "general" ? "L3_AUTONOMOUS" : "L2_SEMI_AUTO");

  async function handleOverride(status: InferredNodeStatus | null) {
    if (!node) return;
    await rossyApi.overrideNodeStatus(node.id, currentMemberId, status, "人工纠偏");
    setShowOverrideMenu(false);
    onToast(status ? `已临时纠偏为 ${status}` : "已恢复自动状态推导");
    onRefresh();
  }

  async function handleUpdatePriority(nextP: PriorityLevel) {
    if (!node) return;
    await rossyApi.updateNode(node.id, { priority: nextP });
    onToast(`已将优先级更新为 ${nextP}`);
    onRefresh();
  }

  async function handleUpdateAutonomy(nextLevel: AutonomyLevel) {
    if (!node) return;
    await rossyApi.updateNode(node.id, { autonomyOverride: nextLevel });
    onToast(`已将本节点 Agent 自主级别调整为 ${nextLevel}`);
    onRefresh();
  }

  return (
    <aside className="flex h-full flex-col border-l border-[#E5DFD3] bg-[#F6F4EE]">
      {/* Compact Fixed Node Header (<= 3 rows) */}
      <div className="border-b border-[#E5DFD3] px-4 py-3.5">
        {/* Row 1: Back-to-Overview + Priority + Track + Status + Collapse */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onSelectNode(null)}
              title="返回全景简报 (Esc)"
              className="inline-flex items-center gap-1 rounded-md border border-[#E5DFD3] bg-white px-2 py-0.5 text-[10.5px] font-medium text-[#625E55] hover:bg-[#FAF9F5] hover:text-[#1B1A18]"
            >
              <ArrowLeft className="h-3 w-3" />
              全景
            </button>
            <select
              value={node.priority ?? "P2"}
              onChange={(e) => void handleUpdatePriority(e.target.value as PriorityLevel)}
              className="font-tech rounded-md border border-[#E5DFD3] bg-white px-1.5 py-0.5 text-[10.5px] font-semibold text-[#1B1A18] outline-none"
            >
              <option value="P0">P0</option>
              <option value="P1">P1</option>
              <option value="P2">P2</option>
              <option value="P3">P3</option>
            </select>
            <TrackBadge track={node.track} />
          </div>

          <div className="flex items-center gap-1.5">
            <div title={`自动推导依据：${node.derivedState.reasons.join("；")}`}>
              <InferredStatusBadge
                status={node.derivedState.status}
                isManualOverride={node.derivedState.isManualOverride}
              />
            </div>
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowOverrideMenu((v) => !v)}
                className="rounded border border-[#E5DFD3] bg-white px-1.5 py-0.5 text-[10px] text-[#625E55] hover:bg-[#FAF9F5]"
              >
                纠偏
              </button>
              {showOverrideMenu && (
                <div className="absolute right-0 top-6 z-30 w-36 rounded-xl border border-[#E5DFD3] bg-white p-1 text-xs shadow-lg">
                  <button
                    type="button"
                    onClick={() => void handleOverride(null)}
                    className="block w-full rounded-lg px-2.5 py-1.5 text-left font-medium text-[#C96442] hover:bg-[#FAF9F5]"
                  >
                    恢复自动推导
                  </button>
                  {(["active", "blocked", "completed"] as InferredNodeStatus[]).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => void handleOverride(s)}
                      className="block w-full rounded-lg px-2.5 py-1.5 text-left text-[#625E55] hover:bg-[#FAF9F5]"
                    >
                      标为 {s}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onCollapse}
              title="收起右侧栏 (⌘\)"
              className="rounded border border-[#E5DFD3] bg-white p-1 text-[#625E55] hover:bg-[#FAF9F5]"
            >
              <PanelRightClose className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* Row 2: Serif Title + Quick Claim / Smart Reassign */}
        <div className="mt-2 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="font-editorial text-[17.5px] font-semibold leading-snug text-[#1B1A18]">
              {node.title}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[#625E55]">
              <span>
                负责人：
                {node.ownerMemberIds.length > 0
                  ? node.ownerMemberIds.map(memberName).join("、")
                  : "待认领"}
              </span>
              <span className="font-tech text-[#938E82]">
                · {node.derivedState.completionPercent}%
              </span>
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
                    style={{ backgroundColor: gt.bg, color: gt.text }}
                    className="rounded-full px-1.5 py-[0.5px] text-[10px] font-medium hover:brightness-95"
                  >
                    #{grp.name}
                  </button>
                );
              })}
              <div className="relative inline-block">
                <button
                  type="button"
                  onClick={() => setShowGroupMenu((v) => !v)}
                  className="rounded-full border border-dashed border-[#D1C9BA] px-1.5 py-[0.5px] text-[10px] text-[#938E82] hover:border-[#C96442] hover:text-[#1B1A18]"
                >
                  + 小组
                </button>
                {showGroupMenu && (
                  <div className="absolute left-0 top-6 z-30 w-56 rounded-xl border border-[#E5DFD3] bg-white p-2.5 shadow-xl">
                    <div className="mb-1.5 text-[10.5px] font-semibold text-[#938E82]">
                      关联协作小组（节点级属性）
                    </div>
                    <div className="space-y-1">
                      {snapshot.groups
                        .filter((g) => !g.archivedAt)
                        .map((g) => {
                          const assigned = (node.groupIds ?? []).includes(g.id);
                          const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
                          return (
                            <button
                              key={g.id}
                              type="button"
                              onClick={async () => {
                                const nextIds = assigned
                                  ? (node.groupIds ?? []).filter((id) => id !== g.id)
                                  : [...(node.groupIds ?? []), g.id];
                                await rossyApi.updateNode(node.id, { groupIds: nextIds });
                                onToast(
                                  assigned
                                    ? `已从「#${g.name}」移除本节点`
                                    : `已将本节点关联至「#${g.name}」`,
                                );
                                onRefresh();
                              }}
                              className={`flex w-full items-center justify-between rounded-lg px-2 py-1 text-left text-[11px] transition ${
                                assigned
                                  ? "bg-[#FAF8F3] font-semibold text-[#1B1A18]"
                                  : "text-[#625E55] hover:bg-[#FAF9F5]"
                              }`}
                            >
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: gt.spine }}
                                />
                                #{g.name}
                              </span>
                              {assigned && <span className="text-[#2D6A4F]">✓</span>}
                            </button>
                          );
                        })}
                    </div>
                    <div className="mt-2 border-t border-[#ECE7DC] pt-2">
                      <label className="flex cursor-pointer items-center justify-between text-[10.5px] text-[#625E55]">
                        <span>仅小组同伴与管理员可见</span>
                        <input
                          type="checkbox"
                          checked={node.groupVisibility === "group_only"}
                          onChange={async (e) => {
                            await rossyApi.updateNode(node.id, {
                              groupVisibility: e.target.checked ? "group_only" : "project",
                            });
                            onToast(
                              e.target.checked
                                ? "已切换为仅本小组与管理员可见"
                                : "已恢复为项目全员可见",
                            );
                            onRefresh();
                          }}
                          className="accent-[#C96442]"
                        />
                      </label>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="relative flex shrink-0 items-center gap-1">
            {!isMine && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleClaimCurrentNode(node)}
                className="inline-flex items-center gap-1 rounded-lg bg-[#C96442] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#B55535]"
              >
                <Hand className="h-3 w-3" />
                由我认领
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowReassignMenu((v) => !v)}
              title="基于智能推荐快速转派"
              className="inline-flex items-center gap-1 rounded-lg border border-[#E5DFD3] bg-white px-2 py-1 text-[11px] text-[#625E55] hover:bg-[#FAF9F5] hover:text-[#1B1A18]"
            >
              <UserPlus className="h-3 w-3" />
              转派
            </button>
            {showReassignMenu && (
              <div className="absolute right-0 top-8 z-30 w-64 rounded-xl border border-[#E5DFD3] bg-white p-2 shadow-xl">
                <div className="mb-1.5 px-1.5 text-[10.5px] font-semibold text-[#938E82]">
                  智能推荐排序（Workflow + Agent 上下文）
                </div>
                <div className="space-y-1">
                  {nodeRecommendations.map((rec) => (
                    <button
                      key={rec.memberId}
                      type="button"
                      onClick={() => void handleReassignNode(node, rec.memberId)}
                      className="block w-full rounded-lg px-2 py-1.5 text-left transition hover:bg-[#FAF9F5]"
                    >
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="font-semibold text-[#1B1A18]">
                          {rec.displayName}
                        </span>
                        <span className="font-tech text-[10.5px] font-semibold text-[#C96442]">
                          {rec.score}%
                        </span>
                      </div>
                      <div className="truncate text-[10px] text-[#625E55]">
                        {rec.reasons[0]}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Row 3: Context Fly-Jump Bar */}
        {(parentNodes.length > 0 || upstreamNodes.length > 0 || downstreamNodes.length > 0) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[10.5px]">
            {parentNodes.map((p) => (
              <button
                key={`p_${p.id}`}
                type="button"
                onClick={() => onSelectNode(p.id)}
                className="rounded-md border border-[#ECD8B0] bg-[#FBF1DF]/75 px-2 py-0.5 text-[#A86411] hover:bg-[#FBF1DF]"
              >
                ↑ 父项：{p.title}
              </button>
            ))}
            {upstreamNodes.map((u) => (
              <button
                key={`u_${u.id}`}
                type="button"
                onClick={() => onSelectNode(u.id)}
                className="rounded-md border border-[#E5DFD3] bg-white px-2 py-0.5 text-[#625E55] hover:border-[#C96442] hover:text-[#1B1A18]"
              >
                ← {u.title}
              </button>
            ))}
            {downstreamNodes.map((d) => (
              <button
                key={`d_${d.id}`}
                type="button"
                onClick={() => onSelectNode(d.id)}
                className="rounded-md border border-[#E5DFD3] bg-white px-2 py-0.5 text-[#625E55] hover:border-[#C96442] hover:text-[#1B1A18]"
              >
                → {d.title}
              </button>
            ))}
          </div>
        )}

        {/* 3 Segmented Inspector Tabs */}
        <div className="mt-3 grid grid-cols-3 rounded-[9px] border border-[#E5DFD3] bg-[#EAE5DA] p-0.5 text-[11.5px] font-medium">
          <button
            type="button"
            onClick={() => setFocusTab("stream")}
            className={`rounded-[7px] py-1 transition ${
              focusTab === "stream"
                ? "bg-white text-[#1B1A18] shadow-xs"
                : "text-[#625E55] hover:text-[#1B1A18]"
            }`}
          >
            协作流 ({nodeItems.length})
          </button>
          <button
            type="button"
            onClick={() => setFocusTab("structure")}
            className={`rounded-[7px] py-1 transition ${
              focusTab === "structure"
                ? "bg-white text-[#1B1A18] shadow-xs"
                : "text-[#625E55] hover:text-[#1B1A18]"
            }`}
          >
            子项与依赖 ({childSubNodes.length})
          </button>
          <button
            type="button"
            onClick={() => setFocusTab("context")}
            className={`rounded-[7px] py-1 transition ${
              focusTab === "context"
                ? "bg-white text-[#1B1A18] shadow-xs"
                : "text-[#625E55] hover:text-[#1B1A18]"
            }`}
          >
            {node.track === "engineering" ? "Worktree" : "交付与自主"}
          </button>
        </div>
      </div>

      {/* Tab Body */}
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3.5">
        {/* ==================== TAB 1: COLLABORATION STREAM ==================== */}
        {focusTab === "stream" && (
          <>
            {/* Pinned Owner-Private Pre-Flight Drafts */}
            {nodeOwnerDrafts.map((draft) => {
              const ag = agentOf(draft.agentId);
              return (
                <div
                  key={draft.id}
                  className="rounded-[12px] border border-[#E5DFD3] border-l-[3px] border-l-[#C96442] bg-white p-3.5 shadow-[0_1px_2px_rgba(27,26,24,0.04)]"
                >
                  <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-[#C96442]">
                    <span className="inline-flex items-center gap-1">
                      <Lock className="h-3 w-3" />
                      仅 {memberName(draft.ownerMemberId)} 可见 · {ag?.name ?? "Agent"} 完工预检
                    </span>
                    <span className="font-tech">{draft.completionPercent ?? 0}%</span>
                  </div>
                  {draft.questionsForOwner.length > 0 && (
                    <div className="mb-2 text-[12px] leading-relaxed text-[#1B1A18]">
                      问：{draft.questionsForOwner[0]}
                    </div>
                  )}
                  {draft.proposedReplyBody && (
                    <div className="rounded-lg bg-[#F2EFE7] px-3 py-2 text-[11.5px] leading-relaxed text-[#625E55]">
                      拟公开 Reply：{draft.proposedReplyBody}
                    </div>
                  )}
                  <div className="mt-2.5 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleQuickApproveDraft(draft)}
                      className="rounded-lg bg-[#C96442] px-3 py-1 text-[11.5px] font-medium text-white hover:bg-[#B55535]"
                    >
                      确认并一并发送
                    </button>
                    <button
                      type="button"
                      onClick={onOpenPreFlight}
                      className="rounded-lg border border-[#E5DFD3] bg-white px-3 py-1 text-[11.5px] font-medium text-[#625E55] hover:bg-[#FAF9F5]"
                    >
                      展开编辑
                    </button>
                  </div>
                </div>
              );
            })}

            {/* Pinned Open Unified Elicitations */}
            {openElicitations.map((el) => (
              <div
                key={el.id}
                className="rounded-[12px] border border-[#E5DFD3] border-l-[3px] border-l-[#A86411] bg-white p-3.5 shadow-[0_1px_2px_rgba(27,26,24,0.04)]"
              >
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-[#A86411]">
                  <span>统一实时澄清 · 已聚合多 Agent 研判</span>
                  <span className="font-normal">零刷屏</span>
                </div>
                <p className="text-[12px] leading-relaxed text-[#1B1A18]">{el.question}</p>

                {el.candidates.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {el.candidates.map((c) => (
                      <div
                        key={`${c.memberId}_${c.agentId ?? ""}`}
                        className="flex items-center justify-between gap-2 rounded-lg bg-[#F2EFE7] px-2.5 py-1.5 text-[11.5px]"
                      >
                        <div className="min-w-0 text-[#625E55]">
                          <strong className="font-semibold text-[#1B1A18]">
                            {memberName(c.memberId)}
                          </strong>
                          <span> · {c.suggestedScope || c.reason}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-tech text-[10.5px] text-[#625E55]">
                            {Math.round(c.confidence * 100)}%
                          </span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveSingle(el, c.memberId)}
                            className="rounded border border-[#D1C9BA] bg-white px-1.5 py-0.5 text-[10px] text-[#1B1A18] hover:bg-[#FAF9F5]"
                          >
                            单指
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {el.offlineHints.length > 0 && (
                  <div className="mt-2 rounded-lg bg-[#FAF9F5] px-2.5 py-1.5 text-[10.5px] text-[#938E82]">
                    离线提示：{el.offlineHints.map((h) => h.reason).join("；")}
                  </div>
                )}

                <div className="mt-2.5 flex flex-wrap gap-2">
                  {el.candidates.length > 1 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleResolveElicitationSplit(el)}
                      className="rounded-lg bg-[#C96442] px-3 py-1 text-[11.5px] font-medium text-white hover:bg-[#B55535]"
                    >
                      一键拆分指派
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResolveSingle(el, currentMemberId)}
                    className="rounded-lg border border-[#E5DFD3] bg-white px-2.5 py-1 text-[11px] text-[#1B1A18] hover:bg-[#FAF9F5]"
                  >
                    由我认领
                  </button>
                </div>
              </div>
            ))}

            {/* Stream Filter Bar + Dual-Track Completion Trigger */}
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex gap-1 text-[10.5px]">
                {(
                  [
                    ["all", "全部"],
                    ["open_requests", "未解决 Request"],
                    ["replies", "交付汇报"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStreamFilter(key)}
                    className={`rounded-full px-2 py-0.5 transition ${
                      streamFilter === key
                        ? "bg-[#1B1A18] text-white"
                        : "bg-[#EAE5DA] text-[#625E55] hover:text-[#1B1A18]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleTestDualTrackCompletion(node)}
                className="inline-flex items-center gap-1 rounded-md border border-[#E5DFD3] bg-white px-2 py-0.5 text-[10.5px] font-medium text-[#1B1A18] hover:border-[#C96442]"
                title={
                  node.track === "general"
                    ? "非研发轨默认 L3 高自主自动发布"
                    : "研发轨默认 L2 先经本人私密预检"
                }
              >
                <Sparkles className="h-3 w-3 text-[#C96442]" />
                {node.track === "general" ? "L3 汇报" : "L2 预检"}
              </button>
            </div>

            {/* Thread Stream */}
            {filteredNodeItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#DDD6C8] p-6 text-center text-xs text-[#938E82]">
                暂无匹配的协作记录，可在下方发起 Request 或拆分子项。
              </div>
            ) : (
              filteredNodeItems.map((item) => {
                const ag = agentOf(item.authorAgentId);
                const isReq = item.kind === "request";
                const isReply = item.kind === "reply";
                return (
                  <div
                    key={item.id}
                    className="rounded-[12px] border border-[#E5DFD3] bg-white p-3.5 text-xs shadow-[0_1px_2px_rgba(27,26,24,0.03)]"
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-[#938E82]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <strong className="font-semibold text-[#1B1A18]">
                          {memberName(item.authorMemberId)}
                        </strong>
                        {ag && (
                          <span>
                            · via {ag.name} ({item.approvedByOwner ? "已确认" : "L3 自动"})
                          </span>
                        )}
                        {isReq && (
                          <>
                            <span className="font-tech rounded bg-[#F2EFE7] px-1.5 py-0.5 text-[9.5px] text-[#625E55]">
                              REQUEST
                            </span>
                            {item.request?.priority && (
                              <PriorityBadge priority={item.request.priority} />
                            )}
                          </>
                        )}
                        {isReply && (
                          <span className="font-tech rounded bg-[#E9F3EE] px-1.5 py-0.5 text-[9.5px] text-[#2D6A4F]">
                            REPLY
                          </span>
                        )}
                      </div>
                      <span className="font-tech shrink-0 text-[10px]">
                        {formatRelativeTime(item.createdAt)}
                      </span>
                    </div>

                    <div className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-[#1B1A18]">
                      {item.body}
                    </div>

                    {item.request && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#F0ECE3] pt-2 text-[11px] text-[#625E55]">
                        <div>
                          归属：
                          {item.request.targetMemberIds.length > 0
                            ? item.request.targetMemberIds.map(memberName).join("、")
                            : "未指定（多 Agent 研判）"}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {item.request.status === "triaging" && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleSimulateTriage(item.request!.requestId)}
                              className="rounded-md bg-[#FBF1DF] px-2 py-0.5 text-[10px] font-medium text-[#A86411] hover:bg-[#F7E5C4]"
                            >
                              触发静默研判
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setComposerMode("subnode");
                              setGroundingEventId(item.id);
                              onToast("已引用此 Request 作为来源依据，在下方输入子项标题即可拆分");
                            }}
                            className="rounded-md border border-[#E5DFD3] bg-[#FAF9F5] px-2 py-0.5 text-[10px] text-[#625E55] hover:border-[#C96442] hover:text-[#C96442]"
                          >
                            + 拆子项
                          </button>
                        </div>
                      </div>
                    )}

                    {item.reply && item.reply.evidence.length > 0 && (
                      <div className="mt-2 border-t border-[#F0ECE3] pt-1.5 text-[11px] text-[#2D6A4F]">
                        交付证据：{item.reply.evidence.join(" · ")}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </>
        )}

        {/* ==================== TAB 2: SUB-REQUESTS & DEPENDENCIES ==================== */}
        {focusTab === "structure" && (
          <div className="space-y-4">
            {/* Attached Sub-Nodes */}
            <section>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-semibold tracking-[0.04em] text-[#938E82] uppercase">
                  挂载的子 Request ({childSubNodes.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setComposerMode("subnode");
                    onToast("已在下方切换为「拆分子 Request」模式");
                  }}
                  className="text-[11px] font-medium text-[#C96442] hover:underline"
                >
                  + 新建子项
                </button>
              </div>

              {childSubNodes.length === 0 ? (
                <div className="rounded-[12px] border border-dashed border-[#DDD6C8] bg-white/60 p-4 text-center text-xs text-[#938E82]">
                  本节点暂未挂载子 Request，可在下方拆分或直接关联已有子项。
                </div>
              ) : (
                <div className="space-y-2">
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
                      <div
                        key={sub.id}
                        className="rounded-[12px] border border-[#E5DFD3] bg-white p-3 text-xs shadow-[0_1px_2px_rgba(27,26,24,0.03)]"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectNode(sub.id)}
                            className="text-left hover:text-[#C96442]"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <PriorityBadge priority={sub.priority} />
                              <span className="font-semibold text-[#1B1A18]">{sub.title}</span>
                              {shared && (
                                <span className="font-tech inline-flex items-center gap-0.5 rounded bg-[#FBF1DF] px-1.5 py-[1px] text-[9.5px] font-semibold text-[#A86411]">
                                  <GitFork className="h-2.5 w-2.5" />
                                  共享 ×{parents.length}
                                </span>
                              )}
                            </div>
                          </button>
                          <InferredStatusBadge status={sub.derivedState.status} />
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10.5px] text-[#625E55]">
                          <span>
                            负责人：
                            {sub.ownerMemberIds.length > 0
                              ? sub.ownerMemberIds.map(memberName).join("、")
                              : "待认领"}
                          </span>
                          <span className="rounded bg-[#F2EFE7] px-1.5 py-[1px] text-[10px]">
                            {vis.displayMode === "satellite"
                              ? `画布卫星外显（${vis.reasons[0]}）`
                              : "父卡微轨条"}
                          </span>
                        </div>

                        {shared && (
                          <div className="mt-1.5 text-[10.5px] text-[#A86411]">
                            同时挂载于：{parents.map((pid) => nodeOf(pid)?.title ?? pid).join(" · ")}
                          </div>
                        )}

                        {sub.groundedInEventIds.length > 0 && (
                          <div className="font-tech mt-1 text-[10px] text-[#938E82]">
                            来源溯源（防幻觉）：{sub.groundedInEventIds.join(", ")}
                          </div>
                        )}

                        <div className="mt-2 flex items-center justify-between border-t border-[#F0ECE3] pt-2 text-[10.5px]">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleTogglePromoteToCanvas(sub)}
                            className="text-[#625E55] hover:text-[#C96442]"
                          >
                            {sub.promotedToCanvas ? "取消强制画布外显" : "固定外显为画布卫星节点"}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleUnlinkSubNode(node.id, sub.id)}
                            className="inline-flex items-center gap-0.5 text-[#938E82] hover:text-[#B83B3B]"
                          >
                            <Unlink className="h-3 w-3" />
                            解除挂载
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Link Existing Node as Shared Sub-Node (Anti-Duplicate!) */}
              {linkableCandidates.length > 0 && (
                <div className="mt-3 rounded-[11px] border border-[#E5DFD3] bg-white p-3">
                  <div className="mb-1.5 flex items-center gap-1 text-[11px] font-semibold text-[#1B1A18]">
                    <Link2 className="h-3.5 w-3.5 text-[#A86411]" />
                    共享挂载已有项（单实体 DAG · 防重复）
                  </div>
                  <div className="flex gap-1.5">
                    <select
                      value={linkCandidateId}
                      onChange={(e) => setLinkCandidateId(e.target.value)}
                      className="min-w-0 flex-1 rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2 py-1.5 text-[11px] text-[#1B1A18] outline-none"
                    >
                      <option value="">选择项目中已存在的节点/子项…</option>
                      {linkableCandidates.map((c) => (
                        <option key={c.id} value={c.id}>
                          [{c.priority ?? "P2"}] {c.title}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy || !linkCandidateId}
                      onClick={() => void handleMountExistingAsSubNode(node.id, linkCandidateId)}
                      className="shrink-0 rounded-lg bg-[#1B1A18] px-3 py-1.5 text-[11px] font-medium text-white hover:bg-[#33312E] disabled:opacity-40"
                    >
                      共享挂载
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Upstream & Downstream Dependencies */}
            <section className="rounded-[12px] border border-[#E5DFD3] bg-white p-3.5 text-xs">
              <div className="mb-2 text-[11px] font-semibold tracking-[0.04em] text-[#938E82] uppercase">
                工作流上下游依赖（点击飞镜跳转）
              </div>
              <div className="mb-2.5">
                <div className="mb-1 text-[11px] text-[#938E82]">上游前置：</div>
                {upstreamNodes.length === 0 ? (
                  <div className="text-[11px] text-[#938E82]">无前置依赖（起始节点）</div>
                ) : (
                  <div className="space-y-1">
                    {upstreamNodes.map((u) => (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() => onSelectNode(u.id)}
                        className="flex w-full items-center justify-between rounded-lg bg-[#FAF9F5] px-2.5 py-1.5 text-left hover:bg-[#F2EFE7]"
                      >
                        <span className="font-medium text-[#1B1A18]">← {u.title}</span>
                        <InferredStatusBadge status={u.derivedState.status} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <div className="mb-1 text-[11px] text-[#938E82]">下游受影响节点：</div>
                {downstreamNodes.length === 0 ? (
                  <div className="text-[11px] text-[#938E82]">无下游节点（末端节点）</div>
                ) : (
                  <div className="space-y-1">
                    {downstreamNodes.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => onSelectNode(d.id)}
                        className="flex w-full items-center justify-between rounded-lg bg-[#FAF9F5] px-2.5 py-1.5 text-left hover:bg-[#F2EFE7]"
                      >
                        <span className="font-medium text-[#1B1A18]">→ {d.title}</span>
                        <InferredStatusBadge status={d.derivedState.status} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {/* ==================== TAB 3: DUAL-TRACK CONTEXT & DELIVERABLES ==================== */}
        {focusTab === "context" && (
          <div className="space-y-3.5 text-xs">
            {/* Automatic State Inference Transparency Card */}
            <div className="rounded-[12px] border border-[#E5DFD3] bg-white p-3.5">
              <div className="mb-1 text-[11px] font-semibold tracking-[0.04em] text-[#938E82] uppercase">
                实时状态自动推导依据
              </div>
              <ul className="space-y-1 text-[11.5px] leading-relaxed text-[#625E55]">
                {node.derivedState.reasons.map((r, i) => (
                  <li key={i}>• {r}</li>
                ))}
              </ul>
            </div>

            {node.track === "engineering" ? (
              /* Engineering Track: Worktree Telemetry & Conflict Panel */
              <div className="rounded-[12px] border border-[#E5DFD3] bg-white p-3.5">
                <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.04em] text-[#C96442] uppercase">
                  <GitBranch className="h-3.5 w-3.5" />
                  研发轨 · Git Worktree 遥测
                </div>
                {nodeWorktrees.length === 0 ? (
                  <div className="text-[11.5px] text-[#938E82]">
                    该节点尚未绑定活跃 Worktree。在左侧「Worktree 冲突雷达」或本地 Agent 上报分支后自动关联。
                  </div>
                ) : (
                  nodeWorktrees.map((wt) => (
                    <div key={`${wt.agentId}_${wt.branch}`} className="space-y-2">
                      <div className="font-tech flex items-center justify-between rounded-lg bg-[#F2EFE7] px-2.5 py-1.5 text-[11px] text-[#1B1A18]">
                        <span>{wt.branch}</span>
                        <span
                          className={
                            wt.testStatus === "passing"
                              ? "text-[#2D6A4F]"
                              : wt.testStatus === "failing"
                                ? "text-[#B83B3B]"
                                : "text-[#938E82]"
                          }
                        >
                          {wt.testStatus}
                        </span>
                      </div>
                      {wt.githubPr && (
                        <div className="rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] p-2.5 text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-tech font-semibold text-[#1B1A18]">
                              GitHub PR #{wt.githubPr.number} · {wt.githubPr.state}
                            </span>
                            <span
                              className={`font-tech rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                wt.githubPr.ciStatus === "failing" ||
                                wt.githubPr.mergeable === "CONFLICTING"
                                  ? "bg-[#FCECEC] text-[#B83B3B]"
                                  : wt.githubPr.ciStatus === "passing"
                                    ? "bg-[#E9F3EE] text-[#2D6A4F]"
                                    : "bg-[#FBF1DF] text-[#A86411]"
                              }`}
                            >
                              CI {wt.githubPr.ciStatus}
                            </span>
                          </div>
                          <div className="mt-1 text-[#625E55]">{wt.githubPr.title}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-[#938E82]">
                            {wt.githubPr.reviewDecision && (
                              <span>Review: {wt.githubPr.reviewDecision}</span>
                            )}
                            {wt.githubPr.mergeable && (
                              <span>Merge: {wt.githubPr.mergeable}</span>
                            )}
                          </div>
                          {wt.githubPr.failingChecks && wt.githubPr.failingChecks.length > 0 && (
                            <div className="mt-1 text-[10.5px] text-[#B83B3B]">
                              失败项：{wt.githubPr.failingChecks.join("、")}
                            </div>
                          )}
                        </div>
                      )}
                      {wt.latestCommit && (
                        <div className="font-tech text-[10.5px] text-[#625E55]">
                          最新提交：{wt.latestCommit}
                        </div>
                      )}
                      <div>
                        <div className="mb-1 text-[10.5px] text-[#938E82]">
                          活跃修改路径（仅同步路径，保护未推送源码）：
                        </div>
                        <div className="space-y-1">
                          {wt.changedFiles.map((f) => (
                            <div
                              key={f}
                              className="font-tech rounded bg-[#FAF9F5] px-2 py-1 text-[10.5px] text-[#625E55]"
                            >
                              {f}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  ))
                )}

                {nodeConflicts.length > 0 && (
                  <div className="mt-3 rounded-lg border border-[#F0CBCB] bg-[#FCECEC] p-2.5 text-[11px] text-[#B83B3B]">
                    <div className="font-semibold">检测到跨成员热点文件重叠：</div>
                    {nodeConflicts.map((c) => (
                      <div key={c.filePath} className="font-tech mt-1 text-[10.5px]">
                        • {c.filePath}（
                        {c.participants.map((p) => memberName(p.memberId)).join(" × ")}）
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              /* General Track: Deliverables & Acceptance Criteria */
              <div className="rounded-[12px] border border-[#E5DFD3] bg-white p-3.5">
                <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.04em] text-[#2D6A4F] uppercase">
                  <FileText className="h-3.5 w-3.5" />
                  非研发轨 · 交付物与验收标准
                </div>
                {node.artifactRefs.length === 0 ? (
                  <div className="text-[11.5px] text-[#938E82]">
                    暂无已关联文档/表格附件，Agent 完成工作后会自动附带交付物链接。
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {node.artifactRefs.map((art) => (
                      <div
                        key={art.id}
                        className="flex items-center justify-between rounded-lg bg-[#F2EFE7] px-2.5 py-2 text-[11px]"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[#1B1A18]">{art.title}</div>
                          <div className="font-tech truncate text-[10px] text-[#938E82]">
                            {art.uri}
                          </div>
                        </div>
                        <span className="font-tech shrink-0 rounded bg-white px-1.5 py-0.5 text-[9.5px] text-[#625E55] uppercase">
                          {art.kind}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Agent Autonomy Guardrail Selector */}
            <div className="rounded-[12px] border border-[#E5DFD3] bg-white p-3.5">
              <div className="mb-2 text-[11px] font-semibold tracking-[0.04em] text-[#938E82] uppercase">
                本节点 Agent 自主级别
              </div>
              <div className="grid grid-cols-3 gap-1.5 text-[10.5px]">
                {(
                  [
                    ["L1_STRICT_DRAFT", "L1 严格草稿"],
                    ["L2_SEMI_AUTO", "L2 完工确认"],
                    ["L3_AUTONOMOUS", "L3 高自主"],
                  ] as const
                ).map(([lvl, label]) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => void handleUpdateAutonomy(lvl)}
                    className={`rounded-lg border px-2 py-2 text-center font-medium transition ${
                      effectiveAutonomy === lvl
                        ? "border-[#C96442] bg-[#F9EAE3] text-[#C96442]"
                        : "border-[#E5DFD3] bg-[#FAF9F5] text-[#625E55] hover:border-[#D1C9BA]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[10.5px] leading-relaxed text-[#938E82]">
                {effectiveAutonomy === "L3_AUTONOMOUS"
                  ? "L3 高自主：无高风险标记且置信度 ≥ 0.85 时，Agent 可直接发布 Reply 并推进流程（受防无限循环最大 2 跳保护）。"
                  : effectiveAutonomy === "L2_SEMI_AUTO"
                    ? "L2 半自主：常规进度可自动同步，涉及节点完工或对外派发时先经负责人私密预检确认。"
                    : "L1 严格草稿：Agent 的所有公开发言均先进入负责人个人私密通道确认。"}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Fixed Smart Composer with Live Pre-Write Duplicate Detection */}
      <div className="border-t border-[#E5DFD3] bg-[#F6F4EE] p-3.5">
        {/* Live Anti-Duplicate Banner */}
        {similarDraftMatches.length > 0 && (
          <div className="mb-2 rounded-[10px] border border-[#E5C98E] bg-[#FBF1DF] px-3 py-2 text-[11px] text-[#87500D]">
            <div className="font-semibold">
              防重复提示：与已有项「{similarDraftMatches[0]!.title}」相似度{" "}
              {Math.round(similarDraftMatches[0]!.score * 100)}%
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void handleMountExistingAsSubNode(node.id, similarDraftMatches[0]!.nodeId)
                }
                className="rounded-md bg-[#A86411] px-2 py-0.5 text-[10.5px] font-medium text-white hover:bg-[#8E530D]"
              >
                改为共享挂载该项
              </button>
              {similarDraftMatches[0]!.severity === "block" && composerMode === "subnode" && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSubmitComposer(node, true)}
                  className="rounded-md border border-[#D4B678] bg-white px-2 py-0.5 text-[10.5px] text-[#625E55]"
                >
                  仍要强制新建
                </button>
              )}
            </div>
          </div>
        )}

        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-[#E5DFD3] bg-[#EFECE3] p-0.5 text-[10.5px]">
            {(
              [
                ["request", "发起 Request"],
                ["subnode", "拆子项"],
                ["comment", "普通评论"],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => setComposerMode(m)}
                className={`rounded-md px-2 py-0.5 font-medium transition ${
                  composerMode === m
                    ? "bg-white text-[#1B1A18] shadow-xs"
                    : "text-[#625E55] hover:text-[#1B1A18]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {composerMode !== "comment" && (
            <div className="flex items-center gap-1.5">
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as PriorityLevel)}
                className="font-tech rounded border border-[#E5DFD3] bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#1B1A18]"
              >
                <option value="P0">P0</option>
                <option value="P1">P1</option>
                <option value="P2">P2</option>
                <option value="P3">P3</option>
              </select>
              <label className="flex items-center gap-1 text-[10.5px] text-[#625E55]">
                <input
                  type="checkbox"
                  checked={blocking}
                  onChange={(e) => setBlocking(e.target.checked)}
                  className="accent-[#C96442]"
                />
                阻塞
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
                  onClick={() => toggleTarget(m.id)}
                  className={`rounded-md border px-1.5 py-0.5 text-[10px] transition ${
                    active
                      ? "border-[#C96442] bg-[#F9EAE3] font-medium text-[#C96442]"
                      : "border-[#E5DFD3] bg-white text-[#625E55] hover:border-[#D1C9BA]"
                  }`}
                >
                  @{m.displayName}
                </button>
              );
            })}
          </div>
        )}

        <div className="flex items-end gap-2">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            placeholder={
              composerMode === "subnode"
                ? `在「${node.title}」下拆分子 Request（实时语义查重防重复）…`
                : composerMode === "request"
                  ? "发起 Request（留空人员将由各 Agent 静默研判）…"
                  : "写下评论…"
            }
            className="flex-1 resize-none rounded-[9px] border border-[#E5DFD3] bg-white px-3 py-2 text-xs text-[#1B1A18] placeholder-[#938E82] outline-none focus:border-[#C96442]"
          />
          <button
            type="button"
            disabled={busy || !text.trim()}
            onClick={() => void handleSubmitComposer(node)}
            className="inline-flex h-9 items-center gap-1.5 rounded-[9px] bg-[#C96442] px-3 text-xs font-medium text-white hover:bg-[#B55535] disabled:opacity-45"
          >
            <Send className="h-3.5 w-3.5" />
            发送
          </button>
        </div>
      </div>
    </aside>
  );
}

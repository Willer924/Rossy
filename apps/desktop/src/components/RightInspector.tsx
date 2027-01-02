import { VersionWorkspace } from "./delivery/DeliveryVersions";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  FileText,
  GitFork,
  Lock,
  MapPin,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  PanelRightClose,
  Plus,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { resolveNodeAccountability } from "../../../../packages/protocol/src/permissions.ts";
import { useI18n } from "../i18n";
import { rossyApi } from "../api";
import { getShortcutHints } from "../utils/platform";
import type {
  AutonomyLevel,
  DeviceSettingsV2,
  EnrichedWorkNode,
  InferredNodeStatus,
  PriorityLevel,
  ProjectGroup,
  ProjectSnapshot,
} from "../types";
import {
  GROUP_COLOR_TOKENS,
  PRIORITY_ORDER,
  canMemberDeleteNode,
  classifySubNodeVisibility,
  extractMentionedMemberIds,
  findSimilarNodesLocal,
  formatRelativeTime,
  getAllParentIds,
  getGroupLensSets,
  isSharedSubNode,
  isSubNode,
  isWaitingOnPredecessorsOnly,
  suggestPredecessorNodes,
  wouldCreateDependencyCycleLocal,
} from "../utils/workflow";
import {
  selectLatestActiveArtifacts,
  selectPendingConsentDispatches,
  selectUpstreamHandoffArtifacts,
} from "../utils/handoff";
import {
  AssigneePickerPopover,
  type AssigneePickerAnchor,
} from "./AssigneePickerPopover";
import { AgentBrandIcon } from "./BrandIcons";
import { DyadBadge } from "./DyadBadge";
import { Avatar, GroupSwatch, IdentityDot } from "./Identity";
import { MentionTextarea } from "./MentionTextarea";
import { NodeAcceptanceSection } from "./NodeAcceptanceSection";
import { NodeArtifactsSection, UpstreamHandoffsSection } from "./NodeArtifactsSection";
import { NodeCollabIntelSection } from "./NodeCollabIntelSection";
import { NodeExecutionSection } from "./NodeExecutionSection";
import { PredecessorPicker } from "./PredecessorPicker";
import { InferredStatusBadge, PriorityBadge, TrackBadge } from "./StatusBadge";
import { DraftCard } from "./shared/DraftCard";
import { ElicitationCard } from "./shared/ElicitationCard";
import { ConfirmDialog } from "./ui/Dialog";

type FocusTab = "discussion" | "docs" | "details";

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
  isExplicitDemoTools = false,
  expandAllSubNodes,
  deviceSettings,
  onUpdateDeviceSettings,
  onSelectNode,
  onSelectGroup,
  onLocateOnCanvas,
  onOpenSettingsGroups,
  onCollapse,
  onRefresh,
  onOpenFollowUpModal,
  onRequestDeleteNode,
  focusComposerNonce = 0,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  node: EnrichedWorkNode | null;
  activeGroupId: string | null;
  currentMemberId: string;
  isExplicitDemoTools?: boolean;
  expandAllSubNodes: boolean;
  deviceSettings: DeviceSettingsV2;
  onUpdateDeviceSettings: (next: DeviceSettingsV2) => void;
  onSelectNode: (nodeId: string | null) => void;
  onSelectGroup: (groupId: string | null) => void;
  onLocateOnCanvas?: (nodeId: string) => void;
  onOpenSettingsGroups?: () => void;
  onCollapse: () => void;
  onRefresh: () => void;
  onOpenFollowUpModal?: (node: EnrichedWorkNode) => void;
  onRequestDeleteNode?: (node: EnrichedWorkNode) => void;
  focusComposerNonce?: number;
  onToast: (
    msg: string,
    undo?: { label?: string; onUndo: () => void | Promise<void> },
  ) => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [focusTab, setFocusTab] = useState<FocusTab>("discussion");
  const [streamFilter, setStreamFilter] = useState<StreamFilter>("all");
  const [composerMode, setComposerMode] = useState<"request" | "subnode" | "comment">("request");
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [text, setText] = useState("");
  const [selectedTargetsState, setSelectedTargets] = useState<string[]>([]);
  const selectedTargets = selectedTargetsState;
  const [priority, setPriority] = useState<PriorityLevel>("P2");
  const [requestIntent, setRequestIntent] = useState<"ask" | "handoff" | "accept" | "deliver">("ask");
  const [handoffMode, setHandoffMode] = useState<"replace_primary" | "add_co_owner">("replace_primary");
  const [retainPreviousOwner, setRetainPreviousOwner] = useState(false);
  const [decliningThreadReqId, setDecliningThreadReqId] = useState<string | null>(null);
  const [threadDeclineReason, setThreadDeclineReason] = useState("");
  const [blocking, setBlocking] = useState(false);
  const [business, setBusiness] = useState(false);
  const [groundingEventIdState, setGroundingEventId] = useState<string | null>(null);
  const groundingEventId = groundingEventIdState;
  const [groupComposerText, setGroupComposerText] = useState("");
  const [groupComposerPrivate, setGroupComposerPrivate] = useState(false);
  const [groupManualDepIds, setGroupManualDepIds] = useState<string[]>([]);
  const [groupDismissedAutoDepIds, setGroupDismissedAutoDepIds] = useState<string[]>([]);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [groupMentionTargets, setGroupMentionTargets] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [showOverrideMenu, setShowOverrideMenu] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [descExpanded, setDescExpanded] = useState(false);
  const [showStatusReasons, setShowStatusReasons] = useState(false);
  const [quickPushingId, setQuickPushingId] = useState<string | null>(null);
  const [assigneeAnchor, setAssigneeAnchor] = useState<AssigneePickerAnchor | null>(null);
  const [linkCandidateId, setLinkCandidateId] = useState("");
  const [depCandidateId, setDepCandidateId] = useState("");
  const [relatedCandidateId, setRelatedCandidateId] = useState("");
  const composerBoxRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const overrideMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDescExpanded(false);
    setShowStatusReasons(false);
    setShowMoreMenu(false);
    setShowOverrideMenu(false);
    setComposerExpanded(false);
  }, [node?.id]);

  useEffect(() => {
    if (!showMoreMenu && !showOverrideMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (showMoreMenu && moreMenuRef.current && target && !moreMenuRef.current.contains(target)) {
        setShowMoreMenu(false);
      }
      if (
        showOverrideMenu &&
        overrideMenuRef.current &&
        target &&
        !overrideMenuRef.current.contains(target)
      ) {
        setShowOverrideMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowMoreMenu(false);
        setShowOverrideMenu(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [showMoreMenu, showOverrideMenu]);

  useEffect(() => {
    if (!focusComposerNonce || !node) return;
    setFocusTab("discussion");
    setComposerExpanded(true);
    const timer = setTimeout(() => {
      const ta = composerBoxRef.current?.querySelector("textarea");
      ta?.focus();
    }, 40);
    return () => clearTimeout(timer);
  }, [focusComposerNonce, node?.id]);

  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expanded]);

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const agentOf = (id?: string) => snapshot.agents.find((a) => a.id === id);
  const primaryAgentOfMember = (memberId: string) =>
    snapshot.agents.find(
      (a) => a.ownerMemberId === memberId && !a.revokedAt && a.presence === "online",
    ) ??
    snapshot.agents.find((a) => a.ownerMemberId === memberId && !a.revokedAt) ??
    null;
  const nodeOf = (id: string) => snapshot.nodes.find((n) => n.id === id);

  function renderDetentToggle() {
    return (
      <button
        type="button"
        data-testid="inspector-detent-toggle"
        onClick={() => setExpanded((v) => !v)}
        title={
          expanded
            ? t("收起至 408px 快速检查器（Esc）", "Collapse to 408px quick inspector (Esc)")
            : t("展开 720px 专注纸面（适合阅读文档、Diff 与验收清单）", "Expand to 720px editorial sheet")
        }
        className={`inline-flex items-center gap-1 rounded-btn border px-2 py-0.5 text-caption font-medium transition-colors ${
          expanded
            ? "border-ink bg-ink text-ink-fg hover:bg-ink-hover"
            : "border-rule bg-paper text-ink-2 hover:border-rule-strong hover:text-ink"
        }`}
      >
        {expanded ? (
          <>
            <Minimize2 className="h-3 w-3 shrink-0" />
            <span>{t("收起 408px", "408px")}</span>
          </>
        ) : (
          <>
            <Maximize2 className="h-3 w-3 shrink-0" />
            <span>{t("专注纸面", "720px")}</span>
          </>
        )}
      </button>
    );
  }

  function renderWithDetent(sheetEl: ReactNode, overlays?: ReactNode) {
    if (!expanded || typeof document === "undefined") {
      return (
        <>
          {sheetEl}
          {overlays}
        </>
      );
    }
    return (
      <>
        <div
          aria-hidden="true"
          className="h-full w-full border-l border-rule bg-sunken/35"
        />
        {createPortal(
          <div
            data-testid="inspector-expanded-backdrop"
            onClick={(e) => {
              if (e.target === e.currentTarget) setExpanded(false);
            }}
            className="fixed inset-0 z-40 flex justify-end bg-backdrop/45"
          >
            <div className="h-full w-[720px] max-w-[94vw] shadow-modal transition-[width] duration-200">
              {sheetEl}
            </div>
          </div>,
          document.body,
        )}
        {overlays}
      </>
    );
  }

  // Instant 0ms pre-write semantic duplicate guard while typing!
  const similarDraftMatches = useMemo(() => {
    if (composerMode === "comment") return [];
    return findSimilarNodesLocal(snapshot.nodes, text, node?.id);
  }, [snapshot.nodes, text, composerMode, node?.id]);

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
    setSelectedTargets((prev) => {
      if (prev.includes(memberId)) {
        return prev.filter((id) => id !== memberId);
      }
      if (
        composerMode === "request" &&
        requestIntent === "handoff" &&
        handoffMode === "replace_primary"
      ) {
        return [memberId];
      }
      return [...prev, memberId];
    });
  }

  async function handleRespondHandoffInThread(
    requestId: string,
    decision: "accept" | "decline" | "cancel",
    reason?: string,
  ) {
    if (decision === "decline" && !(reason ?? "").trim()) {
      onToast("请填写拒绝接手的简短原因");
      return;
    }
    setBusy(true);
    try {
      await rossyApi.respondHandoffRequest({
        requestId,
        decision,
        ...(reason?.trim() ? { reason: reason.trim() } : {}),
      });
      setDecliningThreadReqId(null);
      setThreadDeclineReason("");
      onToast(
        decision === "accept"
          ? "已确认接手节点责任（不会自动授权你的个人 Agent）"
          : decision === "decline"
            ? "已婉拒接手邀请，当前责任保持不变"
            : "已撤回接手邀请",
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleClaimCurrentNode(targetNode: EnrichedWorkNode) {
    const prevOwners = [...targetNode.ownerMemberIds];
    setBusy(true);
    try {
      await rossyApi.assignNode({
        nodeId: targetNode.id,
        memberIds: [currentMemberId],
        actorMemberId: currentMemberId,
        mode: "claim",
      });
      onToast(
        prevOwners.length === 0
          ? `已认领 ${targetNode.title}`
          : `已加入负责 ${targetNode.title}`,
        {
          label: "撤销",
          onUndo: async () => {
            await rossyApi.assignNode({
              nodeId: targetNode.id,
              memberIds: prevOwners,
              actorMemberId: currentMemberId,
              mode: "assign",
            });
            onRefresh();
          },
        },
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeclinePendingOwner(targetNode: EnrichedWorkNode) {
    setBusy(true);
    try {
      await rossyApi.declinePendingOwner(targetNode.id);
      onToast(`已婉拒认领 ${targetNode.title}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleAddRelatedNode(targetNode: EnrichedWorkNode, relatedNodeId: string) {
    if (!relatedNodeId || busy) return;
    setBusy(true);
    try {
      await rossyApi.addNodeRelated(targetNode.id, relatedNodeId);
      setRelatedCandidateId("");
      onToast(`已添加软关联参考 ${nodeOf(relatedNodeId)?.title ?? relatedNodeId}`, {
        label: "撤销",
        onUndo: async () => {
          await rossyApi.removeNodeRelated(targetNode.id, relatedNodeId);
          onRefresh();
        },
      });
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveRelatedNode(targetNode: EnrichedWorkNode, relatedNodeId: string) {
    if (busy) return;
    setBusy(true);
    try {
      await rossyApi.removeNodeRelated(targetNode.id, relatedNodeId);
      onToast(`已移除软关联 ${nodeOf(relatedNodeId)?.title ?? relatedNodeId}`, {
        label: "撤销",
        onUndo: async () => {
          await rossyApi.addNodeRelated(targetNode.id, relatedNodeId);
          onRefresh();
        },
      });
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleFlagUpstreamWrongEdge(targetNode: EnrichedWorkNode, depNodeId: string) {
    if (busy) return;
    setBusy(true);
    try {
      await rossyApi.flagWrongEdge(targetNode.id, depNodeId, "在右侧检查器标记连线不准确");
      onToast(`已将 ${nodeOf(depNodeId)?.title ?? depNodeId} 降级为软关联参考`);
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
      onToast("已关联已有节点");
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
          ? `${sub.title} 已固定在画布显示`
          : `${sub.title} 已恢复自动显示`,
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
    // Also parse hand-typed `@成员名` or `@小组名` so users don't lose targets without clicking popup
    const textMentioned = extractMentionedMemberIds(
      text.trim(),
      snapshot.members,
      snapshot.groups,
    );
    const selectedTargets = Array.from(
      new Set([...(override?.targetMemberIds ?? selectedTargetsState), ...textMentioned]),
    );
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
            requiresBusinessAcceptance: business,
            acceptanceCriteria: [],
          },
        });
        onToast(`已在 ${targetNode.title} 下创建子项`);
      } else {
        const effectiveIntent = requestIntent;
        const effectiveRequiresBusiness = effectiveIntent === "accept";
        if (
          effectiveIntent === "handoff" &&
          handoffMode === "add_co_owner" &&
          selectedTargets.length > 1
        ) {
          // One user action, one batch. getRandomValues also works on LAN HTTP.
          const handoffBatchId = crypto.getRandomValues(new Uint32Array(4)).join("-");
          for (const targetId of selectedTargets) {
            await rossyApi.createRequest({
              nodeId: targetNode.id,
              authorMemberId: currentMemberId,
              body: text.trim(),
              targetMemberIds: [targetId],
              intent: "handoff",
              handoffMode: "add_co_owner",
              handoffBatchId,
              priority,
              blocking,
              requiresBusinessAcceptance: false,
              acceptanceCriteria: [],
            });
          }
          onToast(
            `已分别向 ${selectedTargets.length} 位成员发出共同交付接手邀请，每人需独立确认`,
          );
        } else {
          await rossyApi.createRequest({
            nodeId: targetNode.id,
            authorMemberId: currentMemberId,
            body: text.trim(),
            targetMemberIds: selectedTargets,
            intent: effectiveIntent,
            ...(effectiveIntent === "handoff" ? { handoffMode } : {}),
            ...(effectiveIntent === "handoff" &&
            handoffMode === "replace_primary" &&
            retainPreviousOwner
              ? { retainPreviousOwner: true }
              : {}),
            priority,
            blocking,
            requiresBusinessAcceptance: effectiveRequiresBusiness,
            acceptanceCriteria: [],
          });
          onToast(
            effectiveIntent === "handoff"
              ? "接手邀请已发出，对方确认前仍由原负责人负责"
              : effectiveIntent === "accept"
                ? "业务验收请求已发出"
                : selectedTargets.length === 0
                  ? "请求已发出，等待分配"
                  : "请求已发出",
          );
        }
      }
      setText("");
      setSelectedTargets([]);
      setRequestIntent("ask");
      setHandoffMode("replace_primary");
      setRetainPreviousOwner(false);
      setBlocking(false);
      setBusiness(false);
      setGroundingEventId(null);
      setComposerExpanded(false);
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
      const textMentioned = extractMentionedMemberIds(body, snapshot.members, snapshot.groups);
      const mentioned = Array.from(new Set([...groupMentionTargets, ...textMentioned]));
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
          ? `已创建节点，关联 ${deps.length} 个前置`
          : `已在 ${group.name} 创建节点`,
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
        onToast("请先在左侧 Agent 接入和权限 中连接一个 Agent");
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
            ? "[模拟] 已自动汇总本节点交付物并核对验收标准，无风险项，直接发布更新并推进流程。"
            : "[模拟] 代码实现与单元测试已跑通，准备标记本节点完工并通知联调。",
        completionPercent: 100,
        marksNodeComplete: true,
        evidence:
          targetNode.track === "general"
            ? ["[模拟] 文档与交付物校验通过"]
            : ["[模拟] 本地分支单测全部通过", "[模拟] 没有阻塞的冲突"],
        confidence: 0.93,
        questionsForOwner:
          targetNode.track === "engineering"
            ? ["本次改动涉及接口返回结构，确认对外同步并标记完工吗？"]
            : [],
        riskFlags: [],
        baseThreadVersion: targetNode.threadVersion,
      });

      if (res.status === "auto_published") {
        onToast(`${myAgent.name} 已发布完成汇报`);
      } else if (res.status === "pending_owner_preflight") {
        onToast(`${myAgent.name} 已起草完成汇报，待你确认`);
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
    const recentPulse = [...snapshot.threadItems].slice(-8).reverse();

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

      const groupAside = (
        <aside className="flex h-full w-full flex-col border-l border-rule bg-surface transition-[width] duration-200">
          <div className={`border-b border-rule py-3.5 ${expanded ? "px-7" : "px-5"}`}>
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
                {renderDetentToggle()}
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      if (isInGroup) {
                        await rossyApi.leaveGroup(activeGroup.id);
                        onToast(`已退出 ${activeGroup.name}`);
                      } else {
                        await rossyApi.joinGroup(activeGroup.id);
                        onToast(`已加入 ${activeGroup.name}`);
                      }
                      onRefresh();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : String(err));
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="rounded-btn border border-rule bg-paper px-2 py-0.5 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
                >
                  {isInGroup ? "退出小组" : "加入小组"}
                </button>
                {canArchive && onOpenSettingsGroups && (
                  <button
                    type="button"
                    onClick={onOpenSettingsGroups}
                    className="rounded-btn border border-rule bg-paper px-2 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
                  >
                    编辑
                  </button>
                )}
                {canArchive && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      setConfirmState({
                        title: `归档小组 ${activeGroup.name}`,
                        description: "归档后该小组会从侧栏隐藏，已有节点和讨论记录保持不变，随时可在设置中恢复。",
                        confirmLabel: "确认归档",
                        danger: true,
                        onConfirm: async () => {
                          await rossyApi.archiveGroup(activeGroup.id, true);
                          onSelectGroup(null);
                          onToast(`已归档 ${activeGroup.name}`);
                          onRefresh();
                        },
                      })
                    }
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
                  title={`收起右侧栏（${getShortcutHints().inspector}）`}
                  aria-label="收起右侧栏"
                  className="rounded-btn p-1 text-ink-2 hover:bg-sunken hover:text-ink"
                >
                  <PanelRightClose className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="mt-2.5 flex items-center gap-2">
              <GroupSwatch color={gt.spine} className="h-2.5 w-2.5" />
              <h2 className="text-title font-semibold tracking-tight text-ink">{activeGroup.name}</h2>
            </div>
            <p className="mt-1 text-caption text-ink-2">
              {activeGroup.description || "成员地位平等，没有组长。和整个项目共用一张图。"}
            </p>
          </div>

          <div className={`flex-1 divide-y divide-rule overflow-y-auto ${expanded ? "px-7" : "px-5"}`}>
            {/* Members */}
            <section className="py-5">
              <h3 className="mb-2.5 text-section font-semibold text-ink">
                成员（{activeGroup.memberIds.length}）
              </h3>
              <ul className="space-y-2">
                {activeGroup.memberIds.map((mid) => {
                  const ag = groupAgents.find((a) => a.ownerMemberId === mid && !a.revokedAt) ?? null;
                  return (
                    <li key={mid} className="flex items-center justify-between gap-2 text-body text-ink">
                      <DyadBadge
                        memberId={mid}
                        memberName={memberName(mid)}
                        agent={ag}
                        isMe={mid === currentMemberId}
                        size="sm"
                        showLabel
                      />
                      {ag?.presence === "online" && (
                        <span className="font-mono text-caption text-done">在线</span>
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
                  暂无节点，可在下方新建或从画布拖入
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
              <span className="font-medium text-ink-2">在 {activeGroup.name} 新建节点</span>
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
                placeholder="输入任务，# 选前置，回车创建"
                className="w-full resize-none rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
              />
              <button
                type="button"
                disabled={busy || !groupComposerText.trim()}
                onClick={() => void submitGroupComposer(activeGroup)}
                className="shrink-0 rounded-btn bg-ink px-3 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
              >
                创建
              </button>
            </div>
          </div>
        </aside>
      );

      return renderWithDetent(
        groupAside,
        confirmState ? (
          <ConfirmDialog
            open
            title={confirmState.title}
            description={confirmState.description}
            confirmLabel={confirmState.confirmLabel}
            danger={confirmState.danger}
            busy={busy}
            onCancel={() => setConfirmState(null)}
            onConfirm={async () => {
              const fn = confirmState.onConfirm;
              setConfirmState(null);
              await fn();
            }}
          />
        ) : null,
      );
    }

    const overviewAside = (
      <aside className="flex h-full w-full flex-col border-l border-rule bg-surface transition-[width] duration-200">
        {/* Overview header */}
        <div className={`flex items-center justify-between gap-2 border-b border-rule py-3.5 ${expanded ? "px-7" : "px-5"}`}>
          <div className="min-w-0">
            <div className="font-mono text-caption text-ink-3">Overview · Dispatch</div>
            <h2 className="text-title font-semibold tracking-tight text-ink">
              {t("概览", "Overview")}
            </h2>
          </div>
          <div className="flex items-center gap-1.5">
            {renderDetentToggle()}
            <button
              type="button"
              onClick={onCollapse}
              title={t(`收起右侧栏（${getShortcutHints().inspector}）`, `Collapse Inspector (${getShortcutHints().inspector})`)}
              aria-label={t("收起右侧栏", "Collapse inspector")}
              className="rounded-btn p-1.5 text-ink-2 hover:bg-sunken hover:text-ink"
            >
              <PanelRightClose className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className={`flex-1 divide-y divide-rule overflow-y-auto ${expanded ? "px-7" : "px-5"}`}>
          {/* 1. My queue */}
          <section className="py-5">
            <h3 className="mb-2.5 text-section font-semibold text-ink">
              {t(`我负责的（${myQueue.length}）`, `Assigned to Me (${myQueue.length})`)}
            </h3>
            {myQueue.length === 0 ? (
              <p className="text-body text-ink-2">{t("暂无负责的节点", "No nodes assigned to you yet")}</p>
            ) : (
              <div className="-mx-2 divide-y divide-rule/60">
                {myQueue.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectNode(item.id)}
                    className="flex w-full items-center justify-between gap-3 rounded-btn px-2 py-2.5 text-left transition-colors hover:bg-paper"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-body font-medium text-ink">{item.title}</div>
                      <div className="mt-1 flex items-center gap-2.5 text-caption text-ink-2">
                        <InferredStatusBadge
                          status={item.derivedState.status}
                          isManualOverride={item.derivedState.isManualOverride}
                          waitingOnPredecessor={isWaitingOnPredecessorsOnly(item)}
                        />
                        <PriorityBadge priority={item.priority} />
                        {isSharedSubNode(item) && (
                          <span className="inline-flex items-center gap-1">
                            <GitFork className="h-3.5 w-3.5" />
                            {t("共享", "Shared")}
                          </span>
                        )}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-caption text-ink-3 tabular-nums">
                      {item.derivedState.completionPercent}%
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* 2. Recent activity */}
          <section className="py-5">
            <h3 className="mb-2.5 text-section font-semibold text-ink">
              {t("最近动态", "Recent Activity")}
            </h3>
            <div className="-mx-2 divide-y divide-rule/60">
              {recentPulse.map((item) => {
                const targetNode = nodeOf(item.nodeId);
                const ag = agentOf(item.authorAgentId);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectNode(item.nodeId)}
                    className="flex w-full flex-col gap-1 rounded-btn px-2 py-2.5 text-left transition-colors hover:bg-paper"
                  >
                    <div className="flex items-center justify-between gap-2 text-caption">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {ag ? (
                          <DyadBadge
                            memberId={item.authorMemberId}
                            memberName={memberName(item.authorMemberId)}
                            agent={ag}
                            isMe={item.authorMemberId === currentMemberId}
                            size="xs"
                            showLabel
                          />
                        ) : (
                          <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                            <Avatar
                              memberId={item.authorMemberId}
                              name={memberName(item.authorMemberId)}
                              isMe={item.authorMemberId === currentMemberId}
                              size={18}
                            />
                            <span className="truncate">{memberName(item.authorMemberId)}</span>
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 font-mono text-ink-3 tabular-nums">
                        {formatRelativeTime(item.createdAt)}
                      </span>
                    </div>
                    <span className="line-clamp-2 block text-body text-ink-2">{item.body}</span>
                    {targetNode && (
                      <span className="block truncate text-caption text-ink-3">
                        {targetNode.title}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      </aside>
    );

    return renderWithDetent(overviewAside);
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
  const relatedNodes = (node.relatedTo ?? [])
    .map(nodeOf)
    .filter((n): n is EnrichedWorkNode => Boolean(n));
  const addableRelatedCandidates = snapshot.nodes.filter(
    (n) =>
      n.id !== node.id &&
      !node.dependsOn.includes(n.id) &&
      !(node.relatedTo ?? []).includes(n.id),
  );
  const edgeOriginForDep = (depId: string) =>
    (snapshot.edgeOrigins ?? []).find(
      (o) => o.kind === "blocks" && o.depNodeId === depId && o.nodeId === node.id,
    );
  const isInvitedToClaim =
    !node.ownerMemberIds.includes(currentMemberId) &&
    (node.pendingOwnerMemberIds ?? []).includes(currentMemberId);
  const pendingOwnerNames = (node.pendingOwnerMemberIds ?? []).map(memberName);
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
          ? `已设为 ${({ active: "进行中", blocked: "已阻塞", completed: "已完成" } as Record<string, string>)[status] ?? status}`
          : "已恢复自动状态",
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
      onToast(
        `已切换为 ${
          nextLevel === "L1_STRICT_DRAFT"
            ? "每次先确认"
            : nextLevel === "L2_SEMI_AUTO"
              ? "完成前确认"
              : "自动推进"
        }`,
      );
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
      await rossyApi.addNodeDependency(targetNode.id, depNodeId);
      setDepCandidateId("");
      onToast(`已关联前置 ${nodeOf(depNodeId)?.title ?? depNodeId}`, {
        label: "撤销",
        onUndo: async () => {
          await rossyApi.removeNodeDependency(targetNode.id, depNodeId);
          onRefresh();
        },
      });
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
      await rossyApi.removeNodeDependency(targetNode.id, depNodeId);
      onToast(`已移除前置 ${nodeOf(depNodeId)?.title ?? depNodeId}`, {
        label: "撤销",
        onUndo: async () => {
          await rossyApi.addNodeDependency(targetNode.id, depNodeId);
          onRefresh();
        },
      });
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
  const agentName = (id: string) => snapshot.agents.find((a) => a.id === id)?.name ?? id;
  const activeNodeArtifacts = selectLatestActiveArtifacts(node.artifactRefs);
  const upstreamHandoffs = selectUpstreamHandoffArtifacts(snapshot, node, currentMemberId);
  const pendingUpstreamHandoffs = upstreamHandoffs.filter(
    (h) =>
      !h.agentReadByMe &&
      h.dispatchStatus !== "consumed_by_agent" &&
      h.dispatchStatus !== "approved_for_agent" &&
      !h.acknowledgedByMe,
  );
  const nodeConsentDispatches = selectPendingConsentDispatches(snapshot, currentMemberId).filter(
    (d) => d.nodeId === node.id && d.status === "awaiting_consent",
  );
  const myPrimaryAgent = primaryAgentOfMember(currentMemberId);
  const airlockPrimaryHandoff = pendingUpstreamHandoffs[0] ?? null;
  const airlockPrimaryDispatch = airlockPrimaryHandoff ? null : nodeConsentDispatches[0] ?? null;
  const airlockTotalPending =
    pendingUpstreamHandoffs.length > 0
      ? pendingUpstreamHandoffs.length
      : nodeConsentDispatches.length;
  const hasAcceptanceBriefs = (snapshot.acceptanceBriefs ?? []).some(
    (b) => b.sourceNodeId === node.id || b.targetNodeIds.includes(node.id),
  );
  const docsTotalCount = upstreamHandoffs.length + activeNodeArtifacts.length;
  const tabs: Array<{ id: FocusTab; label: string; dot?: boolean }> = [
    {
      id: "discussion",
      label:
        nodeItems.length > 0
          ? t(`讨论（${nodeItems.length}）`, `Discussion (${nodeItems.length})`)
          : t("讨论", "Discussion"),
    },
    {
      id: "docs",
      label:
        docsTotalCount > 0
          ? t(`文档与验收（${docsTotalCount}）`, `Docs & Accept (${docsTotalCount})`)
          : t("文档与验收", "Docs & Accept"),
      dot: pendingUpstreamHandoffs.length > 0 || hasAcceptanceBriefs,
    },
    { id: "details", label: t("详情", "Details") },
  ];

  const isUnclaimedOrClarifying =
    node.ownerMemberIds.length === 0 ||
    node.derivedState.status === "unassigned" ||
    node.derivedState.status === "needs_clarification";
  const showNodeDescription = Boolean(
    node.description &&
      node.description.trim().length > 0 &&
      node.description.trim() !== node.title.trim(),
  );
  const activeGroups = snapshot.groups.filter((g) => !g.archivedAt);
  const trackTag = node.track === "engineering" ? "Dev Track" : "General Track";

  const nodeAside = (
    <aside
      data-testid="right-inspector-node-sheet"
      className="flex h-full w-full flex-col border-l border-rule bg-surface transition-[width] duration-200"
    >
      {/* Atelier Architectural Node Header */}
      <div className={`border-b border-rule pt-3 ${expanded ? "px-7" : "px-4"}`}>
        {/* Row 1: Breadcrumb + Track Telemetry + 2-Detent Expand + Status + More + Collapse */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => onSelectNode(null)}
              className="inline-flex shrink-0 items-center gap-1 rounded-btn px-1.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {t("概览", "Overview")}
            </button>
            {parentNodes[0] ? (
              <button
                type="button"
                onClick={() => onSelectNode(parentNodes[0]!.id)}
                title={`返回父节点 ${parentNodes[0]!.title}`}
                className="inline-flex min-w-0 items-center gap-1 rounded-btn px-1.5 py-0.5 text-caption text-ink-3 hover:bg-sunken hover:text-ink"
              >
                <span>/</span>
                <span className="truncate">{parentNodes[0]!.title}</span>
              </button>
            ) : (
              <span className="hidden truncate font-mono text-caption text-ink-3 sm:inline">
                · {trackTag}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {renderDetentToggle()}

            {/* Clickable status badge (merges status display + override menu) */}
            <div className="relative" ref={overrideMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setShowMoreMenu(false);
                  setShowOverrideMenu((v) => !v);
                }}
                aria-expanded={showOverrideMenu}
                title={`点击修改状态 · 判断依据：${node.derivedState.reasons.join("；")}`}
                className="inline-flex items-center gap-0.5 rounded-btn px-1.5 py-0.5 transition-colors hover:bg-sunken"
              >
                <InferredStatusBadge
                  status={node.derivedState.status}
                  isManualOverride={node.derivedState.isManualOverride}
                  waitingOnPredecessor={isWaitingOnPredecessorsOnly(node)}
                />
                <ChevronDown className="h-3 w-3 text-ink-3" />
              </button>
              {showOverrideMenu && (
                <div className="absolute right-0 top-7 z-30 w-44 rounded-card border border-rule bg-elevated p-1 text-body shadow-pop">
                  <button
                    type="button"
                    onClick={() => void handleOverride(null)}
                    className="block w-full rounded-btn px-2.5 py-1.5 text-left font-medium text-ink hover:bg-sunken"
                  >
                    {t("交给系统自动判断", "Auto-detect status")}
                  </button>
                  {(["active", "blocked", "completed"] as InferredNodeStatus[]).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => void handleOverride(s)}
                      className="block w-full rounded-btn px-2.5 py-1.5 text-left text-ink-2 hover:bg-sunken hover:text-ink"
                    >
                      {t(
                        `标为${STATUS_WORD[s] ?? s}`,
                        `Mark as ${s === "active" ? "In Progress" : s === "blocked" ? "Blocked" : "Completed"}`,
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* More actions popover (low-frequency node settings) */}
            <div className="relative" ref={moreMenuRef}>
              <button
                type="button"
                data-testid="inspector-more-btn"
                onClick={() => {
                  setShowOverrideMenu(false);
                  setShowMoreMenu((v) => !v);
                }}
                aria-expanded={showMoreMenu}
                title="更多节点操作与设置"
                aria-label="更多节点操作与设置"
                className="rounded-btn p-1 text-ink-2 hover:bg-sunken hover:text-ink"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
              {showMoreMenu && (
                <div className="absolute right-0 top-8 z-30 w-64 space-y-2 rounded-card border border-rule bg-elevated p-2 text-caption shadow-pop">
                  <div className="space-y-0.5">
                    {onLocateOnCanvas && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowMoreMenu(false);
                          onLocateOnCanvas(node.id);
                        }}
                        className="flex w-full items-center gap-2 rounded-btn px-2 py-1.5 text-left text-body text-ink hover:bg-sunken"
                      >
                        <MapPin className="h-3.5 w-3.5 text-ink-2" />
                        在画布中定位
                      </button>
                    )}
                    {onOpenFollowUpModal && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowMoreMenu(false);
                          onOpenFollowUpModal(node);
                        }}
                        className="flex w-full items-center gap-2 rounded-btn px-2 py-1.5 text-left text-body text-ink hover:bg-sunken"
                      >
                        <Plus className="h-3.5 w-3.5 text-ink-2" />
                        新建后续节点
                      </button>
                    )}
                  </div>

                  {/* Peer Groups & Visibility */}
                  {activeGroups.length > 0 && (
                    <div className="border-t border-rule pt-2">
                      <div className="mb-1 px-2 text-caption text-ink-3">所属协作小组</div>
                      <div className="space-y-0.5">
                        {activeGroups.map((g) => {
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
                                    assigned ? `已移出小组 ${g.name}` : `已加入小组 ${g.name}`,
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
                      </div>
                      <label className="mt-1.5 flex cursor-pointer items-center justify-between gap-2 px-2 py-1 text-caption text-ink-2">
                        <span>仅小组成员和管理员可见</span>
                        <input
                          type="checkbox"
                          checked={node.groupVisibility === "group_only"}
                          onChange={async (e) => {
                            const toGroupOnly = e.target.checked;
                            if (toGroupOnly && (node.groupIds ?? []).length === 0) {
                              onToast("请先至少勾选一个小组，再开启仅小组可见");
                              return;
                            }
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
                  )}

                  {/* Agent Autonomy */}
                  <div className="border-t border-rule pt-2">
                    <div className="mb-1.5 px-2 text-caption text-ink-3">Agent 协作方式</div>
                    <div className="grid grid-cols-3 gap-1 px-1">
                      {(
                        [
                          ["L1_STRICT_DRAFT", "先确认"],
                          ["L2_SEMI_AUTO", "完工确认"],
                          ["L3_AUTONOMOUS", "自动推进"],
                        ] as const
                      ).map(([lvl, label]) => (
                        <button
                          key={lvl}
                          type="button"
                          aria-pressed={effectiveAutonomy === lvl}
                          onClick={() => void handleUpdateAutonomy(lvl)}
                          className={`rounded-btn border px-1.5 py-1 text-center text-caption font-medium ${
                            effectiveAutonomy === lvl
                              ? "border-ink bg-ink text-ink-fg"
                              : "border-rule bg-surface text-ink-2 hover:border-rule-strong hover:text-ink"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {onRequestDeleteNode &&
                    canMemberDeleteNode(snapshot, node, currentMemberId) && (
                      <div className="border-t border-rule pt-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setShowMoreMenu(false);
                            onRequestDeleteNode(node);
                          }}
                          className="flex w-full items-center gap-2 rounded-btn px-2 py-1.5 text-left text-body font-medium text-collide hover:bg-collide-soft"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          {t("删除节点", "Delete Node")}
                        </button>
                      </div>
                    )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onCollapse}
              title={t(`收起右侧栏（${getShortcutHints().inspector}）`, `Collapse Inspector (${getShortcutHints().inspector})`)}
              aria-label={t("收起右侧栏", "Collapse inspector")}
              className="rounded-btn p-1 text-ink-2 hover:bg-sunken hover:text-ink"
            >
              <PanelRightClose className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Row 2: Full-width Title (20px Host Grotesk) + Claim CTA when unclaimed */}
        <div className="mt-2 flex items-start justify-between gap-2">
          <h2 className="min-w-0 text-title font-semibold leading-snug tracking-tight text-ink">
            {node.title}
          </h2>
          {!isMine && isUnclaimedOrClarifying && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleClaimCurrentNode(node)}
              className="shrink-0 rounded-btn bg-ink px-2.5 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {t("认领", "Claim")}
            </button>
          )}
        </div>

        {/* Row 3: Four-Role Accountability Bar (Primary Owner / Co-owners / Active Agent / Reviewers) */}
        {(() => {
          const accountability = resolveNodeAccountability(node);
          const activeSessionsOnNode = (snapshot.agentSessions ?? []).filter(
            (s) =>
              s.nodeId === node.id &&
              (s.state === "active" || s.state === "pending" || s.state === "awaiting_input"),
          );
          const latestBrief = (snapshot.acceptanceBriefs ?? []).find(
            (b) => b.sourceNodeId === node.id && !b.superseded,
          );
          const reviewerIds = latestBrief?.reviewerMemberIds ?? [];
          return (
            <div className="mt-2 space-y-2">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-caption text-ink-2">
                <button
                  type="button"
                  data-assignee-trigger="true"
                  aria-haspopup="dialog"
                  aria-expanded={assigneeAnchor?.nodeId === node.id}
                  title={
                    node.ownerMemberIds.length > 0
                      ? "点击修改或指派交付负责人"
                      : "点击指派交付负责人"
                  }
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setAssigneeAnchor((prev) =>
                      prev?.nodeId === node.id ? null : { nodeId: node.id, rect },
                    );
                  }}
                  className={
                    node.ownerMemberIds.length > 0
                      ? "inline-flex flex-wrap items-center gap-1.5 rounded-full transition-opacity hover:opacity-85"
                      : `inline-flex h-[24px] items-center gap-1 rounded-full border border-dashed px-2 text-caption transition-colors ${
                          assigneeAnchor?.nodeId === node.id
                            ? "border-ink bg-hover text-ink"
                            : "border-rule-strong bg-paper text-ink-3 hover:border-ink hover:bg-hover hover:text-ink"
                        }`
                  }
                >
                  {accountability.deliveryOwnerIds.length > 0 ? (
                    accountability.deliveryOwnerIds.map((id) => (
                      <span key={id} className="inline-flex items-center gap-1">
                        <DyadBadge
                          memberId={id}
                          memberName={memberName(id)}
                          agent={primaryAgentOfMember(id)}
                          isMe={id === currentMemberId}
                          size="sm"
                          showLabel
                        />
                        {accountability.primaryOwnerId === id && (
                          <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-caption font-medium text-ink">
                            主责
                          </span>
                        )}
                      </span>
                    ))
                  ) : pendingOwnerNames.length > 0 ? (
                    <span className="text-wait">待 {pendingOwnerNames.join("、")} 认领</span>
                  ) : (
                    <>
                      <UserPlus className="h-3 w-3 shrink-0" />
                      <span>待指派</span>
                    </>
                  )}
                </button>
                <select
                  value={node.priority ?? "P2"}
                  onChange={(e) => void handleUpdatePriority(e.target.value as PriorityLevel)}
                  aria-label="优先级"
                  className="rounded-tag border border-rule bg-paper px-1.5 py-0.5 font-mono text-caption font-medium text-ink outline-none focus:border-ink"
                >
                  <option value="P0">P0</option>
                  <option value="P1">P1</option>
                  <option value="P2">P2</option>
                  <option value="P3">P3</option>
                </select>
                <TrackBadge track={node.track} />
                <span className="font-mono text-ink-3 tabular-nums">
                  {node.derivedState.completionPercent}%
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
                      title={`筛选小组 ${grp.name}`}
                      className="inline-flex items-center gap-1 rounded-tag hover:text-ink"
                    >
                      <GroupSwatch color={gt.spine} />
                      {grp.name}
                    </button>
                  );
                })}
              </div>

              {(accountability.needsPrimaryClarification ||
                activeSessionsOnNode.length > 0 ||
                reviewerIds.length > 0) && (
                <div className="flex flex-wrap items-center gap-2 text-caption text-ink-2">
                  {accountability.needsPrimaryClarification && (
                    <span className="inline-flex flex-wrap items-center gap-1.5 rounded-tag border border-wait/40 bg-wait-soft px-2 py-1 text-wait">
                      <span>多人共责，请指定当前主责：</span>
                      {accountability.deliveryOwnerIds.map((id) => (
                        <button
                          key={id}
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await rossyApi.updateNode(node.id, { primaryOwnerMemberId: id });
                              onToast(`已指定 ${memberName(id)} 为当前主责人`);
                              onRefresh();
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : String(err));
                            } finally {
                              setBusy(false);
                            }
                          }}
                          className="rounded-tag border border-wait/40 bg-surface px-1.5 py-0.5 font-medium text-ink hover:bg-hover disabled:opacity-50"
                        >
                          设为 {memberName(id)}
                        </button>
                      ))}
                    </span>
                  )}
                  {activeSessionsOnNode.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-tag border border-done/30 bg-done-soft px-2 py-0.5 text-done">
                      <span>执行 Agent：</span>
                      <span className="font-medium">
                        {activeSessionsOnNode
                          .map(
                            (s) =>
                              snapshot.agents.find((a) => a.id === s.agentId)?.name ?? s.agentId,
                          )
                          .join("、")}
                      </span>
                    </span>
                  )}
                  {reviewerIds.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-tag border border-rule bg-paper px-2 py-0.5 text-ink-2">
                      <span>验收人：</span>
                      <span className="font-medium text-ink">
                        {reviewerIds.map(memberName).join("、")}
                      </span>
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {/* 3 Tonal Segmented Tabs (zero edge accent bars) */}
        <div role="tablist" className="mt-3 flex gap-1 pb-2 text-body">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              data-testid={`inspector-tab-${tab.id}`}
              aria-selected={focusTab === tab.id}
              onClick={() => setFocusTab(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-btn px-2.5 py-1 transition-colors ${
                focusTab === tab.id
                  ? "bg-sunken font-semibold text-ink"
                  : "font-medium text-ink-2 hover:bg-hover/60 hover:text-ink"
              }`}
            >
              <span>{tab.label}</span>
              {tab.dot && <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />}
            </button>
          ))}
        </div>
      </div>

      {/* Tab body */}
      <div className={`flex-1 overflow-y-auto ${expanded ? "px-7" : "px-4"}`}>
        {/* ==================== TAB 1: DISCUSSION ==================== */}
        {focusTab === "discussion" && (
          <div className={`space-y-4 py-4 ${expanded ? "mx-auto max-w-[68ch]" : ""}`}>
            {/* Priority 1: Urgent Personal Actions (only rendered when needed) */}
            {isInvitedToClaim && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-y border-wait/40 bg-wait-soft/60 px-3 py-2 text-caption">
                <span className="font-medium text-wait">已邀请你认领该节点</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleClaimCurrentNode(node)}
                    className="rounded-btn bg-ink px-2.5 py-0.5 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                  >
                    认领
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDeclinePendingOwner(node)}
                    className="rounded-btn border border-rule bg-surface px-2 py-0.5 font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                  >
                    不是我
                  </button>
                </div>
              </div>
            )}

            {/* Pinned private drafts (Darkroom Vault DraftCard enforcing B-10 required Q&A) */}
            {nodeOwnerDrafts.map((draft) => (
              <DraftCard
                key={draft.id}
                draft={draft}
                snapshot={snapshot}
                currentMemberId={currentMemberId}
                onRefresh={onRefresh}
                onToast={onToast}
              />
            ))}

            {/* Pinned open elicitations (shared ElicitationCard) */}
            {openElicitations.map((el) => (
              <ElicitationCard
                key={el.id}
                elicitation={el}
                snapshot={snapshot}
                currentMemberId={currentMemberId}
                compact
                onRefresh={onRefresh}
                onToast={onToast}
              />
            ))}

            {/* Calm handled-handoff summary (unconsented handoffs own the pinned bottom Airlock Bar) */}
            {upstreamHandoffs.length > 0 && pendingUpstreamHandoffs.length === 0 && (
              <div className="flex items-center justify-between gap-2 border-y border-rule bg-paper/70 px-3 py-2 text-caption text-ink-2">
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-done" />
                  已有 {upstreamHandoffs.length} 份上游交接文档（已签收 / 已推给 Agent）
                </span>
                <button
                  type="button"
                  onClick={() => setFocusTab("docs")}
                  className="shrink-0 font-medium text-ink hover:underline"
                >
                  查看 →
                </button>
              </div>
            )}

            {/* Priority 2: Task Description (clean hairline editorial block) */}
            {showNodeDescription && (
              <div className="border-b border-rule pb-3 text-body text-ink-2">
                <p
                  className={
                    descExpanded
                      ? "whitespace-pre-wrap leading-relaxed"
                      : "line-clamp-2 leading-relaxed"
                  }
                >
                  {node.description}
                </p>
                {node.description.length > 84 && (
                  <button
                    type="button"
                    onClick={() => setDescExpanded((v) => !v)}
                    className="mt-1 text-caption text-ink-3 hover:text-ink"
                  >
                    {descExpanded ? "收起说明" : "展开说明"}
                  </button>
                )}
              </div>
            )}

            {/* Priority 3: Filter + Conversation Stream */}
            <div className="flex items-center justify-between gap-2 pt-0.5">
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
              {isExplicitDemoTools && (
                <button
                  type="button"
                  disabled={busy || !hasActiveOwnAgent}
                  onClick={() => void handleTestDualTrackCompletion(node)}
                  className="rounded-btn px-2 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                  title={
                    !hasActiveOwnAgent
                      ? "请先连接你的 Agent"
                      : node.track === "general"
                        ? "模拟 Agent 直接发布完成汇报"
                        : "模拟 Agent 起草完成汇报等待确认"
                  }
                >
                  {node.track === "general" ? "模拟 Agent 完工" : "模拟 Agent 起草汇报"}
                </button>
              )}
            </div>

            {/* Thread */}
            {filteredNodeItems.length === 0 ? (
              <p className="py-6 text-center text-body text-ink-2">暂无讨论</p>
            ) : (
              <ol className="relative before:absolute before:bottom-2 before:left-[9px] before:top-2 before:w-px before:bg-rule before:content-['']">
                {filteredNodeItems.map((item) => {
                  const ag = agentOf(item.authorAgentId);
                  const isReq = item.kind === "request";
                  const isReply = item.kind === "reply";
                  return (
                    <li key={item.id} className="relative flex gap-3 pb-4">
                      <span className="relative z-[1] flex w-5 shrink-0 justify-center pt-0.5">
                        {ag ? (
                          <span className="mt-1 inline-flex h-3 w-3 items-center justify-center rounded-full bg-surface">
                            <IdentityDot memberId={item.authorMemberId} />
                          </span>
                        ) : (
                          <span className="rounded-full bg-surface">
                            <Avatar
                              memberId={item.authorMemberId}
                              name={memberName(item.authorMemberId)}
                              isMe={item.authorMemberId === currentMemberId}
                              size={20}
                            />
                          </span>
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2 text-caption">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                            {ag ? (
                              <DyadBadge
                                memberId={item.authorMemberId}
                                memberName={memberName(item.authorMemberId)}
                                agent={ag}
                                isMe={item.authorMemberId === currentMemberId}
                                size="xs"
                                showLabel
                              />
                            ) : (
                              <span className="font-semibold text-ink">
                                {memberName(item.authorMemberId)}
                              </span>
                            )}
                            {ag && (
                              <span className="text-ink-3">
                                {item.approvedByOwner ? "本人已确认" : "自动发布"}
                              </span>
                            )}
                            {isReq && <span className="text-ink-2">发起请求</span>}
                            {isReply && <span className="text-ink-2">回复</span>}
                            {isReq && item.request?.priority && (
                              <PriorityBadge priority={item.request.priority} />
                            )}
                          </div>
                          <span className="shrink-0 font-mono text-ink-3 tabular-nums">
                            {formatRelativeTime(item.createdAt)}
                          </span>
                        </div>

                        <div className="mt-0.5 whitespace-pre-wrap text-body text-ink">{item.body}</div>

                        {item.request && (() => {
                          const reqMeta = item.request;
                          const isPendingHandoff =
                            reqMeta.intent === "handoff" &&
                            reqMeta.status !== "resolved" &&
                            (!reqMeta.handoffDecision || reqMeta.handoffDecision === "pending");
                          const isHandoffTargetMe = reqMeta.targetMemberIds.includes(currentMemberId);
                          const nodeAcc = resolveNodeAccountability(node);
                          const canCancelHandoff =
                            isPendingHandoff &&
                            (item.authorMemberId === currentMemberId ||
                              nodeAcc.primaryOwnerId === currentMemberId ||
                              node.ownerMemberIds.includes(currentMemberId) ||
                              Boolean(snapshot.project.adminMemberIds?.includes(currentMemberId)));
                          const isDecliningThis = decliningThreadReqId === reqMeta.requestId;
                          return (
                            <div className="mt-1.5 space-y-1.5 text-caption text-ink-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {reqMeta.intent === "handoff" && (
                                    <span className="rounded-tag bg-wait-soft px-1.5 py-0.5 font-medium text-wait">
                                      {reqMeta.handoffMode === "add_co_owner"
                                        ? "邀请共同交付"
                                        : "邀请接手主责"}
                                      {reqMeta.handoffDecision && reqMeta.handoffDecision !== "pending"
                                        ? ` · ${
                                            reqMeta.handoffDecision === "accepted"
                                              ? "已接手"
                                              : reqMeta.handoffDecision === "declined"
                                                ? "已婉拒"
                                                : "已撤回"
                                          }`
                                        : " · 待确认"}
                                    </span>
                                  )}
                                  <span>
                                    {reqMeta.targetMemberIds.length > 0
                                      ? `给 ${reqMeta.targetMemberIds.map(memberName).join("、")}`
                                      : "没指定人，由各 Agent 判断该谁接"}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-1">
                                  {isPendingHandoff && isHandoffTargetMe && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          void handleRespondHandoffInThread(reqMeta.requestId, "accept")
                                        }
                                        className="rounded-btn bg-ink px-2 py-0.5 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                                      >
                                        接受接手
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => {
                                          setDecliningThreadReqId(isDecliningThis ? null : reqMeta.requestId);
                                          setThreadDeclineReason("");
                                        }}
                                        className="rounded-btn border border-rule bg-surface px-2 py-0.5 font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                                      >
                                        暂不接手
                                      </button>
                                    </>
                                  )}
                                  {canCancelHandoff && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        void handleRespondHandoffInThread(reqMeta.requestId, "cancel")
                                      }
                                      className="rounded-btn border border-rule bg-surface px-2 py-0.5 font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                                    >
                                      撤回邀请
                                    </button>
                                  )}
                                  {isExplicitDemoTools && reqMeta.status === "triaging" && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleSimulateTriage(reqMeta.requestId)}
                                      className="rounded-btn px-1.5 py-0.5 font-medium text-wait hover:bg-wait-soft disabled:opacity-50"
                                    >
                                      立即分配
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
                              {isDecliningThis && (
                                <div className="flex flex-wrap items-center gap-1.5 rounded-tag border border-rule bg-paper p-2">
                                  <input
                                    type="text"
                                    value={threadDeclineReason}
                                    onChange={(e) => setThreadDeclineReason(e.target.value)}
                                    placeholder="填写暂不接手的简短原因..."
                                    className="min-w-0 flex-1 rounded-btn border border-rule bg-surface px-2 py-1 text-caption text-ink outline-none focus:border-ink"
                                  />
                                  <button
                                    type="button"
                                    disabled={busy || !threadDeclineReason.trim()}
                                    onClick={() =>
                                      void handleRespondHandoffInThread(
                                        reqMeta.requestId,
                                        "decline",
                                        threadDeclineReason,
                                      )
                                    }
                                    className="rounded-btn bg-ink px-2.5 py-1 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                                  >
                                    确认拒绝
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })()}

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

                        <div className="mt-1 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await rossyApi.createProjectLore(snapshot.project.id, {
                                  title: `${node.title} · 讨论共识`.slice(0, 100),
                                  body: item.body.slice(0, 1500),
                                  category: "decision",
                                  sourceNodeId: node.id,
                                  sourceThreadItemId: item.id,
                                  pinned: false,
                                });
                                onToast("已将该条讨论沉淀为项目团队约定（Team Lore）");
                                onRefresh();
                              } catch (err) {
                                onToast(err instanceof Error ? err.message : String(err));
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-btn px-1.5 py-0.5 text-caption text-ink-3 hover:bg-sunken hover:text-ink"
                            title="将这条讨论沉淀为项目持久团队记忆，供所有异构 Agent 自动读取"
                          >
                            <BookOpen className="h-3 w-3" />
                            沉淀约定
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}

        {/* ==================== TAB 2: DOCUMENTS & ACCEPTANCE (68ch EDITORIAL SHEET) ==================== */}
        {focusTab === "docs" && (
          <div className={`divide-y divide-rule py-4 ${expanded ? "mx-auto max-w-[68ch]" : ""}`}>
            {!expanded && (docsTotalCount > 0 || hasAcceptanceBriefs) && (
              <div className="flex items-center justify-between gap-2 pb-3 text-caption text-ink-2">
                <span>
                  {t(
                    "阅读文档 Diff 或验收清单时，可展开至 720px 专注纸面",
                    "Expand to 720px Focus Sheet for comfortable 68ch reading & diffs",
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => setExpanded(true)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-paper px-2 py-0.5 font-medium text-ink hover:border-rule-strong hover:bg-sunken"
                >
                  <Maximize2 className="h-3 w-3" />
                  {t("展开 720px", "Expand 720px")}
                </button>
              </div>
            )}
            {upstreamHandoffs.length > 0 && (
              <div className="py-4 first:pt-0">
                <UpstreamHandoffsSection
                  node={node}
                  currentMemberId={currentMemberId}
                  entries={upstreamHandoffs}
                  memberName={memberName}
                  agentName={agentName}
                  onSelectNode={onSelectNode}
                  onRefresh={onRefresh}
                  onToast={onToast}
                />
              </div>
            )}
            <NodeAcceptanceSection
              node={node}
              snapshot={snapshot}
              currentMemberId={currentMemberId}
              memberName={memberName}
              onRefresh={onRefresh}
              onToast={onToast}
            />
            <div className="py-3">
              <VersionWorkspace key={node.id} ctx={{snapshot,currentMemberId,onRefresh,onToast}} node={node}/>
            </div>
            <NodeArtifactsSection
              node={node}
              currentMemberId={currentMemberId}
              memberName={memberName}
              agentName={agentName}
              hasFeishuCloudDocSync={Boolean(
                snapshot.imIntegrations?.some(
                  (i) => i.enabled && i.platform === "feishu" && i.enableCloudDocSync,
                ),
              )}
              onRefresh={onRefresh}
              onToast={onToast}
            />
          </div>
        )}

        {/* ==================== TAB 3: DETAILS (DEPENDENCIES, SUB-ITEMS, BRANCHES, EXECUTION) ==================== */}
        {focusTab === "details" && (
          <div className={`divide-y divide-rule ${expanded ? "mx-auto max-w-[68ch]" : ""}`}>
            <section className="py-5">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-section font-semibold text-ink">子项（{childSubNodes.length}）</h3>
                <button
                  type="button"
                  onClick={() => {
                    setFocusTab("discussion");
                    setComposerMode("subnode");
                    setComposerExpanded(true);
                    setTimeout(() => {
                      composerBoxRef.current?.querySelector("textarea")?.focus();
                    }, 40);
                  }}
                  className="rounded-btn px-1.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
                >
                  + 新建子项
                </button>
              </div>

              {childSubNodes.length === 0 ? (
                <p className="text-body text-ink-2">暂无子项</p>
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
                    关联已有节点，避免重复创建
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
                      className="shrink-0 rounded-btn bg-ink px-3 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-40"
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
                <span className="text-caption text-ink-3">画布上也可拖圆点连线</span>
              </div>
              <div className="mb-4">
                <div className="mb-1 text-caption text-ink-3">要先等这些完成</div>
                {upstreamNodes.length === 0 ? (
                  <p className="text-body text-ink-2">无前置</p>
                ) : (
                  <div className="-mx-2 space-y-0.5">
                    {upstreamNodes.map((u) => {
                      const depOrigin = edgeOriginForDep(u.id);
                      const originTag =
                        depOrigin?.originType === "request_rule"
                          ? "来自请求"
                          : depOrigin?.originType === "changeset"
                            ? "来自提案"
                            : null;
                      return (
                        <div
                          key={u.id}
                          className="flex items-center justify-between gap-1.5 rounded-btn px-2 py-1.5 hover:bg-sunken"
                        >
                          <button
                            type="button"
                            onClick={() => onSelectNode(u.id)}
                            className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate text-body text-ink">{u.title}</span>
                              {originTag && (
                                <span className="shrink-0 rounded-tag bg-sunken px-1 py-0.5 text-caption text-ink-3">
                                  {originTag}
                                </span>
                              )}
                            </span>
                            <InferredStatusBadge
                              status={u.derivedState.status}
                              isManualOverride={u.derivedState.isManualOverride}
                              waitingOnPredecessor={isWaitingOnPredecessorsOnly(u)}
                            />
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleFlagUpstreamWrongEdge(node, u.id)}
                            title="这条依赖不准确：降级为软关联参考"
                            className="shrink-0 rounded-tag px-1 py-0.5 text-caption text-ink-3 hover:bg-wait-soft hover:text-wait disabled:opacity-50"
                          >
                            改软关联
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRemoveUpstreamDep(node, u.id)}
                            title="移除这项前置依赖"
                            aria-label={`移除前置 ${u.title}`}
                            className="shrink-0 rounded-tag p-1 text-ink-3 hover:bg-surface hover:text-collide disabled:opacity-50"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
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
                      className="shrink-0 rounded-btn bg-ink px-3 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-40"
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
                  <p className="text-body text-ink-2">无后续</p>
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

            {/* Soft related reference links (non-blocking) */}
            <section className="py-5">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-section font-semibold text-ink">
                  关联参考（{relatedNodes.length}）
                </h3>
                <span className="text-caption text-ink-3">不阻塞当前节点状态</span>
              </div>
              {relatedNodes.length === 0 ? (
                <p className="text-body text-ink-2">暂无关联参考</p>
              ) : (
                <div className="-mx-2 space-y-0.5">
                  {relatedNodes.map((rn) => (
                    <div
                      key={rn.id}
                      className="flex items-center justify-between gap-1.5 rounded-btn px-2 py-1.5 hover:bg-sunken"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectNode(rn.id)}
                        className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                      >
                        <span className="truncate text-body text-ink">{rn.title}</span>
                        <InferredStatusBadge
                          status={rn.derivedState.status}
                          isManualOverride={rn.derivedState.isManualOverride}
                          waitingOnPredecessor={isWaitingOnPredecessorsOnly(rn)}
                        />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRemoveRelatedNode(node, rn.id)}
                        title="移除软关联"
                        aria-label={`移除关联 ${rn.title}`}
                        className="shrink-0 rounded-tag p-1 text-ink-3 hover:bg-surface hover:text-collide disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {addableRelatedCandidates.length > 0 && (
                <div className="mt-2 flex gap-1.5">
                  <select
                    value={relatedCandidateId}
                    onChange={(e) => setRelatedCandidateId(e.target.value)}
                    aria-label="添加关联参考节点"
                    className="min-w-0 flex-1 rounded-tag border border-rule bg-surface px-2 py-1 text-body text-ink outline-none focus:border-ink"
                  >
                    <option value="">+ 添加一个关联参考…</option>
                    {addableRelatedCandidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.priority ?? "P2"}　{c.title}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busy || !relatedCandidateId}
                    onClick={() => void handleAddRelatedNode(node, relatedCandidateId)}
                    className="shrink-0 rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken disabled:opacity-40"
                  >
                    添加
                  </button>
                </div>
              )}
            </section>

            {/* Engineering Branches & PRs (engineering track only) */}
            {node.track === "engineering" && (
              <section className="py-5 text-caption">
                <h3 className="mb-2 text-section font-semibold text-ink">分支与 PR</h3>
                {nodeWorktrees.length === 0 ? (
                  <p className="text-body text-ink-2">
                    暂无关联分支，可在分支和冲突页绑定仓库或由 Agent 自动同步
                  </p>
                ) : (
                  <div className="space-y-4">
                    {nodeWorktrees.map((wt) => (
                      <div key={`${wt.repoName}::${wt.agentId}::${wt.branch}`} className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="break-all font-mono text-body font-medium text-ink">
                            {wt.branch}
                          </span>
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
                          <div className="border-y border-rule bg-paper/70 px-2.5 py-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-ink">
                                <span className="font-mono font-semibold tabular-nums">#{wt.githubPr.number}</span>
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
                          <div className="mb-1 text-ink-3">改动文件（仅同步路径）</div>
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
                  <div className="mt-4 border-y border-collide/45 bg-collide-soft/50 px-3 py-2.5">
                    <div className="mb-1.5 inline-flex items-center gap-1.5 font-semibold text-collide">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      文件重叠预警 · {nodeConflicts.length} 处未提交冲突
                    </div>
                    {nodeConflicts.map((c) => (
                      <div key={`${c.repoName}::${c.filePath}`} className="mt-1.5 space-y-1">
                        <div className="break-all font-mono text-ink">{c.filePath}</div>
                        <div className="flex flex-wrap gap-1.5 text-ink-2">
                          {c.participants.map((p) => (
                            <DyadBadge
                              key={`${p.memberId}:${p.branch}`}
                              memberId={p.memberId}
                              memberName={memberName(p.memberId)}
                              agent={agentOf(p.agentId) ?? primaryAgentOfMember(p.memberId)}
                              size="xs"
                              showLabel
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* Live Agent Session, Mid-Flight Steering & Advisory File Leases */}
            <section className="py-4">
              <NodeCollabIntelSection
                snapshot={snapshot}
                node={node}
                currentMemberId={currentMemberId}
                onRefresh={onRefresh}
                onToast={onToast}
              />
            </section>

            {/* Local Agent Execution Loop */}
            <section className="py-4">
              <NodeExecutionSection
                snapshot={snapshot}
                node={node}
                currentMemberId={currentMemberId}
                deviceSettings={deviceSettings}
                onUpdateDeviceSettings={onUpdateDeviceSettings}
                onRefresh={onRefresh}
                onToast={onToast}
              />
            </section>

            {/* Collapsible Status Derivation Reasons */}
            <section className="py-3.5 text-caption">
              <button
                type="button"
                onClick={() => setShowStatusReasons((v) => !v)}
                className="flex w-full items-center justify-between text-left text-caption font-medium text-ink-2 hover:text-ink"
              >
                <span>状态推导依据</span>
                {showStatusReasons ? (
                  <ChevronDown className="h-3.5 w-3.5 text-ink-3" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 text-ink-3" />
                )}
              </button>
              {showStatusReasons && (
                <div className="mt-2 space-y-1.5">
                  <ul className="list-inside list-disc space-y-1 text-body text-ink-2">
                    {node.derivedState.reasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                  {(node.originRequestId || node.createdByChangeSetId) && (
                    <div className="mt-2 flex flex-wrap gap-2 border-t border-rule pt-2 text-caption text-ink-3">
                      {node.originRequestId && (
                        <span>来源：由跨人阻塞请求自动生成（{node.originRequestId}）</span>
                      )}
                      {node.createdByChangeSetId && (
                        <span>来源：由建图提案确认落图（{node.createdByChangeSetId}）</span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      {/* Pinned Bottom Consent Airlock Bar (visible across all tabs whenever unconsented handoffs await this user) */}
      {(airlockPrimaryHandoff || airlockPrimaryDispatch) && (
        <div
          data-testid={
            pendingUpstreamHandoffs.length > 0
              ? "discussion-handoff-strip"
              : "inspector-consent-airlock-bar"
          }
          className={`shrink-0 border-t border-accent/40 bg-sunken/90 py-3 ${expanded ? "px-7" : "px-4"}`}
        >
          <div className="flex items-center justify-between gap-2 text-caption">
            <div className="flex items-center gap-1.5 font-semibold text-accent">
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              <span>{t("零复制授权闸门", "Consent Airlock")}</span>
              {airlockTotalPending > 1 && (
                <span className="rounded-tag bg-accent-soft px-1.5 py-0.5 font-mono text-accent tabular-nums">
                  +{airlockTotalPending - 1}
                </span>
              )}
            </div>
            <span className="font-mono text-ink-3">
              {t("403 隔离 · 批准前不可读正文", "403 Isolated · Hook Gate")}
            </span>
          </div>

          {airlockPrimaryHandoff ? (
            <>
              {/* Source Dyad -> Artifact -> Target Agent visual flow */}
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-caption">
                <DyadBadge
                  memberId={
                    airlockPrimaryHandoff.artifact.uploadedByMemberId ??
                    airlockPrimaryHandoff.sourceNode.ownerMemberIds[0] ??
                    null
                  }
                  memberName={memberName(
                    airlockPrimaryHandoff.artifact.uploadedByMemberId ??
                      airlockPrimaryHandoff.sourceNode.ownerMemberIds[0] ??
                      "",
                  )}
                  agent={
                    agentOf(airlockPrimaryHandoff.artifact.uploadedByAgentId) ??
                    primaryAgentOfMember(
                      airlockPrimaryHandoff.artifact.uploadedByMemberId ??
                        airlockPrimaryHandoff.sourceNode.ownerMemberIds[0] ??
                        "",
                    )
                  }
                  size="xs"
                />
                <ArrowRight className="h-3 w-3 shrink-0 text-ink-3" />
                <span className="inline-flex min-w-0 max-w-[180px] items-center gap-1 rounded-tag border border-rule bg-surface px-2 py-0.5 font-mono text-ink">
                  <FileText className="h-3 w-3 shrink-0 text-accent" />
                  <span className="truncate">{airlockPrimaryHandoff.artifact.title}</span>
                  <span className="shrink-0 text-ink-3 tabular-nums">
                    v{airlockPrimaryHandoff.version}
                  </span>
                </span>
                <ArrowRight className="h-3 w-3 shrink-0 text-ink-3" />
                <span className="inline-flex shrink-0 items-center gap-1 font-medium text-ink">
                  <span className="text-ink-3">{t("你的", "Your")}</span>
                  <AgentBrandIcon
                    kind={myPrimaryAgent?.kind ?? myPrimaryAgent?.name ?? "codex"}
                    className="h-3.5 w-3.5 shrink-0"
                  />
                  <span className="font-mono">{myPrimaryAgent?.name ?? "Agent"}</span>
                </span>
              </div>

              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  data-testid="airlock-approve-push-btn"
                  disabled={quickPushingId === airlockPrimaryHandoff.artifact.id}
                  onClick={async () => {
                    const first = airlockPrimaryHandoff;
                    setQuickPushingId(first.artifact.id);
                    try {
                      await rossyApi.dispatchArtifactToAgent(
                        first.sourceNode.id,
                        first.artifact.id,
                        node.id,
                      );
                      onToast(
                        t(
                          `已授权，等待所选 Agent 领取 · ${first.artifact.title}`,
                          `Authorized, awaiting retrieval · ${first.artifact.title}`,
                        ),
                      );
                      onRefresh();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : String(err));
                    } finally {
                      setQuickPushingId(null);
                    }
                  }}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-btn bg-accent px-3 py-1.5 text-caption font-semibold text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-50"
                >
                  <span className="inline-flex h-4 w-4 items-center justify-center rounded-tag bg-surface text-accent">
                    <CornerDownLeft className="h-2.5 w-2.5" />
                  </span>
                  <span>
                    {quickPushingId === airlockPrimaryHandoff.artifact.id
                      ? t("推送中…", "Pushing…")
                      : t(
                          "选择 Agent 并授权",
                          "Review agent access",
                        )}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFocusTab("docs");
                    setExpanded(true);
                  }}
                  className="shrink-0 rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-caption font-medium text-ink hover:border-rule-strong hover:bg-hover"
                >
                  {t("预览 Diff", "Inspect Diff")}
                </button>
              </div>
            </>
          ) : airlockPrimaryDispatch ? (
            <>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-caption">
                <DyadBadge
                  memberId={airlockPrimaryDispatch.senderMemberId}
                  memberName={memberName(airlockPrimaryDispatch.senderMemberId)}
                  agent={
                    agentOf(airlockPrimaryDispatch.senderAgentId) ??
                    primaryAgentOfMember(airlockPrimaryDispatch.senderMemberId)
                  }
                  size="xs"
                />
                <ArrowRight className="h-3 w-3 shrink-0 text-ink-3" />
                <span className="inline-flex min-w-0 max-w-[180px] items-center gap-1 rounded-tag border border-rule bg-surface px-2 py-0.5 font-mono text-ink">
                  <FileText className="h-3 w-3 shrink-0 text-accent" />
                  <span className="truncate">{airlockPrimaryDispatch.title}</span>
                  {airlockPrimaryDispatch.artifactVersion && (
                    <span className="shrink-0 text-ink-3 tabular-nums">
                      v{airlockPrimaryDispatch.artifactVersion}
                    </span>
                  )}
                </span>
                <ArrowRight className="h-3 w-3 shrink-0 text-ink-3" />
                <span className="inline-flex shrink-0 items-center gap-1 font-medium text-ink">
                  <AgentBrandIcon
                    kind={myPrimaryAgent?.kind ?? myPrimaryAgent?.name ?? "codex"}
                    className="h-3.5 w-3.5 shrink-0"
                  />
                  <span className="font-mono">{myPrimaryAgent?.name ?? "Agent"}</span>
                </span>
              </div>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  data-testid="airlock-approve-push-btn"
                  disabled={quickPushingId === airlockPrimaryDispatch.id}
                  onClick={async () => {
                    setQuickPushingId(airlockPrimaryDispatch.id);
                    try {
                      await rossyApi.approveAgentDispatch(airlockPrimaryDispatch.id);
                      onToast(
                        t(
                          `已授权，等待所选 Agent 领取 · ${airlockPrimaryDispatch.title}`,
                          `Authorized, awaiting retrieval · ${airlockPrimaryDispatch.title}`,
                        ),
                      );
                      onRefresh();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : String(err));
                    } finally {
                      setQuickPushingId(null);
                    }
                  }}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-btn bg-accent px-3 py-1.5 text-caption font-semibold text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-50"
                >
                  <span className="inline-flex h-4 w-4 items-center justify-center rounded-tag bg-surface text-accent">
                    <CornerDownLeft className="h-2.5 w-2.5" />
                  </span>
                  <span>
                    {quickPushingId === airlockPrimaryDispatch.id
                      ? t("推送中…", "Pushing…")
                      : t(
                          "选择 Agent 并授权",
                          "Review agent access",
                        )}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFocusTab("docs");
                    setExpanded(true);
                  }}
                  className="shrink-0 rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-caption font-medium text-ink hover:border-rule-strong hover:bg-hover"
                >
                  {t("查看文档", "View Docs")}
                </button>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* Smart Collapsible Composer — ONLY shown in 讨论 Tab! */}
      {focusTab === "discussion" && (
        <div
          data-testid="inspector-composer"
          className={`border-t border-rule bg-surface py-2.5 ${expanded ? "px-7" : "px-4"}`}
        >
          {!composerExpanded && !text.trim() ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="inspector-composer-collapsed"
                onClick={() => {
                  setComposerExpanded(true);
                  setTimeout(() => {
                    composerBoxRef.current?.querySelector("textarea")?.focus();
                  }, 30);
                }}
                className="flex-1 rounded-tag border border-rule bg-paper px-3 py-1.5 text-left text-body text-ink-3 transition-colors hover:border-rule-strong hover:bg-surface hover:text-ink-2"
              >
                发请求、拆子项或评论…
              </button>
            </div>
          ) : (
            <div>
              {similarDraftMatches.length > 0 && (
                <div className="mb-2.5 rounded-tag border border-wait/40 px-3 py-2 text-caption">
                  <div className="text-ink">
                    <span className="font-medium text-wait">可能重复：</span>与{" "}
                    {similarDraftMatches[0]!.title} 相似{" "}
                    <span className="font-mono">
                      {Math.round(similarDraftMatches[0]!.score * 100)}%
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void handleMountExistingAsSubNode(node.id, similarDraftMatches[0]!.nodeId)
                      }
                      className="rounded-btn bg-ink px-2.5 py-0.5 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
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

              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div role="tablist" className="inline-flex shrink-0 gap-3 text-caption">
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
                          ? "whitespace-nowrap font-medium text-ink underline underline-offset-4"
                          : "whitespace-nowrap text-ink-2 hover:text-ink"
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {composerMode !== "comment" && (
                    <>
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
                      <label className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-caption text-ink-2">
                        <input
                          type="checkbox"
                          checked={blocking}
                          onChange={(e) => setBlocking(e.target.checked)}
                          className="accent-ink"
                        />
                        阻塞
                      </label>
                      {composerMode === "subnode" && (
                        <label className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-caption text-ink-2">
                          <input type="checkbox" className="accent-ink" checked={business} onChange={e=>setBusiness(e.target.checked)}/>
                          需业务验收
                        </label>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setComposerExpanded(false)}
                    title="收起输入区"
                    aria-label="收起输入区"
                    className="rounded-tag p-0.5 text-ink-3 hover:bg-sunken hover:text-ink"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {composerMode === "request" && (
                <div className="mb-2 space-y-1.5 rounded-tag border border-rule bg-paper p-2 text-caption">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-ink-3">合作意图：</span>
                    {(
                      [
                        ["ask", "请答复"],
                        ["handoff", "请接手"],
                        ["accept", "请业务验收"],
                        ["deliver", "请产出前置"],
                      ] as const
                    ).map(([intentKey, label]) => (
                      <button
                        key={intentKey}
                        type="button"
                        onClick={() => {
                          setRequestIntent(intentKey);
                          if (intentKey === "handoff" && handoffMode === "replace_primary" && selectedTargets.length > 1) {
                            setSelectedTargets((prev) => prev.slice(0, 1));
                          }
                        }}
                        className={`rounded-tag px-2 py-0.5 font-medium transition-colors ${
                          requestIntent === intentKey
                            ? "bg-surface text-ink ring-1 ring-rule"
                            : "text-ink-2 hover:text-ink"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {requestIntent === "handoff" && (
                    <div className="flex flex-wrap items-center gap-3 text-ink-2">
                      <label className="inline-flex items-center gap-1">
                        <input
                          type="radio"
                          name="rossy-handoff-mode"
                          checked={handoffMode === "replace_primary"}
                          onChange={() => {
                            setHandoffMode("replace_primary");
                            setSelectedTargets((prev) => (prev.length > 1 ? prev.slice(0, 1) : prev));
                          }}
                          className="accent-ink"
                        />
                        移交主责
                      </label>
                      <label className="inline-flex items-center gap-1">
                        <input
                          type="radio"
                          name="rossy-handoff-mode"
                          checked={handoffMode === "add_co_owner"}
                          onChange={() => setHandoffMode("add_co_owner")}
                          className="accent-ink"
                        />
                        加入共同交付
                      </label>
                      {handoffMode === "replace_primary" && (
                        <label className="inline-flex items-center gap-1">
                          <input
                            type="checkbox"
                            checked={retainPreviousOwner}
                            onChange={(e) => setRetainPreviousOwner(e.target.checked)}
                            className="accent-ink"
                          />
                          保留我共同交付
                        </label>
                      )}
                      {handoffMode === "add_co_owner" && selectedTargets.length > 1 && (
                        <span className="text-ink-3">
                          已选 {selectedTargets.length} 人，将分别发出独立邀请
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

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

              <div ref={composerBoxRef} className="flex items-end gap-2">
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
                      ? `在 ${node.title} 下拆子项，@ 指派成员`
                      : composerMode === "request"
                        ? "输入请求，@ 提及成员或小组"
                        : "发表评论（仅讨论，不触发指派）"
                  }
                  className="w-full resize-none rounded-tag border border-rule bg-surface px-3 py-2 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
                <button
                  type="button"
                  disabled={busy || !text.trim()}
                  onClick={() => void handleSubmitComposer(node)}
                  className="rounded-btn bg-ink px-3 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                >
                  {composerMode === "subnode" ? "拆出" : composerMode === "comment" ? "发表" : "发出"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );

  return renderWithDetent(
    nodeAside,
    <>
      <AssigneePickerPopover
        anchor={assigneeAnchor}
        snapshot={snapshot}
        currentMemberId={currentMemberId}
        onClose={() => setAssigneeAnchor(null)}
        onRefresh={onRefresh}
        onToast={onToast}
      />

      {confirmState && (
        <ConfirmDialog
          open
          title={confirmState.title}
          description={confirmState.description}
          confirmLabel={confirmState.confirmLabel}
          danger={confirmState.danger}
          busy={busy}
          onCancel={() => setConfirmState(null)}
          onConfirm={async () => {
            const fn = confirmState.onConfirm;
            setConfirmState(null);
            await fn();
          }}
        />
      )}
    </>,
  );
}

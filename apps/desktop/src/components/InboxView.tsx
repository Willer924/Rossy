import { demoDispatch } from "../utils/firstCollaboration";
import { NodeAcceptanceSection } from "./NodeAcceptanceSection";
import { Continuation, GrantStatus } from "./delivery/Continuation";
import {
  ArrowRight,
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  GitBranch,
  Lock,
  MessageSquare,
  RotateCcw,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { rossyApi } from "../api";
import { useI18n } from "../i18n";
import type {
  AgentDispatchItem,
  AgentInfo,
  EnrichedWorkNode,
  ProjectSnapshot,
  ThreadItem,
} from "../types";
import type { ActionQueue } from "../hooks/useActionQueue";
import { relatedBranches, resolveInboxFocus, type FlatInboxItem, type InboxQueueTab } from "../utils/actionQueue";
import { ReviewItem } from "./delivery/DeliveryVersions";
import { getShortcutHints } from "../utils/platform";
import { formatRelativeTime } from "../utils/workflow";
import { AgentBrandIcon } from "./BrandIcons";
import { DyadBadge } from "./DyadBadge";
import { CoordinatorProposalCard } from "./shared/CoordinatorProposalCard";
import { DraftCard } from "./shared/DraftCard";
import { ElicitationCard } from "./shared/ElicitationCard";

export function InboxView({
  actionQueue,
  snapshot,
  currentMemberId,
  selectedNodeId,
  isVisible = true,
  hasOpenModal = false,
  isItemRead,
  onMarkItemRead,
  onToggleItemRead,
  onSelectNode,
  onOpenChangeSetReview,
  onRefresh,
  onToast,
}: {
  actionQueue: ActionQueue;
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  selectedNodeId?: string | null;
  isVisible?: boolean;
  hasOpenModal?: boolean;
  isItemRead: (itemKey: string, itemTimestamp: string) => boolean;
  onMarkItemRead: (itemKey: string, itemTimestamp: string) => void;
  onToggleItemRead: (itemKey: string, itemTimestamp: string) => void;
  onSelectNode: (nodeId: string) => void;
  onOpenChangeSetReview?: (changeSetId: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const { t } = useI18n();
  const [filterTab, setFilterTab] = useState<InboxQueueTab>("all");
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [replyingReqId, setReplyingReqId] = useState<string | null>(null);
  const [quickReplyText, setQuickReplyText] = useState("");
  const [decliningHandoffId, setDecliningHandoffId] = useState<string | null>(null);
  const [handoffDeclineReason, setHandoffDeclineReason] = useState("");
  const [busyMap, setBusyMap] = useState<Record<string, boolean>>({});
  const [focus, setFocus] = useState(() => resolveInboxFocus(actionQueue.active, {
    groupId: "", itemKey: "", index: actionQueue.active.findIndex(group =>
      group.items.some(a => a.nodeId === selectedNodeId && a.kind === "request")),
  }));

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const nodeTitle = (id: string) =>
    snapshot.nodes.find((n) => n.id === id)?.title ?? id;
  const primaryAgentOf = (memberId: string): AgentInfo | null => {
    const active = snapshot.agents.filter(
      (a) => a.ownerMemberId === memberId && !a.revokedAt,
    );
    return active.find((a) => a.presence === "online") ?? active[0] ?? null;
  };
  const myPrimaryAgent = primaryAgentOf(currentMemberId);

  const requestDispatchByReqId = useMemo(() => {
    const map = new Map<string, AgentDispatchItem>();
    for (const d of snapshot.agentDispatches ?? []) {
      if (d.targetKind === "request" && d.requestId && d.recipientMemberId === currentMemberId) {
        if (!map.has(d.requestId)) map.set(d.requestId, d);
      }
    }
    return map;
  }, [snapshot.agentDispatches, currentMemberId]);

  const { groups, active, postpone } = actionQueue;
  const queues = useMemo(() => ({
    all: active,
    gate: active.filter(g => g.primary.queue === "gate"),
    decisions: active.filter(g => g.primary.queue === "decisions"),
    requests: active.filter(g => g.primary.queue === "requests"),
    later: groups.filter(g => g.until),
    waiting: groups.filter(g => g.primary.queue === "waiting"),
  }), [groups, active]);
  const unreadGroups = queues[filterTab].filter(g => g.items.some(a => !isItemRead(a.key, a.timestamp)));
  const shown = onlyUnread ? unreadGroups : queues[filterTab];
  const visibleItems = shown.map(group => group.primary);
  const { groupId, itemKey, index: focusedIndex } = resolveInboxFocus(shown, focus);
  const current = shown[focusedIndex];
  const activeItem = current?.items.find(i => i.key === itemKey) ?? current?.primary;
  const branches = useMemo(() => current ? relatedBranches(snapshot, current) : [], [snapshot, current]);
  useEffect(() => {
    if (focus.groupId !== groupId || focus.itemKey !== itemKey || focus.index !== focusedIndex) {
      setFocus({ groupId, itemKey, index: focusedIndex });
    }
  }, [focus, groupId, itemKey, focusedIndex]);
  function focusRow(index: number) {
    setFocus(resolveInboxFocus(shown, { groupId: "", itemKey: "", index }));
  }
  function moveLater(minutes: number) {
    if (!current) return;
    const saved = postpone(current, minutes);
    onToast(!saved ? t("仅本次打开有效，浏览器未允许本地保存","Saved for this session only") :
      minutes ? t("已在此设备稍后提醒，关键变化会提前恢复","Deferred on this device. Key changes bring it back.") :
        t("已恢复到待处理","Restored to inbox"));
  }

  // --- Action Handlers (100% existing protocol callbacks preserved) ---

  async function handleCommentOnly(req: ThreadItem) {
    const body = quickReplyText.trim();
    if (!body) return;
    setBusyMap((prev) => ({ ...prev, [req.id]: true }));
    try {
      await rossyApi.addComment(req.nodeId, currentMemberId, body);
      onMarkItemRead(`req:${req.id}`, req.createdAt);
      setQuickReplyText("");
      setReplyingReqId(null);
      onToast(t("已发表补充回复（请求保持待处理）", "Comment added (request stays open)"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => ({ ...prev, [req.id]: false }));
    }
  }

  async function handleRespondHandoff(
    req: ThreadItem,
    decision: "accept" | "decline" | "cancel",
    reason?: string,
  ) {
    const requestId = req.request?.requestId;
    if (!requestId) return;
    if (decision === "decline" && !(reason ?? "").trim()) {
      onToast(t("请填写简短拒绝原因", "Please enter a brief decline reason"));
      return;
    }
    setBusyMap((prev) => ({ ...prev, [req.id]: true }));
    try {
      await rossyApi.respondHandoffRequest({
        requestId,
        decision,
        ...(reason?.trim() ? { reason: reason.trim() } : {}),
      });
      onMarkItemRead(`req:${req.id}`, req.createdAt);
      setDecliningHandoffId(null);
      setHandoffDeclineReason("");
      onToast(
        decision === "accept"
          ? t("已确认接手（不会自动授权你的个人 Agent）", "Handoff accepted (personal Agent remains unauthorized until you approve)")
          : decision === "decline"
            ? t("已婉拒接手，原负责人保持不变", "Handoff declined; original owner remains accountable")
            : t("已撤回接手邀请", "Handoff invitation cancelled"),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => ({ ...prev, [req.id]: false }));
    }
  }

  async function handleResolveRequest(req: ThreadItem, replyBody?: string) {
    const requestId = req.request?.requestId;
    if (!requestId) return;
    if (req.request?.requiresBusinessAcceptance) {
      if (replyBody) await handleCommentOnly(req);
      else onToast(t("此请求须由业务验收通过后关闭","This request needs business acceptance"));
      return;
    }
    setBusyMap((prev) => ({ ...prev, [req.id]: true }));
    try {
      await rossyApi.resolveRequest({
        requestId,
        actorMemberId: currentMemberId,
        ...(replyBody !== undefined && replyBody.trim() ? { replyBody: replyBody.trim() } : {}),
      });
      onMarkItemRead(`req:${req.id}`, req.createdAt);
      if (replyingReqId === req.id) {
        setQuickReplyText("");
        setReplyingReqId(null);
      }
      onToast(
        replyBody?.trim()
          ? t("已回复并解决该请求", "Replied and resolved request")
          : t("已标记为处理完成", "Marked as resolved"),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => ({ ...prev, [req.id]: false }));
    }
  }

  async function handleClaimInvitedNode(node: EnrichedWorkNode) {
    setBusyMap((prev) => ({ ...prev, [`claim:${node.id}`]: true }));
    try {
      await rossyApi.assignNode({
        nodeId: node.id,
        memberIds: [currentMemberId],
        actorMemberId: currentMemberId,
        mode: "claim",
      });
      onMarkItemRead(`claim:${node.id}`, node.updatedAt);
      onToast(t(`已认领 ${node.title}`, `Claimed ${node.title}`));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => ({ ...prev, [`claim:${node.id}`]: false }));
    }
  }

  async function handleDeclineInvitedNode(node: EnrichedWorkNode) {
    setBusyMap((prev) => ({ ...prev, [`claim:${node.id}`]: true }));
    try {
      await rossyApi.declinePendingOwner(node.id);
      onMarkItemRead(`claim:${node.id}`, node.updatedAt);
      onToast(t(`已婉拒认领 ${node.title}`, `Declined ${node.title}`));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => ({ ...prev, [`claim:${node.id}`]: false }));
    }
  }

  async function handleApproveDispatch(dispatch: AgentDispatchItem) {
    setBusyMap((prev) => ({ ...prev, [`dsp:${dispatch.id}`]: true }));
    try {
      await rossyApi.approveAgentDispatch(dispatch.id);
      onMarkItemRead(`dsp:${dispatch.id}`, dispatch.updatedAt);
      onToast(
        t(
          `已授权，等待所选 Agent 领取 · ${dispatch.title}`,
          `Authorized, awaiting retrieval (${dispatch.title})`,
        ),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => ({ ...prev, [`dsp:${dispatch.id}`]: false }));
    }
  }

  async function handleDismissDispatch(dispatch: AgentDispatchItem) {
    setBusyMap((prev) => ({ ...prev, [`dsp:${dispatch.id}`]: true }));
    try {
      await rossyApi.dismissAgentDispatch(dispatch.id);
      onMarkItemRead(`dsp:${dispatch.id}`, dispatch.updatedAt);
      onToast(t(`已忽略 ${dispatch.title} 的自动直读提醒`, `Dismissed handoff for ${dispatch.title}`));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => ({ ...prev, [`dsp:${dispatch.id}`]: false }));
    }
  }

  async function handlePushRequestToAgent(req: ThreadItem) {
    const requestId = req.request?.requestId;
    if (!requestId) return;
    setBusyMap((prev) => ({ ...prev, [`req_dsp:${req.id}`]: true }));
    try {
      await rossyApi.dispatchRequestToAgent(requestId);
      onToast(
        t(
          "请求已授权，等待所选 Agent 领取",
          "Request authorized, awaiting retrieval",
        ),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => ({ ...prev, [`req_dsp:${req.id}`]: false }));
    }
  }

  // Keyboard-first triage: J / K navigate, Enter opens detail/preview, R replies, E resolves request
  useEffect(() => {
    if (!isVisible || hasOpenModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented ||
          document.querySelector('[role="dialog"]') || (e.target as HTMLElement)?.isContentEditable ||
          (e.key === "Enter" && (tag === "BUTTON" || tag === "A"))) return;
      if (visibleItems.length === 0) return;

      const key = e.key.toLowerCase();
      if (key === "j") {
        e.preventDefault();
        focusRow(focusedIndex + 1);
      } else if (key === "k") {
        e.preventDefault();
        focusRow(focusedIndex - 1);
      } else if (key === "enter") {
        const curr = activeItem;
        if (curr) {
          e.preventDefault();
          if (curr.kind === "changeset") {
            onOpenChangeSetReview?.(curr.changeSetId);
          } else if (curr.nodeId) {
            onSelectNode(curr.nodeId);
          }
        }
      } else if (key === "r") {
        const curr = activeItem;
        if (curr?.kind === "request" && curr.req.request?.intent !== "handoff") {
          e.preventDefault();
          setReplyingReqId(curr.req.id);
          setQuickReplyText("");
        }
      } else if (key === "e") {
        const curr = activeItem;
        if (curr?.kind === "request") {
          e.preventDefault();
          if (curr.req.request?.intent === "handoff") {
            onToast(
              t(
                "接手邀请请使用卡片底部的“接受接手 / 暂不接手 / 撤回邀请”按钮处理",
                "Use the Accept, Decline, or Cancel Invite button to respond to a handoff invitation",
              ),
            );
            return;
          }
          void handleResolveRequest(curr.req);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isVisible, hasOpenModal, activeItem, visibleItems, focusedIndex, onSelectNode, onOpenChangeSetReview]);

  const tabs: Array<{ id: InboxQueueTab; label: string; count: number }> = [
    { id: "all", label: t("待处理", "To do"), count: queues.all.length },
    { id: "gate", label: t("确认", "Review"), count: queues.gate.length },
    { id: "decisions", label: t("决策", "Decide"), count: queues.decisions.length },
    { id: "requests", label: t("请求", "Requests"), count: queues.requests.length },
    { id: "waiting", label: t("等待", "Waiting"), count: queues.waiting.length },
    { id: "later", label: t("稍后", "Later"), count: queues.later.length },
  ];

  // Row descriptor for the numbered hairline left list
  function describeRow(item: FlatInboxItem) {
    switch (item.kind) {
      case "impact":
        return {
          kicker: item.review.decision === "unknown" ? t("确认影响范围", "Confirm scope") : t("复核引用版本", "Review reference"),
          kickerTone: "text-accent", isPrivate: false,
          title: nodeTitle(item.review.sourceNodeId) + " → " + nodeTitle(item.nodeId),
          memberIds: [item.review.createdBy], statusTag: t("版本", "Version"), statusTone: "text-ink-3",
        };
      case "recovery":
        return {
          kicker: t("会话接续", "Resume session"), kickerTone: "text-wait", isPrivate: true,
          title: nodeTitle(item.nodeId) + " · " + (item.session.agentName ?? "Agent"),
          memberIds: [item.session.memberId], statusTag: item.session.state === "stale" ? t("连接中断","Offline") :
            item.session.state === "error" ? t("执行异常","Error") : t("等待输入", "Needs input"), statusTone: "text-wait",
        };
      case "steward": {
        const rounds = item.proposal.actionPayload.negotiationRoundsCompleted;
        const hash = item.proposal.actionPayload.consensusContract?.contractHash;
        const memberIds = Array.from(
          new Set([
            ...(item.proposal.enrichedByAgents?.map((e) => e.memberId) ?? []),
            ...(item.proposal.actionPayload.decisionOptions?.map((o) => o.proposedByMemberId) ?? []),
            ...item.proposal.targetMemberIds,
          ]),
        ).slice(0, 2);
        return {
          kicker:
            item.proposal.kind === "negotiation_decision_matrix"
              ? t("待决策 · 方案矩阵", "Decision · Matrix")
              : item.proposal.kind === "negotiation_consensus"
                ? t("待决策 · 共识契约", "Decision · Consensus")
                : t("待决策 · 协作提醒", "Decision · Steward"),
          kickerTone:
            item.proposal.severity === "urgent" ? "text-collide" : "text-accent",
          isPrivate: false,
          title: item.proposal.title,
          memberIds,
          statusTag: hash
            ? `HASH ${hash.slice(0, 6)}`
            : rounds
              ? `R${rounds}/3`
              : "STEWARD",
          statusTone: "text-ink-3",
        };
      }
      case "acceptance": {
        const passed = item.brief.checklist.filter((c) => c.status === "passed").length;
        const total = item.brief.checklist.length;
        return {
          kicker:
            item.brief.status === "draft_dev_review"
              ? t("待确认 · 交付预检", "Gate · L2 Pre-Flight")
              : t("待确认 · 交付验收", "Gate · Acceptance"),
          kickerTone: "text-done",
          isPrivate: false,
          title: nodeTitle(item.brief.sourceNodeId),
          memberIds: [item.brief.authorMemberId],
          statusTag:
            item.brief.status === "draft_dev_review"
              ? "L2 REVIEW"
              : `${passed}/${total} ${t("核验", "OK")}`,
          statusTone: "text-done",
        };
      }
      case "handoff": {
        const approved = item.dispatch.status === "approved_for_agent";
        return {
          kicker: (demoDispatch(item.dispatch, snapshot) ? t("演示 · ","Demo · ") : "") + t("交接授权", "Handoff"),
          kickerTone: approved ? "text-wait" : "text-accent",
          isPrivate: false,
          title: `${item.dispatch.title}${item.dispatch.artifactVersion ? ` v${item.dispatch.artifactVersion}` : ""}`,
          memberIds: [item.dispatch.senderMemberId],
          statusTag: approved ? t("已授权","Approved") : t("待授权","Review"),
          statusTone: approved ? "text-wait" : "text-accent",
        };
      }
      case "draft": {
        return {
          kicker: t("仅本人可见 · 私密草稿", "OWNER PRIVATE · DRAFT"),
          kickerTone: "text-ink-fg",
          isPrivate: true,
          title:
            item.draft.proposedReplyBody?.slice(0, 56) ||
            `${nodeTitle(item.draft.nodeId)} · ${t("发布前拦截草稿", "Pre-flight draft")}`,
          memberIds: [item.draft.ownerMemberId],
          statusTag: "403 ISOLATED",
          statusTone: "text-ink-3",
        };
      }
      case "changeset": {
        const nodeCount = item.cs.ops.filter((o) => o.op === "add_node").length;
        return {
          kicker: t("待确认 · 流程变更", "Gate · Ghost Graph"),
          kickerTone: "text-ghost",
          isPrivate: false,
          title: item.cs.summary,
          memberIds: [item.cs.proposedByMemberId],
          statusTag:
            nodeCount > 0 ? `+${nodeCount} NODES` : `${item.cs.ops.length} OPS`,
          statusTone: "text-ghost",
        };
      }
      case "elicitation": {
        return {
          kicker: t("待决策 · 分工确认", "Decision · Ownership"),
          kickerTone: "text-wait",
          isPrivate: false,
          title: item.elicitation.question,
          memberIds: item.elicitation.candidates.slice(0, 2).map((c) => c.memberId),
          statusTag: `${item.elicitation.candidates.length} VOTES`,
          statusTone: "text-wait",
        };
      }
      case "claim": {
        return {
          kicker: t("待决策 · 认领邀请", "Decision · Claim"),
          kickerTone: "text-wait",
          isPrivate: false,
          title: item.node.title,
          memberIds: item.node.ownerMemberIds.slice(0, 1),
          statusTag: "CLAIM",
          statusTone: "text-wait",
        };
      }
      case "request": {
        const blocking = Boolean(item.req.request?.blocking);
        const intent = item.req.request?.intent ?? "ask";
        if (item.queue === "waiting" && intent === "handoff") {
          const targets = item.req.request?.targetMemberIds ?? [];
          return {
            kicker: t("等待对方 · 接手邀请", "Waiting · Handoff Invite"),
            kickerTone: "text-wait",
            isPrivate: false,
            title: item.req.body,
            memberIds: targets.length > 0 ? targets.slice(0, 1) : [item.req.authorMemberId],
            statusTag: t("待确认", "PENDING"),
            statusTone: "text-wait",
          };
        }
        if (intent === "handoff") {
          return {
            kicker:
              item.req.request?.handoffMode === "add_co_owner"
                ? t("接手邀请 · 共同交付", "Handoff · Co-owner")
                : t("接手邀请 · 移交主责", "Handoff · Primary"),
            kickerTone: "text-wait",
            isPrivate: false,
            title: item.req.body,
            memberIds: [item.req.authorMemberId],
            statusTag: t("需确认", "HANDOFF"),
            statusTone: "text-wait",
          };
        }
        return {
          kicker: blocking
            ? t("协作请求 · 阻塞下游", "Request · Blocking")
            : t("协作请求", "Request"),
          kickerTone: blocking ? "text-collide" : "text-ink-2",
          isPrivate: false,
          title: item.req.body,
          memberIds: [item.req.authorMemberId],
          statusTag: blocking ? "BLOCKING" : "OPEN",
          statusTone: blocking ? "text-collide" : "text-ink-3",
        };
      }
    }
  }

  function stageKindLabel(item: FlatInboxItem): string {
    return describeRow(item).kicker;
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper lg:flex-row">
      {/* LEFT TRIAGE COLUMN (~356px): 4 Human-Intent Tabs + Numbered Hairline Rows */}
      <aside className="flex w-full shrink-0 flex-col border-b border-rule bg-surface lg:h-full lg:w-[356px] lg:border-b-0 lg:border-r xl:w-[376px]">
        {/* 4 Consolidated Human-Intent Tabs */}
        <div
          role="tablist"
          aria-label={t("待处理队列切换", "Inbox queue filter")}
          className="flex flex-wrap items-center justify-between gap-1 border-b border-rule px-2 py-2"
        >
          {tabs.map((tab) => {
            const active = filterTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setFilterTab(tab.id);
                  setFocus({ groupId: "", itemKey: "", index: 0 });
                }}
                className={`rounded-btn px-2 py-1 text-caption transition-colors ${
                  active
                    ? "bg-sunken font-semibold text-ink"
                    : "font-medium text-ink-2 hover:bg-hover/60 hover:text-ink"
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`ml-1 font-mono tabular-nums ${
                    active ? "text-ink" : "text-ink-3"
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Sub-strip: sort cue + unread filter */}
        <div className="flex items-center justify-between gap-2 border-b border-rule bg-paper/60 px-4 py-1.5 text-caption text-ink-3">
          <span>{t("按阻塞及紧急程度排序", "Ordered by gate & urgency")}</span>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
            <input
              type="checkbox"
              checked={onlyUnread}
              onChange={(e) => {
                setOnlyUnread(e.target.checked);
                setFocus({ groupId: "", itemKey: "", index: 0 });
              }}
              className="accent-ink"
            />
            <span>
              {t("仅未读", "Unread")}{" "}
              <span className="font-mono tabular-nums">({unreadGroups.length})</span>
            </span>
          </label>
        </div>

        {/* Numbered Hairline Triage Rows */}
        <div className="max-h-[42vh] flex-1 overflow-y-auto lg:max-h-none">
          {visibleItems.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <div className="text-body font-semibold text-ink">
                {onlyUnread
                  ? t("没有未读事项", "No unread items")
                  : t("当前队列已清空", "Queue is clear")}
              </div>
              <p className="mt-1 text-caption text-ink-3">
                {t(
                  "文档交接、私密草稿、协商裁决与队友请求会统一汇入这里。",
                  "Handoffs, private drafts, Steward decisions, and requests appear here.",
                )}
              </p>
            </div>
          ) : (
            visibleItems.map((item, idx) => {
              const row = describeRow(item);
              const unread = shown[idx].items.some(i => !isItemRead(i.key, i.timestamp));
              const active = idx === focusedIndex;
              const isSelectedNode = Boolean(item.nodeId && selectedNodeId === item.nodeId);
              const numLabel = String(idx + 1).padStart(2, "0");

              return (
                <button
                  key={item.key}
                  type="button"
                  data-testid={
                    item.kind === "handoff"
                      ? `inbox-handoff-card-${item.dispatch.id}`
                      : `inbox-row-${item.key}`
                  }
                  onClick={() => {
                    focusRow(idx);
                    if (!onlyUnread) onMarkItemRead(item.key, item.timestamp);
                  }}
                  className={`relative block w-full border-b border-rule px-4 py-3 text-left transition-colors ${
                    active
                      ? "bg-paper"
                      : isSelectedNode
                        ? "bg-paper/60 hover:bg-paper"
                        : "bg-surface hover:bg-paper/60"
                  }`}
                >
                  {/* Row Top Meta: Index + Intent Kicker + Time */}
                  <div className="flex items-center justify-between gap-2 text-caption">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          active ? "text-accent" : "text-ink-3"
                        }`}
                      >
                        {numLabel}{shown[idx].items.length > 1 ? " ×" + shown[idx].items.length : ""}
                      </span>
                      {row.isPrivate ? (
                        <span
                          className="inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 font-mono text-caption"
                          style={{
                            backgroundColor: "var(--vault-bg)",
                            color: "var(--vault-ink)",
                          }}
                        >
                          <Lock className="h-2.5 w-2.5 shrink-0" />
                          <span className="truncate">{row.kicker}</span>
                        </span>
                      ) : (
                        <span className={`truncate font-medium ${row.kickerTone}`}>
                          {row.kicker}
                        </span>
                      )}
                      {unread && (
                        <span
                          aria-label={t("未读", "Unread")}
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                        />
                      )}
                    </div>
                    <span className="shrink-0 font-mono text-ink-3 tabular-nums">
                      {formatRelativeTime(item.timestamp)}
                    </span>
                  </div>

                  {/* Row Title */}
                  <div className="mt-1.5 line-clamp-2 text-body font-semibold leading-snug text-ink">
                    {row.title}
                  </div>

                  {/* Row Bottom Meta: Real DyadBadges + Mono Status Tag */}
                  <div className="mt-2 flex items-center justify-between gap-2 text-caption">
                    <div className="flex min-w-0 items-center gap-1">
                      {row.memberIds.length > 0 ? (
                        row.memberIds.map((mid, mIdx) => (
                          <span key={mid} className="inline-flex items-center gap-1">
                            {mIdx > 0 && <span className="text-ink-3">×</span>}
                            <DyadBadge
                              memberId={mid}
                              memberName={memberName(mid)}
                              agent={primaryAgentOf(mid)}
                              isMe={mid === currentMemberId}
                              size="xs"
                            />
                          </span>
                        ))
                      ) : (
                        <span className="truncate text-ink-3">
                          {item.nodeId ? nodeTitle(item.nodeId) : t("项目级", "Project")}
                        </span>
                      )}
                    </div>
                    <span
                      className={`shrink-0 font-mono text-caption tabular-nums ${row.statusTone}`}
                    >
                      {row.statusTag}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Bottom Hardware Keycap Hint Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-rule bg-paper/70 px-4 py-2 text-caption text-ink-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1">
              <span className="hardware-keycap">J</span>
              <span className="hardware-keycap">K</span>
              <span>{t("切换", "Nav")}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="hardware-keycap">↵</span>
              <span>{t("打开", "Open")}</span>
            </span>
            {activeItem?.kind === "request" && activeItem.req.request?.intent === "handoff" ? (
              <span className="hidden text-ink-3 sm:inline">
                {t("使用卡片按钮接受、暂不接手或撤回邀请", "Use card buttons to accept, decline, or cancel")}
              </span>
            ) : (
              <>
                <span className="hidden items-center gap-1 sm:inline-flex">
                  <span className="hardware-keycap">R</span>
                  <span>{t("回复", "Reply")}</span>
                </span>
                {!(activeItem?.kind === "request" && activeItem.req.request?.requiresBusinessAcceptance) && (
                  <span className="hidden items-center gap-1 sm:inline-flex">
                    <span className="hardware-keycap">E</span>
                    <span>{t("解决", "Done")}</span>
                  </span>
                )}
              </>
            )}
          </div>
          <span className="font-mono tabular-nums">
            {visibleItems.length > 0
              ? `${String(focusedIndex + 1).padStart(2, "0")} / ${String(visibleItems.length).padStart(2, "0")}`
              : "00 / 00"}
          </span>
        </div>
      </aside>

      {/* RIGHT EDITORIAL DETAIL STAGE (max-w-[760px] breathing room) */}
      <main className="min-w-0 flex-1 overflow-y-auto bg-paper p-5 lg:p-7">
        {!activeItem ? (
          <div className="mx-auto mt-10 max-w-[760px] rounded-card border border-rule bg-surface px-8 py-16 text-center shadow-paper">
            <CheckCircle2 className="mx-auto h-7 w-7 text-done" />
            <div className="mt-3 text-title font-semibold text-ink">
              {onlyUnread
                ? t("没有未读事项", "No unread items")
                : filterTab === "all" ? t("暂无待处理事项", "You're all caught up") : t("当前分类暂无事项","This queue is empty")}
            </div>
            <p className="mt-1.5 text-body text-ink-2">
              {t(
                "跨人文档交接、仅本人可见的发布前草稿、多 Agent 协商裁决和阻塞请求都会在此汇集。",
                "Handoff consents, owner-private drafts, multi-agent decisions, and requests appear here.",
              )}
            </p>
          </div>
        ) : (
          <div className="mx-auto max-w-[760px] space-y-3">
            {/* Folio Top Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-ink-3">
              <div className="font-mono tabular-nums">
                {String(focusedIndex + 1).padStart(2, "0")} /{" "}
                {String(visibleItems.length).padStart(2, "0")} · {stageKindLabel(activeItem)}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onToggleItemRead(activeItem.key, activeItem.timestamp)}
                  className="rounded-tag border border-rule bg-surface px-2 py-0.5 text-caption text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
                >
                  {isItemRead(activeItem.key, activeItem.timestamp)
                    ? t("标为未读", "Mark unread")
                    : t("标为已读", "Mark read")}
                </button>
                {activeItem.nodeId && (
                  <button
                    type="button"
                    onClick={() => {
                      onMarkItemRead(activeItem.key, activeItem.timestamp);
                      onSelectNode(activeItem.nodeId);
                    }}
                    className="inline-flex items-center gap-1 rounded-tag border border-rule bg-surface px-2 py-0.5 font-medium text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
                  >
                    <span>{t("在项目总览中定位", "Show in overview")}</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            {current && <div className="rd-panel rd-stack">
              <div className="rd-row">
                <span className="rd-fill text-caption text-ink-2">
                  {current.until ? t("下次提醒", "Reminder") + " · " + new Date(current.until).toLocaleString() :
                    current.primary.queue === "waiting"
                      ? current.primary.kind === "request" && current.primary.req.request?.intent === "handoff"
                        ? t("已发出接手邀请，等待对方确认；确认前可随时撤回", "Handoff invite sent; awaiting response or cancel anytime")
                        : t("已授权，等待领取或回执", "Authorized, awaiting receipt") :
                    current.blocking ? t("有协作请求阻塞后续工作", "A request is blocking work") :
                    t("本人的待处理事项", "Your action")}
                </span>
                {current.until ? <button type="button" className="rd-button" onClick={() => moveLater(0)}>
                  {t("恢复处理","Restore")}</button> :
                  current.primary.queue !== "waiting" && <select className="rd-input" style={{width:"auto"}}
                    aria-label={t("稍后处理", "Remind me later")} value="" onChange={e => moveLater(Number(e.target.value))}>
                    <option disabled value="">{t("稍后处理", "Remind me later")}</option>
                    <option value={30}>{t("30 分钟后", "30 min")}</option>
                    <option value={120}>{t("2 小时后","2 hours")}</option>
                    <option value={1440}>{t("24 小时后","24 hours")}</option>
                  </select>}
              </div>
              {current.items.length > 1 && <div className="rd-row">
                <span className="rd-muted">{t("同一事项","Related")} · {current.items.length}</span>
                {current.items.map(a => <button key={a.key} className="rd-button" type="button"
                  data-primary={a.key === activeItem.key} aria-pressed={a.key === activeItem.key}
                  onClick={() => {
                    setFocus({ groupId, itemKey: a.key, index: focusedIndex });
                    if (!onlyUnread) onMarkItemRead(a.key, a.timestamp);
                  }}>
                  {stageKindLabel(a)} · {nodeTitle(a.nodeId)}
                </button>)}
              </div>}
              {branches.length > 0 && <details key={current.id} open={current.blocking || current.items.length > 1}>
                <summary className="cursor-pointer text-caption font-medium text-ink">
                  {t("相关分支","Related work")} · {branches.length}
                  {current.blocking && (" · " + t("处理后可继续","Can proceed after resolution") + " " + branches.filter(b=>b.clear).length)}
                </summary>
                {branches.map(({node, dependencies, remaining, blocked, complete, clear}) => <div key={node.id} className="rd-row mt-2">
                  <button className="rd-button" type="button" onClick={()=>onSelectNode(node.id)}>{node.title} ↗</button>
                  <span className="rd-muted">{node.ownerMemberIds.map(memberName).join(" / ") || t("待认领","Unassigned")}</span>
                  <span className="rd-fill text-caption">
                    {clear ? t("处理后可继续","Can proceed after resolution") : complete ? t("已完成","Completed") :
                      [dependencies.length ? t("等待前置 ","Waiting on ") + dependencies.map(d => d ?? t("其他节点","another node")).join(" / ") : "",
                      remaining ? t("其他待确认 ","Other blockers ") + remaining : "",
                      blocked ? t("节点仍有阻塞","Additional blocker") : ""].filter(Boolean).join(" · ") ||
                      t("需核对后续状态","Check follow-up status")}
                  </span>
                </div>)}
              </details>}
            </div>}

            {activeItem.kind === "impact" && <ReviewItem key={activeItem.key} row={activeItem.review}
              ctx={{snapshot, currentMemberId, onToast, onRefresh}} />}
            {activeItem.kind === "recovery" && <div className="rd-panel rd-stack">
              <strong>{nodeTitle(activeItem.nodeId)} · {activeItem.session.agentName ?? "Agent"}</strong>
              <Continuation key={activeItem.key} session={activeItem.session} snapshot={snapshot} onToast={onToast} onRefresh={onRefresh}/>
            </div>}

            {/* 1. Steward R1->R3 Diplomacy Stage */}
            {activeItem.kind === "steward" && (
              <div data-testid="inbox-steward-proposals">
                <CoordinatorProposalCard
                  proposal={activeItem.proposal}
                  snapshot={snapshot}
                  currentMemberId={currentMemberId}
                  variant="stage"
                  isFocused
                  unread={!isItemRead(activeItem.key, activeItem.timestamp)}
                  onSelectNode={onSelectNode}
                  onMarkRead={() => onMarkItemRead(activeItem.key, activeItem.timestamp)}
                  onRefresh={onRefresh}
                  onToast={onToast}
                />
              </div>
            )}

            {/* 2. Delivery Acceptance Checklist Sheet */}
            {activeItem.kind === "acceptance" && (() => {
              const node = snapshot.nodes.find(n => n.id === activeItem.brief.sourceNodeId);
              return node && <div className="rd-panel">
                <NodeAcceptanceSection key={activeItem.brief.id} node={node} briefId={activeItem.brief.id}
                  snapshot={snapshot} currentMemberId={currentMemberId} memberName={memberName}
                  onRefresh={onRefresh} onToast={onToast}/>
              </div>;
            })()}

            {activeItem.kind === "handoff" && <GrantStatus dispatch={activeItem.dispatch} snapshot={snapshot}
              onToast={onToast} onRefresh={onRefresh}/>}
            {/* 3. Consent-First Zero-Copy Handoff Airlock Sheet */}
            {activeItem.kind === "handoff" && (() => {
              const dsp = activeItem.dispatch;
              const busy = Boolean(busyMap[`dsp:${dsp.id}`]);
              const isApproved = dsp.status === "approved_for_agent";
              const receiver = snapshot.agents.find(a => a.id === dsp.grant?.agentId);
              return (
                <div
                  data-testid="inbox-doc-handoffs"
                  className="overflow-hidden rounded-card border border-rule bg-surface shadow-paper"
                >
                  <div className="px-6 pt-5 pb-5 sm:px-7">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                      <span className="inline-flex items-center gap-1.5 font-mono text-ink-3 tabular-nums">
                        <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                        <span>
                          {t("成果交接","Document handoff")}
                          {dsp.artifactVersion ? ` · v${dsp.artifactVersion}` : ""}
                        </span>
                      </span>
                      {isApproved && (
                        <span className="inline-flex items-center gap-1 rounded-tag border border-wait/30 bg-wait-soft px-2 py-0.5 font-medium text-wait">
                          <Bot className="h-3 w-3" />
                          {dsp.releasedAt ? t("已领取 · 等待回执", "Collected · awaiting receipt") : t("已授权 · 等待领取", "Approved · awaiting retrieval")}
                        </span>
                      )}
                    </div>

                    <h3 className="mt-3 text-title font-semibold tracking-tight text-ink">
                      {dsp.title}
                    </h3>
                    {dsp.summary && (
                      <p className="mt-2 text-body leading-relaxed text-ink-2">
                        {dsp.summary}
                      </p>
                    )}

                    {/* Tactile Airlock Flow Diagram */}
                    <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-card border border-rule bg-paper px-4 py-3 text-caption">
                      <DyadBadge
                        memberId={dsp.senderMemberId}
                        memberName={memberName(dsp.senderMemberId)}
                        agent={primaryAgentOf(dsp.senderMemberId)}
                        size="sm"
                        showLabel
                      />
                      <span className="inline-flex items-center gap-1.5 font-mono text-ink-2">
                        <FileText className="h-3.5 w-3.5 text-accent" />
                        <span>
                          {dsp.title}
                          {dsp.artifactVersion ? ` v${dsp.artifactVersion}` : ""}
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 text-ink-3" />
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-rule bg-surface px-2.5 py-1 font-medium text-ink">
                        <AgentBrandIcon
                          kind={receiver?.kind ?? "codex"}
                          className="h-3.5 w-3.5"
                        />
                        <span>
                          {receiver?.name ?? t("本人的 Agent", "Personal agent")}
                        </span>
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-caption text-ink-3">
                      <span>
                        {t("关联任务：", "Linked node: ")}
                        <span className="font-medium text-ink">{nodeTitle(dsp.nodeId)}</span>
                      </span>
                      <span className="font-mono">
                        {!isApproved && t("待本人确认接收方和用途", "Confirm recipient and purpose")}
                      </span>
                    </div>
                  </div>

                  {/* Pinned Dark-Carbon Airlock Bar */}
                  <div
                    className="flex flex-wrap items-center justify-between gap-3 border-t px-6 py-4 sm:px-7"
                    style={{
                      backgroundColor: "var(--vault-bg)",
                      borderColor: "var(--vault-border)",
                      color: "var(--vault-ink)",
                    }}
                  >
                    <div className="space-y-0.5">
                      <div
                        className="inline-flex items-center gap-1.5 font-mono text-caption"
                        style={{ color: "var(--vault-accent)" }}
                      >
                        <ShieldCheck className="h-3.5 w-3.5" />
                        <span>{t("个人授权","Personal authorization")}</span>
                      </div>
                      <div className="text-caption" style={{ color: "var(--vault-ink-2)" }}>
                        {isApproved ? dsp.releasedAt ? t("已交付正文，无法撤回，请等待读取回执","Content delivered. Awaiting receipt.") :
                          t("在所选 Agent 中发起对话。领取前可以撤销授权。","Start a chat in the selected Agent. Revoke before retrieval.") :
                          t("确认前可查看共享内容和允许的用途。","Review the contents and purpose before granting access.")}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onMarkItemRead(`dsp:${dsp.id}`, dsp.updatedAt);
                          onSelectNode(dsp.sourceNodeId);
                        }}
                        className="rounded-btn border px-3 py-1.5 text-caption font-medium transition-opacity hover:opacity-90"
                        style={{
                          borderColor: "var(--vault-border)",
                          color: "var(--vault-ink)",
                        }}
                      >
                        {t("查看来源节点", "Source node")}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        hidden={isApproved}
                        onClick={() => void handleDismissDispatch(dsp)}
                        className="rounded-btn border px-3 py-1.5 text-caption transition-opacity hover:opacity-90 disabled:opacity-50"
                        style={{
                          borderColor: "var(--vault-border)",
                          color: "var(--vault-ink-2)",
                        }}
                      >
                        {t("忽略", "Dismiss")}
                      </button>
                      {!isApproved && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleApproveDispatch(dsp)}
                          className="inline-flex items-center gap-2 rounded-btn bg-accent px-3.5 py-1.5 text-caption font-semibold text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-50"
                        >
                          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-tag bg-black/20 px-1 font-mono text-caption leading-none">
                            ↵
                          </span>
                          <span>
                            {busy
                              ? t("等待确认…", "Awaiting confirmation…")
                              : t("选择 Agent 并授权", "Review access")}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* 4. owner_private Pre-Flight Draft (Shared Darkroom DraftCard) */}
            {activeItem.kind === "draft" && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule pb-2 text-caption text-ink-3">
                  <span>
                    {t(
                      "在您点击发布前，此草稿对项目内其他成员与第三方 Agent 严格 403 不可见。",
                      "Strictly 403-isolated from teammates and external Agents until you publish.",
                    )}
                  </span>
                  <span className="font-mono tabular-nums">403 ISOLATED</span>
                </div>
                <DraftCard
                  draft={activeItem.draft}
                  snapshot={snapshot}
                  currentMemberId={currentMemberId}
                  unread={!isItemRead(activeItem.key, activeItem.timestamp)}
                  onToggleRead={() => onToggleItemRead(activeItem.key, activeItem.timestamp)}
                  onMarkRead={() => onMarkItemRead(activeItem.key, activeItem.timestamp)}
                  onOpenNode={(nid) => {
                    onMarkItemRead(activeItem.key, activeItem.timestamp);
                    onSelectNode(nid);
                  }}
                  onRefresh={onRefresh}
                  onToast={onToast}
                />
              </div>
            )}

            {/* 5. Ghost Graph ChangeSet Proposal */}
            {activeItem.kind === "changeset" && (() => {
              const cs = activeItem.cs;
              const nodeCount = cs.ops.filter((o) => o.op === "add_node").length;
              const edgeCount = cs.ops.length - nodeCount;
              return (
                <div
                  data-testid="inbox-graph-changesets"
                  className="overflow-hidden rounded-card border border-ghost/45 bg-surface shadow-paper"
                >
                  <div className="px-6 pt-5 pb-5 sm:px-7">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                      <span className="inline-flex items-center gap-1.5 font-mono text-ghost tabular-nums">
                        <GitBranch className="h-3.5 w-3.5" />
                        <span>
                          GHOST GRAPH PROPOSAL · +{nodeCount} NODES · {edgeCount} EDGES
                        </span>
                      </span>
                      <DyadBadge
                        memberId={cs.proposedByMemberId}
                        memberName={memberName(cs.proposedByMemberId)}
                        agent={primaryAgentOf(cs.proposedByMemberId)}
                        size="xs"
                        showLabel
                      />
                    </div>

                    <h3 className="mt-3 text-title font-semibold tracking-tight text-ink">
                      {cs.summary}
                    </h3>
                    <p className="mt-1.5 text-body text-ink-2">
                      {t(
                        "未经本人确认不会写入正式协作图。点击下方可在画布上逐项预览、调整或撤销。",
                        "Never lands on the live graph without your confirmation. Preview op-by-op on canvas.",
                      )}
                    </p>

                    <div className="mt-4 divide-y divide-rule border border-dashed border-ghost/50 bg-ghost-soft/40">
                      {cs.ops.slice(0, 6).map((op, i) => (
                        <div
                          key={i}
                          className="flex items-center justify-between gap-2 px-3.5 py-2 text-caption"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="font-mono text-ghost tabular-nums">
                              {String(i + 1).padStart(2, "0")}
                            </span>
                            <span className="truncate font-medium text-ink">
                              {op.op === "add_node"
                                ? `${t("新增节点", "Add node")}: ${op.title}`
                                : op.op === "add_edge"
                                  ? t("新增依赖连线", "Add dependency edge")
                                  : op.op === "link_parent"
                                    ? t("关联父子层级", "Link parent node")
                                    : t("移除连线", "Remove edge")}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono text-ink-3">{op.op}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-rule bg-paper/70 px-6 py-3.5 sm:px-7">
                    <span className="text-caption text-ink-3">
                      {formatRelativeTime(cs.updatedAt)}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onMarkItemRead(`cs:${cs.id}`, cs.updatedAt);
                        onOpenChangeSetReview?.(cs.id);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-btn bg-ghost px-3.5 py-1.5 text-caption font-semibold text-white transition-opacity hover:opacity-90"
                    >
                      <span>{t("画布预览并逐项确认", "Preview & Confirm on Canvas")}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })()}

            {/* 6. Ownership Elicitation Stage */}
            {activeItem.kind === "elicitation" && (
              <ElicitationCard
                elicitation={activeItem.elicitation}
                snapshot={snapshot}
                currentMemberId={currentMemberId}
                variant="stage"
                unread={!isItemRead(activeItem.key, activeItem.timestamp)}
                onToggleRead={() => onToggleItemRead(activeItem.key, activeItem.timestamp)}
                onMarkRead={() => onMarkItemRead(activeItem.key, activeItem.timestamp)}
                onOpenNode={(nid) => {
                  onMarkItemRead(activeItem.key, activeItem.timestamp);
                  onSelectNode(nid);
                }}
                onRefresh={onRefresh}
                onToast={onToast}
              />
            )}

            {/* 7. Pending Ownership Claim Invitation */}
            {activeItem.kind === "claim" && (() => {
              const cn = activeItem.node;
              const busy = Boolean(busyMap[`claim:${cn.id}`]);
              return (
                <div
                  data-testid="inbox-claim-invitations"
                  className="overflow-hidden rounded-card border border-rule bg-surface shadow-paper"
                >
                  <div className="px-6 pt-5 pb-5 sm:px-7">
                    <div className="flex items-center justify-between gap-2 text-caption">
                      <span className="inline-flex items-center gap-1.5 font-mono text-wait">
                        <UserCheck className="h-3.5 w-3.5" />
                        <span>OWNERSHIP CLAIM INVITE</span>
                      </span>
                      <span className="font-mono text-ink-3 tabular-nums">
                        {formatRelativeTime(cn.updatedAt)}
                      </span>
                    </div>
                    <h3 className="mt-3 text-title font-semibold tracking-tight text-ink">
                      {cn.title}
                    </h3>
                    {cn.description && cn.description !== cn.title && (
                      <p className="mt-2 text-body leading-relaxed text-ink-2">
                        {cn.description}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule bg-paper/70 px-6 py-3.5 sm:px-7">
                    <span className="text-caption text-ink-3">
                      {t("认领后你将成为该节点负责人", "Claiming makes you owner of this node")}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeclineInvitedNode(cn)}
                        className="rounded-btn border border-rule bg-surface px-3 py-1.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                      >
                        {t("不是我", "Not Me")}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleClaimInvitedNode(cn)}
                        className="rounded-btn bg-ink px-3.5 py-1.5 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                      >
                        {busy ? t("处理中…", "Claiming…") : t("确认认领", "Claim Node")}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* 8. Direct Teammate Request Stage */}
            {activeItem.kind === "request" && (() => {
              const req = activeItem.req;
              const reqMeta = req.request;
              const reqIntent = reqMeta?.intent ?? "ask";
              const isHandoffInvite = reqIntent === "handoff" && reqMeta?.handoffDecision !== "accepted" && reqMeta?.handoffDecision !== "declined" && reqMeta?.handoffDecision !== "cancelled";
              const isBlocking = Boolean(reqMeta?.blocking);
              const isReplying = replyingReqId === req.id;
              const isDecliningHandoff = decliningHandoffId === req.id;
              const busy = Boolean(busyMap[req.id]);
              const isTargetMe = (reqMeta?.targetMemberIds ?? []).includes(currentMemberId);
              const otherTargets = (reqMeta?.targetMemberIds ?? []).filter(
                (id) => id !== currentMemberId && id !== req.authorMemberId,
              );
              const reqDsp = reqMeta?.requestId
                ? requestDispatchByReqId.get(reqMeta.requestId)
                : undefined;
              const reqPushBusy = Boolean(busyMap[`req_dsp:${req.id}`]);
              const intentBadge =
                reqIntent === "handoff"
                  ? reqMeta?.handoffMode === "add_co_owner"
                    ? t("邀请共同交付", "Co-owner Invite")
                    : t("邀请接手主责", "Primary Handoff Invite")
                  : reqIntent === "deliver"
                    ? t("请产出前置", "Upstream Deliverable")
                    : reqIntent === "accept"
                      ? t("请业务验收", "Acceptance Request")
                      : t("请答复", "Question");

              return (
                <div className="overflow-hidden rounded-card border border-rule bg-surface shadow-paper">
                  {reqDsp && <GrantStatus dispatch={reqDsp} snapshot={snapshot} onToast={onToast} onRefresh={onRefresh} />}
                  <div className="px-6 pt-5 pb-5 sm:px-7">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-tag px-2 py-0.5 font-medium ${
                            reqIntent === "handoff"
                              ? "bg-wait-soft text-wait"
                              : reqIntent === "deliver"
                                ? "bg-ghost-soft text-ghost"
                                : "bg-sunken text-ink-2"
                          }`}
                        >
                          {intentBadge}
                        </span>
                        {isBlocking && (
                          <span className="rounded-tag bg-collide-soft px-2 py-0.5 font-medium text-collide">
                            {t("阻塞当前推进", "Blocking")}
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-ink-3 tabular-nums">
                        {formatRelativeTime(req.createdAt)}
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <DyadBadge
                        memberId={req.authorMemberId}
                        memberName={memberName(req.authorMemberId)}
                        agent={primaryAgentOf(req.authorMemberId)}
                        size="sm"
                        showLabel
                      />
                      {otherTargets.length > 0 && (
                        <span className="text-caption text-ink-3">
                          {t("其他接收人：", "Also targeted: ")}
                          {otherTargets.map(memberName).join("、")}
                        </span>
                      )}
                    </div>

                    <div className="mt-4 border-t border-rule pt-4 text-section font-medium leading-relaxed text-ink">
                      {req.body}
                    </div>

                    <div className="mt-3 space-y-1 text-caption text-ink-3">
                      <div>
                        {t("所属节点：", "Node: ")}
                        <span className="font-medium text-ink">{nodeTitle(req.nodeId)}</span>
                      </div>
                      {isHandoffInvite && (
                        <div className="text-ink-2">
                          {t(
                            "接受前仍由原负责人负责；确认接手不会自动授权你的个人 Agent 读取任何材料。",
                            "Original owner stays accountable until you accept; accepting never auto-authorizes your Agent.",
                          )}
                        </div>
                      )}
                    </div>

                    {isHandoffInvite && isDecliningHandoff && (
                      <div className="mt-4 space-y-2 border-t border-rule pt-4">
                        <input
                          autoFocus
                          value={handoffDeclineReason}
                          onChange={(e) => setHandoffDeclineReason(e.target.value)}
                          placeholder={t("填写婉拒接手的简短原因（必填）", "Enter a brief reason for declining")}
                          className="w-full rounded-btn border border-rule bg-paper px-3 py-2 text-body text-ink outline-none focus:border-ink focus:bg-surface"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busy || !handoffDeclineReason.trim()}
                            onClick={() => void handleRespondHandoff(req, "decline", handoffDeclineReason)}
                            className="rounded-btn bg-ink px-3.5 py-1.5 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                          >
                            {t("确认婉拒", "Confirm Decline")}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDecliningHandoffId(null);
                              setHandoffDeclineReason("");
                            }}
                            className="rounded-btn border border-rule bg-surface px-3 py-1.5 text-caption font-medium text-ink-2 hover:bg-sunken"
                          >
                            {t("取消", "Cancel")}
                          </button>
                        </div>
                      </div>
                    )}

                    {!isHandoffInvite && isReplying && (
                      <div className="mt-4 space-y-2 border-t border-rule pt-4">
                        <textarea
                          autoFocus
                          value={quickReplyText}
                          onChange={(e) => setQuickReplyText(e.target.value)}
                          onKeyDown={(e) => {
                            if (
                              (e.metaKey || e.ctrlKey) &&
                              e.key === "Enter" &&
                              quickReplyText.trim()
                            ) {
                              e.preventDefault();
                              void handleResolveRequest(req, quickReplyText);
                            }
                          }}
                          rows={3}
                          placeholder={req.request?.requiresBusinessAcceptance ? t("填写补充说明，业务验收后关闭","Reply without closing") : t(
                            `输入回复内容（${getShortcutHints().submitReply} 直接回复并解决）`,
                            `Write reply (${getShortcutHints().submitReply} to reply & resolve)`,
                          )}
                          className="w-full resize-none rounded-btn border border-rule bg-paper px-3 py-2 text-body text-ink outline-none focus:border-ink focus:bg-surface"
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            hidden={req.request?.requiresBusinessAcceptance}
                            disabled={busy || !quickReplyText.trim()}
                            onClick={() => void handleResolveRequest(req, quickReplyText)}
                            className="rounded-btn bg-ink px-3.5 py-1.5 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                          >
                            {busy ? t("提交中…", "Sending…") : t("回复并解决", "Reply & Resolve")}
                          </button>
                          <button
                            type="button"
                            disabled={busy || !quickReplyText.trim()}
                            onClick={() => void handleCommentOnly(req)}
                            className="rounded-btn border border-rule bg-surface px-3 py-1.5 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
                          >
                            {t("仅回复（保持待处理）", "Comment Only")}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Request Action Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule bg-paper/70 px-6 py-3.5 sm:px-7">
                    {isHandoffInvite ? (
                      <div className="flex flex-wrap items-center gap-2">
                        {isTargetMe && (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRespondHandoff(req, "accept")}
                              className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3.5 py-1.5 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                            >
                              <UserCheck className="h-3.5 w-3.5" />
                              {busy ? t("确认中…", "Accepting…") : t("接受接手", "Accept Handoff")}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setDecliningHandoffId(isDecliningHandoff ? null : req.id)}
                              className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-3 py-1.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                            >
                              {t("暂不接手", "Decline")}
                            </button>
                          </>
                        )}
                        {req.authorMemberId === currentMemberId && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRespondHandoff(req, "cancel")}
                            className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-3 py-1.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                          >
                            {t("撤回邀请", "Cancel Invite")}
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setReplyingReqId(isReplying ? null : req.id);
                            setQuickReplyText("");
                          }}
                          className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-3 py-1.5 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
                        >
                          <MessageSquare className="h-3.5 w-3.5" />
                          {isReplying ? t("收起回复", "Close Reply") : t("回复 (R)", "Reply (R)")}
                        </button>
                        <button
                          type="button"
                          disabled={busy || req.request?.requiresBusinessAcceptance}
                          onClick={() => void handleResolveRequest(req)}
                          className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-3 py-1.5 text-caption font-medium text-done hover:bg-done-soft disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {req.request?.requiresBusinessAcceptance ? t("须业务验收","Business sign-off needed") : t("标记已处理 (E)", "Resolve (E)")}
                        </button>
                      </div>
                    )}

                    {(!isHandoffInvite || isTargetMe) && (reqDsp?.status === "consumed_by_agent" ? (
                      <span className="inline-flex items-center gap-1.5 rounded-tag border border-done/30 bg-done-soft px-2.5 py-1 text-caption font-medium text-done">
                        <AgentBrandIcon
                          kind={reqDsp.consumedByAgentName ?? "codex"}
                          className="h-3.5 w-3.5"
                        />
                        {t(
                          `已由 ${reqDsp.consumedByAgentName || "Agent"} 读取`,
                          `Read by ${reqDsp.consumedByAgentName || "Agent"}`,
                        )}
                      </span>
                    ) : reqDsp?.status === "approved_for_agent" ? (
                      <span className="inline-flex items-center gap-1.5 rounded-tag border border-wait/30 bg-wait-soft px-2.5 py-1 text-caption font-medium text-wait">
                        <Bot className="h-3.5 w-3.5" />
                        {reqDsp.releasedAt ? t("已领取 · 等待回执","Collected · awaiting receipt") : t("已授权 · 等待领取","Approved · awaiting retrieval")}
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={reqPushBusy}
                        onClick={() => void handlePushRequestToAgent(req)}
                        className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3.5 py-1.5 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                      >
                        <AgentBrandIcon
                          kind={myPrimaryAgent?.kind ?? "codex"}
                          className="h-3.5 w-3.5"
                        />
                        {reqPushBusy
                          ? t("等待确认…", "Awaiting confirmation…")
                          : t("选择 Agent 并授权", "Review access")}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>
        )}
      </main>
    </div>
  );
}

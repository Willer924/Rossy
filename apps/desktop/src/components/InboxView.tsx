import { ArrowRight, Bot, CheckCircle2, FileText, MessageSquare, Sparkles, UserCheck } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../i18n";
import { rossyApi } from "../api";
import type {
  AgentDispatchItem,
  CoordinatorProposal,
  EnrichedWorkNode,
  GraphChangeSet,
  ProjectSnapshot,
  ThreadItem,
} from "../types";
import { selectInboxSummary } from "../utils/inbox";
import { getShortcutHints } from "../utils/platform";
import { formatRelativeTime } from "../utils/workflow";
import { IdentityDot } from "./Identity";
import { CoordinatorProposalCard } from "./shared/CoordinatorProposalCard";
import { DraftCard } from "./shared/DraftCard";
import { ElicitationCard } from "./shared/ElicitationCard";

type InboxFilter = "all" | "steward" | "handoffs" | "requests" | "elicitations" | "drafts" | "graph";

/**
 * Dedicated "待处理" workbench using unified inbox selectors (B-11),
 * shared DraftCard (B-10) & ElicitationCard, and closing request resolution loop (B-9).
 * Clicking any item opens Node Detail in the cross-view Right Inspector without leaving Inbox.
 */
export function InboxView({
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
  const [filterTab, setFilterTab] = useState<InboxFilter>("all");
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [replyingReqId, setReplyingReqId] = useState<string | null>(null);
  const [quickReplyText, setQuickReplyText] = useState("");
  const [busyReqIds, setBusyReqIds] = useState<Record<string, boolean>>({});
  const [focusedIndex, setFocusedIndex] = useState(0);

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const nodeTitle = (id: string) =>
    snapshot.nodes.find((n) => n.id === id)?.title ?? id;

  const summary = useMemo(
    () => selectInboxSummary(snapshot, currentMemberId),
    [snapshot, currentMemberId],
  );

  const incomingRequests = useMemo(
    () =>
      [...summary.incomingRequests].sort((a, b) => {
        if (a.request?.blocking && !b.request?.blocking) return -1;
        if (!a.request?.blocking && b.request?.blocking) return 1;
        return b.createdAt.localeCompare(a.createdAt);
      }),
    [summary.incomingRequests],
  );

  const artifactHandoffDispatches = useMemo(
    () =>
      summary.pendingHandoffDispatches.filter((d) => d.targetKind === "artifact"),
    [summary.pendingHandoffDispatches],
  );
  const requestDispatchByReqId = useMemo(() => {
    const map = new Map<string, AgentDispatchItem>();
    for (const d of snapshot.agentDispatches ?? []) {
      if (d.targetKind === "request" && d.requestId && d.recipientMemberId === currentMemberId) {
        if (!map.has(d.requestId)) map.set(d.requestId, d);
      }
    }
    return map;
  }, [snapshot.agentDispatches, currentMemberId]);

  const visibleArtifactHandoffs = onlyUnread
    ? artifactHandoffDispatches.filter((d) => !isItemRead(`dsp:${d.id}`, d.updatedAt))
    : artifactHandoffDispatches;
  const visibleRequests = onlyUnread
    ? incomingRequests.filter((r) => !isItemRead(`req:${r.id}`, r.createdAt))
    : incomingRequests;
  const visibleElicitations = onlyUnread
    ? summary.relevantElicitations.filter((e) => !isItemRead(`el:${e.id}`, e.createdAt))
    : summary.relevantElicitations;
  const visibleDrafts = onlyUnread
    ? summary.pendingDrafts.filter((d) => !isItemRead(`draft:${d.id}`, d.createdAt))
    : summary.pendingDrafts;
  const visibleChangeSets = onlyUnread
    ? summary.pendingGraphChangeSets.filter((cs) => !isItemRead(`cs:${cs.id}`, cs.updatedAt))
    : summary.pendingGraphChangeSets;
  const visibleClaimNodes = onlyUnread
    ? summary.pendingClaimNodes.filter((n) => !isItemRead(`claim:${n.id}`, n.updatedAt))
    : summary.pendingClaimNodes;
  const visibleStewardProposals = onlyUnread
    ? summary.pendingCoordinatorProposals.filter((p) => !isItemRead(`cprop:${p.id}`, p.updatedAt))
    : summary.pendingCoordinatorProposals;

  const unreadCount =
    artifactHandoffDispatches.filter((d) => !isItemRead(`dsp:${d.id}`, d.updatedAt)).length +
    incomingRequests.filter((r) => !isItemRead(`req:${r.id}`, r.createdAt)).length +
    summary.relevantElicitations.filter((e) => !isItemRead(`el:${e.id}`, e.createdAt)).length +
    summary.pendingDrafts.filter((d) => !isItemRead(`draft:${d.id}`, d.createdAt)).length +
    summary.pendingGraphChangeSets.filter((cs) => !isItemRead(`cs:${cs.id}`, cs.updatedAt)).length +
    summary.pendingClaimNodes.filter((n) => !isItemRead(`claim:${n.id}`, n.updatedAt)).length +
    summary.pendingCoordinatorProposals.filter((p) => !isItemRead(`cprop:${p.id}`, p.updatedAt)).length;

  // Flat list of navigable keys for J / K / E / R / Enter keyboard workflow
  const flatItems = useMemo(() => {
    const out: Array<
      | { kind: "steward"; key: string; nodeId: string; proposal: CoordinatorProposal }
      | { kind: "handoff"; key: string; nodeId: string; dispatch: AgentDispatchItem }
      | { kind: "request"; key: string; nodeId: string; req: ThreadItem }
      | { kind: "elicitation"; key: string; nodeId: string }
      | { kind: "draft"; key: string; nodeId: string }
      | { kind: "changeset"; key: string; changeSetId: string; cs: GraphChangeSet }
      | { kind: "claim"; key: string; nodeId: string; node: EnrichedWorkNode }
    > = [];
    if (filterTab === "all" || filterTab === "steward") {
      for (const proposal of visibleStewardProposals) {
        const primaryNodeId =
          proposal.actionPayload.steeringTargets?.[0]?.targetNodeId ??
          proposal.relatedNodeIds[0] ??
          "";
        out.push({
          kind: "steward",
          key: `cprop:${proposal.id}`,
          nodeId: primaryNodeId,
          proposal,
        });
      }
    }
    if (filterTab === "all" || filterTab === "handoffs") {
      for (const dispatch of visibleArtifactHandoffs) {
        out.push({ kind: "handoff", key: `dsp:${dispatch.id}`, nodeId: dispatch.nodeId, dispatch });
      }
    }
    if (filterTab === "all" || filterTab === "graph") {
      for (const cs of visibleChangeSets) {
        out.push({ kind: "changeset", key: `cs:${cs.id}`, changeSetId: cs.id, cs });
      }
      for (const node of visibleClaimNodes) {
        out.push({ kind: "claim", key: `claim:${node.id}`, nodeId: node.id, node });
      }
    }
    if (filterTab === "all" || filterTab === "requests") {
      for (const req of visibleRequests) {
        out.push({ kind: "request", key: `req:${req.id}`, nodeId: req.nodeId, req });
      }
    }
    if (filterTab === "all" || filterTab === "elicitations") {
      for (const el of visibleElicitations) {
        out.push({ kind: "elicitation", key: `el:${el.id}`, nodeId: el.nodeId });
      }
    }
    if (filterTab === "all" || filterTab === "drafts") {
      for (const d of visibleDrafts) {
        out.push({ kind: "draft", key: `draft:${d.id}`, nodeId: d.nodeId });
      }
    }
    return out;
  }, [
    filterTab,
    visibleStewardProposals,
    visibleArtifactHandoffs,
    visibleChangeSets,
    visibleClaimNodes,
    visibleRequests,
    visibleElicitations,
    visibleDrafts,
  ]);

  useEffect(() => {
    if (focusedIndex >= flatItems.length && flatItems.length > 0) {
      setFocusedIndex(flatItems.length - 1);
    }
  }, [flatItems.length, focusedIndex]);

  async function handleCommentOnly(req: ThreadItem) {
    const body = quickReplyText.trim();
    if (!body) return;
    setBusyReqIds((prev) => ({ ...prev, [req.id]: true }));
    try {
      await rossyApi.addComment(req.nodeId, currentMemberId, body);
      onMarkItemRead(`req:${req.id}`, req.createdAt);
      setQuickReplyText("");
      setReplyingReqId(null);
      onToast("已发表补充回复（请求保持待处理）");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyReqIds((prev) => ({ ...prev, [req.id]: false }));
    }
  }

  async function handleResolveRequest(req: ThreadItem, replyBody?: string) {
    const requestId = req.request?.requestId;
    if (!requestId) return;
    setBusyReqIds((prev) => ({ ...prev, [req.id]: true }));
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
      onToast(replyBody?.trim() ? "已回复并解决该请求" : "已标记为处理完成");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyReqIds((prev) => ({ ...prev, [req.id]: false }));
    }
  }

  async function handleClaimInvitedNode(node: EnrichedWorkNode) {
    setBusyReqIds((prev) => ({ ...prev, [`claim:${node.id}`]: true }));
    try {
      await rossyApi.assignNode({
        nodeId: node.id,
        memberIds: [currentMemberId],
        actorMemberId: currentMemberId,
        mode: "claim",
      });
      onMarkItemRead(`claim:${node.id}`, node.updatedAt);
      onToast(`已认领 ${node.title}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyReqIds((prev) => ({ ...prev, [`claim:${node.id}`]: false }));
    }
  }

  async function handleDeclineInvitedNode(node: EnrichedWorkNode) {
    setBusyReqIds((prev) => ({ ...prev, [`claim:${node.id}`]: true }));
    try {
      await rossyApi.declinePendingOwner(node.id);
      onMarkItemRead(`claim:${node.id}`, node.updatedAt);
      onToast(`已婉拒认领 ${node.title}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyReqIds((prev) => ({ ...prev, [`claim:${node.id}`]: false }));
    }
  }

  async function handleApproveDispatch(dispatch: AgentDispatchItem) {
    setBusyReqIds((prev) => ({ ...prev, [`dsp:${dispatch.id}`]: true }));
    try {
      await rossyApi.approveAgentDispatch(dispatch.id);
      onMarkItemRead(`dsp:${dispatch.id}`, dispatch.updatedAt);
      onToast(
        `已同意并推给个人 Agent（Antigravity / Codex / WorkBuddy 插件将在下次对话自动直读 ${dispatch.title}）`,
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyReqIds((prev) => ({ ...prev, [`dsp:${dispatch.id}`]: false }));
    }
  }

  async function handleDismissDispatch(dispatch: AgentDispatchItem) {
    setBusyReqIds((prev) => ({ ...prev, [`dsp:${dispatch.id}`]: true }));
    try {
      await rossyApi.dismissAgentDispatch(dispatch.id);
      onMarkItemRead(`dsp:${dispatch.id}`, dispatch.updatedAt);
      onToast(`已忽略 ${dispatch.title} 的自动直读提醒`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyReqIds((prev) => ({ ...prev, [`dsp:${dispatch.id}`]: false }));
    }
  }

  async function handlePushRequestToAgent(req: ThreadItem) {
    const requestId = req.request?.requestId;
    if (!requestId) return;
    setBusyReqIds((prev) => ({ ...prev, [`req_dsp:${req.id}`]: true }));
    try {
      await rossyApi.dispatchRequestToAgent(requestId);
      onToast("已同意并将该请求推给个人 Agent（插件将在下次对话自动直读）");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyReqIds((prev) => ({ ...prev, [`req_dsp:${req.id}`]: false }));
    }
  }

  // Keyboard-first triage: J / K navigate, Enter opens right inspector or preview, R replies, E resolves request
  useEffect(() => {
    if (!isVisible || hasOpenModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (flatItems.length === 0) return;

      const key = e.key.toLowerCase();
      if (key === "j") {
        e.preventDefault();
        setFocusedIndex((i) => Math.min(flatItems.length - 1, i + 1));
      } else if (key === "k") {
        e.preventDefault();
        setFocusedIndex((i) => Math.max(0, i - 1));
      } else if (key === "enter") {
        const curr = flatItems[focusedIndex];
        if (curr) {
          e.preventDefault();
          if (curr.kind === "changeset") {
            onOpenChangeSetReview?.(curr.changeSetId);
          } else {
            onSelectNode(curr.nodeId);
          }
        }
      } else if (key === "r") {
        const curr = flatItems[focusedIndex];
        if (curr?.kind === "request") {
          e.preventDefault();
          setReplyingReqId(curr.req.id);
          setQuickReplyText("");
        }
      } else if (key === "e") {
        const curr = flatItems[focusedIndex];
        if (curr?.kind === "request") {
          e.preventDefault();
          void handleResolveRequest(curr.req);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isVisible, hasOpenModal, flatItems, focusedIndex, onSelectNode, onOpenChangeSetReview]);

  const graphTotalCount = summary.pendingGraphChangeSets.length + summary.pendingClaimNodes.length;
  const tabs: Array<{ id: InboxFilter; label: string; count: number }> = [
    { id: "all", label: t("全部", "All"), count: summary.inboxCount },
    { id: "steward", label: t("助手提醒", "Assistant"), count: summary.pendingCoordinatorProposals.length },
    { id: "handoffs", label: t("文档交接", "Handoffs"), count: artifactHandoffDispatches.length },
    { id: "graph", label: t("建图与认领", "AI Drafts & Claims"), count: graphTotalCount },
    { id: "requests", label: t("发给我的请求", "Requests"), count: incomingRequests.length },
    { id: "elicitations", label: t("分工待确认", "Ownership"), count: summary.relevantElicitations.length },
    { id: "drafts", label: t("待确认草稿", "Drafts"), count: summary.pendingDrafts.length },
  ];

  const visibleTotal =
    (filterTab === "all" || filterTab === "steward" ? visibleStewardProposals.length : 0) +
    (filterTab === "all" || filterTab === "handoffs" ? visibleArtifactHandoffs.length : 0) +
    (filterTab === "all" || filterTab === "graph"
      ? visibleChangeSets.length + visibleClaimNodes.length
      : 0) +
    (filterTab === "all" || filterTab === "requests" ? visibleRequests.length : 0) +
    (filterTab === "all" || filterTab === "elicitations" ? visibleElicitations.length : 0) +
    (filterTab === "all" || filterTab === "drafts" ? visibleDrafts.length : 0);

  const focusedKey = flatItems[focusedIndex]?.key ?? null;

  return (
    <div className="h-full overflow-y-auto bg-paper p-6">
      <div className="mx-auto max-w-4xl space-y-6">
        {/* Filter bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule">
          <div role="tablist" className="flex flex-wrap gap-5 text-body">
            {tabs.map((t) => {
              const active = filterTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilterTab(t.id)}
                  className={`relative pb-2.5 font-medium transition-colors ${
                    active ? "text-ink" : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {t.label}
                  <span className="ml-1.5 font-mono text-caption text-ink-3">
                    {t.count}
                  </span>
                  {active && (
                    <span className="absolute inset-x-0 bottom-0 h-0.5 bg-ink" />
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-3 pb-2 text-caption">
            <span className="hidden text-ink-3 md:inline">
              {t(
                "J/K 切换 · R 回复 · E 已处理 · Enter 看详情",
                "J/K Navigate · R Reply · E Resolve · Enter Open",
              )}
            </span>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
              <input
                type="checkbox"
                checked={onlyUnread}
                onChange={(e) => setOnlyUnread(e.target.checked)}
                className="accent-ink"
              />
              {t(`只看未读（${unreadCount}）`, `Unread only (${unreadCount})`)}
            </label>
          </div>
        </div>

        {visibleTotal === 0 ? (
          <div className="rounded-card border border-rule bg-surface px-6 py-14 text-center">
            <div className="text-section font-semibold text-ink">
              {onlyUnread
                ? t("没有未读事项", "No unread items")
                : t("暂无需要你处理的事项", "You're all caught up")}
            </div>
            <p className="mt-1.5 text-body text-ink-2">
              {t(
                "发给你的请求、涉及你的分工确认和待确认的 Agent 草稿都会自动汇总到这里。",
                "Incoming handoff docs, teammate requests, AI drafts, and ownership checks will appear here.",
              )}
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* -1. Rossy Steward Coordinator Proposals (Consent-First) */}
            {(filterTab === "all" || filterTab === "steward") &&
              visibleStewardProposals.length > 0 && (
                <section className="space-y-2.5" data-testid="inbox-steward-proposals">
                  <h2 className="text-section font-semibold text-ink">
                    {t(
                      `协作助手提醒（${visibleStewardProposals.length}）`,
                      `Collab Assistant Reminders (${visibleStewardProposals.length})`,
                    )}
                  </h2>
                  <div className="space-y-2.5">
                    {visibleStewardProposals.map((proposal) => {
                      const unread = !isItemRead(`cprop:${proposal.id}`, proposal.updatedAt);
                      const isFocused = focusedKey === `cprop:${proposal.id}`;
                      return (
                        <div
                          key={proposal.id}
                          onClick={() => {
                            const idx = flatItems.findIndex((x) => x.key === `cprop:${proposal.id}`);
                            if (idx >= 0) setFocusedIndex(idx);
                          }}
                        >
                          <CoordinatorProposalCard
                            proposal={proposal}
                            snapshot={snapshot}
                            currentMemberId={currentMemberId}
                            isFocused={isFocused}
                            unread={unread}
                            onSelectNode={onSelectNode}
                            onMarkRead={() => onMarkItemRead(`cprop:${proposal.id}`, proposal.updatedAt)}
                            onRefresh={onRefresh}
                            onToast={onToast}
                          />
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

            {/* 0. Incoming Document Handoffs awaiting consent / queued for Agent */}
            {(filterTab === "all" || filterTab === "handoffs") &&
              visibleArtifactHandoffs.length > 0 && (
                <section className="space-y-2.5" data-testid="inbox-doc-handoffs">
                  <h2 className="text-section font-semibold text-ink">
                    {t(
                      `交接文档待同意（${visibleArtifactHandoffs.length}）`,
                      `Handoff Docs Awaiting Approval (${visibleArtifactHandoffs.length})`,
                    )}
                  </h2>
                  <div className="space-y-2.5">
                    {visibleArtifactHandoffs.map((dsp) => {
                      const unread = !isItemRead(`dsp:${dsp.id}`, dsp.updatedAt);
                      const isFocused = focusedKey === `dsp:${dsp.id}`;
                      const busy = Boolean(busyReqIds[`dsp:${dsp.id}`]);
                      const isApproved = dsp.status === "approved_for_agent";
                      return (
                        <div
                          key={dsp.id}
                          data-testid={`inbox-handoff-card-${dsp.id}`}
                          onClick={() => {
                            const idx = flatItems.findIndex((x) => x.key === `dsp:${dsp.id}`);
                            if (idx >= 0) setFocusedIndex(idx);
                          }}
                          className={`rounded-card border bg-surface p-4 transition-colors ${
                            isFocused
                              ? "border-ink"
                              : unread
                                ? "border-rule-strong"
                                : "border-rule"
                          }`}
                        >
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-caption">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center gap-1 rounded-tag bg-sunken px-1.5 py-0.5 font-medium text-ink-2">
                                <FileText className="h-3.5 w-3.5" />
                                交接文档{dsp.artifactVersion ? ` v${dsp.artifactVersion}` : ""}
                              </span>
                              <IdentityDot memberId={dsp.senderMemberId} />
                              <span className="font-medium text-ink">
                                {memberName(dsp.senderMemberId)}
                              </span>
                              <span className="text-ink-3">
                                {formatRelativeTime(dsp.updatedAt)}
                              </span>
                              {isApproved && (
                                <span className="inline-flex items-center gap-1 rounded-tag bg-wait-soft px-1.5 py-0.5 font-medium text-wait">
                                  <Bot className="h-3 w-3" />
                                  已同意 · 待 Agent 直读
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onMarkItemRead(`dsp:${dsp.id}`, dsp.updatedAt);
                                onSelectNode(dsp.nodeId);
                              }}
                              className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink"
                            >
                              {nodeTitle(dsp.nodeId)}
                              <ArrowRight className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div className="text-body font-semibold text-ink">{dsp.title}</div>
                          {dsp.summary && (
                            <p className="mt-1 line-clamp-2 text-body text-ink-2">
                              {dsp.summary}
                            </p>
                          )}
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            {!isApproved && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleApproveDispatch(dsp);
                                }}
                                className="inline-flex items-center gap-1 rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                              >
                                <Bot className="h-3.5 w-3.5" />
                                {busy
                                  ? t("推送中…", "Pushing…")
                                  : t("同意并推给 Agent", "Approve & Push to Agent")}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onMarkItemRead(`dsp:${dsp.id}`, dsp.updatedAt);
                                onSelectNode(dsp.nodeId);
                              }}
                              className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink hover:bg-sunken"
                            >
                              {t("查看原文", "View Doc")}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDismissDispatch(dsp);
                              }}
                              className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                            >
                              忽略
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

            {/* 0a. Pending GraphChangeSets */}
            {(filterTab === "all" || filterTab === "graph") &&
              visibleChangeSets.length > 0 && (
                <section className="space-y-2.5" data-testid="inbox-graph-changesets">
                  <h2 className="text-section font-semibold text-ink">
                    图变更待确认（{visibleChangeSets.length}）
                  </h2>
                  <div className="space-y-2.5">
                    {visibleChangeSets.map((cs) => {
                      const unread = !isItemRead(`cs:${cs.id}`, cs.updatedAt);
                      const isFocused = focusedKey === `cs:${cs.id}`;
                      const nodeCount = cs.ops.filter((o) => o.op === "add_node").length;
                      const edgeCount = cs.ops.length - nodeCount;
                      const srcText =
                        cs.source === "agent_proposal"
                          ? "Agent 提案"
                          : cs.source === "doc_plan_agent" || cs.source === "doc_plan_local"
                            ? "文档建图"
                            : "阻塞请求建图";
                      return (
                        <div
                          key={cs.id}
                          onClick={() => {
                            const idx = flatItems.findIndex((x) => x.key === `cs:${cs.id}`);
                            if (idx >= 0) setFocusedIndex(idx);
                          }}
                          className={`rounded-card border bg-surface p-4 transition-colors ${
                            isFocused
                              ? "border-ink"
                              : unread
                                ? "border-rule-strong"
                                : "border-rule"
                          }`}
                        >
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-caption">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleItemRead(`cs:${cs.id}`, cs.updatedAt);
                                }}
                                className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 font-medium ${
                                  unread
                                    ? "bg-wait-soft text-wait"
                                    : "text-ink-3 hover:bg-sunken hover:text-ink-2"
                                }`}
                              >
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${
                                    unread ? "bg-wait" : "bg-rule-strong"
                                  }`}
                                />
                                {unread ? "未读" : "已读"}
                              </button>
                              <Sparkles className="h-3.5 w-3.5 text-wait" />
                              <span className="font-medium text-ink">
                                {memberName(cs.proposedByMemberId)}
                              </span>
                              <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-ink-2">
                                {srcText}
                              </span>
                              <span className="text-ink-3">
                                {formatRelativeTime(cs.updatedAt)}
                              </span>
                            </div>
                            <span className="font-mono text-ink-3">
                              {nodeCount} 节点 · {edgeCount} 连线
                            </span>
                          </div>
                          <p className="text-body font-medium text-ink">{cs.summary}</p>
                          <div className="mt-3 flex items-center gap-2">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onMarkItemRead(`cs:${cs.id}`, cs.updatedAt);
                                onOpenChangeSetReview?.(cs.id);
                              }}
                              className="inline-flex items-center gap-1 rounded-btn bg-accent px-3 py-1 text-caption font-medium text-accent-fg hover:bg-accent-hover"
                            >
                              画布预览并确认
                              <ArrowRight className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

            {/* 0b. Pending Claim Invitations (from pendingOwnerMemberIds) */}
            {(filterTab === "all" || filterTab === "graph") &&
              visibleClaimNodes.length > 0 && (
                <section className="space-y-2.5" data-testid="inbox-claim-invitations">
                  <h2 className="text-section font-semibold text-ink">
                    认领邀请（{visibleClaimNodes.length}）
                  </h2>
                  <div className="space-y-2.5">
                    {visibleClaimNodes.map((cn) => {
                      const unread = !isItemRead(`claim:${cn.id}`, cn.updatedAt);
                      const isFocused = focusedKey === `claim:${cn.id}`;
                      const busy = Boolean(busyReqIds[`claim:${cn.id}`]);
                      return (
                        <div
                          key={cn.id}
                          onClick={() => {
                            const idx = flatItems.findIndex((x) => x.key === `claim:${cn.id}`);
                            if (idx >= 0) setFocusedIndex(idx);
                          }}
                          className={`rounded-card border bg-surface p-4 transition-colors ${
                            isFocused
                              ? "border-ink"
                              : unread
                                ? "border-rule-strong"
                                : "border-rule"
                          }`}
                        >
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-caption">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleItemRead(`claim:${cn.id}`, cn.updatedAt);
                                }}
                                className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 font-medium ${
                                  unread
                                    ? "bg-wait-soft text-wait"
                                    : "text-ink-3 hover:bg-sunken hover:text-ink-2"
                                }`}
                              >
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${
                                    unread ? "bg-wait" : "bg-rule-strong"
                                  }`}
                                />
                                {unread ? "未读" : "已读"}
                              </button>
                              <UserCheck className="h-3.5 w-3.5 text-wait" />
                              <span className="font-medium text-ink">邀请你认领该节点</span>
                              <span className="text-ink-3">
                                {formatRelativeTime(cn.updatedAt)}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onMarkItemRead(`claim:${cn.id}`, cn.updatedAt);
                                onSelectNode(cn.id);
                              }}
                              className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink"
                            >
                              查看详情
                              <ArrowRight className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div className="text-body font-semibold text-ink">{cn.title}</div>
                          {cn.description && cn.description !== cn.title && (
                            <p className="mt-1 line-clamp-2 text-body text-ink-2">
                              {cn.description}
                            </p>
                          )}
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleClaimInvitedNode(cn);
                              }}
                              className="rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                            >
                              {busy ? "处理中…" : "认领"}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDeclineInvitedNode(cn);
                              }}
                              className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                            >
                              不是我
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

            {/* 1. Incoming Requests */}
            {(filterTab === "all" || filterTab === "requests") &&
              visibleRequests.length > 0 && (
                <section className="space-y-2.5">
                  <h2 className="text-section font-semibold text-ink">
                    发给我的请求（{visibleRequests.length}）
                  </h2>
                  <div className="space-y-2.5">
                    {visibleRequests.map((req) => {
                      const unread = !isItemRead(`req:${req.id}`, req.createdAt);
                      const isBlocking = Boolean(req.request?.blocking);
                      const isReplying = replyingReqId === req.id;
                      const busy = Boolean(busyReqIds[req.id]);
                      const isFocused = focusedKey === `req:${req.id}`;
                      const isSelected = selectedNodeId === req.nodeId;
                      const otherTargets = (req.request?.targetMemberIds ?? []).filter(
                        (id) => id !== currentMemberId && id !== req.authorMemberId,
                      );
                      return (
                        <div
                          key={req.id}
                          onClick={() => {
                            const idx = flatItems.findIndex((x) => x.key === `req:${req.id}`);
                            if (idx >= 0) setFocusedIndex(idx);
                          }}
                          className={`rounded-card border bg-surface p-4 transition-colors ${
                            isFocused || isSelected
                              ? "border-ink"
                              : unread
                                ? "border-rule-strong"
                                : "border-rule"
                          }`}
                        >
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-caption">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleItemRead(`req:${req.id}`, req.createdAt);
                                }}
                                className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 font-medium ${
                                  unread
                                    ? "bg-wait-soft text-wait"
                                    : "text-ink-3 hover:bg-sunken hover:text-ink-2"
                                }`}
                              >
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${
                                    unread ? "bg-wait" : "bg-rule-strong"
                                  }`}
                                />
                                {unread ? "未读" : "已读"}
                              </button>
                              <IdentityDot memberId={req.authorMemberId} />
                              <span className="font-medium text-ink">
                                {memberName(req.authorMemberId)}
                              </span>
                              <span className="text-ink-3">
                                {formatRelativeTime(req.createdAt)}
                              </span>
                              {isBlocking && (
                                <span className="font-medium text-collide">阻塞</span>
                              )}
                              {otherTargets.length > 0 && (
                                <span className="text-ink-3">
                                  抄送 {otherTargets.map(memberName).join("、")}
                                </span>
                              )}
                            </div>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onMarkItemRead(`req:${req.id}`, req.createdAt);
                                onSelectNode(req.nodeId);
                              }}
                              className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink"
                            >
                              {nodeTitle(req.nodeId)}
                              <ArrowRight className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          <p className="text-body leading-relaxed text-ink">{req.body}</p>

                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                setReplyingReqId(isReplying ? null : req.id);
                                setQuickReplyText("");
                              }}
                              className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
                            >
                              <MessageSquare className="h-3.5 w-3.5" />
                              {isReplying ? "收起回复" : "回复"}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleResolveRequest(req);
                              }}
                              className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-done hover:bg-done-soft disabled:opacity-50"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              标记已处理
                            </button>
                            {(() => {
                              const reqDsp = req.request?.requestId
                                ? requestDispatchByReqId.get(req.request.requestId)
                                : undefined;
                              const reqPushBusy = Boolean(busyReqIds[`req_dsp:${req.id}`]);
                              if (reqDsp?.status === "consumed_by_agent") {
                                return (
                                  <span className="inline-flex items-center gap-1 rounded-tag bg-done-soft px-2 py-0.5 text-caption font-medium text-done">
                                    <Bot className="h-3.5 w-3.5" />
                                    已由 {reqDsp.consumedByAgentName || "Agent"} 读取
                                  </span>
                                );
                              }
                              if (reqDsp?.status === "approved_for_agent") {
                                return (
                                  <span className="inline-flex items-center gap-1 rounded-tag bg-wait-soft px-2 py-0.5 text-caption font-medium text-wait">
                                    <Bot className="h-3.5 w-3.5" />
                                    已同意 · 待 Agent 直读
                                  </span>
                                );
                              }
                              return (
                                <button
                                  type="button"
                                  disabled={reqPushBusy}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handlePushRequestToAgent(req);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-btn bg-ink px-2.5 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                                >
                                  <Bot className="h-3.5 w-3.5" />
                                  {reqPushBusy ? "推送中…" : "同意并推给 Agent"}
                                </button>
                              );
                            })()}
                          </div>

                          {isReplying && (
                            <div
                              className="mt-2.5 space-y-2 border-t border-rule pt-2.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <textarea
                                autoFocus
                                value={quickReplyText}
                                onChange={(e) => setQuickReplyText(e.target.value)}
                                onKeyDown={(e) => {
                                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && quickReplyText.trim()) {
                                    e.preventDefault();
                                    void handleResolveRequest(req, quickReplyText);
                                  }
                                }}
                                rows={2}
                                placeholder={`输入回复内容（${getShortcutHints().submitReply}直接回复并解决）`}
                                className="w-full resize-none rounded-tag border border-rule bg-paper px-2.5 py-1.5 text-body text-ink outline-none focus:border-ink focus:bg-surface"
                              />
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={busy || !quickReplyText.trim()}
                                  onClick={() => void handleResolveRequest(req, quickReplyText)}
                                  className="rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                                >
                                  {busy ? "提交中…" : "回复并解决"}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy || !quickReplyText.trim()}
                                  onClick={() => void handleCommentOnly(req)}
                                  className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
                                >
                                  仅回复（保持待处理）
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

            {/* 2. Relevant Elicitations (shared ElicitationCard) */}
            {(filterTab === "all" || filterTab === "elicitations") &&
              visibleElicitations.length > 0 && (
                <section className="space-y-2.5">
                  <h2 className="text-section font-semibold text-ink">
                    分工待确认（{visibleElicitations.length}）
                  </h2>
                  <div className="space-y-2.5">
                    {visibleElicitations.map((el) => (
                      <ElicitationCard
                        key={el.id}
                        elicitation={el}
                        snapshot={snapshot}
                        currentMemberId={currentMemberId}
                        unread={!isItemRead(`el:${el.id}`, el.createdAt)}
                        onToggleRead={() => onToggleItemRead(`el:${el.id}`, el.createdAt)}
                        onMarkRead={() => onMarkItemRead(`el:${el.id}`, el.createdAt)}
                        onOpenNode={(nid) => {
                          onMarkItemRead(`el:${el.id}`, el.createdAt);
                          onSelectNode(nid);
                        }}
                        onRefresh={onRefresh}
                        onToast={onToast}
                      />
                    ))}
                  </div>
                </section>
              )}

            {/* 3. Pending Private Drafts (shared DraftCard enforcing B-10!) */}
            {(filterTab === "all" || filterTab === "drafts") &&
              visibleDrafts.length > 0 && (
                <section className="space-y-2.5">
                  <h2 className="text-section font-semibold text-ink">
                    待确认草稿（{visibleDrafts.length}）
                  </h2>
                  <div className="space-y-2.5">
                    {visibleDrafts.map((draft) => (
                      <DraftCard
                        key={draft.id}
                        draft={draft}
                        snapshot={snapshot}
                        currentMemberId={currentMemberId}
                        unread={!isItemRead(`draft:${draft.id}`, draft.createdAt)}
                        onToggleRead={() => onToggleItemRead(`draft:${draft.id}`, draft.createdAt)}
                        onMarkRead={() => onMarkItemRead(`draft:${draft.id}`, draft.createdAt)}
                        onOpenNode={(nid) => {
                          onMarkItemRead(`draft:${draft.id}`, draft.createdAt);
                          onSelectNode(nid);
                        }}
                        onRefresh={onRefresh}
                        onToast={onToast}
                      />
                    ))}
                  </div>
                </section>
              )}
          </div>
        )}
      </div>
    </div>
  );
}

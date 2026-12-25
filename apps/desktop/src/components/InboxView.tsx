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
  AcceptanceBrief,
  AgentDispatchItem,
  AgentInfo,
  CoordinatorProposal,
  EnrichedWorkNode,
  GraphChangeSet,
  PrivateDraft,
  ProjectSnapshot,
  ThreadItem,
  UnifiedElicitation,
} from "../types";
import { selectInboxSummary } from "../utils/inbox";
import { getShortcutHints } from "../utils/platform";
import { formatRelativeTime } from "../utils/workflow";
import { AgentBrandIcon } from "./BrandIcons";
import { DyadBadge } from "./DyadBadge";
import { CoordinatorProposalCard } from "./shared/CoordinatorProposalCard";
import { DraftCard } from "./shared/DraftCard";
import { ElicitationCard } from "./shared/ElicitationCard";

type InboxQueueTab = "all" | "gate" | "decisions" | "requests";

type FlatInboxItem =
  | {
      kind: "steward";
      queue: "decisions";
      key: string;
      timestamp: string;
      nodeId: string;
      proposal: CoordinatorProposal;
    }
  | {
      kind: "acceptance";
      queue: "gate";
      key: string;
      timestamp: string;
      nodeId: string;
      brief: AcceptanceBrief;
    }
  | {
      kind: "handoff";
      queue: "gate";
      key: string;
      timestamp: string;
      nodeId: string;
      dispatch: AgentDispatchItem;
    }
  | {
      kind: "draft";
      queue: "gate";
      key: string;
      timestamp: string;
      nodeId: string;
      draft: PrivateDraft;
    }
  | {
      kind: "changeset";
      queue: "gate";
      key: string;
      timestamp: string;
      nodeId: string;
      changeSetId: string;
      cs: GraphChangeSet;
    }
  | {
      kind: "elicitation";
      queue: "decisions";
      key: string;
      timestamp: string;
      nodeId: string;
      elicitation: UnifiedElicitation;
    }
  | {
      kind: "claim";
      queue: "decisions";
      key: string;
      timestamp: string;
      nodeId: string;
      node: EnrichedWorkNode;
    }
  | {
      kind: "request";
      queue: "requests";
      key: string;
      timestamp: string;
      nodeId: string;
      req: ThreadItem;
    };

/**
 * Consolidated 3-Queue Split-Triage Inbox (Atelier Instrument):
 * - Left column (~352px): 4 human-intent tabs (`全部 / 待我把关 / 待我拍板 / 协作请求`)
 *   with Loomwright-style numbered hairline rows (`01`, `02`, `03`), 2px active accent cursor,
 *   dark-carbon `owner_private` tags, and real Human x Personal Agent DyadBadges.
 * - Right editorial stage (`max-w-[760px]`): full-breathing Steward Diplomacy Stage,
 *   Consent Airlock, Delivery Acceptance Checklist, Ghost Proposal preview, and Request reply.
 * - Full J / K / R / E / Enter keyboard triage preserved.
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
  const [filterTab, setFilterTab] = useState<InboxQueueTab>("all");
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [replyingReqId, setReplyingReqId] = useState<string | null>(null);
  const [quickReplyText, setQuickReplyText] = useState("");
  const [busyMap, setBusyMap] = useState<Record<string, boolean>>({});
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [acceptanceRejectNote, setAcceptanceRejectNote] = useState("");
  const [showRejectBox, setShowRejectBox] = useState(false);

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
    () => summary.pendingHandoffDispatches.filter((d) => d.targetKind === "artifact"),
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

  // Build canonical ordered list across all 3 human-intent queues
  const allFlatItems = useMemo<FlatInboxItem[]>(() => {
    const out: FlatInboxItem[] = [];

    // 1. High-signal Steward Diplomacy Proposals (Decisions)
    for (const proposal of summary.pendingCoordinatorProposals) {
      const primaryNodeId =
        proposal.actionPayload.steeringTargets?.[0]?.targetNodeId ??
        proposal.relatedNodeIds[0] ??
        "";
      out.push({
        kind: "steward",
        queue: "decisions",
        key: `cprop:${proposal.id}`,
        timestamp: proposal.updatedAt,
        nodeId: primaryNodeId,
        proposal,
      });
    }

    // 2. Delivery Acceptance Briefs (Gate)
    for (const brief of summary.pendingAcceptanceBriefs) {
      out.push({
        kind: "acceptance",
        queue: "gate",
        key: `acc:${brief.id}`,
        timestamp: brief.updatedAt,
        nodeId: brief.sourceNodeId,
        brief,
      });
    }

    // 3. Consent-First Document Handoffs (Gate)
    for (const dispatch of artifactHandoffDispatches) {
      out.push({
        kind: "handoff",
        queue: "gate",
        key: `dsp:${dispatch.id}`,
        timestamp: dispatch.updatedAt,
        nodeId: dispatch.nodeId,
        dispatch,
      });
    }

    // 4. owner_private Pre-Flight Drafts (Gate)
    for (const draft of summary.pendingDrafts) {
      out.push({
        kind: "draft",
        queue: "gate",
        key: `draft:${draft.id}`,
        timestamp: draft.createdAt,
        nodeId: draft.nodeId,
        draft,
      });
    }

    // 5. Ghost Graph Proposals (Gate)
    for (const cs of summary.pendingGraphChangeSets) {
      out.push({
        kind: "changeset",
        queue: "gate",
        key: `cs:${cs.id}`,
        timestamp: cs.updatedAt,
        nodeId: "",
        changeSetId: cs.id,
        cs,
      });
    }

    // 6. Ownership Elicitations (Decisions)
    for (const elicitation of summary.relevantElicitations) {
      out.push({
        kind: "elicitation",
        queue: "decisions",
        key: `el:${elicitation.id}`,
        timestamp: elicitation.createdAt,
        nodeId: elicitation.nodeId,
        elicitation,
      });
    }

    // 7. Pending Ownership Claim Invites (Decisions)
    for (const node of summary.pendingClaimNodes) {
      out.push({
        kind: "claim",
        queue: "decisions",
        key: `claim:${node.id}`,
        timestamp: node.updatedAt,
        nodeId: node.id,
        node,
      });
    }

    // 8. Incoming Teammate Requests (Requests)
    for (const req of incomingRequests) {
      out.push({
        kind: "request",
        queue: "requests",
        key: `req:${req.id}`,
        timestamp: req.createdAt,
        nodeId: req.nodeId,
        req,
      });
    }

    return out;
  }, [
    summary.pendingCoordinatorProposals,
    summary.pendingAcceptanceBriefs,
    artifactHandoffDispatches,
    summary.pendingDrafts,
    summary.pendingGraphChangeSets,
    summary.relevantElicitations,
    summary.pendingClaimNodes,
    incomingRequests,
  ]);

  const queueCounts = useMemo(() => {
    let gate = 0;
    let decisions = 0;
    let requests = 0;
    let unread = 0;
    for (const item of allFlatItems) {
      if (item.queue === "gate") gate++;
      else if (item.queue === "decisions") decisions++;
      else requests++;
      if (!isItemRead(item.key, item.timestamp)) unread++;
    }
    return { all: allFlatItems.length, gate, decisions, requests, unread };
  }, [allFlatItems, isItemRead]);

  const visibleItems = useMemo(() => {
    return allFlatItems.filter((item) => {
      if (filterTab !== "all" && item.queue !== filterTab) return false;
      if (onlyUnread && isItemRead(item.key, item.timestamp)) return false;
      return true;
    });
  }, [allFlatItems, filterTab, onlyUnread, isItemRead]);

  useEffect(() => {
    if (visibleItems.length === 0) {
      setFocusedIndex(0);
    } else if (focusedIndex >= visibleItems.length) {
      setFocusedIndex(visibleItems.length - 1);
    }
  }, [visibleItems.length, focusedIndex]);

  const activeItem = visibleItems[focusedIndex] ?? null;

  useEffect(() => {
    setShowRejectBox(false);
    setAcceptanceRejectNote("");
  }, [activeItem?.key]);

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

  async function handleResolveRequest(req: ThreadItem, replyBody?: string) {
    const requestId = req.request?.requestId;
    if (!requestId) return;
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
          `已同意并推给个人 Agent（Antigravity / Codex / WorkBuddy 将在下次对话自动直读 ${dispatch.title}）`,
          `Approved and pushed to personal Agent (${dispatch.title})`,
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
          "已同意并将该请求推给个人 Agent（插件将在下次对话自动直读）",
          "Approved & pushed request to personal Agent",
        ),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => ({ ...prev, [`req_dsp:${req.id}`]: false }));
    }
  }

  async function handleToggleAcceptanceItem(
    brief: AcceptanceBrief,
    itemId: string,
    currentStatus: string,
  ) {
    setBusyMap((prev) => ({ ...prev, [`acc_item:${itemId}`]: true }));
    try {
      const nextStatus = currentStatus === "passed" ? "pending" : "passed";
      await rossyApi.updateAcceptanceCheckItem(brief.id, itemId, { status: nextStatus });
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => ({ ...prev, [`acc_item:${itemId}`]: false }));
    }
  }

  async function handleSendAcceptanceBrief(brief: AcceptanceBrief) {
    setBusyMap((prev) => ({ ...prev, [`acc:${brief.id}`]: true }));
    try {
      await rossyApi.sendAcceptanceBrief(brief.id);
      onMarkItemRead(`acc:${brief.id}`, brief.updatedAt);
      onToast(t("已放行交付验收清单给下游验收人", "Released acceptance checklist to reviewers"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => ({ ...prev, [`acc:${brief.id}`]: false }));
    }
  }

  async function handleDecideAcceptance(
    brief: AcceptanceBrief,
    decision: "accept" | "request_changes",
  ) {
    setBusyMap((prev) => ({ ...prev, [`acc:${brief.id}`]: true }));
    try {
      const failedIds = brief.checklist
        .filter((item) => item.status === "failed")
        .map((item) => item.id);
      await rossyApi.decideAcceptanceBrief(brief.id, {
        decision,
        ...(acceptanceRejectNote.trim() ? { note: acceptanceRejectNote.trim() } : {}),
        ...(decision === "request_changes" && failedIds.length > 0
          ? { failedItemIds: failedIds }
          : {}),
      });
      onMarkItemRead(`acc:${brief.id}`, brief.updatedAt);
      setShowRejectBox(false);
      setAcceptanceRejectNote("");
      onToast(
        decision === "accept"
          ? t("验收已通过，下游节点已解锁", "Delivery accepted; downstream unblocked")
          : t("已退回修改，并在上游研发节点创建阻塞返工单", "Requested changes; rework request created"),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => ({ ...prev, [`acc:${brief.id}`]: false }));
    }
  }

  // Keyboard-first triage: J / K navigate, Enter opens detail/preview, R replies, E resolves request
  useEffect(() => {
    if (!isVisible || hasOpenModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (visibleItems.length === 0) return;

      const key = e.key.toLowerCase();
      if (key === "j") {
        e.preventDefault();
        setFocusedIndex((i) => Math.min(visibleItems.length - 1, i + 1));
      } else if (key === "k") {
        e.preventDefault();
        setFocusedIndex((i) => Math.max(0, i - 1));
      } else if (key === "enter") {
        const curr = visibleItems[focusedIndex];
        if (curr) {
          e.preventDefault();
          if (curr.kind === "changeset") {
            onOpenChangeSetReview?.(curr.changeSetId);
          } else if (curr.nodeId) {
            onSelectNode(curr.nodeId);
          }
        }
      } else if (key === "r") {
        const curr = visibleItems[focusedIndex];
        if (curr?.kind === "request") {
          e.preventDefault();
          setReplyingReqId(curr.req.id);
          setQuickReplyText("");
        }
      } else if (key === "e") {
        const curr = visibleItems[focusedIndex];
        if (curr?.kind === "request") {
          e.preventDefault();
          void handleResolveRequest(curr.req);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isVisible, hasOpenModal, visibleItems, focusedIndex, onSelectNode, onOpenChangeSetReview]);

  const tabs: Array<{ id: InboxQueueTab; label: string; count: number }> = [
    { id: "all", label: t("全部", "All"), count: queueCounts.all },
    { id: "gate", label: t("待我把关", "My Gate"), count: queueCounts.gate },
    { id: "decisions", label: t("待我拍板", "Decisions"), count: queueCounts.decisions },
    { id: "requests", label: t("协作请求", "Requests"), count: queueCounts.requests },
  ];

  // Row descriptor for the numbered hairline left list
  function describeRow(item: FlatInboxItem) {
    switch (item.kind) {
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
              ? t("待我拍板 · 方案矩阵", "Decision · Matrix")
              : item.proposal.kind === "negotiation_consensus"
                ? t("待我拍板 · 共识契约", "Decision · Consensus")
                : t("待我拍板 · 协作提醒", "Decision · Steward"),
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
              ? t("待我把关 · 研发预检", "Gate · L2 Pre-Flight")
              : t("待我把关 · 交付验收", "Gate · Acceptance"),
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
          kicker: t("待我把关 · 直读授权", "Gate · Handoff"),
          kickerTone: approved ? "text-wait" : "text-accent",
          isPrivate: false,
          title: `${item.dispatch.title}${item.dispatch.artifactVersion ? ` v${item.dispatch.artifactVersion}` : ""}`,
          memberIds: [item.dispatch.senderMemberId],
          statusTag: approved ? "QUEUED" : "HOOK GATE",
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
          kicker: t("待我把关 · 幽灵建图", "Gate · Ghost Graph"),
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
          kicker: t("待我拍板 · 分工确认", "Decision · Ownership"),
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
          kicker: t("待我拍板 · 认领邀请", "Decision · Claim"),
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
    switch (item.kind) {
      case "steward":
        return "STEWARD DIPLOMACY SHEET";
      case "acceptance":
        return "DELIVERY ACCEPTANCE SHEET";
      case "handoff":
        return "CONSENT AIRLOCK SHEET";
      case "draft":
        return "OWNER PRIVATE PRE-FLIGHT";
      case "changeset":
        return "GHOST GRAPH PROPOSAL";
      case "elicitation":
        return "OWNERSHIP TRIAGE SHEET";
      case "claim":
        return "OWNERSHIP CLAIM INVITE";
      case "request":
        return "COLLABORATION REQUEST";
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper lg:flex-row">
      {/* LEFT TRIAGE COLUMN (~356px): 4 Human-Intent Tabs + Numbered Hairline Rows */}
      <aside className="flex w-full shrink-0 flex-col border-b border-rule bg-surface lg:h-full lg:w-[356px] lg:border-b-0 lg:border-r xl:w-[376px]">
        {/* 4 Consolidated Human-Intent Tabs */}
        <div
          role="tablist"
          aria-label={t("待处理队列切换", "Inbox queue filter")}
          className="flex items-center justify-between border-b border-rule px-3 pt-2"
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
                  setFocusedIndex(0);
                }}
                className={`relative pb-2.5 px-1 text-caption font-medium transition-colors ${
                  active ? "text-ink" : "text-ink-2 hover:text-ink"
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
                {active && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 bg-ink" />
                )}
              </button>
            );
          })}
        </div>

        {/* Sub-strip: sort cue + unread filter */}
        <div className="flex items-center justify-between gap-2 border-b border-rule bg-paper/60 px-4 py-1.5 text-caption text-ink-3">
          <span>{t("按优先级与阻塞顺序排列", "Ordered by gate & urgency")}</span>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
            <input
              type="checkbox"
              checked={onlyUnread}
              onChange={(e) => {
                setOnlyUnread(e.target.checked);
                setFocusedIndex(0);
              }}
              className="accent-ink"
            />
            <span>
              {t("仅未读", "Unread")}{" "}
              <span className="font-mono tabular-nums">({queueCounts.unread})</span>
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
              const unread = !isItemRead(item.key, item.timestamp);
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
                    setFocusedIndex(idx);
                    onMarkItemRead(item.key, item.timestamp);
                  }}
                  className={`relative block w-full border-b border-rule px-4 py-3 text-left transition-colors ${
                    active
                      ? "bg-paper"
                      : isSelectedNode
                        ? "bg-paper/60 hover:bg-paper"
                        : "bg-surface hover:bg-paper/60"
                  }`}
                >
                  {/* Crisp 2px Loomwright active left cursor */}
                  {active && (
                    <span
                      aria-hidden
                      className="absolute bottom-0 left-0 top-0 w-0.5 bg-accent"
                    />
                  )}

                  {/* Row Top Meta: Index + Intent Kicker + Time */}
                  <div className="flex items-center justify-between gap-2 text-caption">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          active ? "text-accent" : "text-ink-3"
                        }`}
                      >
                        {numLabel}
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
            <span className="hidden items-center gap-1 sm:inline-flex">
              <span className="hardware-keycap">R</span>
              <span>{t("回复", "Reply")}</span>
            </span>
            <span className="hidden items-center gap-1 sm:inline-flex">
              <span className="hardware-keycap">E</span>
              <span>{t("解决", "Done")}</span>
            </span>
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
                : t("所有待处理已清零", "You're all caught up")}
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
                FOLIO {String(focusedIndex + 1).padStart(2, "0")} /{" "}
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
                    <span>{t("在画布检查器中打开", "Open in Inspector")}</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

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
              const brief = activeItem.brief;
              const isDevPreFlight = brief.status === "draft_dev_review";
              const passedCount = brief.checklist.filter((c) => c.status === "passed").length;
              const busy = Boolean(busyMap[`acc:${brief.id}`]);
              return (
                <div className="overflow-hidden rounded-card border border-rule bg-surface shadow-paper">
                  <div className="px-6 pt-5 pb-5 sm:px-7">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                      <span className="inline-flex items-center gap-1.5 font-mono text-ink-3 tabular-nums">
                        <span className="h-1.5 w-1.5 rounded-full bg-done" />
                        <span>
                          ACCEPTANCE BRIEF · v{brief.version} · DEV → NON-DEV
                        </span>
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-tag border px-2 py-0.5 font-medium ${
                            isDevPreFlight
                              ? "border-wait/30 bg-wait-soft text-wait"
                              : "border-done/30 bg-done-soft text-done"
                          }`}
                        >
                          {isDevPreFlight
                            ? t("L2 研发预检 · 未发给非研发", "L2 Dev Pre-Flight")
                            : t("研发已放行 · 待你验收", "Ready for Acceptance")}
                        </span>
                        <DyadBadge
                          memberId={brief.authorMemberId}
                          memberName={memberName(brief.authorMemberId)}
                          agent={primaryAgentOf(brief.authorMemberId)}
                          size="xs"
                          showLabel
                        />
                      </div>
                    </div>

                    <h3 className="mt-3 text-title font-semibold tracking-tight text-ink">
                      {nodeTitle(brief.sourceNodeId)} · {t("交付验收清单", "Delivery Acceptance")}
                    </h3>
                    <p className="mt-1.5 text-body leading-relaxed text-ink-2">
                      {brief.humanSummary}
                    </p>

                    {brief.testEntryUrl && (
                      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-btn border border-rule bg-paper px-3 py-2 text-caption">
                        <span className="text-ink-3">{t("体验入口：", "Preview URL:")}</span>
                        <a
                          href={brief.testEntryUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="truncate font-mono text-accent hover:underline"
                        >
                          {brief.testEntryUrl}
                        </a>
                        {brief.testCredentialsHint && (
                          <span className="text-ink-3">· {brief.testCredentialsHint}</span>
                        )}
                      </div>
                    )}

                    {/* Tactile Verification Checklist */}
                    <div className="mt-5 border-t border-rule pt-4">
                      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-caption">
                        <span className="text-body font-semibold text-ink">
                          {t("交付核验清单", "Verification Checklist")}
                        </span>
                        <span className="font-mono text-ink-2 tabular-nums">
                          {passedCount} / {brief.checklist.length} {t("已核验", "verified")}
                        </span>
                      </div>
                      <div className="divide-y divide-rule border border-rule bg-paper">
                        {brief.checklist.map((item) => {
                          const checked = item.status === "passed";
                          const itemBusy = Boolean(busyMap[`acc_item:${item.id}`]);
                          return (
                            <div
                              key={item.id}
                              className="flex items-start justify-between gap-3 px-3.5 py-2.5"
                            >
                              <button
                                type="button"
                                disabled={itemBusy || isDevPreFlight}
                                onClick={() =>
                                  void handleToggleAcceptanceItem(brief, item.id, item.status)
                                }
                                className="flex min-w-0 flex-1 items-start gap-2.5 text-left disabled:cursor-default"
                              >
                                <span
                                  className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-tag border transition-colors ${
                                    checked
                                      ? "border-done bg-done text-white"
                                      : "border-rule-strong bg-surface"
                                  }`}
                                >
                                  {checked && <Check className="h-3 w-3" />}
                                </span>
                                <div className="min-w-0">
                                  <div className="text-body font-medium text-ink">
                                    {item.title}
                                  </div>
                                  {item.expectedBehavior && (
                                    <div className="mt-0.5 text-caption text-ink-2">
                                      {item.expectedBehavior}
                                    </div>
                                  )}
                                </div>
                              </button>
                              <span
                                className={`shrink-0 font-mono text-caption ${
                                  checked ? "text-done" : "text-ink-3"
                                }`}
                              >
                                {checked ? t("✓ 已核验", "✓ Passed") : t("待检查", "Pending")}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {showRejectBox && !isDevPreFlight && (
                      <div className="mt-4 space-y-2 border-t border-rule pt-3.5">
                        <textarea
                          rows={2}
                          value={acceptanceRejectNote}
                          onChange={(e) => setAcceptanceRejectNote(e.target.value)}
                          placeholder={t(
                            "写明不通过的原因或需返工的细节，退回后将自动在上游研发节点创建阻塞返工单…",
                            "Explain what needs rework; creates a blocking request on the dev node…",
                          )}
                          className="w-full rounded-btn border border-rule bg-paper px-3 py-2 text-body text-ink focus:border-ink focus:bg-surface focus:outline-none"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDecideAcceptance(brief, "request_changes")}
                            className="inline-flex items-center gap-1 rounded-btn bg-collide px-3 py-1.5 text-caption font-medium text-white hover:opacity-90 disabled:opacity-50"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            {t("确认退回修改", "Confirm Rework")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowRejectBox(false)}
                            className="rounded-btn border border-rule px-2.5 py-1.5 text-caption text-ink-2 hover:text-ink"
                          >
                            {t("取消", "Cancel")}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Pinned Dark-Carbon Delivery Acceptance Gate Bar */}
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
                        className="font-mono text-caption"
                        style={{ color: "var(--vault-ink-2)" }}
                      >
                        {isDevPreFlight
                          ? "L2 DEV PRE-FLIGHT · PRIVATE UNTIL RELEASED"
                          : `DELIVERY ACCEPTANCE GATE · UNBLOCKS ${brief.targetNodeIds.length} NODE(S)`}
                      </div>
                      <div className="text-caption" style={{ color: "var(--vault-ink-2)" }}>
                        {isDevPreFlight
                          ? t("确认摘要与清单准确后，放行给下游非研发验收人", "Release to non-dev reviewers once accurate")
                          : t("通过后自动解锁下游节点；退回则自动创建阻塞返工请求", "Pass unblocks downstream; reject creates rework request")}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {isDevPreFlight ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleSendAcceptanceBrief(brief)}
                          className="inline-flex items-center gap-2 rounded-btn bg-accent px-3.5 py-1.5 text-caption font-semibold text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                        >
                          <ClipboardCheck className="h-3.5 w-3.5" />
                          {busy ? t("放行中…", "Releasing…") : t("确认并放行验收", "Release Acceptance Brief")}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setShowRejectBox((v) => !v)}
                            className="inline-flex items-center gap-1.5 rounded-btn border px-3 py-1.5 text-caption font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                            style={{
                              borderColor: "var(--vault-border)",
                              color: "var(--vault-ink)",
                            }}
                          >
                            {t("退回上游修改", "Request Changes")}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDecideAcceptance(brief, "accept")}
                            className="inline-flex items-center gap-2 rounded-btn bg-done px-3.5 py-1.5 text-caption font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            <Check className="h-3.5 w-3.5" />
                            {busy ? t("提交中…", "Submitting…") : t("验收通过并解锁下游", "Accept & Unblock")}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* 3. Consent-First Zero-Copy Handoff Airlock Sheet */}
            {activeItem.kind === "handoff" && (() => {
              const dsp = activeItem.dispatch;
              const busy = Boolean(busyMap[`dsp:${dsp.id}`]);
              const isApproved = dsp.status === "approved_for_agent";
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
                          CONSENT AIRLOCK · ZERO-COPY HANDOFF
                          {dsp.artifactVersion ? ` · v${dsp.artifactVersion}` : ""}
                        </span>
                      </span>
                      {isApproved && (
                        <span className="inline-flex items-center gap-1 rounded-tag border border-wait/30 bg-wait-soft px-2 py-0.5 font-medium text-wait">
                          <Bot className="h-3 w-3" />
                          {t("已批准 · 等待本机 Agent 直读", "Approved · awaiting Agent read")}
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
                          kind={myPrimaryAgent?.kind ?? "codex"}
                          className="h-3.5 w-3.5"
                        />
                        <span>
                          {myPrimaryAgent?.name ?? t("你的个人 Agent", "Your personal Agent")}
                        </span>
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-caption text-ink-3">
                      <span>
                        {t("关联任务：", "Linked node: ")}
                        <span className="font-medium text-ink">{nodeTitle(dsp.nodeId)}</span>
                      </span>
                      <span className="font-mono">
                        HOOK GUARD · {t("批准前不可读正文", "Blocked until consent")}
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
                        <span>CONSENT-FIRST HOOK INJECTION</span>
                      </div>
                      <div className="text-caption" style={{ color: "var(--vault-ink-2)" }}>
                        {t(
                          "点击同意后，本机 Agent 将在下次对话自动直读并回写已读回执",
                          "Auto-injects via local Hook on next prompt with read receipt",
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onMarkItemRead(`dsp:${dsp.id}`, dsp.updatedAt);
                          onSelectNode(dsp.nodeId);
                        }}
                        className="rounded-btn border px-3 py-1.5 text-caption font-medium transition-opacity hover:opacity-90"
                        style={{
                          borderColor: "var(--vault-border)",
                          color: "var(--vault-ink)",
                        }}
                      >
                        {t("查看原文", "View Doc")}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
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
                              ? t("推送中…", "Pushing…")
                              : t(
                                  `同意并推给 ${myPrimaryAgent?.name ?? "Agent"}`,
                                  `Approve & Push to ${myPrimaryAgent?.name ?? "Agent"}`,
                                )}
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
              const isBlocking = Boolean(req.request?.blocking);
              const isReplying = replyingReqId === req.id;
              const busy = Boolean(busyMap[req.id]);
              const otherTargets = (req.request?.targetMemberIds ?? []).filter(
                (id) => id !== currentMemberId && id !== req.authorMemberId,
              );
              const reqDsp = req.request?.requestId
                ? requestDispatchByReqId.get(req.request.requestId)
                : undefined;
              const reqPushBusy = Boolean(busyMap[`req_dsp:${req.id}`]);

              return (
                <div className="overflow-hidden rounded-card border border-rule bg-surface shadow-paper">
                  <div className="px-6 pt-5 pb-5 sm:px-7">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 font-mono text-ink-3">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              isBlocking ? "bg-collide" : "bg-ink-3"
                            }`}
                          />
                          <span>{isBlocking ? "BLOCKING REQUEST" : "TEAMMATE REQUEST"}</span>
                        </span>
                        {isBlocking && (
                          <span className="rounded-tag bg-collide-soft px-2 py-0.5 font-medium text-collide">
                            {t("阻塞下游推进", "Blocking")}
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
                          {t("抄送：", "CC: ")}
                          {otherTargets.map(memberName).join("、")}
                        </span>
                      )}
                    </div>

                    <div className="mt-4 border-t border-rule pt-4 text-section font-medium leading-relaxed text-ink">
                      {req.body}
                    </div>

                    <div className="mt-3 text-caption text-ink-3">
                      {t("所属节点：", "Node: ")}
                      <span className="font-medium text-ink">{nodeTitle(req.nodeId)}</span>
                    </div>

                    {isReplying && (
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
                          placeholder={t(
                            `输入回复内容（${getShortcutHints().submitReply} 直接回复并解决）`,
                            `Write reply (${getShortcutHints().submitReply} to reply & resolve)`,
                          )}
                          className="w-full resize-none rounded-btn border border-rule bg-paper px-3 py-2 text-body text-ink outline-none focus:border-ink focus:bg-surface"
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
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
                        disabled={busy}
                        onClick={() => void handleResolveRequest(req)}
                        className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-3 py-1.5 text-caption font-medium text-done hover:bg-done-soft disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {t("标记已处理 (E)", "Resolve (E)")}
                      </button>
                    </div>

                    {reqDsp?.status === "consumed_by_agent" ? (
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
                        {t("已同意 · 待 Agent 直读", "Approved · awaiting Agent")}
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
                          ? t("推送中…", "Pushing…")
                          : t("同意并推给 Agent", "Approve & Push to Agent")}
                      </button>
                    )}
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

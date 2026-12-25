import {
  AlertTriangle,
  ArrowRight,
  Bot,
  ChevronDown,
  ChevronUp,
  Compass,
  Edit3,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type {
  CoordinatorProposal,
  CoordinatorRun,
  ProjectSnapshot,
} from "../../types";
import { formatRelativeTime } from "../../utils/workflow";

function formatEngineBadge(
  proposal: Pick<CoordinatorProposal, "engine" | "sourceTier">,
  isZh: boolean,
): { label: string; cls: string } {
  const tier = proposal.sourceTier;
  const engine = proposal.engine;
  if (
    tier === "federated_agents" ||
    engine.startsWith("federated_enriched") ||
    engine.startsWith("federated:")
  ) {
    return {
      label: isZh ? "成员 AI 联合核实" : "Team Agents Verified",
      cls: "bg-ok-soft text-ok",
    };
  }
  if (tier === "federated_partial" || engine.startsWith("federated_partial")) {
    return {
      label: isZh ? "部分成员 AI 核实" : "Partial Agent Check",
      cls: "bg-accent-soft text-accent",
    };
  }
  if (tier === "rules" || engine === "rules" || engine === "rules_fallback") {
    return {
      label: isZh ? "基础规则兜底" : "Rules Fallback",
      cls: "bg-sunken text-ink-2",
    };
  }
  if (tier === "trial_llm" || engine.startsWith("trial:")) {
    return {
      label: isZh ? "云端体验 AI 值班" : "Cloud Trial On-Call",
      cls: "bg-accent-soft text-accent",
    };
  }
  if (tier === "cloud_llm" || engine.startsWith("llm:")) {
    return {
      label: isZh ? "云端 AI 值班" : "Cloud On-Call AI",
      cls: "bg-accent-soft text-accent",
    };
  }
  return {
    label: isZh ? "协作助手" : "Assistant",
    cls: "bg-accent-soft text-accent",
  };
}

function scenarioBadgeLabel(
  scenario: CoordinatorProposal["scenario"],
  kind: CoordinatorProposal["kind"],
  isZh: boolean,
): string {
  if (kind === "negotiation_consensus") return isZh ? "多轮协商共识" : "Negotiated Consensus";
  if (kind === "negotiation_decision_matrix") return isZh ? "协商待拍板矩阵" : "Decision Matrix";
  if (scenario === "handoff_drift") return isZh ? "文档更新提醒" : "Doc Update";
  if (scenario === "plan_alignment") return isZh ? "方案冲突预警" : "Plan Conflict";
  return isZh ? "进度卡滞提醒" : "Blocker Alert";
}

function formatTraceStepName(toolName: string, isZh: boolean): string {
  const map: Record<string, { zh: string; en: string }> = {
    inspect_artifact_diff: { zh: "对比文档改动", en: "Compare doc diff" },
    inspect_downstream_nodes: { zh: "查看下游任务", en: "Check downstream tasks" },
    inspect_node_execution_context: { zh: "查看计划与占用文件", en: "Check plans & files" },
    read_node_thread: { zh: "阅读公开讨论", en: "Read public comments" },
    search_project_lore: { zh: "核对团队约定", en: "Check team conventions" },
    inspect_dependency_graph_neighborhood: { zh: "梳理任务依赖", en: "Check task links" },
    propose_steering_suggestion: { zh: "草拟调整建议", en: "Draft adjustment" },
    propose_plan_alignment_alert: { zh: "生成冲突提醒", en: "Create conflict alert" },
    finish_noop: { zh: "判断无需打扰", en: "Decide no alert needed" },
    deterministic_blocker_cascade: { zh: "汇总受影响下游", en: "Roll up blocked impact" },
    deterministic_handoff_drift: { zh: "识别新版交接文档", en: "Detect updated handoff" },
    deterministic_plan_overlap: { zh: "识别文件重叠", en: "Detect file overlap" },
    open_federated_ticket: { zh: "分发给成员个人 AI", en: "Dispatch to team Agents" },
    negotiation_advance_round: { zh: "推进下一轮结构化协商", en: "Advance negotiation round" },
    negotiation_consensus: { zh: "多轮协商达成共识", en: "Consensus reached" },
    negotiation_decision_matrix: { zh: "汇总方案对比决策矩阵", en: "Synthesize decision matrix" },
    federated_convergence: { zh: "收敛各方 AI 结论", en: "Converge Agent assessments" },
    federated_in_place_enrichment: { zh: "本地 AI 就地复核升级", en: "Local Agent in-place upgrade" },
    dag_blocker_patrol: { zh: "巡检关键路径阻断", en: "Scan critical-path blockers" },
  };
  const found = map[toolName];
  if (found) return isZh ? found.zh : found.en;
  return toolName;
}

export function CoordinatorProposalCard({
  proposal,
  snapshot,
  currentMemberId,
  compact = false,
  isFocused = false,
  unread = false,
  onSelectNode,
  onMarkRead,
  onRefresh,
  onToast,
}: {
  proposal: CoordinatorProposal;
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  compact?: boolean;
  isFocused?: boolean;
  unread?: boolean;
  onSelectNode?: (nodeId: string) => void;
  onMarkRead?: () => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const { locale, t } = useI18n();
  const isZh = locale === "zh";

  const [busy, setBusy] = useState(false);
  const [requestingReview, setRequestingReview] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showTrace, setShowTrace] = useState(false);
  const [traceRun, setTraceRun] = useState<CoordinatorRun | null>(null);
  const [loadingTrace, setLoadingTrace] = useState(false);

  const nodeTitle = (id: string) =>
    snapshot.nodes.find((n) => n.id === id)?.title ?? id;
  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;

  // Strict Consent-First split: only targets owned by currentMemberId can be pushed directly to their Agent.
  const allTargets = proposal.actionPayload.steeringTargets ?? [];
  const mySteeringTargets = useMemo(
    () =>
      allTargets.filter((target) => {
        if (target.targetMemberId !== currentMemberId) return false;
        const node = snapshot.nodes.find((n) => n.id === target.targetNodeId);
        return Boolean(node?.ownerMemberIds.includes(currentMemberId));
      }),
    [allTargets, currentMemberId, snapshot.nodes],
  );
  const otherSteeringTargets = useMemo(
    () => allTargets.filter((target) => target.targetMemberId !== currentMemberId),
    [allTargets, currentMemberId],
  );

  const [editedBodies, setEditedBodies] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const target of allTargets) {
      init[target.targetNodeId] = target.suggestedSteeringBody;
    }
    return init;
  });

  const [commentText, setCommentText] = useState(
    proposal.actionPayload.suggestedCommentBody ??
      `${proposal.title}: ${proposal.rationale}`,
  );
  const [showCommentEditor, setShowCommentEditor] = useState(false);
  const [saveToLore, setSaveToLore] = useState(
    proposal.kind === "negotiation_consensus",
  );

  async function toggleTrace() {
    const next = !showTrace;
    setShowTrace(next);
    if (next && !traceRun && !loadingTrace) {
      setLoadingTrace(true);
      try {
        const res = await rossyApi.listCoordinatorRuns(proposal.projectId, 40);
        const found = res.runs.find((r) => r.id === proposal.runId) ?? null;
        setTraceRun(found);
      } catch {
        // non-fatal
      } finally {
        setLoadingTrace(false);
      }
    }
  }

  async function handleAcceptMySteerings(isEdited: boolean) {
    if (mySteeringTargets.length === 0) return;
    setBusy(true);
    try {
      await rossyApi.resolveCoordinatorProposal(proposal.id, {
        decision: isEdited ? "edit_and_accept" : "accept",
        applySteerings: mySteeringTargets.map((target) => ({
          targetNodeId: target.targetNodeId,
          targetMemberId: currentMemberId,
          ...(target.targetAgentId ? { targetAgentId: target.targetAgentId } : {}),
          body: (editedBodies[target.targetNodeId] ?? target.suggestedSteeringBody).trim(),
          priority: target.priority,
        })),
        ...(saveToLore && proposal.kind === "negotiation_consensus"
          ? { saveConsensusToLore: true }
          : {}),
      });
      onMarkRead?.();
      onToast(
        t(
          "已确认并发送给你的个人 AI（将在下一次行动时自动收到）",
          "Approved and queued for your personal AI",
        ),
      );
      setEditing(false);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleChooseDecisionOption(optionId: string, optionLabel: string) {
    setBusy(true);
    try {
      const res = await rossyApi.resolveCoordinatorProposal(proposal.id, {
        decision: "accept",
        chosenOptionId: optionId,
        ...(saveToLore ? { saveConsensusToLore: true } : {}),
      });
      onMarkRead?.();
      onToast(
        res.createdLoreId
          ? t(`已拍板采用 ${optionLabel} 并写入团队记忆`, `Selected ${optionLabel} and saved to Team Lore`)
          : t(`已拍板采用 ${optionLabel} 并同步至节点`, `Selected ${optionLabel}`),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePostAlignmentComment() {
    const body = commentText.trim();
    if (!body) return;
    setBusy(true);
    try {
      const targetNodeId =
        proposal.actionPayload.suggestedCommentNodeId ?? proposal.relatedNodeIds[0];
      await rossyApi.resolveCoordinatorProposal(proposal.id, {
        decision: "accept",
        applySteerings: [],
        postComment: true,
        ...(targetNodeId ? { commentNodeId: targetNodeId } : {}),
        commentBody: body,
      });
      onMarkRead?.();
      setShowCommentEditor(false);
      onToast(
        t(
          "已在对应节点发表公开对齐评论",
          "Posted public alignment comment on the node",
        ),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDismiss() {
    setBusy(true);
    try {
      await rossyApi.resolveCoordinatorProposal(proposal.id, {
        decision: "dismiss",
      });
      onMarkRead?.();
      onToast(t("已忽略这条提醒", "Reminder dismissed"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRequestMyAgentReview() {
    if (requestingReview) return;
    setRequestingReview(true);
    try {
      await rossyApi.requestCoordinatorAgentReview(proposal.id);
      onToast(
        t(
          "已派发给你的个人 AI，下次对话时将自动核查本地代码并就地升级此提醒",
          "Queued for your personal AI — it will verify local code and upgrade this card in place",
        ),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRequestingReview(false);
    }
  }

  const engineBadge = formatEngineBadge(proposal, isZh);
  const canRequestDeepReview =
    proposal.status === "pending" &&
    (proposal.needsLocalVerification ||
      proposal.sourceTier === "rules" ||
      proposal.sourceTier === "cloud_llm" ||
      proposal.sourceTier === "trial_llm" ||
      proposal.sourceTier === "federated_partial" ||
      proposal.engine === "rules" ||
      proposal.engine === "rules_fallback" ||
      proposal.engine.startsWith("llm:") ||
      proposal.engine.startsWith("trial:"));

  const severityBadgeClass =
    proposal.severity === "urgent"
      ? "bg-danger-soft text-danger"
      : proposal.severity === "warn"
        ? "bg-warn-soft text-warn"
        : "bg-sunken text-ink-2";

  const primaryNodeId =
    mySteeringTargets[0]?.targetNodeId ?? proposal.relatedNodeIds[0];

  return (
    <div
      data-testid={`coordinator-proposal-card-${proposal.id}`}
      className={`rounded-card border bg-surface transition-colors ${
        compact ? "p-3" : "p-4"
      } ${
        isFocused
          ? "border-ink"
          : proposal.severity === "urgent"
            ? "border-danger/60"
            : unread
              ? "border-rule-strong"
              : "border-rule"
      }`}
    >
      {/* Header */}
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-caption">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 font-medium ${severityBadgeClass}`}
          >
            {proposal.severity === "urgent" ? (
              <AlertTriangle className="h-3 w-3" />
            ) : (
              <Compass className="h-3 w-3" />
            )}
            {scenarioBadgeLabel(proposal.scenario, proposal.kind, isZh)}
          </span>
          {typeof proposal.actionPayload.negotiationRoundsCompleted === "number" && (
            <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-ink-2">
              {isZh
                ? `${proposal.actionPayload.negotiationRoundsCompleted} 轮协商`
                : `${proposal.actionPayload.negotiationRoundsCompleted} rounds`}
            </span>
          )}
          <span className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 font-medium ${engineBadge.cls}`}>
            <Sparkles className="h-3 w-3" />
            {engineBadge.label}
          </span>
          {proposal.needsLocalVerification && (
            <span className="rounded-tag bg-warn-soft px-1.5 py-0.5 font-medium text-warn">
              {t("待本地代码复核", "Local check suggested")}
            </span>
          )}
          {proposal.enrichedByAgents && proposal.enrichedByAgents.length > 0 && (
            <span className="rounded-tag bg-ok-soft px-1.5 py-0.5 font-medium text-ok">
              {isZh
                ? `已由 ${proposal.enrichedByAgents[proposal.enrichedByAgents.length - 1]!.agentName} 复核升级`
                : `Upgraded by ${proposal.enrichedByAgents[proposal.enrichedByAgents.length - 1]!.agentName}`}
            </span>
          )}
          <span className="text-ink-3">{formatRelativeTime(proposal.createdAt)}</span>
        </div>

        {primaryNodeId && onSelectNode && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onMarkRead?.();
              onSelectNode(primaryNodeId);
            }}
            className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink"
          >
            {nodeTitle(primaryNodeId)}
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Title & Rationale */}
      <div className="text-body font-semibold text-ink">{proposal.title}</div>
      <p className="mt-1 text-caption leading-relaxed text-ink-2">
        {proposal.rationale}
      </p>

      {/* Phase 2: Negotiated Consensus Contract Summary */}
      {proposal.kind === "negotiation_consensus" && proposal.actionPayload.consensusContract && (
        <div className="mt-2.5 space-y-1.5 rounded-btn border border-rule bg-paper p-2.5 text-caption">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-ink">
              {proposal.actionPayload.consensusContract.title}
            </span>
            {proposal.actionPayload.consensusContract.contractHash && (
              <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-ink-3">
                {proposal.actionPayload.consensusContract.contractHash}
              </span>
            )}
          </div>
          <ul className="list-disc space-y-0.5 pl-4 text-ink">
            {proposal.actionPayload.consensusContract.items.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
          {proposal.actionPayload.consensusContract.compatibilityNote && (
            <div className="text-ink-2">
              {t("兼容方案：", "Compatibility: ")}
              {proposal.actionPayload.consensusContract.compatibilityNote}
            </div>
          )}
          <label className="mt-1 inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
            <input
              type="checkbox"
              checked={saveToLore}
              onChange={(e) => setSaveToLore(e.target.checked)}
              className="accent-ink"
            />
            {t("签字生效时同步固化为项目团队记忆 (Team Lore)", "Also save agreed contract to Team Lore")}
          </label>
        </div>
      )}

      {/* Phase 2: Structured Option A vs Option B Decision Matrix */}
      {proposal.kind === "negotiation_decision_matrix" &&
        (proposal.actionPayload.decisionOptions?.length ?? 0) > 0 && (
          <div className="mt-2.5 space-y-2 text-caption">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {proposal.actionPayload.decisionOptions!.map((opt) => (
                <div
                  key={opt.optionId}
                  className="flex flex-col justify-between space-y-2 rounded-btn border border-rule bg-paper p-2.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-semibold text-ink">{opt.label}</span>
                      <span className="font-mono text-ink-3">{opt.proposedByAgentName}</span>
                    </div>
                    <div className="text-ink">{opt.summary}</div>
                    {opt.hardConstraints.length > 0 && (
                      <div className="text-ink-2">
                        <span className="font-medium text-warn">{t("硬约束：", "Constraints: ")}</span>
                        {opt.hardConstraints.join("；")}
                      </div>
                    )}
                    {opt.tradeoffs.length > 0 && (
                      <div className="text-ink-3">
                        <span className="font-medium">{t("权衡：", "Tradeoffs: ")}</span>
                        {opt.tradeoffs.join("；")}
                      </div>
                    )}
                    {opt.affectedFiles.length > 0 && (
                      <div className="truncate font-mono text-ink-3">
                        {opt.affectedFiles.join(", ")}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleChooseDecisionOption(opt.optionId, opt.label);
                    }}
                    className="w-full rounded-btn bg-ink px-2.5 py-1 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                  >
                    {t(`拍板采用 ${opt.label}`, `Select ${opt.label}`)}
                  </button>
                </div>
              ))}
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
              <input
                type="checkbox"
                checked={saveToLore}
                onChange={(e) => setSaveToLore(e.target.checked)}
                className="accent-ink"
              />
              {t("拍板后同步将选定方案写入团队记忆 (Team Lore)", "Save chosen decision to Team Lore")}
            </label>
          </div>
        )}

      {/* Evidence Quotes */}
      {proposal.evidence.length > 0 && (
        <div className="mt-2.5 space-y-1.5 rounded-btn border border-rule bg-paper px-3 py-2 text-caption">
          <div className="font-medium text-ink-3">
            {t("原文依据", "Grounded Evidence")}
          </div>
          {proposal.evidence.slice(0, 3).map((ev, idx) => (
            <div key={`${ev.sourceId}-${idx}`} className="space-y-0.5">
              {ev.label && <div className="text-ink-3">{ev.label}</div>}
              <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-caption text-ink">
                {ev.quote}
              </pre>
            </div>
          ))}
        </div>
      )}

      {/* Proposed steering preview for the current member (Consent-First) */}
      {mySteeringTargets.length > 0 && (
        <div className="mt-2.5 space-y-2 rounded-btn border border-rule bg-sunken/60 p-2.5 text-caption">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 font-medium text-ink">
              <ShieldCheck className="h-3.5 w-3.5 text-ok" />
              {t(
                "待你确认发给个人 AI 的调整建议",
                "Adjustment ready for your personal AI (needs your approval)",
              )}
            </span>
            {!editing && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setEditing(true);
                }}
                className="inline-flex items-center gap-1 text-ink-2 hover:text-ink"
              >
                <Edit3 className="h-3 w-3" />
                {t("编辑内容", "Edit")}
              </button>
            )}
          </div>
          {mySteeringTargets.map((target) => (
            <div key={target.targetNodeId} className="space-y-1">
              <div className="text-ink-3">
                {t("目标节点：", "Target node: ")}
                <span className="font-medium text-ink">
                  {nodeTitle(target.targetNodeId)}
                </span>
              </div>
              {editing ? (
                <textarea
                  value={editedBodies[target.targetNodeId] ?? target.suggestedSteeringBody}
                  onChange={(e) =>
                    setEditedBodies((prev) => ({
                      ...prev,
                      [target.targetNodeId]: e.target.value,
                    }))
                  }
                  rows={3}
                  className="w-full rounded-btn border border-rule bg-paper px-2.5 py-1.5 text-caption text-ink focus:border-ink focus:outline-none"
                />
              ) : (
                <div className="rounded-btn border border-rule bg-paper px-2.5 py-1.5 text-ink">
                  {editedBodies[target.targetNodeId] ?? target.suggestedSteeringBody}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Consent-First notice when targets belong to teammates */}
      {mySteeringTargets.length === 0 && otherSteeringTargets.length > 0 && (
        <div className="mt-2.5 rounded-btn border border-rule bg-paper px-3 py-2 text-caption text-ink-2">
          {t(
            `需要对方本人确认：这条建议面向 ${otherSteeringTargets
              .map((o) => memberName(o.targetMemberId))
              .join("、")} 的个人 AI，协作助手不会替对方下指令；你可以发一条公开评论提醒对齐。`,
            `Owner approval required: this suggestion targets ${otherSteeringTargets
              .map((o) => memberName(o.targetMemberId))
              .join(", ")}'s personal AI. You can post a public comment to align.`,
          )}
        </div>
      )}

      {/* Optional inline alignment comment box */}
      {showCommentEditor && (
        <div className="mt-2.5 space-y-2 rounded-btn border border-rule bg-paper p-2.5">
          <textarea
            value={commentText}
            onChange={(e) => setCommentText(e.target.value)}
            rows={2}
            className="w-full rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-caption text-ink focus:border-ink focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy || !commentText.trim()}
              onClick={() => void handlePostAlignmentComment()}
              className="inline-flex items-center gap-1 rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              {t("发布对齐评论", "Post Alignment Comment")}
            </button>
            <button
              type="button"
              onClick={() => setShowCommentEditor(false)}
              className="rounded-btn border border-rule px-2.5 py-1 text-caption text-ink-2 hover:text-ink"
            >
              {t("取消", "Cancel")}
            </button>
          </div>
        </div>
      )}

      {/* Action Bar */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {mySteeringTargets.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                void handleAcceptMySteerings(editing);
              }}
              className="inline-flex items-center gap-1 rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              <Bot className="h-3.5 w-3.5" />
              {busy
                ? t("处理中…", "Sending…")
                : editing
                  ? t("保存并发给我的 AI", "Save & Send to My AI")
                  : t("确认并发给我的 AI", "Approve & Send to My AI")}
            </button>
          )}
          {canRequestDeepReview && (
            <button
              type="button"
              disabled={busy || requestingReview}
              onClick={(e) => {
                e.stopPropagation();
                void handleRequestMyAgentReview();
              }}
              className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2.5 py-1 text-caption font-medium text-accent hover:border-ink disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {requestingReview
                ? t("派发中…", "Queueing…")
                : t("让我的 AI 深度复核", "Deep Check with My AI")}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              setShowCommentEditor((v) => !v);
            }}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2.5 py-1 text-caption font-medium text-ink-2 hover:text-ink disabled:opacity-50"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            {t("发公开评论对齐", "Comment to Align")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              void handleDismiss();
            }}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2.5 py-1 text-caption text-ink-3 hover:text-ink disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" />
            {t("忽略", "Dismiss")}
          </button>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void toggleTrace();
          }}
          className="inline-flex items-center gap-1 text-caption text-ink-3 hover:text-ink"
        >
          {t("查看判断过程", "How this was checked")}
          {showTrace ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      {/* Expandable Agent Investigation Trace */}
      {showTrace && (
        <div className="mt-2.5 rounded-btn border border-rule bg-paper p-2.5 text-caption">
          {loadingTrace ? (
            <div className="text-ink-3">{t("正在读取判断过程…", "Loading check details…")}</div>
          ) : !traceRun ? (
            <div className="text-ink-3">
              {t("暂无详细过程记录", "No detailed steps available")}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-ink-3">
                <span>
                  {t("触发原因：", "Triggered by: ")}
                  <span className="text-ink-2">{traceRun.triggerSummary}</span>
                </span>
                <span className="font-mono">
                  {traceRun.steps.length} {t("步", "steps")} ·{" "}
                  {(traceRun.durationMs / 1000).toFixed(1)}s
                </span>
              </div>
              <div className="space-y-1">
                {traceRun.steps.map((st, idx) => (
                  <div
                    key={`${st.step}-${st.toolName}-${idx}`}
                    className="flex flex-wrap items-baseline justify-between gap-2 rounded-tag bg-surface px-2 py-1"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-ink-3">{st.step}.</span>
                      <span className="font-medium text-ink">
                        {formatTraceStepName(st.toolName, isZh)}
                      </span>
                      <span className="text-ink-2">{st.outputSummary}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

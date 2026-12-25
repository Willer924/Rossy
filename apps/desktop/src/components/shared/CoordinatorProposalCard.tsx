import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Cpu,
  Edit3,
  MessageSquare,
  ShieldCheck,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type {
  AgentInfo,
  CoordinatorProposal,
  CoordinatorRun,
  NegotiationDecisionOption,
  ProjectSnapshot,
} from "../../types";
import { formatRelativeTime } from "../../utils/workflow";
import { AgentBrandIcon } from "../BrandIcons";
import { DyadBadge } from "../DyadBadge";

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
      cls: "bg-done-soft text-done border-done/30",
    };
  }
  if (tier === "federated_partial" || engine.startsWith("federated_partial")) {
    return {
      label: isZh ? "部分成员 AI 核实" : "Partial Agent Check",
      cls: "bg-accent-soft text-accent border-accent/30",
    };
  }
  if (tier === "rules" || engine === "rules" || engine === "rules_fallback") {
    return {
      label: isZh ? "基础规则兜底" : "Rules Fallback",
      cls: "bg-sunken text-ink-2 border-rule",
    };
  }
  if (tier === "trial_llm" || engine.startsWith("trial:")) {
    return {
      label: isZh ? "云端体验 AI 值班" : "Cloud Trial On-Call",
      cls: "bg-accent-soft text-accent border-accent/30",
    };
  }
  if (tier === "cloud_llm" || engine.startsWith("llm:")) {
    return {
      label: isZh ? "云端 AI 值班" : "Cloud On-Call AI",
      cls: "bg-accent-soft text-accent border-accent/30",
    };
  }
  return {
    label: isZh ? "协作助手" : "Assistant",
    cls: "bg-accent-soft text-accent border-accent/30",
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

interface ParticipantDyad {
  memberId: string;
  memberName: string;
  agent: Pick<AgentInfo, "kind" | "name" | "presence"> | null;
  agentNameHint?: string;
  summary?: string;
}

export function CoordinatorProposalCard({
  proposal,
  snapshot,
  currentMemberId,
  compact = false,
  variant = "card",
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
  /** "stage" renders the full Atelier 760px Editorial Diplomacy Stage with pinned dark-carbon Ratification Bar. */
  variant?: "card" | "stage";
  isFocused?: boolean;
  unread?: boolean;
  onSelectNode?: (nodeId: string) => void;
  onMarkRead?: () => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const { locale, t } = useI18n();
  const isZh = locale === "zh";
  const isStage = variant === "stage";

  const [busy, setBusy] = useState(false);
  const [requestingReview, setRequestingReview] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showTrace, setShowTrace] = useState(false);
  const [traceRun, setTraceRun] = useState<CoordinatorRun | null>(null);
  const [loadingTrace, setLoadingTrace] = useState(false);

  const decisionOptions = proposal.actionPayload.decisionOptions ?? [];
  const [selectedOptionId, setSelectedOptionId] = useState<string>(
    () => decisionOptions[0]?.optionId ?? "",
  );

  useEffect(() => {
    setSelectedOptionId(proposal.actionPayload.decisionOptions?.[0]?.optionId ?? "");
    setShowTrace(false);
    setTraceRun(null);
    setEditing(false);
    setShowCommentEditor(false);
  }, [proposal.id, proposal.actionPayload.decisionOptions]);

  const nodeTitle = (id: string) =>
    snapshot.nodes.find((n) => n.id === id)?.title ?? id;
  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const primaryAgentOfMember = (memberId: string): AgentInfo | null => {
    const active = snapshot.agents.filter(
      (a) => a.ownerMemberId === memberId && !a.revokedAt,
    );
    return active.find((a) => a.presence === "online") ?? active[0] ?? null;
  };

  // Collect real participating human x personal Agent dyads for the R1 -> R2 -> R3 stepper
  const participants = useMemo<ParticipantDyad[]>(() => {
    const seen = new Set<string>();
    const list: ParticipantDyad[] = [];

    const add = (memberId: string, agentNameHint?: string, summary?: string) => {
      if (!memberId || seen.has(memberId)) return;
      seen.add(memberId);
      const bound = primaryAgentOfMember(memberId);
      list.push({
        memberId,
        memberName: memberName(memberId),
        agent: bound,
        agentNameHint,
        summary,
      });
    };

    for (const enr of proposal.enrichedByAgents ?? []) {
      add(enr.memberId, enr.agentName, enr.summary);
    }
    for (const opt of decisionOptions) {
      add(opt.proposedByMemberId, opt.proposedByAgentName, opt.summary);
    }
    for (const st of proposal.actionPayload.steeringTargets ?? []) {
      add(st.targetMemberId);
    }
    for (const mid of proposal.targetMemberIds) {
      add(mid);
    }
    return list;
  }, [proposal, snapshot.members, snapshot.agents, decisionOptions]);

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

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const target of proposal.actionPayload.steeringTargets ?? []) {
      next[target.targetNodeId] = target.suggestedSteeringBody;
    }
    setEditedBodies(next);
  }, [proposal.id, proposal.actionPayload.steeringTargets]);

  const [commentText, setCommentText] = useState(
    proposal.actionPayload.suggestedCommentBody ??
      `${proposal.title}: ${proposal.rationale}`,
  );
  useEffect(() => {
    setCommentText(
      proposal.actionPayload.suggestedCommentBody ??
        `${proposal.title}: ${proposal.rationale}`,
    );
  }, [proposal.id, proposal.actionPayload.suggestedCommentBody, proposal.title, proposal.rationale]);

  const [showCommentEditor, setShowCommentEditor] = useState(false);
  const [saveToLore, setSaveToLore] = useState(
    proposal.kind === "negotiation_consensus" ||
      proposal.kind === "negotiation_decision_matrix",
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

  const primaryNodeId =
    mySteeringTargets[0]?.targetNodeId ?? proposal.relatedNodeIds[0];

  const roundsCompleted =
    typeof proposal.actionPayload.negotiationRoundsCompleted === "number"
      ? Math.max(1, Math.min(3, proposal.actionPayload.negotiationRoundsCompleted))
      : proposal.kind === "negotiation_decision_matrix" ||
          proposal.kind === "negotiation_consensus"
        ? 3
        : (proposal.enrichedByAgents?.length ?? 0) > 0
          ? 2
          : 1;

  const contractHash =
    proposal.actionPayload.consensusContract?.contractHash ??
    decisionOptions.find((o) => o.contract?.contractHash)?.contract?.contractHash;

  const selectedOption: NegotiationDecisionOption | undefined =
    decisionOptions.find((o) => o.optionId === selectedOptionId) ?? decisionOptions[0];

  const isDecisionMatrix =
    proposal.kind === "negotiation_decision_matrix" && decisionOptions.length > 0;
  const isConsensus =
    proposal.kind === "negotiation_consensus" &&
    Boolean(proposal.actionPayload.consensusContract);

  const showStepper =
    isStage ||
    isDecisionMatrix ||
    isConsensus ||
    typeof proposal.actionPayload.negotiationRoundsCompleted === "number" ||
    (proposal.enrichedByAgents?.length ?? 0) > 0;

  // Stepper round state helper
  const r1Done = roundsCompleted >= 1;
  const r2Done = roundsCompleted >= 2 || (proposal.enrichedByAgents?.length ?? 0) > 0;
  const r3Active = true;

  const affectedFilesSummary = useMemo(() => {
    const set = new Set<string>();
    for (const opt of decisionOptions) {
      for (const f of opt.affectedFiles) set.add(f);
    }
    return Array.from(set);
  }, [decisionOptions]);

  return (
    <div
      data-testid={`coordinator-proposal-card-${proposal.id}`}
      className={`overflow-hidden rounded-card border bg-surface transition-colors ${
        isStage
          ? "border-rule shadow-paper"
          : isFocused
            ? "border-ink"
            : proposal.severity === "urgent"
              ? "border-collide/60"
              : unread
                ? "border-rule-strong"
                : "border-rule"
      }`}
    >
      {/* Main editorial body */}
      <div className={isStage ? "px-6 pt-5 pb-5 sm:px-7" : compact ? "p-3.5" : "p-4"}>
        {/* Top Protocol Eyebrow + Verification + Source Node */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 font-mono text-caption text-ink-3 tabular-nums">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  proposal.severity === "urgent" ? "bg-collide" : "bg-accent"
                }`}
              />
              <span>
                STEWARD MEDIATION · R{roundsCompleted}/3
                {contractHash ? ` · HASH ${contractHash.slice(0, 8)}` : ""}
              </span>
            </span>
            {!isStage && (
              <span
                className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 font-medium ${
                  proposal.severity === "urgent"
                    ? "bg-collide-soft text-collide"
                    : proposal.severity === "warn"
                      ? "bg-wait-soft text-wait"
                      : "bg-sunken text-ink-2"
                }`}
              >
                {proposal.severity === "urgent" ? (
                  <AlertTriangle className="h-3 w-3" />
                ) : (
                  <Compass className="h-3 w-3" />
                )}
                {scenarioBadgeLabel(proposal.scenario, proposal.kind, isZh)}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1 rounded-tag border px-2 py-0.5 font-medium ${engineBadge.cls}`}
            >
              <Check className="h-3 w-3" />
              {engineBadge.label}
            </span>
            {proposal.needsLocalVerification && (
              <span className="rounded-tag border border-wait/30 bg-wait-soft px-2 py-0.5 font-medium text-wait">
                {t("待本机复核", "Local check suggested")}
              </span>
            )}
            {primaryNodeId && onSelectNode && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onMarkRead?.();
                  onSelectNode(primaryNodeId);
                }}
                className="inline-flex items-center gap-1 rounded-tag border border-rule bg-paper px-2 py-0.5 font-medium text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
              >
                <span className="max-w-[160px] truncate">{nodeTitle(primaryNodeId)}</span>
                <ArrowUpRight className="h-3 w-3 shrink-0" />
              </button>
            )}
          </div>
        </div>

        {/* Title & Rationale */}
        <div className={isStage ? "mt-3" : "mt-2"}>
          <h3
            className={`font-semibold tracking-tight text-ink ${
              isStage ? "text-title" : "text-section"
            }`}
          >
            {proposal.title}
          </h3>
          <p className="mt-1.5 text-body leading-relaxed text-ink-2">
            {proposal.rationale}
          </p>
        </div>

        {/* 3-Step Horizontal Round Progress Stepper (R1 -> R2 -> R3) */}
        {showStepper && (
          <div className="mt-5 border-t border-rule pt-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {/* R1: Proposal & Evidence */}
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex h-5 items-center rounded-tag border px-1.5 font-mono text-caption font-semibold tabular-nums ${
                      r1Done
                        ? "border-done/30 bg-done-soft text-done"
                        : "border-rule bg-sunken text-ink-2"
                    }`}
                  >
                    R1
                  </span>
                  <span className="text-caption font-semibold text-ink">
                    {t("提案取证", "Proposal & Evidence")}
                  </span>
                  <span className="hidden h-px flex-1 bg-rule sm:block" />
                </div>
                {participants[0] && (
                  <DyadBadge
                    memberId={participants[0].memberId}
                    memberName={participants[0].memberName}
                    agent={participants[0].agent}
                    agentKind={participants[0].agent?.kind ?? participants[0].agentNameHint}
                    agentName={participants[0].agentNameHint ?? participants[0].agent?.name}
                    size="xs"
                    showLabel
                  />
                )}
                <p className="line-clamp-2 text-caption leading-relaxed text-ink-2">
                  {participants[0]?.summary ||
                    (proposal.evidence[0]?.label
                      ? t(`核对 ${proposal.evidence[0].label} 与上下游契约`, `Checked ${proposal.evidence[0].label}`)
                      : t("汇集双方任务上下文、文档版本与租约边界。", "Collected node context, doc versions & file leases."))}
                </p>
              </div>

              {/* R2: Local Read-Only Verification */}
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex h-5 items-center rounded-tag border px-1.5 font-mono text-caption font-semibold tabular-nums ${
                      r2Done
                        ? "border-done/30 bg-done-soft text-done"
                        : "border-rule bg-sunken text-ink-3"
                    }`}
                  >
                    R2
                  </span>
                  <span className="text-caption font-semibold text-ink">
                    {t("本机只读核验", "Local Read-Only Check")}
                  </span>
                  <span className="hidden h-px flex-1 bg-rule sm:block" />
                </div>
                {participants[1] ? (
                  <DyadBadge
                    memberId={participants[1].memberId}
                    memberName={participants[1].memberName}
                    agent={participants[1].agent}
                    agentKind={participants[1].agent?.kind ?? participants[1].agentNameHint}
                    agentName={participants[1].agentNameHint ?? participants[1].agent?.name}
                    size="xs"
                    showLabel
                  />
                ) : proposal.enrichedByAgents && proposal.enrichedByAgents.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1">
                    {proposal.enrichedByAgents.slice(0, 2).map((enr) => (
                      <DyadBadge
                        key={enr.agentId}
                        memberId={enr.memberId}
                        memberName={enr.memberName ?? memberName(enr.memberId)}
                        agentKind={enr.agentName}
                        agentName={enr.agentName}
                        size="xs"
                        showLabel
                      />
                    ))}
                  </div>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-caption text-ink-3">
                    RO-SANDBOX
                  </span>
                )}
                <p className="line-clamp-2 text-caption leading-relaxed text-ink-2">
                  {participants[1]?.summary ||
                    (proposal.enrichedByAgents?.[0]?.summary ??
                      (r2Done
                        ? t("成员个人 AI 在只读沙箱交叉验证兼容性与改动面。", "Personal Agents verified compatibility in read-only sandbox.")
                        : t("可派发本机个人 AI 在只读沙箱补充代码核验。", "Optional local read-only verification by your Agent.")))}
                </p>
              </div>

              {/* R3: Convergence / Awaiting Human Ratification */}
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex h-5 items-center rounded-tag border px-1.5 font-mono text-caption font-semibold tabular-nums ${
                      r3Active
                        ? "border-accent/40 bg-accent-soft text-accent"
                        : "border-rule bg-sunken text-ink-3"
                    }`}
                  >
                    R3
                  </span>
                  <span className="text-caption font-semibold text-ink">
                    {t("收敛待拍板", "Converged · Ratify")}
                  </span>
                </div>
                <div className="inline-flex items-center gap-1.5 text-caption font-medium text-accent">
                  <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                  {isDecisionMatrix
                    ? t(`${decisionOptions.length} 套方案待人类裁决`, `${decisionOptions.length} options awaiting decision`)
                    : isConsensus
                      ? t("契约哈希收敛 · 待签字生效", "Contract converged · awaiting sign-off")
                      : t("等待人类本人确认放行", "Awaiting human approval")}
                </div>
                <p className="line-clamp-2 text-caption leading-relaxed text-ink-2">
                  {t(
                    "确认后自动同步个人 AI，并可一键沉淀为团队记忆 (Team Lore)。",
                    "Approval syncs personal Agents and optionally ratifies into Team Lore.",
                  )}
                </p>
              </div>
            </div>

            {/* Collapsible Read-Only Trace Bar (Parent Surface Primacy) */}
            <div className="mt-3.5 border-t border-rule pt-2.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void toggleTrace();
                }}
                className="flex w-full items-center justify-between gap-2 text-left text-caption text-ink-2 transition-colors hover:text-ink"
              >
                <span className="inline-flex items-center gap-1.5 font-medium">
                  {showTrace ? (
                    <ChevronUp className="h-3.5 w-3.5 text-ink-3" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-ink-3" />
                  )}
                  {t(
                    `展开 ${roundsCompleted} 轮本机只读取证摘要`,
                    `Inspect ${roundsCompleted}-round local read-only trace`,
                  )}
                </span>
                <span className="font-mono text-caption text-ink-3 tabular-nums">
                  RO-SANDBOX · {formatRelativeTime(proposal.createdAt)}
                </span>
              </button>

              {showTrace && (
                <div className="mt-2.5 space-y-2 border-t border-rule/70 pt-2.5 text-caption">
                  {loadingTrace ? (
                    <div className="text-ink-3">
                      {t("正在读取取证步骤…", "Loading verification trace…")}
                    </div>
                  ) : !traceRun ? (
                    <div className="text-ink-3">
                      {t("暂无详细过程记录", "No detailed steps recorded")}
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-ink-3">
                        <span>
                          {t("触发原因：", "Trigger: ")}
                          <span className="text-ink-2">{traceRun.triggerSummary}</span>
                        </span>
                        <span className="font-mono tabular-nums">
                          {traceRun.steps.length} {t("步", "steps")} ·{" "}
                          {(traceRun.durationMs / 1000).toFixed(1)}s
                        </span>
                      </div>
                      <div className="divide-y divide-rule/70 border border-rule bg-paper">
                        {traceRun.steps.map((st, idx) => (
                          <div
                            key={`${st.step}-${st.toolName}-${idx}`}
                            className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-1.5"
                          >
                            <div className="flex min-w-0 items-baseline gap-2">
                              <span className="font-mono text-ink-3 tabular-nums">
                                {String(st.step).padStart(2, "0")}
                              </span>
                              <span className="font-medium text-ink">
                                {formatTraceStepName(st.toolName, isZh)}
                              </span>
                              <span className="text-ink-2">{st.outputSummary}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Structured Option A vs Option B Decision Matrix */}
        {isDecisionMatrix && (
          <div className="mt-5 border-t border-rule pt-4">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-body font-semibold text-ink">
                {t("方案对比矩阵 · 请选择要生效的约定", "Decision Matrix · Select Contract Option")}
              </span>
              <span className="text-caption text-ink-3">
                {t("采纳后可同步写入 Team Lore", "Ratified choice syncs to Team Lore")}
              </span>
            </div>

            <div className="grid grid-cols-1 divide-y divide-rule overflow-hidden rounded-card border border-rule bg-surface sm:grid-cols-2 sm:divide-x sm:divide-y-0">
              {decisionOptions.map((opt, idx) => {
                const isSelected = selectedOption?.optionId === opt.optionId;
                const optionNum = String(idx + 1).padStart(2, "0");
                const proposerAgent = primaryAgentOfMember(opt.proposedByMemberId);
                return (
                  <div
                    key={opt.optionId}
                    role="radio"
                    aria-checked={isSelected}
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedOptionId(opt.optionId);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === " " || e.key === "Enter") {
                        e.preventDefault();
                        setSelectedOptionId(opt.optionId);
                      }
                    }}
                    className={`relative flex cursor-pointer flex-col justify-between p-4 transition-colors ${
                      isSelected ? "bg-accent-soft/25" : "bg-surface hover:bg-paper/60"
                    }`}
                  >
                    {/* Crisp 2px top active highlight bar on selected option */}
                    {isSelected && (
                      <span
                        aria-hidden
                        className="absolute inset-x-0 top-0 h-0.5 bg-accent"
                      />
                    )}

                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`font-mono text-caption font-semibold tabular-nums ${
                              isSelected ? "text-accent" : "text-ink-3"
                            }`}
                          >
                            OPTION {optionNum}
                          </span>
                          {idx === 0 && (
                            <span className="rounded-tag bg-accent-soft px-1.5 py-0.5 text-caption font-medium text-accent">
                              {t("优先建议", "Recommended")}
                            </span>
                          )}
                        </div>
                        {/* Tactile radio ring */}
                        <span
                          aria-hidden
                          className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                            isSelected
                              ? "border-ink bg-ink"
                              : "border-rule-strong bg-surface"
                          }`}
                        >
                          {isSelected && (
                            <span className="h-1.5 w-1.5 rounded-full bg-ink-fg" />
                          )}
                        </span>
                      </div>

                      <div>
                        <div className="text-section font-semibold leading-snug text-ink">
                          {opt.label}
                        </div>
                        <p className="mt-1 text-caption leading-relaxed text-ink-2">
                          {opt.summary}
                        </p>
                      </div>

                      {/* Hairline comparison rows */}
                      <dl className="divide-y divide-rule/70 border-t border-rule/70 text-caption">
                        <div className="grid grid-cols-[64px_1fr] gap-2 py-1.5">
                          <dt className="text-ink-3">{t("提议方", "Proposer")}</dt>
                          <dd className="flex items-center gap-1.5 text-ink">
                            <AgentBrandIcon
                              kind={proposerAgent?.kind ?? opt.proposedByAgentName}
                              className="h-3.5 w-3.5 shrink-0"
                            />
                            <span className="truncate font-medium">
                              {memberName(opt.proposedByMemberId)} · {opt.proposedByAgentName}
                            </span>
                          </dd>
                        </div>

                        {opt.affectedFiles.length > 0 && (
                          <div className="grid grid-cols-[64px_1fr] gap-2 py-1.5">
                            <dt className="text-ink-3">{t("改动范围", "Files")}</dt>
                            <dd className="truncate font-mono text-ink">
                              {opt.affectedFiles.join(", ")}
                            </dd>
                          </div>
                        )}

                        {opt.hardConstraints.length > 0 && (
                          <div className="grid grid-cols-[64px_1fr] gap-2 py-1.5">
                            <dt className="text-ink-3">{t("硬约束", "Guard")}</dt>
                            <dd className="text-wait">{opt.hardConstraints.join("；")}</dd>
                          </div>
                        )}

                        {opt.tradeoffs.length > 0 && (
                          <div className="grid grid-cols-[64px_1fr] gap-2 py-1.5">
                            <dt className="text-ink-3">{t("权衡代价", "Tradeoff")}</dt>
                            <dd className="text-ink-2">{opt.tradeoffs.join("；")}</dd>
                          </div>
                        )}
                      </dl>

                      {opt.contract && opt.contract.items.length > 0 && (
                        <div className="rounded-tag border border-rule bg-paper px-2.5 py-2 font-mono text-caption text-ink">
                          {opt.contract.items.slice(0, 3).map((line, i) => (
                            <div key={i} className="truncate">
                              · {line}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {!isStage && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleChooseDecisionOption(opt.optionId, opt.label);
                        }}
                        className={`mt-3 w-full rounded-btn px-2.5 py-1.5 text-caption font-medium transition-colors disabled:opacity-50 ${
                          isSelected
                            ? "bg-accent text-accent-fg hover:bg-accent-hover"
                            : "border border-rule bg-paper text-ink hover:bg-sunken"
                        }`}
                      >
                        {t(`拍板采用 ${opt.label}`, `Select ${opt.label}`)}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {affectedFilesSummary.length > 0 && (
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-caption text-ink-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span>{t("涉及文件：", "Affected files:")}</span>
                  {affectedFilesSummary.slice(0, 3).map((file) => (
                    <code
                      key={file}
                      className="rounded-tag border border-rule bg-paper px-1.5 py-0.5 font-mono text-ink"
                    >
                      {file}
                    </code>
                  ))}
                </div>
                <span>{t("裁决生效后自动解除防撞预警", "Collision alert clears on ratification")}</span>
              </div>
            )}
          </div>
        )}

        {/* Negotiated Consensus Contract Summary */}
        {isConsensus && proposal.actionPayload.consensusContract && (
          <div className="mt-5 border-t border-rule pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-body font-semibold text-ink">
                {proposal.actionPayload.consensusContract.title}
              </span>
              {proposal.actionPayload.consensusContract.contractHash && (
                <span className="rounded-tag border border-rule bg-paper px-1.5 py-0.5 font-mono text-caption text-ink-3 tabular-nums">
                  HASH {proposal.actionPayload.consensusContract.contractHash}
                </span>
              )}
            </div>
            <ul className="mt-2.5 divide-y divide-rule/70 border border-rule bg-paper text-body text-ink">
              {proposal.actionPayload.consensusContract.items.map((item, idx) => (
                <li key={idx} className="flex items-start gap-2.5 px-3 py-2">
                  <span className="font-mono text-caption text-ink-3 tabular-nums">
                    {String(idx + 1).padStart(2, "0")}
                  </span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
            {proposal.actionPayload.consensusContract.compatibilityNote && (
              <div className="mt-2 text-caption text-ink-2">
                {t("兼容方案：", "Compatibility: ")}
                {proposal.actionPayload.consensusContract.compatibilityNote}
              </div>
            )}
          </div>
        )}

        {/* Evidence Quotes (Hairline-divided, zero nested card walls) */}
        {proposal.evidence.length > 0 && (
          <div className="mt-4 border-t border-rule pt-3.5 text-caption">
            <div className="mb-1.5 font-mono text-ink-3">
              {t("原文依据 · GROUNDED EVIDENCE", "GROUNDED EVIDENCE")}
            </div>
            <div className="divide-y divide-rule/70 border border-rule bg-paper">
              {proposal.evidence.slice(0, 3).map((ev, idx) => (
                <div key={`${ev.sourceId}-${idx}`} className="px-3 py-2">
                  {ev.label && <div className="mb-0.5 text-ink-3">{ev.label}</div>}
                  <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-caption text-ink">
                    {ev.quote}
                  </pre>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Proposed steering preview for current member (Consent-First) */}
        {mySteeringTargets.length > 0 && (
          <div className="mt-4 border-t border-rule pt-3.5 text-caption">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                <ShieldCheck className="h-3.5 w-3.5 text-done" />
                {t(
                  "待你确认发给个人 AI 的调整指令",
                  "Steering directive awaiting your approval",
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
            <div className="space-y-2">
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
                      className="w-full rounded-btn border border-rule bg-paper px-2.5 py-1.5 text-body text-ink focus:border-ink focus:outline-none"
                    />
                  ) : (
                    <div className="rounded-btn border border-rule bg-paper px-3 py-2 text-body text-ink">
                      {editedBodies[target.targetNodeId] ?? target.suggestedSteeringBody}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Consent-First notice when targets belong to teammates */}
        {mySteeringTargets.length === 0 && otherSteeringTargets.length > 0 && (
          <div className="mt-4 border-t border-rule pt-3 text-caption text-ink-2">
            {t(
              `需要对方本人确认：此建议面向 ${otherSteeringTargets
                .map((o) => memberName(o.targetMemberId))
                .join("、")} 的个人 AI，协作助手不会越权代发指令；可发表公开评论提醒对齐。`,
              `Owner approval required: targets ${otherSteeringTargets
                .map((o) => memberName(o.targetMemberId))
                .join(", ")}'s personal AI. Post a public comment to align.`,
            )}
          </div>
        )}

        {/* Optional inline alignment comment box */}
        {showCommentEditor && (
          <div className="mt-4 space-y-2 border-t border-rule pt-3.5">
            <textarea
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              rows={2}
              className="w-full rounded-btn border border-rule bg-paper px-3 py-2 text-body text-ink focus:border-ink focus:bg-surface focus:outline-none"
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
      </div>

      {/* Pinned Dark-Carbon Ratification Bar (Stage Mode) OR Compact Action Footer (Card Mode) */}
      {isStage ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-t px-6 py-4 sm:px-7"
          style={{
            backgroundColor: "var(--vault-bg)",
            borderColor: "var(--vault-border)",
            color: "var(--vault-ink)",
          }}
        >
          <div className="min-w-0 space-y-1">
            <div
              className="font-mono text-caption"
              style={{ color: "var(--vault-ink-2)" }}
            >
              {isDecisionMatrix || isConsensus
                ? "RATIFY CONTRACT · TEAM LORE"
                : "CONSENT GATE · PERSONAL AI"}
            </div>
            {isDecisionMatrix || isConsensus ? (
              <label className="inline-flex cursor-pointer items-center gap-2 text-caption">
                <input
                  type="checkbox"
                  checked={saveToLore}
                  onChange={(e) => setSaveToLore(e.target.checked)}
                  className="accent-accent"
                />
                <span>
                  {t(
                    "同步写入 Team Lore，自动对齐双方个人 Agent",
                    "Ratify into Team Lore & sync personal Agents",
                  )}
                </span>
              </label>
            ) : (
              <div className="text-caption" style={{ color: "var(--vault-ink-2)" }}>
                {t("未经本人确认，个人 AI 不会自动执行调整", "Your Agent only acts after your approval")}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canRequestDeepReview && (
              <button
                type="button"
                disabled={busy || requestingReview}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleRequestMyAgentReview();
                }}
                className="inline-flex items-center gap-1.5 rounded-btn border px-2.5 py-1.5 text-caption font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                style={{
                  borderColor: "var(--vault-border)",
                  color: "var(--vault-ink)",
                }}
              >
                <Cpu className="h-3.5 w-3.5" />
                {requestingReview
                  ? t("派发中…", "Queueing…")
                  : t("本机 AI 复核", "Local Check")}
              </button>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                setShowCommentEditor((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 rounded-btn border px-2.5 py-1.5 text-caption font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
              style={{
                borderColor: "var(--vault-border)",
                color: "var(--vault-ink)",
              }}
            >
              <MessageSquare className="h-3.5 w-3.5" />
              {t("发评论对齐", "Comment")}
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                void handleDismiss();
              }}
              className="inline-flex items-center gap-1 rounded-btn border px-2.5 py-1.5 text-caption transition-opacity hover:opacity-90 disabled:opacity-50"
              style={{
                borderColor: "var(--vault-border)",
                color: "var(--vault-ink-2)",
              }}
            >
              <X className="h-3.5 w-3.5" />
              {t("忽略", "Dismiss")}
            </button>

            {isDecisionMatrix && selectedOption ? (
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleChooseDecisionOption(
                    selectedOption.optionId,
                    selectedOption.label,
                  );
                }}
                className="inline-flex items-center gap-2 rounded-btn bg-accent px-3.5 py-1.5 text-caption font-semibold text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-50"
              >
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-tag bg-black/20 px-1 font-mono text-caption leading-none">
                  ↵
                </span>
                <span>
                  {busy
                    ? t("生效中…", "Applying…")
                    : saveToLore
                      ? t(`采纳 ${selectedOption.label} 并写入团队记忆`, `Ratify ${selectedOption.label} to Lore`)
                      : t(`拍板采用 ${selectedOption.label}`, `Select ${selectedOption.label}`)}
                </span>
              </button>
            ) : mySteeringTargets.length > 0 ? (
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleAcceptMySteerings(editing);
                }}
                className="inline-flex items-center gap-2 rounded-btn bg-accent px-3.5 py-1.5 text-caption font-semibold text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-50"
              >
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-tag bg-black/20 px-1 font-mono text-caption leading-none">
                  ↵
                </span>
                <span>
                  {busy
                    ? t("处理中…", "Sending…")
                    : editing
                      ? t("保存并发给我的 AI", "Save & Send to My AI")
                      : isConsensus && saveToLore
                        ? t("签字生效并写入团队记忆", "Ratify & Save to Lore")
                        : t("确认并发给我的 AI", "Approve & Send to My AI")}
                </span>
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule bg-paper/60 px-4 py-2.5">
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
                className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-accent hover:border-ink disabled:opacity-50"
              >
                <Cpu className="h-3.5 w-3.5" />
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
              className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink-2 hover:text-ink disabled:opacity-50"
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
              className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption text-ink-3 hover:text-ink disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
              {t("忽略", "Dismiss")}
            </button>
          </div>

          {!showStepper && (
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
          )}
        </div>
      )}
    </div>
  );
}

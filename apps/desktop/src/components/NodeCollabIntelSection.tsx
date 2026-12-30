import { Continuation } from "./delivery/Continuation";
import {
  AlertTriangle,
  Check,
  Clock,
  Lock,
  Plus,
  Radio,
  Send,
  Unlock,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { rossyApi } from "../api";
import { useI18n } from "../i18n";
import type {
  AgentSession,
  AgentSessionState,
  CoordinatorProposal,
  EnrichedWorkNode,
  FileLease,
  ProjectSnapshot,
  SteeringDirective,
} from "../types";
import { DyadBadge } from "./DyadBadge";
import { CoordinatorProposalCard } from "./shared/CoordinatorProposalCard";

const SESSION_STATE_META: Record<
  AgentSessionState,
  { zh: string; en: string; dotClass: string; badgeClass: string }
> = {
  active: {
    zh: "执行中",
    en: "Active",
    dotClass: "bg-done animate-pulse",
    badgeClass: "bg-done-soft text-done",
  },
  pending: {
    zh: "排队中",
    en: "Pending",
    dotClass: "bg-ink-3",
    badgeClass: "bg-sunken text-ink-2",
  },
  awaiting_input: {
    zh: "等待输入",
    en: "Awaiting Input",
    dotClass: "bg-wait animate-pulse",
    badgeClass: "bg-wait-soft text-wait",
  },
  error: {
    zh: "异常中断",
    en: "Error",
    dotClass: "bg-collide",
    badgeClass: "bg-collide-soft text-collide",
  },
  complete: {
    zh: "已完成",
    en: "Complete",
    dotClass: "bg-done",
    badgeClass: "bg-sunken text-ink-2",
  },
  stale: {
    zh: "心跳超时",
    en: "Stale",
    dotClass: "bg-wait",
    badgeClass: "bg-wait-soft text-wait",
  },
};

function remainingMinutesLabel(expiresAt: string): string {
  const diffMs = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "已到期";
  const mins = Math.ceil(diffMs / 60_000);
  if (mins >= 60) return `剩余 ${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `剩余 ${mins}m`;
}

export function NodeCollabIntelSection({
  snapshot,
  node,
  currentMemberId,
  onRefresh,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  node: EnrichedWorkNode;
  currentMemberId: string;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const { t } = useI18n();
  const [steeringBody, setSteeringBody] = useState("");
  const [steeringUrgent, setSteeringUrgent] = useState(true);
  const [planNote, setPlanNote] = useState("");
  const [showLeaseForm, setShowLeaseForm] = useState(false);
  const [leasePatternsInput, setLeasePatternsInput] = useState("");
  const [leaseReason, setLeaseReason] = useState("");
  const [leaseTtl, setLeaseTtl] = useState(30);
  const [busy, setBusy] = useState(false);

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const agentOf = (id?: string) => snapshot.agents.find((a) => a.id === id);

  const nodeSessions = useMemo<AgentSession[]>(
    () => (snapshot.agentSessions ?? []).filter((s) => s.nodeId === node.id),
    [snapshot.agentSessions, node.id],
  );

  const nodeSteerings = useMemo<SteeringDirective[]>(
    () => (snapshot.steeringDirectives ?? []).filter((d) => d.nodeId === node.id).slice(0, 8),
    [snapshot.steeringDirectives, node.id],
  );

  const nodeLeases = useMemo<FileLease[]>(
    () => (snapshot.fileLeases ?? []).filter((l) => l.nodeId === node.id),
    [snapshot.fileLeases, node.id],
  );

  const otherLeases = useMemo<FileLease[]>(
    () => (snapshot.fileLeases ?? []).filter((l) => l.nodeId !== node.id),
    [snapshot.fileLeases, node.id],
  );

  const nodeCoordinatorProposals = useMemo<CoordinatorProposal[]>(
    () =>
      (snapshot.coordinatorProposals ?? []).filter(
        (p) => p.status === "pending" && p.relatedNodeIds.includes(node.id),
      ),
    [snapshot.coordinatorProposals, node.id],
  );

  async function handleSendSteering() {
    if (!steeringBody.trim()) return;
    setBusy(true);
    try {
      await rossyApi.createSteeringDirective(node.id, {
        body: steeringBody.trim(),
        priority: steeringUrgent ? "urgent" : "normal",
      });
      setSteeringBody("");
      onToast(
        t(
          "已发出中途纠偏指令，对方 Agent 将在下一次工具调用或 Hook 中立即收到",
          "Mid-flight steering queued for the Agent's next tool call or Hook",
        ),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleReviewPlan(sessionId: string, decision: "approved" | "changes_requested") {
    setBusy(true);
    try {
      await rossyApi.reviewAgentSessionPlan(node.id, {
        sessionId,
        decision,
        ...(planNote.trim() ? { note: planNote.trim() } : {}),
      });
      setPlanNote("");
      onToast(
        decision === "approved"
          ? t("已批准执行方案并通知 Agent 继续推进", "Plan approved and signaled to Agent")
          : t("已退回方案并下发紧急中途纠偏指令", "Requested plan changes via urgent steering"),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDismissSteering(id: string) {
    setBusy(true);
    try {
      await rossyApi.dismissSteeringDirective(id);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleReserveFiles() {
    const patterns = leasePatternsInput
      .split(/[,;\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (patterns.length === 0) {
      onToast(t("请至少填写一个文件路径或 Glob", "Enter at least one file path or glob"));
      return;
    }
    setBusy(true);
    try {
      const res = await rossyApi.reserveFiles(node.id, {
        patterns,
        reason: leaseReason.trim() || node.title,
        ttlMinutes: leaseTtl,
      });
      setLeasePatternsInput("");
      setLeaseReason("");
      setShowLeaseForm(false);
      onToast(res.advisory);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleReleaseLease(leaseId: string) {
    setBusy(true);
    try {
      await rossyApi.releaseFileLease(leaseId);
      onToast(t("已释放文件租约", "File lease released"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="divide-y divide-rule">
      {/* 1. Pending Built-in Coordinator (Steward) Proposals for this Node */}
      {nodeCoordinatorProposals.length > 0 && (
        <div className="space-y-2.5 pb-4">
          {nodeCoordinatorProposals.map((proposal) => (
            <CoordinatorProposalCard
              key={proposal.id}
              proposal={proposal}
              snapshot={snapshot}
              currentMemberId={currentMemberId}
              compact
              onRefresh={onRefresh}
              onToast={onToast}
            />
          ))}
        </div>
      )}

      {/* 2. Live Agent Sessions & Mid-Flight Steering (flat hairline block) */}
      <div className={nodeCoordinatorProposals.length > 0 ? "py-4" : "pb-4"}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-section font-semibold text-ink">
            <Radio className="h-3.5 w-3.5 text-accent" />
            <span>{t("Agent 实时会话与中途纠偏", "Live Agent Session & Steering")}</span>
          </div>
          {nodeSessions.length > 0 && (
            <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-caption text-ink-2 tabular-nums">
              {nodeSessions.length}
            </span>
          )}
        </div>

        {nodeSessions.length > 0 ? (
          <div className="mt-2.5 divide-y divide-rule border-t border-rule">
            {nodeSessions.map((sess) => {
              const meta = SESSION_STATE_META[sess.state] ?? SESSION_STATE_META.active;
              const matchedAgent = agentOf(sess.agentId);
              return (
                <div key={sess.id} className="space-y-2 py-2.5 text-caption">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <DyadBadge
                      memberId={sess.memberId}
                      memberName={memberName(sess.memberId)}
                      agent={matchedAgent ?? null}
                      agentName={sess.agentName ?? matchedAgent?.name ?? sess.agentId}
                      active={sess.state === "active"}
                      size="xs"
                      showLabel
                    />
                    <span
                      className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 font-medium ${meta.badgeClass}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                      {t(meta.zh, meta.en)}
                    </span>
                  </div>
                  {sess.memberId === currentMemberId && sess.state !== "complete" && <Continuation
                    key={sess.id} session={sess} snapshot={snapshot} onRefresh={onRefresh} onToast={onToast} />}
                  {sess.memberId !== currentMemberId && sess.blockerReason && <p className="rd-muted">{sess.blockerReason}</p>}
                  {sess.currentStep && (
                    <div className="text-body text-ink-2">{sess.currentStep}</div>
                  )}
                  {sess.planSummary && (
                    <div className="space-y-2 border-y border-rule bg-paper/70 px-2.5 py-2">
                      <div className="flex items-center justify-between gap-2 font-medium text-ink">
                        <span>{t("预执行方案 (Plan)", "Proposed Plan")}</span>
                        <span
                          className={`font-mono ${
                            sess.planStatus === "approved"
                              ? "text-done"
                              : sess.planStatus === "changes_requested"
                                ? "text-collide"
                                : "text-wait"
                          }`}
                        >
                          {sess.planStatus === "approved"
                            ? t("已批准", "Approved")
                            : sess.planStatus === "changes_requested"
                              ? t("要求修改", "Changes Requested")
                              : t("待确认", "Pending Review")}
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap text-body text-ink-2">
                        {sess.planSummary}
                      </p>
                      {sess.plannedFiles.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {sess.plannedFiles.map((f) => (
                            <span
                              key={f}
                              className="rounded-tag border border-rule bg-surface px-1.5 py-0.5 font-mono text-ink-2"
                            >
                              {f}
                            </span>
                          ))}
                        </div>
                      )}
                      {sess.planStatus === "proposed" && (
                        <div className="space-y-1.5 pt-1">
                          <input
                            type="text"
                            value={planNote}
                            onChange={(e) => setPlanNote(e.target.value)}
                            placeholder={t(
                              "可选批注（批准附注或修改意见）...",
                              "Optional approval or revision note...",
                            )}
                            className="h-7 w-full rounded-btn border border-rule bg-surface px-2 text-caption text-ink outline-none focus:border-ink"
                          />
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleReviewPlan(sess.id, "approved")}
                              className="inline-flex h-7 items-center gap-1 rounded-btn bg-ink px-2.5 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                            >
                              <Check className="h-3 w-3" />
                              {t("批准执行", "Approve Plan")}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleReviewPlan(sess.id, "changes_requested")}
                              className="inline-flex h-7 items-center gap-1 rounded-btn border border-wait/40 bg-wait-soft px-2.5 font-medium text-wait hover:opacity-90 disabled:opacity-50"
                            >
                              <AlertTriangle className="h-3 w-3" />
                              {t("要求调整", "Request Changes")}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="mt-1.5 text-caption leading-relaxed text-ink-3">
            {t(
              "Agent 调用 rossy_update_agent_session 后将在此实时展示执行步骤与方案；也可直接下发中途纠偏指令。",
              "Live execution steps appear here when an Agent reports session state. You can queue mid-flight steering anytime.",
            )}
          </p>
        )}

        {/* Mid-flight steering composer */}
        <div className="mt-3 space-y-1.5">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={steeringBody}
              onChange={(e) => setSteeringBody(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendSteering();
                }
              }}
              placeholder={t(
                "中途纠偏指令（如：字段刚改成 tokenHash，请先别动旧测试）",
                "Send mid-flight steering directive to running Agent...",
              )}
              className="h-8 flex-1 rounded-btn border border-rule bg-paper px-2.5 text-caption text-ink outline-none focus:border-ink focus:bg-surface"
            />
            <button
              type="button"
              disabled={busy || !steeringBody.trim()}
              onClick={() => void handleSendSteering()}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-btn bg-ink px-2.5 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              <Send className="h-3 w-3" />
              {t("纠偏", "Steer")}
            </button>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-caption text-ink-3">
            <input
              type="checkbox"
              checked={steeringUrgent}
              onChange={(e) => setSteeringUrgent(e.target.checked)}
              className="accent-ink"
            />
            {t("标记为紧急（下一次 MCP / Hook 调用最高优先夹带）", "Mark urgent priority")}
          </label>
        </div>

        {nodeSteerings.length > 0 && (
          <div className="mt-3 divide-y divide-rule border-t border-rule">
            {nodeSteerings.map((d) => (
              <div
                key={d.id}
                className="flex items-start justify-between gap-2 py-2 text-caption"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-tag px-1.5 py-0.5 font-medium ${
                        d.status === "acknowledged"
                          ? "bg-done-soft text-done"
                          : d.status === "delivered"
                            ? "bg-accent-soft text-accent"
                            : "bg-wait-soft text-wait"
                      }`}
                    >
                      {d.status === "acknowledged"
                        ? t("Agent 已确认", "Acked")
                        : d.status === "delivered"
                          ? t("已送达 Agent", "Delivered")
                          : t("待送达", "Queued")}
                    </span>
                    {d.priority === "urgent" && (
                      <span className="font-medium text-collide">{t("紧急", "Urgent")}</span>
                    )}
                    <span className="text-ink-3">{memberName(d.authorMemberId)}</span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-body text-ink">{d.body}</p>
                  {d.quote && (
                    <div className="mt-1 rounded-tag border border-rule bg-paper px-2 py-1 font-mono text-ink-3">
                      {d.artifactVersion ? `v${d.artifactVersion} · ` : ""}
                      {d.quote}
                    </div>
                  )}
                </div>
                {(d.authorMemberId === currentMemberId || d.targetMemberId === currentMemberId) &&
                  d.status !== "acknowledged" && (
                    <button
                      type="button"
                      onClick={() => void handleDismissSteering(d.id)}
                      className="rounded-tag p-0.5 text-ink-3 hover:bg-sunken hover:text-collide"
                      title={t("撤回", "Dismiss")}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Advisory File & Glob Leases (flat hairline block) */}
      <div className="pt-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-section font-semibold text-ink">
            <Lock className="h-3.5 w-3.5 text-wait" />
            <span>{t("事前文件 / 路径租约", "Advisory File Leases")}</span>
            {nodeLeases.length > 0 && (
              <span className="rounded-tag bg-wait-soft px-1.5 py-0.5 font-mono text-caption text-wait tabular-nums">
                {nodeLeases.length}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setShowLeaseForm((v) => !v)}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink-2 hover:border-rule-strong hover:text-ink"
          >
            <Plus className="h-3 w-3" />
            {t("登记租约", "Reserve")}
          </button>
        </div>

        {showLeaseForm && (
          <div className="mt-2.5 space-y-2 border-y border-rule bg-paper/60 py-2.5 text-caption">
            <input
              type="text"
              value={leasePatternsInput}
              onChange={(e) => setLeasePatternsInput(e.target.value)}
              placeholder={t(
                "文件路径或 Glob（逗号分隔），如 apps/server/src/store.ts, packages/protocol/**",
                "File paths or globs (comma-separated)...",
              )}
              className="h-8 w-full rounded-btn border border-rule bg-surface px-2.5 font-mono text-caption text-ink outline-none focus:border-ink"
            />
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={leaseReason}
                onChange={(e) => setLeaseReason(e.target.value)}
                placeholder={t("编辑原因（如：重构鉴权哈希）", "Reason for lease...")}
                className="h-7 flex-1 rounded-btn border border-rule bg-surface px-2 text-caption text-ink outline-none focus:border-ink"
              />
              <select
                value={leaseTtl}
                onChange={(e) => setLeaseTtl(Number(e.target.value))}
                className="h-7 rounded-btn border border-rule bg-surface px-2 font-mono text-caption text-ink"
              >
                <option value={15}>15m</option>
                <option value={30}>30m</option>
                <option value={60}>60m</option>
                <option value={120}>2h</option>
              </select>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReserveFiles()}
                className="h-7 rounded-btn bg-ink px-2.5 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
              >
                {t("确认租用", "Lock")}
              </button>
            </div>
          </div>
        )}

        {nodeLeases.length === 0 ? (
          <p className="mt-1.5 text-caption text-ink-3">
            {t(
              `本节点暂无活跃文件租约${otherLeases.length > 0 ? `（项目内其他节点现有 ${otherLeases.length} 份活跃租约）` : ""}`,
              `No active file leases on this node${otherLeases.length > 0 ? ` (${otherLeases.length} active on other nodes)` : ""}`,
            )}
          </p>
        ) : (
          <div className="mt-2.5 divide-y divide-rule border-t border-rule">
            {nodeLeases.map((lease) => {
              const canRelease =
                lease.holderMemberId === currentMemberId ||
                (snapshot.project.adminMemberIds ?? []).includes(currentMemberId);
              const holderAgent =
                agentOf(lease.holderAgentId) ??
                snapshot.agents.find(
                  (a) => a.ownerMemberId === lease.holderMemberId && !a.revokedAt,
                );
              return (
                <div key={lease.id} className="space-y-1.5 py-2.5 text-caption">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <DyadBadge
                        memberId={lease.holderMemberId}
                        memberName={memberName(lease.holderMemberId)}
                        agent={holderAgent ?? null}
                        size="xs"
                        showLabel
                      />
                      <span className="inline-flex items-center gap-0.5 font-mono text-ink-3 tabular-nums">
                        <Clock className="h-3 w-3" />
                        {remainingMinutesLabel(lease.expiresAt)}
                      </span>
                    </div>
                    {canRelease && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleReleaseLease(lease.id)}
                        className="inline-flex items-center gap-1 rounded-tag border border-rule bg-surface px-1.5 py-0.5 text-ink-2 hover:border-rule-strong hover:text-ink"
                      >
                        <Unlock className="h-3 w-3" />
                        {t("释放", "Release")}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {lease.patterns.map((p) => (
                      <span
                        key={p}
                        className="rounded-tag border border-wait/35 bg-wait-soft px-1.5 py-0.5 font-mono text-wait"
                      >
                        {p}
                      </span>
                    ))}
                  </div>
                  {lease.reason && <div className="text-ink-3">{lease.reason}</div>}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

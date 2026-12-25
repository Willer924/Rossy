import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  BookOpen,
  Bot,
  Clock,
  Compass,
  Lock,
  Radio,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { rossyApi } from "../api";
import { useI18n } from "../i18n";
import type { CoordinatorHealthMetrics, ProjectEfficiencyMetrics } from "../types";

function fmtPct(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return "--";
  return `${Math.round(ratio * 100)}%`;
}

function fmtMins(mins: number | null): string {
  if (mins === null || !Number.isFinite(mins)) return "--";
  if (mins < 1) return "< 1m";
  if (mins < 60) return `${mins.toFixed(1)}m`;
  return `${(mins / 60).toFixed(1)}h`;
}

export function EfficiencyMetricsView({
  open,
  projectId,
  projectName,
  onClose,
  onJumpToNode,
}: {
  open: boolean;
  projectId: string;
  projectName: string;
  onClose: () => void;
  onJumpToNode: (nodeId: string) => void;
}) {
  const { t } = useI18n();
  const [days, setDays] = useState(30);
  const [metrics, setMetrics] = useState<ProjectEfficiencyMetrics | null>(null);
  const [stewardHealth, setStewardHealth] = useState<CoordinatorHealthMetrics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, stewardRes] = await Promise.all([
        rossyApi.getProjectEfficiencyMetrics(projectId, days),
        rossyApi.getCoordinatorHealthMetrics(projectId, Math.min(90, days)).catch(() => null),
      ]);
      setMetrics(res.metrics);
      setStewardHealth(stewardRes?.metrics ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [projectId, days]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  if (!open) return null;

  const s = metrics?.summary;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-modal border border-rule bg-paper shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-rule px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <BarChart3 className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-body font-semibold text-ink">
                {t("Agent 协作效能与返工率看板", "Agent Collaboration Efficiency & Rework")}
              </h2>
              <p className="text-caption text-ink-3">
                {projectName} · {t(`近 ${days} 天聚合指标（不暴露任何私密草稿正文）`, `Last ${days} days aggregate telemetry`)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-btn border border-rule bg-surface p-0.5 text-caption">
              {[7, 30, 90].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDays(d)}
                  className={`rounded-tag px-2 py-0.5 font-medium ${
                    days === d ? "bg-ink text-ink-fg" : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {d}d
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="flex h-8 w-8 items-center justify-center rounded-btn border border-rule bg-surface text-ink-2 hover:text-ink disabled:opacity-50"
              title={t("刷新", "Refresh")}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-btn border border-rule bg-surface text-ink-2 hover:text-ink"
              aria-label={t("关闭", "Close")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {error && (
            <div className="rounded-card border border-collide bg-collide-soft p-3 text-caption text-collide">
              {error}
            </div>
          )}

          {s && (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <div className="rounded-card border border-rule bg-surface p-3.5">
                  <div className="flex items-center gap-1.5 text-caption text-ink-3">
                    <ShieldCheck className="h-3.5 w-3.5 text-done" />
                    {t("Agent 一次通过率", "First-Pass Approval")}
                  </div>
                  <div className="mt-1.5 font-mono text-2xl font-semibold text-ink">
                    {fmtPct(s.firstPassApprovalRate)}
                  </div>
                  <div className="mt-1 text-caption text-ink-3">
                    {t(
                      `直接批准 ${s.approvedUnedited} / 总草稿 ${s.totalDrafts}`,
                      `${s.approvedUnedited} approved unedited / ${s.totalDrafts} drafts`,
                    )}
                  </div>
                </div>

                <div className="rounded-card border border-rule bg-surface p-3.5">
                  <div className="flex items-center gap-1.5 text-caption text-ink-3">
                    <AlertTriangle className="h-3.5 w-3.5 text-wait" />
                    {t("人类改写 / 打回率", "Rework / Edit Rate")}
                  </div>
                  <div className="mt-1.5 font-mono text-2xl font-semibold text-ink">
                    {fmtPct(s.reworkRate)}
                  </div>
                  <div className="mt-1 text-caption text-ink-3">
                    {t(
                      `改写 ${s.editedAndSent} · 丢弃/过期 ${s.dismissedOrStale}`,
                      `${s.editedAndSent} edited · ${s.dismissedOrStale} dismissed`,
                    )}
                  </div>
                </div>

                <div className="rounded-card border border-rule bg-surface p-3.5">
                  <div className="flex items-center gap-1.5 text-caption text-ink-3">
                    <Activity className="h-3.5 w-3.5 text-accent" />
                    {t("L3 自动流转占比", "L3 Autonomous Share")}
                  </div>
                  <div className="mt-1.5 font-mono text-2xl font-semibold text-ink">
                    {fmtPct(s.l3AutonomousRatio)}
                  </div>
                  <div className="mt-1 text-caption text-ink-3">
                    {t(
                      `L3 直发 ${s.l3AutoPublishedCount} · L2 预检 ${s.l2PreflightCount}`,
                      `${s.l3AutoPublishedCount} L3 · ${s.l2PreflightCount} L2`,
                    )}
                  </div>
                </div>

                <div className="rounded-card border border-rule bg-surface p-3.5">
                  <div className="flex items-center gap-1.5 text-caption text-ink-3">
                    <Clock className="h-3.5 w-3.5 text-ink-2" />
                    {t("交接中位响应耗时", "Median Handoff Time")}
                  </div>
                  <div className="mt-1.5 font-mono text-2xl font-semibold text-ink">
                    {fmtMins(s.medianHandoffAgentReadMinutes ?? s.medianHandoffConsentMinutes)}
                  </div>
                  <div className="mt-1 text-caption text-ink-3">
                    {t(
                      `本人同意 ${fmtMins(s.medianHandoffConsentMinutes)} · Agent 读取 ${fmtMins(s.medianHandoffAgentReadMinutes)}`,
                      `Consent ${fmtMins(s.medianHandoffConsentMinutes)} · Read ${fmtMins(s.medianHandoffAgentReadMinutes)}`,
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 rounded-card border border-rule bg-surface p-3 text-caption md:grid-cols-4">
                <div className="flex items-center gap-2">
                  <Bot className="h-3.5 w-3.5 text-ink-3" />
                  <span className="text-ink-3">{t("MCP 工具调用", "MCP Calls")}</span>
                  <span className="ml-auto font-mono font-semibold text-ink">{s.totalMcpCalls}</span>
                </div>
                <div className="flex items-center gap-2">
                  <Radio className="h-3.5 w-3.5 text-accent" />
                  <span className="text-ink-3">{t("中途纠偏回执", "Steering Acked")}</span>
                  <span className="ml-auto font-mono font-semibold text-ink">
                    {s.steeringAcknowledged}/{s.steeringTotal}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Lock className="h-3.5 w-3.5 text-wait" />
                  <span className="text-ink-3">{t("租约防撞预警", "Lease Warnings")}</span>
                  <span className="ml-auto font-mono font-semibold text-ink">
                    {s.leaseConflictsPrevented} ({s.activeLeasesCount} {t("活跃", "live")})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <BookOpen className="h-3.5 w-3.5 text-done" />
                  <span className="text-ink-3">{t("生效团队约定", "Active Lore")}</span>
                  <span className="ml-auto font-mono font-semibold text-ink">{s.activeLoreCount}</span>
                </div>
              </div>

              <div className="rounded-card border border-rule bg-surface">
                <div className="border-b border-rule px-4 py-2.5 text-body font-semibold text-ink">
                  {t("异构 Agent 协同表现对比", "Heterogeneous Agent Breakdown")}
                </div>
                {metrics.byAgent.length === 0 ? (
                  <div className="p-5 text-center text-caption text-ink-3">
                    {t("当前窗口内暂无 Agent 协作记录", "No Agent activity in this window")}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-caption">
                      <thead className="border-b border-rule bg-paper text-ink-3">
                        <tr>
                          <th className="px-4 py-2 font-medium">{t("Agent / 负责人", "Agent / Owner")}</th>
                          <th className="px-3 py-2 font-medium">{t("类型", "Kind")}</th>
                          <th className="px-3 py-2 font-medium">{t("一次通过率", "1st-Pass")}</th>
                          <th className="px-3 py-2 font-medium">{t("返工率", "Rework")}</th>
                          <th className="px-3 py-2 font-medium">{t("L3 直发", "L3 Auto")}</th>
                          <th className="px-3 py-2 font-medium">{t("MCP 调用", "MCP")}</th>
                          <th className="px-3 py-2 font-medium">{t("纠偏 / 租约", "Steer / Lease")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-rule">
                        {metrics.byAgent.map((ag) => (
                          <tr key={ag.agentId} className="hover:bg-sunken/50">
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-ink">{ag.agentName}</div>
                              <div className="text-caption text-ink-3">{ag.ownerName}</div>
                            </td>
                            <td className="px-3 py-2.5 font-mono text-ink-2">{ag.agentKind}</td>
                            <td className="px-3 py-2.5 font-mono font-medium text-done">
                              {fmtPct(ag.firstPassApprovalRate)}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-wait">
                              {fmtPct(ag.reworkRate)}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-ink">{ag.autoPublishedReplies}</td>
                            <td className="px-3 py-2.5 font-mono text-ink">{ag.mcpCalls}</td>
                            <td className="px-3 py-2.5 font-mono text-ink-2">
                              {ag.steeringReceived} / {ag.activeLeases}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="rounded-card border border-rule bg-surface">
                <div className="border-b border-rule px-4 py-2.5 text-body font-semibold text-ink">
                  {t("高频返工 / 纠偏 / 阻塞节点排行", "Top Rework & Bottleneck Nodes")}
                </div>
                {metrics.bottleneckNodes.length === 0 ? (
                  <div className="p-5 text-center text-caption text-ink-3">
                    {t("暂无返工或阻塞瓶颈节点，协作流转顺畅", "No rework or blocker bottlenecks detected")}
                  </div>
                ) : (
                  <div className="divide-y divide-rule">
                    {metrics.bottleneckNodes.map((n) => (
                      <div
                        key={n.nodeId}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 text-caption hover:bg-sunken/50"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-ink">{n.title}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-ink-3">
                            <span>{t(`返工 ${n.reworkCount} 次`, `${n.reworkCount} rework`)}</span>
                            <span>·</span>
                            <span>{t(`中途纠偏 ${n.steeringCount} 条`, `${n.steeringCount} steering`)}</span>
                            <span>·</span>
                            <span>{t(`阻塞请求 ${n.blockedRequests} 个`, `${n.blockedRequests} blockers`)}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onJumpToNode(n.nodeId);
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-paper px-2.5 py-1 font-medium text-ink-2 hover:border-rule-strong hover:text-ink"
                        >
                          {t("定位节点", "Locate")}
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {stewardHealth && (
                <div className="rounded-card border border-rule bg-surface p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-body font-semibold text-ink">
                      <Compass className="h-4 w-4 text-accent" />
                      {t("协作助手运行情况", "Collab Assistant Overview")}
                    </div>
                    <span className="text-caption text-ink-3">
                      {t(
                        `今日已发提醒 ${stewardHealth.todayCardsUsed} / ${stewardHealth.maxCardsPerDay} 条`,
                        `Today ${stewardHealth.todayCardsUsed} / ${stewardHealth.maxCardsPerDay} alerts`,
                      )}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div className="rounded-btn border border-rule bg-paper px-3 py-2">
                      <div className="text-caption text-ink-3">
                        {t("检查次数 / 过滤率", "Checks / Filtered Quietly")}
                      </div>
                      <div className="mt-0.5 font-mono text-body font-semibold text-ink">
                        {stewardHealth.totalRuns} · {fmtPct(stewardHealth.noopRate)}
                      </div>
                    </div>
                    <div className="rounded-btn border border-rule bg-paper px-3 py-2">
                      <div className="text-caption text-ink-3">
                        {t("提醒采纳率", "Acceptance Rate")}
                      </div>
                      <div className="mt-0.5 font-mono text-body font-semibold text-done">
                        {fmtPct(stewardHealth.acceptanceRate)}
                      </div>
                    </div>
                    <div className="rounded-btn border border-rule bg-paper px-3 py-2">
                      <div className="text-caption text-ink-3">
                        {t("自动过滤 / 规则兜底", "Filtered / Rule Fallback")}
                      </div>
                      <div className="mt-0.5 font-mono text-body font-semibold text-ink">
                        {stewardHealth.guardrailRejectedRuns} / {stewardHealth.rulesFallbackRuns}
                      </div>
                    </div>
                    <div className="rounded-btn border border-rule bg-paper px-3 py-2">
                      <div className="text-caption text-ink-3">
                        {t("周期 AI 用量", "AI Usage (Tokens)")}
                      </div>
                      <div className="mt-0.5 font-mono text-body font-semibold text-ink">
                        {(
                          stewardHealth.totalPromptTokens + stewardHealth.totalCompletionTokens
                        ).toLocaleString()}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

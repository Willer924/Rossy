import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  GitPullRequest,
  Loader2,
  Send,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { rossyApi } from "../api";
import { useI18n } from "../i18n";
import type { ProjectSnapshot } from "../types";
import { copyTextToClipboard } from "../utils/clipboard";
import type { AppLocale } from "../utils/i18nCore";
import {
  buildWeeklyReport,
  type WeeklyReportRangeDays,
} from "../utils/weeklyReport";
import { Dialog } from "./ui/Dialog";

export function WeeklyReportModal({
  open,
  onClose,
  snapshot,
  filteredNodeIds,
  hasActiveFilter,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  snapshot: ProjectSnapshot;
  filteredNodeIds?: Set<string>;
  hasActiveFilter: boolean;
  onToast: (msg: string) => void;
}) {
  const { locale, t } = useI18n();
  const [rangeDays, setRangeDays] = useState<WeeklyReportRangeDays>(7);
  const [reportLocale, setReportLocale] = useState<AppLocale>(locale);
  const [scopeFiltered, setScopeFiltered] = useState(false);
  const [previewTab, setPreviewTab] = useState<"visual" | "markdown">("visual");
  const [copied, setCopied] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setReportLocale(locale);
      setCopied(false);
    }
  }, [open, locale]);

  const enabledBots = useMemo(
    () => (snapshot.chatBotChannels ?? []).filter((c) => c.enabled),
    [snapshot.chatBotChannels],
  );

  const report = useMemo(
    () =>
      buildWeeklyReport({
        snapshot,
        rangeDays,
        locale: reportLocale,
        ...(scopeFiltered && hasActiveFilter && filteredNodeIds
          ? { filteredNodeIds }
          : {}),
      }),
    [snapshot, rangeDays, reportLocale, scopeFiltered, hasActiveFilter, filteredNodeIds],
  );

  const handleCopyMarkdown = async () => {
    const ok = await copyTextToClipboard(report.markdown);
    if (ok) {
      setCopied(true);
      onToast(
        t(
          "已复制 Markdown 周报，可直接粘贴到飞书文档 / Notion / Slack",
          "Copied Markdown report — paste into Notion, Slack, or GitHub",
        ),
      );
      setTimeout(() => setCopied(false), 2000);
    } else {
      onToast(t("复制失败，请切到 Markdown 原文手动复制", "Copy failed — switch to Markdown tab to copy manually"));
    }
  };

  const handleDownloadMarkdown = () => {
    try {
      const blob = new Blob([report.markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = report.fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onToast(t(`已导出 ${report.fileName}`, `Downloaded ${report.fileName}`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePushToBots = async () => {
    if (pushBusy || enabledBots.length === 0) return;
    setPushBusy(true);
    try {
      const res = await rossyApi.pushWeeklyReportToChatBots(
        snapshot.project.id,
        report.chatBotPayload,
      );
      if (res.deliveredCount > 0) {
        onToast(
          t(
            `已推送周报摘要到 ${res.deliveredCount} 个群机器人${res.failedCount > 0 ? `（${res.failedCount} 个失败）` : ""}`,
            `Pushed weekly digest to ${res.deliveredCount} chat bot(s)${res.failedCount > 0 ? ` (${res.failedCount} failed)` : ""}`,
          ),
        );
      } else {
        onToast(t("群机器人推送失败，请在项目设置检查 Webhook 配置", "Chat bot push failed — check webhook settings"));
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setPushBusy(false);
    }
  };

  const rEn = reportLocale === "en";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-3xl"
      title={t("一键导出团队 AI 进展周报", "Team & AI Weekly Progress Report")}
      subtitle={t(
        "自动汇总节点进度、GitHub PR 状态、交接文档与个人 AI 协同记录",
        "Auto-summarizes node progress, GitHub PRs, handoff docs, and personal AI activity",
      )}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="text-caption text-ink-3">
            {report.periodLabel}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {enabledBots.length > 0 && (
              <button
                type="button"
                disabled={pushBusy}
                onClick={() => void handlePushToBots()}
                data-testid="weekly-report-push-btn"
                className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-3 py-1.5 text-caption font-medium text-ink transition-colors hover:border-rule-strong hover:bg-sunken disabled:opacity-50"
              >
                {pushBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                {t(`推送群机器人 (${enabledBots.length})`, `Push to Bots (${enabledBots.length})`)}
              </button>
            )}
            <button
              type="button"
              onClick={handleDownloadMarkdown}
              data-testid="weekly-report-download-btn"
              className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-3 py-1.5 text-caption font-medium text-ink transition-colors hover:border-rule-strong hover:bg-sunken"
            >
              <Download className="h-3.5 w-3.5" />
              {t("下载 .md", "Download .md")}
            </button>
            <button
              type="button"
              onClick={() => void handleCopyMarkdown()}
              data-testid="weekly-report-copy-btn"
              className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3.5 py-1.5 text-caption font-semibold text-ink-fg transition-colors hover:bg-ink-hover"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? t("已复制 Markdown", "Copied Markdown") : t("复制 Markdown", "Copy Markdown")}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4" data-testid="weekly-report-modal-body">
        {/* Controls Row: Time Range + Language + Scope + Preview Mode */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-btn border border-rule bg-paper p-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-tag border border-rule bg-surface p-0.5 text-caption">
              {(
                [
                  { days: 7 as const, label: t("近 7 天", "7 Days") },
                  { days: 14 as const, label: t("近 14 天", "14 Days") },
                  { days: 0 as const, label: t("全部周期", "All Time") },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.days}
                  type="button"
                  onClick={() => setRangeDays(opt.days)}
                  className={`rounded-tag px-2 py-0.5 font-medium transition-colors ${
                    rangeDays === opt.days
                      ? "bg-ink text-ink-fg"
                      : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center rounded-tag border border-rule bg-surface p-0.5 text-caption">
              <button
                type="button"
                onClick={() => setReportLocale("zh")}
                className={`rounded-tag px-2 py-0.5 font-medium transition-colors ${
                  reportLocale === "zh" ? "bg-ink text-ink-fg" : "text-ink-2 hover:text-ink"
                }`}
              >
                中文周报
              </button>
              <button
                type="button"
                onClick={() => setReportLocale("en")}
                className={`rounded-tag px-2 py-0.5 font-medium transition-colors ${
                  reportLocale === "en" ? "bg-ink text-ink-fg" : "text-ink-2 hover:text-ink"
                }`}
              >
                English
              </button>
            </div>

            {hasActiveFilter && filteredNodeIds && filteredNodeIds.size > 0 && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 px-1 text-caption text-ink-2">
                <input
                  type="checkbox"
                  checked={scopeFiltered}
                  onChange={(e) => setScopeFiltered(e.target.checked)}
                  className="rounded border-rule accent-ink"
                />
                <span>
                  {t(`仅汇总当前筛选（${filteredNodeIds.size}）`, `Filtered only (${filteredNodeIds.size})`)}
                </span>
              </label>
            )}
          </div>

          <div className="inline-flex items-center rounded-tag border border-rule bg-surface p-0.5 text-caption">
            <button
              type="button"
              onClick={() => setPreviewTab("visual")}
              className={`inline-flex items-center gap-1 rounded-tag px-2 py-0.5 font-medium transition-colors ${
                previewTab === "visual" ? "bg-sunken text-ink" : "text-ink-2 hover:text-ink"
              }`}
            >
              <Sparkles className="h-3 w-3" />
              {t("结构化预览", "Visual")}
            </button>
            <button
              type="button"
              onClick={() => setPreviewTab("markdown")}
              className={`inline-flex items-center gap-1 rounded-tag px-2 py-0.5 font-medium transition-colors ${
                previewTab === "markdown" ? "bg-sunken text-ink" : "text-ink-2 hover:text-ink"
              }`}
            >
              <FileCode2 className="h-3 w-3" />
              Markdown
            </button>
          </div>
        </div>

        {previewTab === "markdown" ? (
          <pre
            data-testid="weekly-report-markdown-pre"
            className="max-h-[54vh] overflow-auto rounded-card border border-rule bg-paper p-4 font-mono text-caption leading-relaxed text-ink whitespace-pre-wrap"
          >
            {report.markdown}
          </pre>
        ) : (
          <div className="space-y-4">
            {/* Executive Summary Strip */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-card border border-rule bg-paper p-3">
                <div className="text-caption text-ink-3">
                  {rEn ? "Overall Progress" : "整体进度"}
                </div>
                <div className="mt-1 font-mono text-title font-bold text-ink">
                  {report.summary.avgProgressPct}%
                </div>
                <div className="text-caption text-ink-2">
                  {rEn
                    ? `${report.summary.completedTotal}/${report.summary.totalNodes} completed`
                    : `已完成 ${report.summary.completedTotal}/${report.summary.totalNodes}`}
                </div>
              </div>

              <div className="rounded-card border border-rule bg-paper p-3">
                <div className="text-caption text-ink-3">
                  {rEn ? "GitHub PRs" : "研发 PR"}
                </div>
                <div className="mt-1 font-mono text-title font-bold text-ink">
                  {report.summary.prTotal}
                </div>
                <div className="text-caption text-ink-2">
                  {rEn
                    ? `${report.summary.prMerged} merged · ${report.summary.prOpen} open`
                    : `${report.summary.prMerged} 已合并 · ${report.summary.prOpen} 进行中`}
                </div>
              </div>

              <div className="rounded-card border border-rule bg-paper p-3">
                <div className="text-caption text-ink-3">
                  {rEn ? "Handoff Docs & AI" : "交接文档与 AI"}
                </div>
                <div className="mt-1 font-mono text-title font-bold text-ink">
                  {report.summary.deliveredArtifactsInPeriod}
                </div>
                <div className="text-caption text-ink-2">
                  {rEn
                    ? `${report.summary.agentConsumedHandoffsInPeriod} AI handoffs`
                    : `AI 零复制签收 ${report.summary.agentConsumedHandoffsInPeriod} 次`}
                </div>
              </div>

              <div className="rounded-card border border-rule bg-paper p-3">
                <div className="text-caption text-ink-3">
                  {rEn ? "Blockers & Conflicts" : "阻塞与冲突"}
                </div>
                <div
                  className={`mt-1 font-mono text-title font-bold ${
                    report.summary.blockedCount + report.summary.conflictCount > 0
                      ? "text-collide"
                      : "text-done"
                  }`}
                >
                  {report.summary.blockedCount + report.summary.clarificationCount + report.summary.conflictCount}
                </div>
                <div className="text-caption text-ink-2">
                  {rEn
                    ? `${report.summary.blockedCount} blocked · ${report.summary.conflictCount} conflicts`
                    : `${report.summary.blockedCount} 阻塞 · ${report.summary.conflictCount} 冲突`}
                </div>
              </div>
            </div>

            {/* Completed Highlights */}
            <section className="rounded-card border border-rule bg-paper p-3.5">
              <div className="mb-2 flex items-center gap-1.5 text-body font-semibold text-ink">
                <CheckCircle2 className="h-4 w-4 text-done" />
                <span>
                  {rEn
                    ? `Completed Highlights (${report.completedItems.length})`
                    : `本周期已完成（${report.completedItems.length}）`}
                </span>
              </div>
              {report.completedItems.length === 0 ? (
                <p className="text-caption text-ink-3">
                  {rEn ? "No nodes marked completed in this window." : "本周期暂无新完成节点。"}
                </p>
              ) : (
                <ul className="space-y-1.5 text-caption">
                  {report.completedItems.map((item) => (
                    <li key={item.nodeId} className="flex flex-wrap items-center justify-between gap-2 rounded-btn bg-surface px-2.5 py-1.5">
                      <span className="font-medium text-ink">
                        [{item.priority}] {item.title}
                      </span>
                      <span className="text-ink-2">
                        {item.owners.join(", ") || (rEn ? "Unassigned" : "待认领")}
                        {item.prs.length > 0 && ` · ${item.prs.length} PR`}
                        {item.deliverableTitles.length > 0 &&
                          (rEn
                            ? ` · ${item.deliverableTitles.length} doc${item.deliverableTitles.length > 1 ? "s" : ""}`
                            : ` · ${item.deliverableTitles.length} 份文档`)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* In Progress & PRs */}
            <section className="rounded-card border border-rule bg-paper p-3.5">
              <div className="mb-2 flex items-center gap-1.5 text-body font-semibold text-ink">
                <GitPullRequest className="h-4 w-4 text-accent" />
                <span>
                  {rEn
                    ? `In Progress & GitHub PRs (${report.activeAndPrItems.length})`
                    : `进行中节点与研发 PR（${report.activeAndPrItems.length}）`}
                </span>
              </div>
              {report.activeAndPrItems.length === 0 ? (
                <p className="text-caption text-ink-3">
                  {rEn ? "No active nodes or open PRs right now." : "当前暂无进行中节点或活跃 PR。"}
                </p>
              ) : (
                <div className="space-y-2 text-caption">
                  {report.activeAndPrItems.map((item) => (
                    <div key={item.nodeId} className="space-y-1 rounded-btn bg-surface px-2.5 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-ink">
                          [{item.priority}] {item.title}
                        </span>
                        <span className="font-mono text-ink-2">
                          {item.progressPct}% · {item.owners.join(", ") || (rEn ? "Unassigned" : "待认领")}
                          {item.agentNames.length > 0 ? ` (${item.agentNames.join("/")})` : ""}
                        </span>
                      </div>
                      {item.prs.map((pr) => (
                        <div key={`${pr.repo}#${pr.number}`} className="flex flex-wrap items-center gap-1.5 text-ink-2">
                          <a
                            href={pr.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                          >
                            {pr.repo}#{pr.number} {pr.title}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                          <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-ink-3">
                            {pr.branch}
                          </span>
                          <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-medium text-ink">
                            {pr.state}
                          </span>
                        </div>
                      ))}
                      {item.branches.map((br) => (
                        <div key={`${br.repoName}:${br.branch}`} className="flex flex-wrap items-center gap-1.5 text-ink-2">
                          <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-ink-2">
                            {br.branch}
                          </span>
                          <span className="text-ink-3">{br.repoName}</span>
                          {br.testStatus !== "unknown" && (
                            <span
                              className={`rounded-tag px-1.5 py-0.5 font-medium ${
                                br.testStatus === "passing"
                                  ? "bg-done-soft text-done"
                                  : "bg-collide-soft text-collide"
                              }`}
                            >
                              {br.testStatus === "passing"
                                ? rEn
                                  ? "Tests Passing"
                                  : "测试通过"
                                : rEn
                                  ? "Tests Failing"
                                  : "测试失败"}
                            </span>
                          )}
                        </div>
                      ))}
                      {item.latestNote && (
                        <p className="text-ink-3">{item.latestNote}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Handoff Deliverables */}
            <section className="rounded-card border border-rule bg-paper p-3.5">
              <div className="mb-2 flex items-center gap-1.5 text-body font-semibold text-ink">
                <FileText className="h-4 w-4 text-ink-2" />
                <span>
                  {rEn
                    ? `Handoff Deliverables (${report.handoffDeliverables.length})`
                    : `交接文档与交付物（${report.handoffDeliverables.length}）`}
                </span>
              </div>
              {report.handoffDeliverables.length === 0 ? (
                <p className="text-caption text-ink-3">
                  {rEn ? "No handoff deliverables updated in this period." : "本周期暂无更新的交接文档。"}
                </p>
              ) : (
                <div className="space-y-1.5 text-caption">
                  {report.handoffDeliverables.map((art) => (
                    <div key={art.artifactId} className="rounded-btn bg-surface px-2.5 py-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-ink">
                          {art.title} <span className="font-mono text-ink-3">v{art.version}</span>
                        </span>
                        <span className="text-ink-3">
                          {art.nodeTitle} · {rEn ? `Ack ${art.humanAckCount} · AI ${art.agentReadCount}` : `成员已阅 ${art.humanAckCount} · AI 已直读 ${art.agentReadCount}`}
                        </span>
                      </div>
                      {art.summary && <p className="mt-0.5 text-ink-2">{art.summary}</p>}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Blockers & Conflicts */}
            {(report.blockedNodes.length > 0 || report.conflicts.length > 0) && (
              <section className="rounded-card border border-collide/35 bg-collide-soft/50 p-3.5">
                <div className="mb-2 flex items-center gap-1.5 text-body font-semibold text-collide">
                  <AlertTriangle className="h-4 w-4" />
                  <span>{rEn ? "Blockers & Conflicts" : "阻塞与冲突预警"}</span>
                </div>
                <div className="space-y-1.5 text-caption">
                  {report.blockedNodes.map((b) => (
                    <div key={b.nodeId} className="rounded-btn bg-surface px-2.5 py-1.5 text-ink">
                      <span className="font-medium">[{b.priority}] {b.title}</span>
                      <span className="mx-1.5 text-ink-3">—</span>
                      <span className="text-collide">{b.reason}</span>
                    </div>
                  ))}
                  {report.conflicts.map((c) => (
                    <div key={`${c.repoName}:${c.filePath}`} className="rounded-btn bg-surface px-2.5 py-1.5 text-ink">
                      <span className="font-mono font-medium">{c.repoName}/{c.filePath}</span>
                      <span className="ml-2 text-ink-2">{c.participants.join(" vs ")}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Team & Personal AI Activity */}
            {report.memberContributions.length > 0 && (
              <section className="rounded-card border border-rule bg-paper p-3.5">
                <div className="mb-2 flex items-center gap-1.5 text-body font-semibold text-ink">
                  <Bot className="h-4 w-4 text-done" />
                  <span>{rEn ? "Team & Personal AI Activity" : "成员与个人 AI 协同概览"}</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-caption">
                    <thead>
                      <tr className="border-b border-rule text-ink-3">
                        <th className="py-1.5 pr-3 font-medium">{rEn ? "Member" : "成员"}</th>
                        <th className="py-1.5 pr-3 font-medium">{rEn ? "Personal AI" : "个人 AI"}</th>
                        <th className="py-1.5 pr-3 font-medium">{rEn ? "Done / Assigned" : "完成 / 负责"}</th>
                        <th className="py-1.5 pr-3 font-medium">PR</th>
                        <th className="py-1.5 pr-3 font-medium">{rEn ? "Docs" : "交付物"}</th>
                        <th className="py-1.5 font-medium">{rEn ? "AI Handoffs" : "AI 签收"}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rule">
                      {report.memberContributions.map((mc) => (
                        <tr key={mc.memberId}>
                          <td className="py-1.5 pr-3 font-medium text-ink">{mc.displayName}</td>
                          <td className="py-1.5 pr-3 text-ink-2">{mc.agentLabels.join(", ") || "-"}</td>
                          <td className="py-1.5 pr-3 font-mono text-ink-2">
                            {mc.completedCount}/{mc.assignedCount}
                          </td>
                          <td className="py-1.5 pr-3 font-mono text-ink-2">{mc.prCount}</td>
                          <td className="py-1.5 pr-3 font-mono text-ink-2">{mc.deliveredArtifactCount}</td>
                          <td className="py-1.5 font-mono text-done">{mc.aiHandoffsConsumed}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

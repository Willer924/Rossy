import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  BellRing,
  Bot,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  Users,
  Webhook,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { getServerUrl, rossyApi } from "../api";
import { LanguageToggle, useI18n } from "../i18n";
import type { AdminMetricsSnapshot, AdminQuotaTestAlertResult } from "../types";
import { AgentBrandIcon } from "./BrandIcons";

const SESSION_TOKEN_KEY = "rossy_admin_metrics_session_token_v1";

const AGENT_KIND_LABELS: Record<string, { zh: string; en: string }> = {
  antigravity: { zh: "Antigravity", en: "Antigravity" },
  codex: { zh: "Codex", en: "Codex" },
  claude_code: { zh: "Claude Code", en: "Claude Code" },
  workbuddy: { zh: "WorkBuddy", en: "WorkBuddy" },
  openclaw: { zh: "OpenClaw", en: "OpenClaw" },
  langgraph: { zh: "LangGraph", en: "LangGraph" },
  custom_mcp: { zh: "自定义 MCP", en: "Custom MCP" },
};

function readSessionToken(): string {
  try {
    return sessionStorage.getItem(SESSION_TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeSessionToken(token: string): void {
  try {
    if (token) {
      sessionStorage.setItem(SESSION_TOKEN_KEY, token);
    } else {
      sessionStorage.removeItem(SESSION_TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function AdminMetricsView({ onExit }: { onExit: () => void }) {
  const { isEn, t } = useI18n();
  const [tokenInput, setTokenInput] = useState(() => readSessionToken());
  const [activeToken, setActiveToken] = useState(() => readSessionToken());
  const [showToken, setShowToken] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AdminMetricsSnapshot | null>(null);
  const [testAlertBusy, setTestAlertBusy] = useState(false);
  const [testAlertResult, setTestAlertResult] = useState<AdminQuotaTestAlertResult | null>(null);
  const [testAlertError, setTestAlertError] = useState<string | null>(null);

  const serverUrl = useMemo(() => getServerUrl(), []);

  const loadMetrics = useCallback(
    async (tok: string) => {
      const clean = tok.trim();
      if (!clean) return;
      setLoading(true);
      setError(null);
      try {
        const res = await rossyApi.fetchAdminMetrics(clean, serverUrl);
        setData(res);
        setActiveToken(clean);
        writeSessionToken(clean);
      } catch (err) {
        const status = (err as { status?: number } | null)?.status;
        if (status === 401) {
          setError(t("管理员令牌无效，请检查 ROSSY_ADMIN_METRICS_TOKEN。", "Invalid admin token. Check ROSSY_ADMIN_METRICS_TOKEN."));
        } else if (status === 404) {
          setError(
            t(
              "该服务器尚未开启运营指标接口（需在服务端环境变量配置 ROSSY_ADMIN_METRICS_TOKEN）。",
              "Admin metrics endpoint is disabled on this server (set ROSSY_ADMIN_METRICS_TOKEN).",
            ),
          );
        } else {
          setError(err instanceof Error ? err.message : String(err));
        }
        setData(null);
      } finally {
        setLoading(false);
      }
    },
    [serverUrl, t],
  );

  useEffect(() => {
    if (activeToken) {
      void loadMetrics(activeToken);
    }
  }, [activeToken, loadMetrics]);

  const handleUnlock = (e: React.FormEvent) => {
    e.preventDefault();
    void loadMetrics(tokenInput);
  };

  const handleLock = () => {
    writeSessionToken("");
    setActiveToken("");
    setTokenInput("");
    setData(null);
    setError(null);
    setTestAlertResult(null);
    setTestAlertError(null);
  };

  const handleTestAlert = async () => {
    if (!activeToken || testAlertBusy) return;
    setTestAlertBusy(true);
    setTestAlertError(null);
    try {
      const res = await rossyApi.sendAdminMetricsTestAlert(activeToken, serverUrl);
      setTestAlertResult(res);
      void loadMetrics(activeToken);
    } catch (err) {
      setTestAlertError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestAlertBusy(false);
    }
  };

  const dailySeries = data?.dailyNewWorkspaces ?? [];
  const maxDailyWorkspaces = Math.max(
    1,
    ...dailySeries.map((d) => Math.max(d.workspaces, d.signups)),
  );

  const clientRows = useMemo(() => {
    if (!data) return [];
    const totalMap = data.agentsByKind.total ?? {};
    const activeMap = data.agentsByKind.activeLast24h ?? {};
    const shareMap = data.agentsByKind.shares ?? {};
    const keys = Array.from(new Set([...Object.keys(totalMap), ...Object.keys(activeMap)]));
    const totalAgents =
      data.agentsByKind.totalAgents ??
      keys.reduce((sum, k) => sum + Number(totalMap[k] ?? 0), 0);
    return keys
      .map((kind) => {
        const total = Number(totalMap[kind] ?? 0);
        const active24h = Number(activeMap[kind] ?? 0);
        const share =
          typeof shareMap[kind] === "number"
            ? shareMap[kind]
            : totalAgents > 0
              ? Math.round((total / totalAgents) * 1000) / 10
              : 0;
        return { kind, total, active24h, share };
      })
      .sort((a, b) => b.total - a.total || a.kind.localeCompare(b.kind));
  }, [data]);

  return (
    <div
      data-testid="admin-metrics-view"
      className="min-h-screen w-full overflow-y-auto bg-paper text-ink"
    >
      <header className="sticky top-0 z-20 border-b border-rule bg-paper/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-5 py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-caption font-medium text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {t("返回 Rossy", "Back to Rossy")}
            </button>
            <div className="flex items-center gap-2">
              <img
                src="/favicon.png"
                alt="Rossy"
                className="h-7 w-7 rounded-btn shadow-card ring-1 ring-rule"
              />
              <div>
                <h1 className="text-body font-semibold text-ink">
                  {t("极简运营漏斗与配额看板", "Operations Funnel & Quota")}
                </h1>
                <p className="text-caption text-ink-3">
                  {t("零隐私聚合视图 · 仅管理员令牌可访问", "Zero-PII aggregate view · Admin token required")}
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <LanguageToggle compact />
            {data && (
              <>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void loadMetrics(activeToken)}
                  className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-caption font-medium text-ink-2 transition-colors hover:border-rule-strong hover:text-ink disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                  {t("刷新", "Refresh")}
                </button>
                <button
                  type="button"
                  onClick={handleLock}
                  className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-caption font-medium text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
                >
                  <Lock className="h-3.5 w-3.5" />
                  {t("锁定", "Lock")}
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-5 px-5 py-6">
        {!data ? (
          <div className="mx-auto mt-10 max-w-md rounded-card border border-rule bg-surface p-6 shadow-card">
            <div className="mb-4 flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-btn bg-sunken text-ink">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-section font-semibold text-ink">
                  {t("验证管理员令牌", "Admin Token Required")}
                </h2>
                <p className="text-caption text-ink-3">
                  {t(
                    "令牌仅保留在当前标签页会话内存，不会写入 URL 或持久化存储。",
                    "Stored only in this browser tab's sessionStorage, never in URLs or disk.",
                  )}
                </p>
              </div>
            </div>

            <form onSubmit={handleUnlock} className="space-y-3">
              <div>
                <label className="mb-1 block text-caption font-medium text-ink-2">
                  ROSSY_ADMIN_METRICS_TOKEN
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-ink-3" />
                  <input
                    type={showToken ? "text" : "password"}
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder={t("粘贴服务端管理员令牌", "Paste server admin metrics token")}
                    autoFocus
                    className="w-full rounded-btn border border-rule bg-paper py-2 pl-9 pr-9 font-mono text-caption text-ink outline-none focus:border-ink"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((v) => !v)}
                    aria-label={showToken ? t("隐藏令牌", "Hide token") : t("显示令牌", "Show token")}
                    className="absolute right-2.5 top-2 rounded-tag p-1 text-ink-3 hover:text-ink"
                  >
                    {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>

              {error && (
                <div className="rounded-btn border border-collide/40 bg-collide-soft px-3 py-2 text-caption text-collide">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={loading || !tokenInput.trim()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-btn bg-ink px-4 py-2 text-body font-medium text-ink-fg transition-colors hover:bg-ink-hover disabled:opacity-50"
              >
                {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                {t("查看运营漏斗看板", "Unlock Funnel Dashboard")}
              </button>
            </form>
          </div>
        ) : (
          <>
            {/* Headline 4 Core Activation Funnel Cards */}
            <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-card border border-rule bg-surface p-4 shadow-card">
                <div className="flex items-center justify-between text-caption text-ink-3">
                  <span>{t("空间总数", "Workspaces Created")}</span>
                  <Activity className="h-4 w-4 text-ink-3" />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="font-mono text-display font-bold text-ink">
                    {data.overview.totalWorkspaces}
                  </span>
                  <span className="text-caption text-done">
                    +{data.overview.workspacesCreatedLast24h} {t("24h", "24h")}
                  </span>
                </div>
                <div className="mt-1 text-caption text-ink-3">
                  {t(
                    `近 7 天新增 ${data.overview.workspacesCreatedLast7d} 个 · 用户 ${data.overview.totalUsers} 人`,
                    `+${data.overview.workspacesCreatedLast7d} in 7d · ${data.overview.totalUsers} users`,
                  )}
                </div>
              </div>

              <div className="rounded-card border border-rule bg-surface p-4 shadow-card">
                <div className="flex items-center justify-between text-caption text-ink-3">
                  <span>{t("连上个人 AI 比例", "Connected Personal AI")}</span>
                  <Bot className="h-4 w-4 text-done" />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="font-mono text-display font-bold text-ink">
                    {data.funnel.rates.connectedAgentPercent.toFixed(1)}%
                  </span>
                  <span className="font-mono text-caption text-ink-2">
                    {data.funnel.workspacesWithConnectedAgent}/{data.funnel.workspacesCreated}
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-sunken">
                  <div
                    className="h-full rounded-full bg-done transition-all"
                    style={{ width: `${Math.min(100, data.funnel.rates.connectedAgentPercent)}%` }}
                  />
                </div>
              </div>

              <div className="rounded-card border border-rule bg-surface p-4 shadow-card">
                <div className="flex items-center justify-between text-caption text-ink-3">
                  <span>{t("跑完零复制交接比例", "Completed Handoff")}</span>
                  <CheckCircle2 className="h-4 w-4 text-accent" />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="font-mono text-display font-bold text-ink">
                    {data.funnel.rates.completedHandoffPercent.toFixed(1)}%
                  </span>
                  <span className="font-mono text-caption text-ink-2">
                    {data.funnel.workspacesWithCompletedHandoff}/{data.funnel.workspacesCreated}
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-sunken">
                  <div
                    className="h-full rounded-full bg-accent transition-all"
                    style={{ width: `${Math.min(100, data.funnel.rates.completedHandoffPercent)}%` }}
                  />
                </div>
              </div>

              <div className="rounded-card border border-rule bg-surface p-4 shadow-card">
                <div className="flex items-center justify-between text-caption text-ink-3">
                  <span>{t("邀请第 2 位队友比例", "Invited 2nd Teammate")}</span>
                  <Users className="h-4 w-4 text-ink-2" />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="font-mono text-display font-bold text-ink">
                    {data.funnel.rates.secondTeammatePercent.toFixed(1)}%
                  </span>
                  <span className="font-mono text-caption text-ink-2">
                    {data.funnel.workspacesWithSecondTeammate}/{data.funnel.workspacesCreated}
                  </span>
                </div>
                <div className="mt-2 flex items-center justify-between text-caption text-ink-3">
                  <span>
                    {t(
                      `正式项目毕业：${data.funnel.workspacesWithFormalProject} (${data.funnel.rates.formalProjectPercent.toFixed(1)}%)`,
                      `Formal projects: ${data.funnel.workspacesWithFormalProject} (${data.funnel.rates.formalProjectPercent.toFixed(1)}%)`,
                    )}
                  </span>
                </div>
              </div>
            </section>

            {/* Row 2: 14-day Daily New Workspaces Chart + AI Client Distribution */}
            <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="rounded-card border border-rule bg-surface p-4 shadow-card lg:col-span-7">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-body font-semibold text-ink">
                      {t("近 14 天每日新增空间（UTC）", "Daily New Workspaces (Last 14 Days UTC)")}
                    </h2>
                    <p className="text-caption text-ink-3">
                      {t(
                        `GitHub 绑定账号：${data.overview.githubLinkedUsers}/${data.overview.totalUsers} · 活跃项目 ${data.overview.activeProjects}/${data.overview.totalProjects}`,
                        `GitHub linked: ${data.overview.githubLinkedUsers}/${data.overview.totalUsers} · Active projects ${data.overview.activeProjects}/${data.overview.totalProjects}`,
                      )}
                    </p>
                  </div>
                </div>

                <div className="flex h-40 items-end gap-1.5 rounded-btn border border-rule bg-paper px-3 pb-2 pt-4">
                  {dailySeries.map((day) => {
                    const wsHeight =
                      day.workspaces > 0
                        ? Math.max(10, Math.round((day.workspaces / maxDailyWorkspaces) * 100))
                        : 3;
                    return (
                      <div
                        key={day.date}
                        title={`${day.date} UTC: ${day.workspaces} workspaces, ${day.signups} signups`}
                        className="group flex h-full flex-1 flex-col items-center justify-end gap-1"
                      >
                        <span className="font-mono text-caption text-ink-3">
                          {day.workspaces > 0 ? day.workspaces : ""}
                        </span>
                        <div className="flex w-full flex-1 items-end justify-center">
                          <div
                            className={`w-full max-w-[22px] rounded-t-tag transition-all ${
                              day.workspaces > 0 ? "bg-ink group-hover:bg-accent" : "bg-rule"
                            }`}
                            style={{ height: `${wsHeight}%` }}
                          />
                        </div>
                        <span className="font-mono text-caption text-ink-3">
                          {day.date.slice(8, 10)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-card border border-rule bg-surface p-4 shadow-card lg:col-span-5">
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <h2 className="text-body font-semibold text-ink">
                      {t("个人 AI 客户端占比", "Personal AI Client Share")}
                    </h2>
                    <p className="text-caption text-ink-3">
                      {t(
                        `共 ${data.agentsByKind.totalAgents} 个在册 Agent`,
                        `${data.agentsByKind.totalAgents} active registered agents`,
                      )}
                    </p>
                  </div>
                </div>

                {clientRows.length === 0 ? (
                  <div className="rounded-btn border border-dashed border-rule bg-paper px-4 py-8 text-center text-caption text-ink-3">
                    {t("暂无已接入的 Agent 数据", "No connected agents recorded yet")}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {clientRows.map((row) => {
                      const labelMeta = AGENT_KIND_LABELS[row.kind];
                      const label = labelMeta ? (isEn ? labelMeta.en : labelMeta.zh) : row.kind;
                      return (
                        <div key={row.kind} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-caption">
                            <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                              <AgentBrandIcon kind={row.kind} className="h-3.5 w-3.5" />
                              <span>{label}</span>
                            </span>
                            <span className="font-mono text-ink-2">
                              {row.total} ({row.share.toFixed(1)}%) ·{" "}
                              <span className="text-done">
                                {row.active24h} {t("活跃", "24h")}
                              </span>
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-sunken">
                            <div
                              className="h-full rounded-full bg-ink transition-all"
                              style={{ width: `${Math.max(4, Math.min(100, row.share))}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>

            {/* Row 3: Resend Daily Quota Guard + Alert Channels + Test Button */}
            <section className="rounded-card border border-rule bg-surface p-4 shadow-card">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-body font-semibold text-ink">
                      {t("Resend 邮件日配额防爆预警（UTC）", "Resend Daily Email Quota Guard (UTC)")}
                    </h2>
                    {data.emailQuota.alertTriggeredToday ? (
                      <span className="inline-flex items-center gap-1 rounded-tag bg-collide-soft px-2 py-0.5 text-caption font-medium text-collide">
                        <AlertTriangle className="h-3 w-3" />
                        {t("今日已触发预警", "Alert Triggered")}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-tag bg-done-soft px-2 py-0.5 text-caption font-medium text-done">
                        <CheckCircle2 className="h-3 w-3" />
                        {t("水位正常", "Healthy")}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-caption text-ink-3">
                    {t(
                      `今日已发 ${data.emailQuota.sentTodayUtc} / ${data.emailQuota.dailyLimit} 封（${data.emailQuota.utilizationPercent.toFixed(1)}%），达 ${data.emailQuota.alertThreshold} 封自动推送一次告警 · 近 7 天累计 ${data.emailQuota.sentLast7d} 封`,
                      `${data.emailQuota.sentTodayUtc} / ${data.emailQuota.dailyLimit} sent today (${data.emailQuota.utilizationPercent.toFixed(1)}%), auto-alerts at ${data.emailQuota.alertThreshold} · ${data.emailQuota.sentLast7d} in last 7d`,
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-tag border px-2 py-1 text-caption font-medium ${
                      data.emailQuota.alertChannels.webhookConfigured
                        ? "border-done/40 bg-done-soft text-done"
                        : "border-rule bg-paper text-ink-3"
                    }`}
                  >
                    <Webhook className="h-3.5 w-3.5" />
                    {t("飞书/群 Webhook：", "Webhook: ")}
                    {data.emailQuota.alertChannels.webhookConfigured ? t("已开启", "ON") : t("未配置", "OFF")}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-tag border px-2 py-1 text-caption font-medium ${
                      data.emailQuota.alertChannels.emailConfigured
                        ? "border-done/40 bg-done-soft text-done"
                        : "border-rule bg-paper text-ink-3"
                    }`}
                  >
                    <Mail className="h-3.5 w-3.5" />
                    {t("管理员邮件：", "Email: ")}
                    {data.emailQuota.alertChannels.emailConfigured ? t("已开启", "ON") : t("未配置", "OFF")}
                  </span>
                  <button
                    type="button"
                    disabled={testAlertBusy}
                    onClick={() => void handleTestAlert()}
                    className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-paper px-2.5 py-1 text-caption font-medium text-ink transition-colors hover:border-rule-strong hover:bg-sunken disabled:opacity-50"
                  >
                    {testAlertBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <BellRing className="h-3.5 w-3.5" />
                    )}
                    {t("发送测试告警", "Send Test Alert")}
                  </button>
                </div>
              </div>

              <div className="relative mt-3 h-3 w-full overflow-hidden rounded-full bg-sunken">
                <div
                  className={`h-full rounded-full transition-all ${
                    data.emailQuota.utilizationPercent >= 80
                      ? "bg-collide"
                      : data.emailQuota.utilizationPercent >= 60
                        ? "bg-wait"
                        : "bg-done"
                  }`}
                  style={{ width: `${Math.min(100, data.emailQuota.utilizationPercent)}%` }}
                />
                {data.emailQuota.dailyLimit > 0 && (
                  <div
                    title={t(`预警阈值 ${data.emailQuota.alertThreshold}`, `Alert threshold ${data.emailQuota.alertThreshold}`)}
                    className="absolute inset-y-0 w-0.5 bg-ink"
                    style={{
                      left: `${Math.min(100, (data.emailQuota.alertThreshold / data.emailQuota.dailyLimit) * 100)}%`,
                    }}
                  />
                )}
              </div>

              {testAlertError && (
                <div className="mt-2.5 rounded-btn border border-collide/40 bg-collide-soft px-3 py-2 text-caption text-collide">
                  {testAlertError}
                </div>
              )}

              {testAlertResult && (
                <div className="mt-2.5 rounded-btn border border-rule bg-paper px-3 py-2 text-caption text-ink-2">
                  <span className="font-medium text-ink">
                    {testAlertResult.ok
                      ? t("测试告警已发送：", "Test alert delivered: ")
                      : t("测试结果：", "Test result: ")}
                  </span>
                  <span>
                    Webhook:{" "}
                    {testAlertResult.channels.webhook.configured
                      ? testAlertResult.channels.webhook.ok
                        ? "OK"
                        : testAlertResult.channels.webhook.error || "Failed"
                      : t("未配置", "Not set")}
                    {" · "}
                    Email:{" "}
                    {testAlertResult.channels.email.configured
                      ? testAlertResult.channels.email.ok
                        ? "OK"
                        : testAlertResult.channels.email.error || "Failed"
                      : t("未配置", "Not set")}
                  </span>
                </div>
              )}
            </section>

            {/* Row 4: Recent Workspaces (Zero PII) */}
            <section className="rounded-card border border-rule bg-surface p-4 shadow-card">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-body font-semibold text-ink">
                  {t("最近创建的 10 个空间（零隐私）", "Recent 10 Workspaces (Zero-PII)")}
                </h2>
                <span className="font-mono text-caption text-ink-3">
                  {t("更新时间：", "Updated: ")}
                  {data.generatedAt.slice(0, 19).replace("T", " ")} UTC
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-caption">
                  <thead>
                    <tr className="border-b border-rule text-ink-3">
                      <th className="py-2 pr-3 font-medium">{t("空间名称", "Workspace")}</th>
                      <th className="py-2 pr-3 font-medium">{t("成员", "Members")}</th>
                      <th className="py-2 pr-3 font-medium">{t("接入 AI", "AI Clients")}</th>
                      <th className="py-2 pr-3 font-medium">{t("正式项目", "Formal Project")}</th>
                      <th className="py-2 font-medium">{t("创建时间 (UTC)", "Created (UTC)")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rule">
                    {data.recentWorkspaces.map((ws) => (
                      <tr key={ws.workspaceId} className="hover:bg-paper/60">
                        <td className="py-2 pr-3 font-medium text-ink">
                          <span>{ws.name}</span>
                          <span className="ml-1.5 font-mono text-ink-3">{ws.workspaceId}</span>
                        </td>
                        <td className="py-2 pr-3 font-mono text-ink-2">{ws.memberCount}</td>
                        <td className="py-2 pr-3 text-ink-2">
                          {ws.agentKinds.length > 0 ? ws.agentKinds.join(", ") : "-"}
                        </td>
                        <td className="py-2 pr-3">
                          <span
                            className={`rounded-tag px-1.5 py-0.5 font-medium ${
                              ws.hasFormalProject
                                ? "bg-done-soft text-done"
                                : "bg-sunken text-ink-3"
                            }`}
                          >
                            {ws.hasFormalProject ? t("已创建", "Yes") : t("上手中", "Starter")}
                          </span>
                        </td>
                        <td className="py-2 font-mono text-ink-3">
                          {ws.createdAt.slice(0, 19).replace("T", " ")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}

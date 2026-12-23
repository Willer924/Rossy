import { FileSearch, Lock, RefreshCw, Shield, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type { AutonomyLevel, McpAuditLogEntry } from "../../types";
import { formatRelativeTime } from "../../utils/workflow";
import { IdentityDot } from "../Identity";
import type { SettingsSharedContext } from "./types";

export function SecurityAuditSection({ ctx }: { ctx: SettingsSharedContext }) {
  const { t } = useI18n();
  const {
    snapshot,
    serverOnline,
    currentMemberId,
    isWorkspaceAdmin,
    wsOverview,
    onReloadWorkspace,
    onRefresh,
    onToast,
    onConfirm,
  } = ctx;

  const workspace = wsOverview?.workspace ?? snapshot?.workspace ?? null;
  const security = wsOverview?.securitySummary;
  const allAgents = snapshot?.agents ?? [];

  const [autonomyCap, setAutonomyCap] = useState<AutonomyLevel | "none">(
    workspace?.autonomyCap ?? "none",
  );
  const [savingCap, setSavingCap] = useState(false);

  const [auditLogs, setAuditLogs] = useState<McpAuditLogEntry[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditOnlyDenied, setAuditOnlyDenied] = useState(false);
  const [auditSearch, setAuditSearch] = useState("");
  const [auditAgentFilter, setAuditAgentFilter] = useState("all");

  useEffect(() => {
    setAutonomyCap(workspace?.autonomyCap ?? "none");
  }, [workspace?.id, workspace?.autonomyCap]);

  const loadAuditLogs = useCallback(async () => {
    if (!serverOnline) return;
    setLoadingAudit(true);
    try {
      const res = await rossyApi.listAuditLogs({ limit: 120 });
      setAuditLogs(res.logs);
    } catch {
      setAuditLogs(snapshot?.recentAuditLogs ?? []);
    } finally {
      setLoadingAudit(false);
    }
  }, [serverOnline, snapshot?.recentAuditLogs]);

  useEffect(() => {
    void loadAuditLogs();
  }, [loadAuditLogs]);

  const memberName = (id: string) =>
    snapshot?.members.find((m) => m.id === id)?.displayName ??
    wsOverview?.members.find((m) => m.id === id)?.displayName ??
    id;

  const filteredLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return auditLogs.filter((l) => {
      if (auditOnlyDenied && l.status === "ok") return false;
      if (auditAgentFilter !== "all" && l.agentId !== auditAgentFilter) return false;
      if (!q) return true;
      return (
        l.agentName.toLowerCase().includes(q) ||
        l.target.toLowerCase().includes(q) ||
        l.summary.toLowerCase().includes(q) ||
        l.status.toLowerCase().includes(q)
      );
    });
  }, [auditLogs, auditOnlyDenied, auditAgentFilter, auditSearch]);

  async function handleSaveAutonomyCap(next: AutonomyLevel | "none") {
    if (!isWorkspaceAdmin) return;
    setAutonomyCap(next);
    setSavingCap(true);
    try {
      await rossyApi.updateWorkspaceSettings({
        autonomyCap: next === "none" ? null : next,
      });
      onToast(
        next === "none"
          ? t("已解除工作空间自治上限限制", "Workspace autonomy ceiling removed")
          : t(`已将工作空间自治上限设为 ${next}`, `Workspace autonomy ceiling: ${next}`),
      );
      await onReloadWorkspace();
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingCap(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Workspace Security Posture & Autonomy Ceiling */}
      <section className="space-y-4 rounded-card border border-rule bg-surface p-5 text-caption">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-accent" />
            <div>
              <h4 className="text-section font-semibold text-ink">
                {t("工作空间安全边界与自治上限", "Workspace Security Posture & Autonomy Ceiling")}
              </h4>
              <p className="text-ink-3">
                {t(
                  "管理员可设定全空间 Agent 的最高自治级别，并实时查看服务端核心安全防线状态",
                  "Set an org-wide Agent autonomy ceiling and inspect server security posture",
                )}
              </p>
            </div>
          </div>
          {!isWorkspaceAdmin && (
            <span className="inline-flex items-center gap-1 text-ink-3">
              <Lock className="h-3.5 w-3.5" />
              {t("仅空间管理员可调整", "Workspace admin only")}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-tag border border-rule bg-paper px-3.5 py-2.5">
          <div>
            <div className="text-body font-medium text-ink">
              {t("全空间 Agent 自治级别上限", "Workspace-Wide Autonomy Ceiling")}
            </div>
            <div className="text-ink-3">
              {t(
                "高合规团队可限制为 L2（发外/完工必须人工把关）或 L1（全草稿审批）",
                "Restrict strict orgs to L2 (confirm before publish) or L1 (strict draft)",
              )}
            </div>
          </div>
          <select
            disabled={!isWorkspaceAdmin || savingCap}
            value={autonomyCap}
            onChange={(e) => void handleSaveAutonomyCap(e.target.value as AutonomyLevel | "none")}
            className="rounded-tag border border-rule bg-surface px-2.5 py-1 text-caption text-ink disabled:opacity-50"
          >
            <option value="none">{t("不限制（成员自主选择 L1–L3）", "No limit (L1–L3 allowed)")}</option>
            <option value="L3_AUTONOMOUS">{t("最高允许 L3 自动推进", "Cap at L3 Autonomous")}</option>
            <option value="L2_SEMI_AUTO">{t("最高允许 L2 完成前确认", "Cap at L2 Semi-Auto")}</option>
            <option value="L1_STRICT_DRAFT">{t("严格限制为 L1 全草稿", "Cap at L1 Strict Draft")}</option>
          </select>
        </div>

        {security && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {[
              {
                label: t("鉴权模式", "Auth Mode"),
                value: security.authMode === "strict" ? t("严格鉴权 (strict)", "Strict") : "Demo",
                ok: security.authMode === "strict",
              },
              {
                label: t("BYOK 密钥静态加密", "BYOK Encryption"),
                value: security.secretEncryptionKeyConfigured
                  ? t("环境变量主密钥", "Env Master Key")
                  : t("本机自动密钥", "Local Auto Key"),
                ok: true,
              },
              {
                label: t("私有 LLM SSRF 守卫", "Private LLM SSRF Guard"),
                value: security.allowPrivateLlmHosts
                  ? t("允许本机 Ollama", "Local Ollama Allowed")
                  : t("仅公网白名单", "Strict Public Only"),
                ok: true,
              },
              {
                label: t("GitHub OAuth 登录", "GitHub OAuth"),
                value: security.githubOAuthEnabled ? t("已启用", "Enabled") : t("未配置", "Off"),
                ok: security.githubOAuthEnabled,
              },
              {
                label: t("GitHub Webhook 验签", "Webhook HMAC"),
                value: security.githubWebhookConfigured ? t("已启用", "Active") : t("未配置", "Off"),
                ok: security.githubWebhookConfigured,
              },
              {
                label: t("公共试用模型池", "Trial LLM Pool"),
                value: security.trialLlmAvailable ? t("可用", "Available") : t("未启用", "Off"),
                ok: security.trialLlmAvailable,
              },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-tag border border-rule bg-paper px-3 py-2"
              >
                <div className="text-ink-3">{item.label}</div>
                <div className={`mt-0.5 font-medium ${item.ok ? "text-done" : "text-ink-2"}`}>
                  {item.value}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Fleet-Wide Agent Governance */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="inline-flex items-center gap-1.5 text-section font-semibold text-ink">
            <ShieldCheck className="h-4 w-4 text-ink-2" />
            {t(`团队全部 Agent 治理（${allAgents.length}）`, `Workspace Agent Fleet (${allAgents.length})`)}
          </h4>
          <span className="text-caption text-ink-3">
            {t("权限仅归属成员可改，工作空间管理员可紧急吊销", "Owners edit scopes; admins can emergency-revoke")}
          </span>
        </div>
        <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
          {allAgents.map((ag) => {
            const isRevoked = Boolean(ag.revokedAt);
            const isOwner = ag.ownerMemberId === currentMemberId;
            const canRevoke = isOwner || isWorkspaceAdmin;
            const hasGraphWrite = ag.scopes.includes("write_graph");
            const hasPrivate = ag.scopes.includes("owner_private");
            return (
              <div
                key={ag.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-body"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <IdentityDot memberId={ag.ownerMemberId} agent />
                    <span
                      className={`font-medium ${isRevoked ? "text-ink-3 line-through" : "text-ink"}`}
                    >
                      {ag.name}
                    </span>
                    <span className="text-caption text-ink-3">
                      {memberName(ag.ownerMemberId)} · {ag.kind}
                    </span>
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        isRevoked
                          ? "bg-collide"
                          : ag.presence === "online"
                            ? "bg-done"
                            : "bg-rule-strong"
                      }`}
                    />
                  </div>
                  {!isRevoked && (
                    <div className="flex flex-wrap gap-1.5 text-caption text-ink-3">
                      <span>{ag.scopes.length} 项权限</span>
                      {hasGraphWrite && (
                        <span className="rounded-tag bg-paper px-1.5 py-0.5 text-ink-2">可提议建图</span>
                      )}
                      {hasPrivate && (
                        <span className="rounded-tag bg-paper px-1.5 py-0.5 text-ink-2">含本人草稿</span>
                      )}
                      <span className="rounded-tag bg-paper px-1.5 py-0.5 text-ink-2">
                        {ag.federatedReviewEnabled === false ? "联邦关闭" : "参与联邦复核"}
                      </span>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2 text-caption">
                  {isRevoked ? (
                    <span className="text-ink-3">已吊销</span>
                  ) : canRevoke ? (
                    <button
                      type="button"
                      onClick={() =>
                        onConfirm({
                          title: `吊销 ${ag.name}`,
                          description: `吊销后 ${memberName(ag.ownerMemberId)} 的 ${ag.name} 将立即失去访问权限。`,
                          confirmLabel: "确认吊销",
                          danger: true,
                          run: async () => {
                            await rossyApi.revokeAgentToken(ag.id);
                            onToast(`已吊销 ${ag.name}`);
                            onRefresh();
                          },
                        })
                      }
                      className="rounded-btn border border-collide/40 bg-surface px-2.5 py-0.5 font-medium text-collide hover:bg-collide-soft"
                    >
                      紧急吊销
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-ink-3">
                      <Lock className="h-3 w-3" />
                      归属 {memberName(ag.ownerMemberId)}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          {allAgents.length === 0 && (
            <div className="px-4 py-5 text-center text-caption text-ink-3">暂无已登记的 Agent</div>
          )}
        </div>
      </section>

      {/* Filterable MCP & Governance Audit Log */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileSearch className="h-4 w-4 text-ink-2" />
            <h4 className="text-section font-semibold text-ink">
              {t(`MCP 与协同审计日志（${filteredLogs.length}）`, `MCP Audit Log (${filteredLogs.length})`)}
            </h4>
          </div>
          <button
            type="button"
            disabled={loadingAudit}
            onClick={() => void loadAuditLogs()}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2.5 py-1 text-caption text-ink-2 hover:text-ink"
          >
            <RefreshCw className={`h-3 w-3 ${loadingAudit ? "animate-spin" : ""}`} />
            {t("刷新", "Refresh")}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-caption">
          <input
            value={auditSearch}
            onChange={(e) => setAuditSearch(e.target.value)}
            placeholder={t("按工具名、Agent 或摘要筛选…", "Filter by tool, Agent, or summary…")}
            className="min-w-[180px] flex-1 rounded-tag border border-rule bg-paper px-2.5 py-1 text-ink outline-none focus:border-ink"
          />
          <select
            value={auditAgentFilter}
            onChange={(e) => setAuditAgentFilter(e.target.value)}
            className="rounded-tag border border-rule bg-paper px-2 py-1 text-ink"
          >
            <option value="all">{t("全部 Agent", "All Agents")}</option>
            {allAgents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
            <input
              type="checkbox"
              checked={auditOnlyDenied}
              onChange={(e) => setAuditOnlyDenied(e.target.checked)}
              className="accent-ink"
            />
            {t("只看被拒绝/异常", "Denied / Error only")}
          </label>
        </div>

        <div className="max-h-72 divide-y divide-rule overflow-y-auto rounded-tag border border-rule bg-paper text-caption">
          {filteredLogs.slice(0, 60).map((l) => (
            <div
              key={l.id}
              className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2"
            >
              <div className="min-w-0 flex-1">
                <span className="font-medium text-ink">{l.agentName}</span>
                <span className="mx-1.5 font-mono text-ink-2">{l.target}</span>
                <span className="text-ink-3">{l.summary}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-ink-3">{formatRelativeTime(l.createdAt)}</span>
                <span
                  className={`font-mono ${
                    l.status === "ok" ? "text-done" : "text-collide font-medium"
                  }`}
                >
                  {l.status}
                </span>
              </div>
            </div>
          ))}
          {filteredLogs.length === 0 && (
            <div className="px-4 py-6 text-center text-ink-3">
              {t("暂无匹配的审计记录", "No matching audit entries")}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

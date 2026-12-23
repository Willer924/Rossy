import { AlertTriangle, Clock, Lock, ShieldAlert, Unlock } from "lucide-react";
import { useEffect, useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import { resolveProjectCollabPolicy, SETTINGS_INPUT_CLS, type SettingsSharedContext } from "./types";

function remainingLabel(expiresAt: string): string {
  const diff = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(diff) || diff <= 0) return "已过期";
  const mins = Math.ceil(diff / 60_000);
  if (mins >= 60) return `剩余 ${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `剩余 ${mins}m`;
}

const TTL_PRESETS = [15, 30, 60, 120];
const STALE_PRESETS = [5, 10, 15, 30];

export function LeasesGuardrailsSection({ ctx }: { ctx: SettingsSharedContext }) {
  const { t } = useI18n();
  const { snapshot, currentMemberId, isProjectAdmin, onRefresh, onToast } = ctx;

  const basePolicy = resolveProjectCollabPolicy(snapshot?.project.collabPolicy);
  const [defaultLeaseTtl, setDefaultLeaseTtl] = useState(basePolicy.defaultLeaseTtlMinutes);
  const [defaultExclusive, setDefaultExclusive] = useState(basePolicy.defaultLeaseExclusive);
  const [protectedGlobsText, setProtectedGlobsText] = useState(basePolicy.protectedGlobs.join("\n"));
  const [sessionStaleMinutes, setSessionStaleMinutes] = useState(basePolicy.sessionStaleMinutes);
  const [requirePlanHighPrio, setRequirePlanHighPrio] = useState(
    basePolicy.requirePlanReviewForHighPriority,
  );
  const [defaultHandoffAck, setDefaultHandoffAck] = useState(basePolicy.defaultHandoffRequireAck);
  const [saving, setSaving] = useState(false);
  const [releasingId, setReleasingId] = useState<string | null>(null);

  useEffect(() => {
    const p = resolveProjectCollabPolicy(snapshot?.project.collabPolicy);
    setDefaultLeaseTtl(p.defaultLeaseTtlMinutes);
    setDefaultExclusive(p.defaultLeaseExclusive);
    setProtectedGlobsText(p.protectedGlobs.join("\n"));
    setSessionStaleMinutes(p.sessionStaleMinutes);
    setRequirePlanHighPrio(p.requirePlanReviewForHighPriority);
    setDefaultHandoffAck(p.defaultHandoffRequireAck);
  }, [snapshot?.project.id, snapshot?.project.collabPolicy]);

  if (!snapshot) {
    return (
      <div className="rounded-card border border-rule bg-surface p-5 text-body text-ink-2">
        {t("请先连接服务器并选择一个项目。", "Select an active project first.")}
      </div>
    );
  }

  const activeLeases = snapshot.fileLeases ?? [];
  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const nodeTitle = (id: string) =>
    snapshot.nodes.find((n) => n.id === id)?.title ?? id;

  async function handleSaveGuardrails() {
    if (!snapshot) return;
    setSaving(true);
    try {
      const protectedGlobs = protectedGlobsText
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await rossyApi.updateProjectSettings(snapshot.project.id, {
        collabPolicy: {
          defaultLeaseTtlMinutes: defaultLeaseTtl,
          defaultLeaseExclusive: defaultExclusive,
          protectedGlobs,
          sessionStaleMinutes,
          requirePlanReviewForHighPriority: requirePlanHighPrio,
          defaultHandoffRequireAck: defaultHandoffAck,
        },
      });
      onToast(t("已保存文件租约与防撞护栏策略", "Saved lease & guardrail policy"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleReleaseLease(leaseId: string) {
    setReleasingId(leaseId);
    try {
      await rossyApi.releaseFileLease(leaseId);
      onToast(t("已释放该文件租约", "File lease released"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setReleasingId(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* Live Active File & Glob Leases Monitor */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-accent" />
            <div>
              <h4 className="text-section font-semibold text-ink">
                {t(
                  `当前活跃文件租约监控（${activeLeases.length}）`,
                  `Active File & Glob Leases (${activeLeases.length})`,
                )}
              </h4>
              <p className="text-caption text-ink-3">
                {t(
                  "持有者本人或项目管理员可一键释放遗忘的僵尸租约，避免阻塞其他队友的 Agent",
                  "Lease holders or project admins can force-release stale leases",
                )}
              </p>
            </div>
          </div>
        </div>

        {activeLeases.length === 0 ? (
          <div className="rounded-tag border border-dashed border-rule bg-paper px-4 py-4 text-caption text-ink-3">
            {t(
              "当前项目暂无生效中的文件租约。Agent 修改代码前通过 rossy_reserve_files 声明路径后将实时展示于此。",
              "No active file leases in this project right now.",
            )}
          </div>
        ) : (
          <div className="divide-y divide-rule rounded-tag border border-rule bg-paper text-caption">
            {activeLeases.map((lease) => {
              const canRelease = isProjectAdmin || lease.holderMemberId === currentMemberId;
              return (
                <div
                  key={lease.id}
                  className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-body font-medium text-ink">
                        {memberName(lease.holderMemberId)}
                      </span>
                      <span className="text-ink-3">· {nodeTitle(lease.nodeId)}</span>
                      <span className="inline-flex items-center gap-1 rounded-tag bg-sunken px-1.5 py-0.5 text-ink-2">
                        <Clock className="h-3 w-3" />
                        {remainingLabel(lease.expiresAt)}
                      </span>
                      <span className="rounded-tag border border-rule bg-surface px-1.5 py-0.5 text-ink-3">
                        {lease.exclusive ? t("排他", "Exclusive") : t("共享", "Shared")}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {lease.patterns.map((p) => (
                        <span
                          key={p}
                          className="rounded-tag border border-rule bg-surface px-1.5 py-0.5 font-mono text-ink"
                        >
                          {p}
                        </span>
                      ))}
                    </div>
                    {lease.reason && <div className="text-ink-3">{lease.reason}</div>}
                  </div>
                  {canRelease && (
                    <button
                      type="button"
                      disabled={releasingId === lease.id}
                      onClick={() => void handleReleaseLease(lease.id)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-ink hover:bg-sunken disabled:opacity-50"
                    >
                      <Unlock className="h-3 w-3" />
                      {releasingId === lease.id ? t("释放中…", "Releasing…") : t("释放租约", "Release")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Lease Policy & Protected Paths */}
      <section className="space-y-4 rounded-card border border-rule bg-surface p-5 text-caption">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-warn" />
            <h4 className="text-section font-semibold text-ink">
              {t("默认租约规则与受保护敏感路径", "Lease Defaults & Protected Globs")}
            </h4>
          </div>
          {!isProjectAdmin && (
            <span className="inline-flex items-center gap-1 text-ink-3">
              <Lock className="h-3.5 w-3.5" />
              {t("仅项目管理员可修改", "Project admin only")}
            </span>
          )}
        </div>

        <div className="space-y-2">
          <div className="font-medium text-ink-2">
            {t("默认租约有效期（TTL）", "Default Lease Duration (TTL)")}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {TTL_PRESETS.map((mins) => (
              <button
                key={mins}
                type="button"
                disabled={!isProjectAdmin}
                onClick={() => setDefaultLeaseTtl(mins)}
                className={`rounded-btn border px-2.5 py-1 font-medium disabled:opacity-50 ${
                  defaultLeaseTtl === mins
                    ? "border-ink bg-ink text-ink-fg"
                    : "border-rule bg-paper text-ink-2 hover:text-ink"
                }`}
              >
                {mins} {t("分钟", "min")}
              </button>
            ))}
            <input
              type="number"
              min={1}
              max={240}
              disabled={!isProjectAdmin}
              value={defaultLeaseTtl}
              onChange={(e) =>
                setDefaultLeaseTtl(Math.max(1, Math.min(240, Number(e.target.value) || 30)))
              }
              className="w-16 rounded-tag border border-rule bg-paper px-2 py-1 text-center font-mono text-ink disabled:opacity-50"
            />
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-3 border-t border-rule pt-3">
          <div>
            <div className="text-body font-medium text-ink">
              {t("默认申请排他性租约", "Default to Exclusive Leases")}
            </div>
            <div className="text-ink-3">
              {t(
                "开启后，其他成员或 Agent 触碰相同 Glob 路径将立即触发租约撞车预警",
                "Warn teammates immediately when overlapping patterns are reserved",
              )}
            </div>
          </div>
          <input
            type="checkbox"
            disabled={!isProjectAdmin}
            checked={defaultExclusive}
            onChange={(e) => setDefaultExclusive(e.target.checked)}
            className="h-4 w-4 shrink-0 accent-ink"
          />
        </label>

        <div className="space-y-1.5 border-t border-rule pt-3">
          <label className="flex items-center gap-1.5 font-medium text-ink-2">
            <AlertTriangle className="h-3.5 w-3.5 text-warn" />
            {t(
              "受保护高风险路径（每行一条 Glob，命中时自动附加高风险提示）",
              "Protected High-Risk Paths (one glob per line)",
            )}
          </label>
          <textarea
            rows={3}
            disabled={!isProjectAdmin}
            value={protectedGlobsText}
            onChange={(e) => setProtectedGlobsText(e.target.value)}
            placeholder={"packages/protocol/**\napps/server/src/store.ts\n.env*"}
            className={`${SETTINGS_INPUT_CLS} font-mono`}
          />
          <p className="text-ink-3">
            {t(
              "对标 Cursor 保护路径：任何 Agent 申请涉及上述核心契约、数据库迁移或密钥文件的租约时，将收到额外警示提醒。",
              "Any Agent reserving matching files receives a high-risk alignment advisory.",
            )}
          </p>
        </div>

        {/* Agent Session & Handoff Guardrails */}
        <div className="space-y-3 border-t border-rule pt-3">
          <div className="font-medium text-ink-2">
            {t("Agent 会话超时判定阈值（超过无心跳自动标为 stale）", "Session Stale Heartbeat Threshold")}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {STALE_PRESETS.map((mins) => (
              <button
                key={mins}
                type="button"
                disabled={!isProjectAdmin}
                onClick={() => setSessionStaleMinutes(mins)}
                className={`rounded-btn border px-2.5 py-1 font-medium disabled:opacity-50 ${
                  sessionStaleMinutes === mins
                    ? "border-ink bg-ink text-ink-fg"
                    : "border-rule bg-paper text-ink-2 hover:text-ink"
                }`}
              >
                {mins} {t("分钟", "min")}
              </button>
            ))}
          </div>

          <label className="flex cursor-pointer items-center justify-between gap-3 pt-1">
            <div>
              <div className="text-body font-medium text-ink">
                {t("高优先级节点建议先审 Plan 再大改", "Encourage Plan Review on P0/P1 Nodes")}
              </div>
              <div className="text-ink-3">
                {t(
                  "提醒负责 P0/P1 关键路径节点的 Agent 在跨文件修改前提交预执行方案",
                  "Signals Agents working on P0/P1 nodes to submit a Plan before broad edits",
                )}
              </div>
            </div>
            <input
              type="checkbox"
              disabled={!isProjectAdmin}
              checked={requirePlanHighPrio}
              onChange={(e) => setRequirePlanHighPrio(e.target.checked)}
              className="h-4 w-4 shrink-0 accent-ink"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between gap-3">
            <div>
              <div className="text-body font-medium text-ink">
                {t("交接文档默认需要下游人工确认 (Ack)", "Expect Downstream Human Ack on Handoffs")}
              </div>
              <div className="text-ink-3">
                {t(
                  "保持 Consent-First：上游新版本交接文档需下游成员确认后再推送给其本机 Agent",
                  "Keep handoffs Consent-First before dispatching to downstream Agents",
                )}
              </div>
            </div>
            <input
              type="checkbox"
              disabled={!isProjectAdmin}
              checked={defaultHandoffAck}
              onChange={(e) => setDefaultHandoffAck(e.target.checked)}
              className="h-4 w-4 shrink-0 accent-ink"
            />
          </label>
        </div>

        {isProjectAdmin && (
          <div className="flex justify-end border-t border-rule pt-3">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveGuardrails()}
              className="rounded-btn bg-ink px-4 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {saving ? t("保存中…", "Saving…") : t("保存防撞守卫策略", "Save Guardrails")}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

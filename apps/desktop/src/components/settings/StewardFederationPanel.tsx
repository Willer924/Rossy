import {
  CheckCircle2,
  Clock,
  EyeOff,
  Lock,
  Network,
  RefreshCw,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type { CoordinationTicket } from "../../types";
import { resolveProjectCollabPolicy, type SettingsSharedContext } from "./types";

function formatCountdown(deadlineAt: string): string {
  const diffSec = Math.ceil((Date.parse(deadlineAt) - Date.now()) / 1000);
  if (!Number.isFinite(diffSec) || diffSec <= 0) return "即将兜底收敛";
  if (diffSec >= 60) return `剩余 ${Math.floor(diffSec / 60)}m ${diffSec % 60}s`;
  return `剩余 ${diffSec}s`;
}

export function StewardFederationPanel({ ctx }: { ctx: SettingsSharedContext }) {
  const { t } = useI18n();
  const { snapshot, isProjectAdmin, onRefresh, onToast } = ctx;

  const [tickets, setTickets] = useState<CoordinationTicket[]>([]);
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [convergingId, setConvergingId] = useState<string | null>(null);
  const [allowMemberReview, setAllowMemberReview] = useState(true);
  const [maxNegotiationRounds, setMaxNegotiationRounds] = useState(2);
  const [savingReviewToggle, setSavingReviewToggle] = useState(false);

  const policy = resolveProjectCollabPolicy(snapshot?.project.collabPolicy);
  const [maxHops, setMaxHops] = useState(policy.dossierMaxHops);
  const [maxNodes, setMaxNodes] = useState(policy.dossierMaxNodes);
  const [maxChars, setMaxChars] = useState(policy.dossierMaxChars);
  const [savingDossier, setSavingDossier] = useState(false);

  useEffect(() => {
    const p = resolveProjectCollabPolicy(snapshot?.project.collabPolicy);
    setMaxHops(p.dossierMaxHops);
    setMaxNodes(p.dossierMaxNodes);
    setMaxChars(p.dossierMaxChars);
  }, [snapshot?.project.id, snapshot?.project.collabPolicy]);

  const loadState = useCallback(async () => {
    if (!snapshot) return;
    setLoadingTickets(true);
    try {
      const [tkRes, stRes] = await Promise.all([
        rossyApi.listCoordinationTickets(snapshot.project.id, { status: ["open"] }),
        rossyApi.getCoordinatorSettings(snapshot.project.id),
      ]);
      setTickets(tkRes.tickets);
      setAllowMemberReview(stRes.settings.allowMemberAgentReview !== false);
      setMaxNegotiationRounds(stRes.settings.maxNegotiationRounds ?? 2);
    } catch {
      setTickets([]);
    } finally {
      setLoadingTickets(false);
    }
  }, [snapshot?.project.id]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  if (!snapshot) return null;

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const nodeTitle = (id: string) =>
    snapshot.nodes.find((n) => n.id === id)?.title ?? id;

  async function handleForceConverge(ticketId: string) {
    setConvergingId(ticketId);
    try {
      const res = await rossyApi.forceConvergeCoordinationTicket(ticketId);
      onToast(
        res.proposal
          ? t(`工单已提前收敛并生成建议：${res.proposal.title}`, `Converged with proposal: ${res.proposal.title}`)
          : t("工单已完成收敛，当前各方计划一致无需打扰", "Ticket converged with no conflicts"),
      );
      await loadState();
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setConvergingId(null);
    }
  }

  async function handleToggleMemberReview(next: boolean) {
    if (!snapshot || !isProjectAdmin) return;
    setAllowMemberReview(next);
    setSavingReviewToggle(true);
    try {
      await rossyApi.updateCoordinatorSettings(snapshot.project.id, {
        allowMemberAgentReview: next,
      });
      onToast(
        next
          ? t("已允许项目成员一键触发本地 AI 深度复核", "Members may trigger AI deep review")
          : t("已限制仅项目管理员可触发 AI 深度复核", "Restricted AI deep review to admins"),
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingReviewToggle(false);
    }
  }

  async function handleChangeMaxRounds(next: number) {
    if (!snapshot || !isProjectAdmin) return;
    const clamped = Math.max(1, Math.min(3, next));
    setMaxNegotiationRounds(clamped);
    setSavingReviewToggle(true);
    try {
      await rossyApi.updateCoordinatorSettings(snapshot.project.id, {
        maxNegotiationRounds: clamped,
      });
      onToast(
        clamped === 1
          ? t("已设为单轮背靠背复核（关闭多轮协商）", "Set to 1-round review (multi-round disabled)")
          : t(`已设为有界 ${clamped} 轮结构化协商`, `Set bounded negotiation cap to ${clamped} rounds`),
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingReviewToggle(false);
    }
  }

  async function handleSaveDossierBounds() {
    if (!snapshot || !isProjectAdmin) return;
    setSavingDossier(true);
    try {
      await rossyApi.updateProjectSettings(snapshot.project.id, {
        collabPolicy: {
          dossierMaxHops: maxHops,
          dossierMaxNodes: maxNodes,
          dossierMaxChars: maxChars,
        },
      });
      onToast(t("已更新多跳链条案卷编译预算", "Saved Task Chain Dossier bounds"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingDossier(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Live Open Coordination Tickets Monitor */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5 text-caption">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-accent" />
            <div>
              <h4 className="text-section font-semibold text-ink">
                {t(
                  `正在等待成员 Agent 评估的工单（${tickets.length}）`,
                  `Open Federated Coordination Tickets (${tickets.length})`,
                )}
              </h4>
              <p className="text-ink-3">
                {t(
                  "成员的本地 Agent 通过 Hook / MCP 自动领取工单并返回结构化评估；超时前管理员也可手动立即收敛",
                  "Member Agents claim open tickets via Hook/MCP; admins can force-converge early",
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={loadingTickets}
            onClick={() => void loadState()}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2.5 py-1 text-ink-2 hover:text-ink"
          >
            <RefreshCw className={`h-3 w-3 ${loadingTickets ? "animate-spin" : ""}`} />
            {t("刷新工单", "Refresh")}
          </button>
        </div>

        {tickets.length === 0 ? (
          <div className="rounded-tag border border-dashed border-rule bg-paper px-4 py-3.5 text-ink-3">
            {t("当前没有排队等待中的联邦评估工单。", "No open federated coordination tickets right now.")}
          </div>
        ) : (
          <div className="divide-y divide-rule rounded-tag border border-rule bg-paper">
            {tickets.map((tk) => {
              const respondedIds = new Set(tk.assessments.map((a) => a.memberId));
              const pendingMembers = tk.requestedMemberIds.filter((id) => !respondedIds.has(id));
              return (
                <div key={tk.id} className="space-y-2 px-3.5 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-ink-2">
                        {tk.scenario}
                      </span>
                      <span className="rounded-tag border border-rule bg-surface px-1.5 py-0.5 font-mono text-ink-2">
                        R{tk.round ?? 1}/{tk.maxRounds ?? 2}
                      </span>
                      <span className="text-body font-medium text-ink">{tk.triggerSummary}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1 text-ink-3">
                        <Clock className="h-3 w-3" />
                        {formatCountdown(tk.deadlineAt)}
                      </span>
                      {isProjectAdmin && (
                        <button
                          type="button"
                          disabled={convergingId === tk.id}
                          onClick={() => void handleForceConverge(tk.id)}
                          className="rounded-btn border border-rule bg-surface px-2.5 py-0.5 font-medium text-ink hover:bg-sunken disabled:opacity-50"
                        >
                          {convergingId === tk.id
                            ? t("收敛中…", "Converging…")
                            : t("立即收敛", "Converge Now")}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-3">
                    <span>
                      {t("涉及节点：", "Nodes:")}
                      {tk.involvedNodeIds.map((id) => nodeTitle(id)).join(" / ")}
                    </span>
                    <span className="text-done">
                      {t(
                        `已评估 ${tk.assessments.length}/${tk.requestedMemberIds.length}`,
                        `Assessed ${tk.assessments.length}/${tk.requestedMemberIds.length}`,
                      )}
                    </span>
                    {pendingMembers.length > 0 && (
                      <span>
                        {t("等待：", "Waiting:")}
                        {pendingMembers.map((id) => memberName(id)).join("、")}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Multi-Hop Chain Dossier Bounds & Member Review Permission */}
      <section className="space-y-4 rounded-card border border-rule bg-surface p-5 text-caption">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Network className="h-4 w-4 text-ink-2" />
            <div>
              <h4 className="text-section font-semibold text-ink">
                {t("0-Token 多跳任务链条案卷与复核授权", "Multi-Hop Task Chain Dossier & Review Policy")}
              </h4>
              <p className="text-ink-3">
                {t(
                  "控制联合评估与云端值班兜底时预编译的上下游上下文深度和字符预算",
                  "Tune bounded BFS depth and character budget for federated & cloud fallback context",
                )}
              </p>
            </div>
          </div>
          {!isProjectAdmin && (
            <span className="inline-flex items-center gap-1 text-ink-3">
              <Lock className="h-3.5 w-3.5" />
              {t("仅项目管理员可修改", "Admin only")}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-tag border border-rule bg-paper px-3.5 py-2.5">
          <div>
            <div className="text-body font-medium text-ink">
              {t("有界多轮结构化协商上限", "Bounded Multi-Round Negotiation Cap")}
            </div>
            <div className="text-ink-3">
              {t(
                "仅当多方本地 Agent 出现硬约束冲突时推进 R2 交叉反提案与 R3 最终表决，自动防停滞死循环",
                "Advances to R2 counter-proposal / R3 final vote only on multi-party hard-constraint conflicts",
              )}
            </div>
          </div>
          <select
            disabled={!isProjectAdmin || savingReviewToggle}
            value={maxNegotiationRounds}
            onChange={(e) => void handleChangeMaxRounds(Number(e.target.value))}
            className="rounded-tag border border-rule bg-surface px-2.5 py-1 text-caption text-ink outline-none focus:border-ink disabled:opacity-50"
          >
            <option value={1}>{t("1 轮（仅单轮独立评估）", "1 round (single-round only)")}</option>
            <option value={2}>{t("2 轮（推荐：勘察 + 折中协商）", "2 rounds (recommended)")}</option>
            <option value={3}>{t("3 轮（勘察 + 反提案 + 最终表决）", "3 rounds (with final vote)")}</option>
          </select>
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-tag border border-rule bg-paper px-3.5 py-2.5">
          <div>
            <div className="text-body font-medium text-ink">
              {t("允许项目成员触发 一键让我的 AI 深度复核", "Allow Members to Trigger 1-Click AI Deep Review")}
            </div>
            <div className="text-ink-3">
              {t(
                "开启后，任何可见该建议卡片的成员都能唤醒自己的本地 Agent 核实代码并原地升级建议",
                "Any member seeing a fallback card can summon their local Agent to enrich it in place",
              )}
            </div>
          </div>
          <input
            type="checkbox"
            disabled={!isProjectAdmin || savingReviewToggle}
            checked={allowMemberReview}
            onChange={(e) => void handleToggleMemberReview(e.target.checked)}
            className="h-4 w-4 shrink-0 accent-ink"
          />
        </label>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-tag border border-rule bg-paper p-3">
            <label className="block font-medium text-ink-2">
              {t("上下游最大跳数 (1–4)", "Max Up/Down Hops (1–4)")}
            </label>
            <input
              type="number"
              min={1}
              max={4}
              disabled={!isProjectAdmin}
              value={maxHops}
              onChange={(e) => setMaxHops(Math.max(1, Math.min(4, Number(e.target.value) || 3)))}
              className="mt-1.5 w-full rounded-tag border border-rule bg-surface px-2.5 py-1 font-mono text-ink disabled:opacity-50"
            />
            <div className="mt-1 text-ink-3">{t("默认 3 跳，覆盖跨多级阻塞链", "Default 3 hops")}</div>
          </div>
          <div className="rounded-tag border border-rule bg-paper p-3">
            <label className="block font-medium text-ink-2">
              {t("案卷最大节点数 (4–18)", "Max Dossier Nodes (4–18)")}
            </label>
            <input
              type="number"
              min={4}
              max={18}
              disabled={!isProjectAdmin}
              value={maxNodes}
              onChange={(e) =>
                setMaxNodes(Math.max(4, Math.min(18, Number(e.target.value) || 12)))
              }
              className="mt-1.5 w-full rounded-tag border border-rule bg-surface px-2.5 py-1 font-mono text-ink disabled:opacity-50"
            />
            <div className="mt-1 text-ink-3">{t("默认 12 个关键节点", "Default 12 nodes")}</div>
          </div>
          <div className="rounded-tag border border-rule bg-paper p-3">
            <label className="block font-medium text-ink-2">
              {t("案卷字符预算 (800–4200)", "Character Budget (800–4200)")}
            </label>
            <input
              type="number"
              min={800}
              max={4200}
              step={200}
              disabled={!isProjectAdmin}
              value={maxChars}
              onChange={(e) =>
                setMaxChars(Math.max(800, Math.min(4200, Number(e.target.value) || 2800)))
              }
              className="mt-1.5 w-full rounded-tag border border-rule bg-surface px-2.5 py-1 font-mono text-ink disabled:opacity-50"
            />
            <div className="mt-1 text-ink-3">{t("默认 2,800 字，防止上下文膨胀", "Default 2,800 chars")}</div>
          </div>
        </div>

        {isProjectAdmin && (
          <div className="flex justify-end">
            <button
              type="button"
              disabled={savingDossier}
              onClick={() => void handleSaveDossierBounds()}
              className="rounded-btn bg-ink px-3.5 py-1.5 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {savingDossier ? t("保存中…", "Saving…") : t("保存案卷预算", "Save Dossier Bounds")}
            </button>
          </div>
        )}
      </section>

      {/* Hard Privacy & Consent Invariants (Always-On Read-Only Lock) */}
      <section className="space-y-2.5 rounded-card border border-rule bg-paper p-4 text-caption">
        <div className="flex items-center gap-1.5 font-semibold text-ink">
          <ShieldCheck className="h-4 w-4 text-done" />
          {t("强制隐私与确认护栏（系统硬锁定，不可关闭）", "Hard Privacy & Consent Invariants (Always Locked)")}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="flex items-start gap-2 rounded-tag border border-rule bg-surface p-2.5">
            <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-done" />
            <div>
              <div className="font-medium text-ink">group_only Redacted Hop</div>
              <div className="text-ink-3">
                {t("跨组受限节点仅留拓扑与状态，绝不泄露标题/文件/讨论", "Cross-squad nodes stay strictly redacted")}
              </div>
            </div>
          </div>
          <div className="flex items-start gap-2 rounded-tag border border-rule bg-surface p-2.5">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-done" />
            <div>
              <div className="font-medium text-ink">owner_private 零正文读取</div>
              <div className="text-ink-3">
                {t("成员私密草稿正文绝不进入案卷或外部模型提示词", "Private draft bodies never enter dossiers or LLMs")}
              </div>
            </div>
          </div>
          <div className="flex items-start gap-2 rounded-tag border border-rule bg-surface p-2.5">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-done" />
            <div>
              <div className="font-medium text-ink">Consent-First 本人确认</div>
              <div className="text-ink-3">
                {t("任何中途纠偏仅本人点击确认后才可推送给自己的 Agent", "Steering requires target owner approval")}
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

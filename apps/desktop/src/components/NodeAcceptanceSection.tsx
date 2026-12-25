import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCheck,
  CornerDownLeft,
  ExternalLink,
  Lock,
  Plus,
  Send,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import { nativeBridge, rossyApi } from "../api";
import { useI18n } from "../i18n";
import type {
  AcceptanceBrief,
  AcceptanceCheckItem,
  EnrichedWorkNode,
  ProjectSnapshot,
} from "../types";
import { formatRelativeTime } from "../utils/workflow";
import { DyadBadge } from "./DyadBadge";

function statusMeta(status: AcceptanceBrief["status"], isZh: boolean) {
  switch (status) {
    case "draft_dev_review":
      return {
        label: isZh ? "L2 研发预检待放行" : "L2 Dev Pre-flight",
        cls: "bg-wait-soft text-wait border border-wait/30",
      };
    case "awaiting_acceptance":
      return {
        label: isZh ? "L2 研发预检已放行" : "L2 Pre-flight Cleared",
        cls: "bg-done-soft text-done border border-done/30",
      };
    case "accepted":
      return {
        label: isZh ? "交付验收已通过" : "Accepted",
        cls: "bg-done-soft text-done border border-done/30",
      };
    case "changes_requested":
      return {
        label: isZh ? "已退回研发修复" : "Changes Requested",
        cls: "bg-collide-soft text-collide border border-collide/30",
      };
  }
}

export function NodeAcceptanceSection({
  node,
  snapshot,
  currentMemberId,
  memberName,
  onRefresh,
  onToast,
}: {
  node: EnrichedWorkNode;
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  memberName: (id: string) => string;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const { locale, t } = useI18n();
  const isZh = locale === "zh";

  const briefs = useMemo(
    () =>
      (snapshot.acceptanceBriefs ?? [])
        .filter((b) => b.sourceNodeId === node.id || b.targetNodeIds.includes(node.id))
        .sort((a, b) => b.version - a.version || b.updatedAt.localeCompare(a.updatedAt)),
    [snapshot.acceptanceBriefs, node.id],
  );

  const [creating, setCreating] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [draftSummary, setDraftSummary] = useState("");
  const [draftTestUrl, setDraftTestUrl] = useState("");
  const [draftCredHint, setDraftCredHint] = useState("");
  const [draftChecklistText, setDraftChecklistText] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [sendUrlDrafts, setSendUrlDrafts] = useState<Record<string, string>>({});
  const [rejectNoteByBrief, setRejectNoteByBrief] = useState<Record<string, string>>({});
  const [rejectBoxBriefId, setRejectBoxBriefId] = useState<string | null>(null);

  const isDevOwner = node.ownerMemberIds.includes(currentMemberId);
  const isProjectAdmin = Boolean(
    snapshot.project.adminMemberIds?.includes(currentMemberId) ||
      snapshot.members.find((m) => m.id === currentMemberId)?.workspaceRole === "admin",
  );
  const canGenerate = node.track === "engineering" && (isDevOwner || isProjectAdmin);

  async function handleGenerateBrief() {
    setCreating(true);
    try {
      const customLines = draftChecklistText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((title) => ({ title }));
      await rossyApi.createAcceptanceBrief(node.id, {
        ...(draftSummary.trim() ? { humanSummary: draftSummary.trim() } : {}),
        ...(draftTestUrl.trim() ? { testEntryUrl: draftTestUrl.trim() } : {}),
        ...(draftCredHint.trim() ? { testCredentialsHint: draftCredHint.trim() } : {}),
        ...(customLines.length > 0 ? { checklist: customLines } : {}),
      });
      setComposerOpen(false);
      setDraftSummary("");
      setDraftTestUrl("");
      setDraftCredHint("");
      setDraftChecklistText("");
      onToast(
        t(
          "已生成验收清单草稿，请确认测试环境就绪后点击发给验收方",
          "Acceptance brief drafted — confirm staging readiness before sending",
        ),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  async function handleSendToReviewers(brief: AcceptanceBrief) {
    setBusyId(brief.id);
    try {
      const testUrl = (sendUrlDrafts[brief.id] ?? brief.testEntryUrl ?? "").trim();
      const res = await rossyApi.sendAcceptanceBrief(brief.id, {
        ...(testUrl ? { testEntryUrl: testUrl } : {}),
      });
      onToast(
        isZh
          ? `已向 ${res.brief.reviewerMemberIds.length} 位验收方发出验收清单 v${res.brief.version}`
          : `Sent acceptance brief v${res.brief.version} to ${res.brief.reviewerMemberIds.length} reviewer(s)`,
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleItem(brief: AcceptanceBrief, item: AcceptanceCheckItem) {
    if (brief.status !== "awaiting_acceptance") return;
    setBusyId(item.id);
    try {
      const nextStatus =
        item.status === "passed" ? "failed" : item.status === "failed" ? "pending" : "passed";
      await rossyApi.updateAcceptanceCheckItem(brief.id, item.id, { status: nextStatus });
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleBounceClause(brief: AcceptanceBrief, item: AcceptanceCheckItem) {
    if (brief.status !== "awaiting_acceptance") return;
    setBusyId(item.id);
    try {
      if (item.status !== "failed") {
        await rossyApi.updateAcceptanceCheckItem(brief.id, item.id, { status: "failed" });
      }
      setRejectBoxBriefId(brief.id);
      setRejectNoteByBrief((prev) => {
        const existing = (prev[brief.id] ?? "").trim();
        if (existing.includes(item.title)) return prev;
        return {
          ...prev,
          [brief.id]: existing ? `${existing}\n- ${item.title}：` : `${item.title}：`,
        };
      });
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDecide(
    brief: AcceptanceBrief,
    decision: "accept" | "request_changes",
  ) {
    setBusyId(brief.id);
    try {
      const note = (rejectNoteByBrief[brief.id] ?? "").trim();
      const failedItemIds = brief.checklist
        .filter((i) => i.status === "failed")
        .map((i) => i.id);
      const res = await rossyApi.decideAcceptanceBrief(brief.id, {
        decision,
        ...(note ? { note } : {}),
        ...(decision === "request_changes" && failedItemIds.length > 0 ? { failedItemIds } : {}),
      });
      setRejectBoxBriefId(null);
      onToast(
        decision === "accept"
          ? t("验收清单已通过，下游发布流程已同步放行", "Acceptance passed and downstream unblocked")
          : res.followUpRequestId
            ? t(
                `已打回验收并自动在研发节点创建阻塞修复请求 (${res.followUpRequestId})`,
                `Requested changes and opened blocking request (${res.followUpRequestId})`,
              )
            : t("已打回验收清单给研发修复", "Changes requested from engineering"),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  if (briefs.length === 0 && !canGenerate) {
    return null;
  }

  return (
    <section
      data-testid="node-acceptance-section"
      className="max-w-[68ch] space-y-4 py-5"
    >
      {/* Hairline Section Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="h-4 w-4 text-accent" />
          <h3 className="text-section font-semibold tracking-tight text-ink">
            {t("研发交付验收清单", "Delivery Acceptance Brief")}
          </h3>
          {briefs.length > 0 && (
            <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-caption text-ink-2 tabular-nums">
              {briefs.length}
            </span>
          )}
        </div>
        {canGenerate && (
          <button
            type="button"
            data-testid="open-acceptance-composer"
            onClick={() => setComposerOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink transition-colors hover:border-rule-strong hover:bg-sunken"
          >
            <Plus className="h-3 w-3" />
            {composerOpen ? t("收起", "Close") : t("生成验收清单", "Draft Acceptance")}
          </button>
        )}
      </div>

      {/* Draft Composer */}
      {composerOpen && (
        <div className="space-y-2.5 border-y border-rule bg-paper/60 py-3.5 text-caption">
          <textarea
            value={draftSummary}
            onChange={(e) => setDraftSummary(e.target.value)}
            rows={2}
            placeholder={t(
              "人话变更摘要（留空将自动从上游 PRD、验收标准和 PR 合成）",
              "Plain product summary (leave blank to auto-synthesize from PRD & PR)",
            )}
            className="w-full rounded-btn border border-rule bg-surface px-2.5 py-2 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              value={draftTestUrl}
              onChange={(e) => setDraftTestUrl(e.target.value)}
              placeholder={t("测试 / 预发入口 URL（可选）", "Staging / Preview URL (optional)")}
              className="w-full rounded-btn border border-rule bg-surface px-2.5 py-1.5 font-mono text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
            />
            <input
              value={draftCredHint}
              onChange={(e) => setDraftCredHint(e.target.value)}
              placeholder={t("测试账号或开关说明（勿填真实密钥）", "Test hint / feature flag")}
              className="w-full rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
            />
          </div>
          <textarea
            value={draftChecklistText}
            onChange={(e) => setDraftChecklistText(e.target.value)}
            rows={3}
            placeholder={t(
              "自定义验收条目，每行一条（留空自动提取上游交接契约与 acceptanceCriteria）",
              "Custom check items, one per line (leave blank to auto-extract)",
            )}
            className="w-full rounded-btn border border-rule bg-surface px-2.5 py-2 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-ink-2 hover:text-ink"
            >
              {t("取消", "Cancel")}
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={() => void handleGenerateBrief()}
              className="rounded-btn bg-ink px-3 py-1 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {creating ? t("生成中...", "Generating...") : t("生成验收草稿", "Create Draft")}
            </button>
          </div>
        </div>
      )}

      {briefs.length === 0 ? (
        <p className="text-caption leading-relaxed text-ink-3">
          {t(
            "PR 合并或点击上方按钮可自动生成面向产品/测试的人话验收清单，经研发确认后一键发往飞书/钉钉/企微卡片验收。",
            "Draft a plain-language checklist on PR merge or click above to send verifiable acceptance cards to non-dev reviewers.",
          )}
        </p>
      ) : (
        <div className="divide-y divide-rule">
          {briefs.map((brief) => {
            const meta = statusMeta(brief.status, isZh);
            const totalCount = brief.checklist.length;
            const passedCount = brief.checklist.filter((i) => i.status === "passed").length;
            const failedCount = brief.checklist.filter((i) => i.status === "failed").length;
            const progressPct = totalCount > 0 ? Math.round((passedCount / totalCount) * 100) : 0;
            const isReviewer =
              brief.reviewerMemberIds.length === 0 ||
              brief.reviewerMemberIds.includes(currentMemberId) ||
              isProjectAdmin;
            const canSendBrief =
              brief.status === "draft_dev_review" &&
              (isDevOwner || brief.authorMemberId === currentMemberId || isProjectAdmin);
            const authorAgent = snapshot.agents.find(
              (a) => a.ownerMemberId === brief.authorMemberId && !a.revokedAt,
            );
            const downstreamNames = brief.targetNodeIds
              .map((tid) => snapshot.nodes.find((n) => n.id === tid)?.title)
              .filter(Boolean);

            return (
              <div
                key={brief.id}
                data-testid={`acceptance-brief-${brief.id}`}
                className="space-y-4 py-4 first:pt-1"
              >
                {/* Editorial Proof Header */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-flex items-center gap-1 rounded-tag px-2 py-0.5 font-medium ${meta.cls}`}>
                        {brief.status === "awaiting_acceptance" || brief.status === "accepted" ? (
                          <Check className="h-3 w-3" />
                        ) : brief.status === "draft_dev_review" ? (
                          <Lock className="h-3 w-3" />
                        ) : (
                          <XCircle className="h-3 w-3" />
                        )}
                        {meta.label}
                      </span>
                      <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono font-medium text-ink tabular-nums">
                        v{brief.version}
                      </span>
                      {brief.prRefs.length > 0 && (
                        <span className="font-mono text-ink-3 tabular-nums">
                          {brief.prRefs.map((pr) => `PR #${pr.number}`).join(" · ")}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-ink-3 tabular-nums">
                      {formatRelativeTime(brief.updatedAt)}
                    </span>
                  </div>

                  {/* Plain-language editorial summary */}
                  <p className="text-body leading-relaxed text-ink">{brief.humanSummary}</p>

                  {/* Author Dyad -> Reviewers handoff row */}
                  <div className="flex flex-wrap items-center gap-2 text-caption text-ink-2">
                    <DyadBadge
                      memberId={brief.authorMemberId}
                      memberName={memberName(brief.authorMemberId)}
                      agent={authorAgent ?? null}
                      size="xs"
                      showLabel
                    />
                    {brief.reviewerMemberIds.length > 0 && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-rule bg-paper px-2 py-0.5 text-ink-2">
                        <span>{t("移交验收", "Reviewers")}:</span>
                        <span className="font-medium text-ink">
                          {brief.reviewerMemberIds.map(memberName).join("、")}
                        </span>
                      </span>
                    )}
                  </div>

                  {/* Staging / Preview URL & Credentials */}
                  {(brief.testEntryUrl || brief.testCredentialsHint) && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-y border-rule bg-paper/60 px-3 py-2 text-caption">
                      {brief.testEntryUrl && (
                        <button
                          type="button"
                          onClick={() => void nativeBridge.openExternalUrl(brief.testEntryUrl!)}
                          className="inline-flex items-center gap-1.5 font-mono text-accent hover:underline"
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          <span className="truncate">{brief.testEntryUrl}</span>
                        </button>
                      )}
                      {brief.testCredentialsHint && (
                        <span className="text-ink-2">
                          {t("测试提示：", "Hint: ")}
                          {brief.testCredentialsHint}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Progress Strip */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                    <div className="flex items-center gap-2.5">
                      <span className="font-semibold text-ink">
                        {t("交付核验清单", "Verification Checklist")}
                      </span>
                      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-sunken">
                        <div
                          className="h-full rounded-full bg-done transition-[width] duration-200"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                      <span className="font-mono font-medium text-ink-2 tabular-nums">
                        {passedCount} / {totalCount} {t("已核验", "verified")}
                        {failedCount > 0 ? ` · ${failedCount} ${t("待修", "failed")}` : ""}
                      </span>
                    </div>
                    {brief.status === "awaiting_acceptance" && isReviewer && (
                      <span className="text-ink-3">
                        {t("退回修改将在研发节点建阻塞返工单", "Bouncing opens a blocking rework request")}
                      </span>
                    )}
                  </div>

                  {/* Tactile Editorial Checklist Rows */}
                  <div className="divide-y divide-rule border-y border-rule bg-surface">
                    {brief.checklist.map((item) => {
                      const interactive = brief.status === "awaiting_acceptance" && isReviewer;
                      return (
                        <div
                          key={item.id}
                          className="flex items-start justify-between gap-3 py-2.5 transition-colors hover:bg-paper/60"
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-2.5">
                            <button
                              type="button"
                              disabled={!interactive || busyId === item.id}
                              onClick={() => void handleToggleItem(brief, item)}
                              title={
                                interactive
                                  ? t(
                                      "点击切换：通过 / 不通过 / 待验",
                                      "Click to cycle: passed / failed / pending",
                                    )
                                  : undefined
                              }
                              className={`mt-0.5 inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-tag border transition-colors ${
                                item.status === "passed"
                                  ? "border-done bg-done text-ink-fg"
                                  : item.status === "failed"
                                    ? "border-collide bg-collide text-ink-fg"
                                    : "border-rule-strong bg-surface text-transparent"
                              } ${interactive ? "cursor-pointer hover:border-ink" : "cursor-default"}`}
                            >
                              {item.status === "failed" ? (
                                <XCircle className="h-3 w-3" />
                              ) : (
                                <Check className="h-3 w-3" />
                              )}
                            </button>
                            <div className="min-w-0 flex-1">
                              <div
                                className={`text-body font-medium leading-snug ${
                                  item.status === "passed"
                                    ? "text-ink-2"
                                    : item.status === "failed"
                                      ? "text-collide"
                                      : "text-ink"
                                }`}
                              >
                                {item.title}
                              </div>
                              {item.expectedBehavior && (
                                <div className="mt-0.5 text-caption leading-relaxed text-ink-2">
                                  {item.expectedBehavior}
                                </div>
                              )}
                              {(item.sourceRef || item.evidence) && (
                                <div className="mt-1 font-mono text-caption text-ink-3">
                                  {[item.sourceRef, item.evidence].filter(Boolean).join(" · ")}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Right Column: Verified Receipt or Per-Clause Rework Button */}
                          <div className="shrink-0 pt-0.5 text-caption">
                            {item.status === "passed" ? (
                              <span className="inline-flex items-center gap-1 font-mono text-done tabular-nums">
                                <Check className="h-3 w-3" />
                                {t("已核验", "Verified")}
                                {item.reviewedAt ? ` · ${formatRelativeTime(item.reviewedAt)}` : ""}
                              </span>
                            ) : item.status === "failed" ? (
                              <span className="inline-flex items-center gap-1 font-medium text-collide">
                                <XCircle className="h-3 w-3" />
                                {t("待修复", "Rework")}
                              </span>
                            ) : interactive ? (
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                onClick={() => void handleBounceClause(brief, item)}
                                className="rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink-2 transition-colors hover:border-collide/50 hover:bg-collide-soft hover:text-collide disabled:opacity-50"
                              >
                                {t("退回修改", "Bounce")}
                              </button>
                            ) : (
                              <span className="text-ink-3">{t("待验", "Pending")}</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Regression Risks & Caveats (clean hairline callouts, zero nested cards) */}
                {brief.regressionRisks.length > 0 && (
                  <div className="border-t border-rule pt-3 text-caption text-ink-2">
                    <div className="inline-flex items-center gap-1.5 font-semibold text-wait">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {t("回归关注点", "Regression Risks")}
                    </div>
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 leading-relaxed">
                      {brief.regressionRisks.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {brief.caveats.length > 0 && (
                  <div className="border-t border-rule pt-3 text-caption text-ink-3">
                    <div className="font-medium text-ink-2">{t("边界说明", "Caveats")}</div>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-relaxed">
                      {brief.caveats.map((c, i) => (
                        <li key={i}>{c}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Dev Pre-flight Private Staging Gate */}
                {canSendBrief && (
                  <div className="darkroom-tray overflow-hidden">
                    <div className="darkroom-tray-header flex items-center justify-between gap-2 px-3.5 py-2 text-caption">
                      <span className="inline-flex items-center gap-1.5 font-semibold">
                        <Lock className="h-3.5 w-3.5" />
                        {t("研发发布前预检 · 确认后送达验收方", "L2 Dev Pre-flight · Private Until Sent")}
                      </span>
                      <span className="font-mono" style={{ color: "var(--vault-ink-2)" }}>
                        draft_dev_review
                      </span>
                    </div>
                    <div className="space-y-2.5 p-3.5">
                      <input
                        value={sendUrlDrafts[brief.id] ?? brief.testEntryUrl ?? ""}
                        onChange={(e) =>
                          setSendUrlDrafts((prev) => ({ ...prev, [brief.id]: e.target.value }))
                        }
                        placeholder={t(
                          "发出前可补充测试 / 预发环境 URL（可选）",
                          "Optional staging URL before sending",
                        )}
                        className="w-full rounded-btn border px-2.5 py-1.5 font-mono text-caption outline-none"
                        style={{
                          backgroundColor: "var(--vault-header)",
                          borderColor: "var(--vault-border)",
                          color: "var(--vault-ink)",
                        }}
                      />
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={busyId === brief.id}
                          onClick={() => void handleSendToReviewers(brief)}
                          className="inline-flex items-center gap-1.5 rounded-btn px-3 py-1.5 text-caption font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
                          style={{
                            backgroundColor: "var(--vault-ink)",
                            color: "var(--vault-bg)",
                          }}
                        >
                          <Send className="h-3.5 w-3.5" />
                          {busyId === brief.id
                            ? t("发送中...", "Sending...")
                            : t("确认测试环境就绪并发给验收方", "Confirm & Send to Reviewers")}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Editorial Acceptance Gate Bar (Non-Dev Reviewers) */}
                {brief.status === "awaiting_acceptance" && isReviewer && (
                  <div className="space-y-2.5">
                    {rejectBoxBriefId === brief.id && (
                      <div className="space-y-2 border-y border-collide/35 bg-collide-soft/50 p-3">
                        <textarea
                          value={rejectNoteByBrief[brief.id] ?? ""}
                          onChange={(e) =>
                            setRejectNoteByBrief((prev) => ({
                              ...prev,
                              [brief.id]: e.target.value,
                            }))
                          }
                          rows={2}
                          placeholder={t(
                            "填写实测现象或复现步骤（提交后将自动在研发节点建阻塞修复请求）",
                            "Describe observed issue (opens a blocking request on the dev node)",
                          )}
                          className="w-full rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setRejectBoxBriefId(null)}
                            className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption text-ink-2 hover:text-ink"
                          >
                            {t("取消", "Cancel")}
                          </button>
                          <button
                            type="button"
                            disabled={busyId === brief.id}
                            onClick={() => void handleDecide(brief, "request_changes")}
                            className="inline-flex items-center gap-1 rounded-btn bg-collide px-3 py-1 text-caption font-semibold text-accent-fg hover:opacity-90 disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            {t("确认打回研发修复", "Confirm Request Changes")}
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="darkroom-tray flex flex-wrap items-center justify-between gap-3 px-3.5 py-3">
                      <div className="min-w-0 text-caption">
                        <div
                          className="font-mono"
                          style={{ color: "var(--vault-ink-2)" }}
                        >
                          {t("交付验收闸门", "Delivery Acceptance Gate")}
                        </div>
                        <div
                          className="mt-0.5 truncate font-medium"
                          style={{ color: "var(--vault-ink)" }}
                        >
                          {downstreamNames.length > 0
                            ? t(
                                `通过后自动解锁下游：${downstreamNames.join("、")}`,
                                `Unblocks downstream: ${downstreamNames.join(", ")}`,
                              )
                            : t("通过后同步推进下游节点", "Advances downstream workflow on pass")}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busyId === brief.id}
                          onClick={() => setRejectBoxBriefId(brief.id)}
                          className="inline-flex items-center gap-1 rounded-btn border px-2.5 py-1.5 text-caption font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                          style={{
                            borderColor: "var(--vault-border)",
                            color: "var(--vault-ink)",
                          }}
                        >
                          {t("退回上游修改", "Request Changes")}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === brief.id}
                          onClick={() => void handleDecide(brief, "accept")}
                          className="inline-flex items-center gap-1.5 rounded-btn bg-done px-3 py-1.5 text-caption font-semibold text-accent-fg transition-opacity hover:opacity-90 disabled:opacity-50"
                        >
                          <span className="inline-flex h-4 w-4 items-center justify-center rounded-tag bg-surface text-done">
                            <CornerDownLeft className="h-2.5 w-2.5" />
                          </span>
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {t("验收通过并放行下游", "Approve & Unblock")}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {brief.decisionNote && (
                  <div className="border-t border-rule pt-2 text-caption text-ink-2">
                    {t("验收备注：", "Note: ")}
                    {brief.decisionNote}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

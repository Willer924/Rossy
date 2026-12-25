import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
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

function statusMeta(status: AcceptanceBrief["status"], isZh: boolean) {
  switch (status) {
    case "draft_dev_review":
      return {
        label: isZh ? "待研发预审发出" : "Dev Pre-flight",
        cls: "bg-wait-soft text-wait",
      };
    case "awaiting_acceptance":
      return {
        label: isZh ? "待非研发验收" : "Awaiting Acceptance",
        cls: "bg-accent-soft text-accent",
      };
    case "accepted":
      return {
        label: isZh ? "验收已通过" : "Accepted",
        cls: "bg-done-soft text-done",
      };
    case "changes_requested":
      return {
        label: isZh ? "已打回修复" : "Changes Requested",
        cls: "bg-collide-soft text-collide",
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
      className="space-y-3 rounded-card border border-rule bg-surface p-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-caption font-semibold text-ink">
          <ClipboardCheck className="h-3.5 w-3.5 text-accent" />
          <span>{t("研发交付验收清单", "Delivery Acceptance Checklist")}</span>
          {briefs.length > 0 && (
            <span className="font-mono text-ink-3">{briefs.length}</span>
          )}
        </div>
        {canGenerate && (
          <button
            type="button"
            data-testid="open-acceptance-composer"
            onClick={() => setComposerOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2 py-0.5 text-caption font-medium text-ink hover:bg-sunken"
          >
            <Plus className="h-3 w-3" />
            {composerOpen ? t("收起", "Close") : t("生成验收清单", "Draft Acceptance")}
          </button>
        )}
      </div>

      {composerOpen && (
        <div className="space-y-2 rounded-btn border border-rule bg-paper p-3 text-caption">
          <textarea
            value={draftSummary}
            onChange={(e) => setDraftSummary(e.target.value)}
            rows={2}
            placeholder={t(
              "人话变更摘要（留空将自动从上游 PRD、验收标准和 PR 合成）",
              "Plain product summary (leave blank to auto-synthesize from PRD & PR)",
            )}
            className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              value={draftTestUrl}
              onChange={(e) => setDraftTestUrl(e.target.value)}
              placeholder={t("测试 / 预发入口 URL（可选）", "Staging / Preview URL (optional)")}
              className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 font-mono text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
            />
            <input
              value={draftCredHint}
              onChange={(e) => setDraftCredHint(e.target.value)}
              placeholder={t("测试账号或开关说明（勿填真实密钥）", "Test hint / feature flag")}
              className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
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
            className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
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
        <div className="text-caption text-ink-3">
          {t(
            "PR 合并或点击上方按钮可自动生成面向产品/测试的人话验收清单，经研发确认后一键发往飞书/钉钉/企微卡片验收。",
            "Draft a plain-language checklist on PR merge or click above to send verifiable acceptance cards to non-dev reviewers.",
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          {briefs.map((brief) => {
            const meta = statusMeta(brief.status, isZh);
            const passedCount = brief.checklist.filter((i) => i.status === "passed").length;
            const failedCount = brief.checklist.filter((i) => i.status === "failed").length;
            const isReviewer =
              brief.reviewerMemberIds.length === 0 ||
              brief.reviewerMemberIds.includes(currentMemberId) ||
              isProjectAdmin;
            const canSendBrief =
              brief.status === "draft_dev_review" &&
              (isDevOwner || brief.authorMemberId === currentMemberId || isProjectAdmin);

            return (
              <div
                key={brief.id}
                data-testid={`acceptance-brief-${brief.id}`}
                className="space-y-2 rounded-btn border border-rule bg-paper p-3 text-caption"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`rounded-tag px-2 py-0.5 font-medium ${meta.cls}`}>
                      {meta.label}
                    </span>
                    <span className="font-mono font-medium text-ink">v{brief.version}</span>
                    <span className="text-ink-3">
                      {passedCount}/{brief.checklist.length} {t("项通过", "passed")}
                      {failedCount > 0 ? ` · ${failedCount} ${t("项不通过", "failed")}` : ""}
                    </span>
                  </div>
                  <span className="text-ink-3">{formatRelativeTime(brief.updatedAt)}</span>
                </div>

                <p className="leading-relaxed text-ink">{brief.humanSummary}</p>

                {brief.reviewerMemberIds.length > 0 && (
                  <div className="text-ink-3">
                    {t("验收方：", "Reviewers: ")}
                    <span className="text-ink-2">
                      {brief.reviewerMemberIds.map(memberName).join("、")}
                    </span>
                  </div>
                )}

                {brief.testEntryUrl && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void nativeBridge.openExternalUrl(brief.testEntryUrl!)}
                      className="inline-flex items-center gap-1 font-mono text-accent hover:underline"
                    >
                      <ExternalLink className="h-3 w-3" />
                      {brief.testEntryUrl}
                    </button>
                  </div>
                )}
                {brief.testCredentialsHint && (
                  <div className="rounded-tag bg-surface px-2 py-1 text-ink-2">
                    {t("测试提示：", "Hint: ")}
                    {brief.testCredentialsHint}
                  </div>
                )}

                {/* Checklist Items */}
                <div className="divide-y divide-rule rounded-tag border border-rule bg-surface">
                  {brief.checklist.map((item) => {
                    const interactive = brief.status === "awaiting_acceptance" && isReviewer;
                    return (
                      <div
                        key={item.id}
                        className="flex items-start gap-2 px-2.5 py-2"
                      >
                        <button
                          type="button"
                          disabled={!interactive || busyId === item.id}
                          onClick={() => void handleToggleItem(brief, item)}
                          title={
                            interactive
                              ? t("点击切换：通过 / 不通过 / 待验", "Click to cycle: passed / failed / pending")
                              : undefined
                          }
                          className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-tag border transition-colors ${
                            item.status === "passed"
                              ? "border-done bg-done text-ink-fg"
                              : item.status === "failed"
                                ? "border-collide bg-collide text-ink-fg"
                                : "border-rule-strong bg-paper text-transparent"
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
                            className={`font-medium ${
                              item.status === "passed"
                                ? "text-ink-2 line-through"
                                : item.status === "failed"
                                  ? "text-collide"
                                  : "text-ink"
                            }`}
                          >
                            {item.title}
                          </div>
                          <div className="text-ink-3">{item.expectedBehavior}</div>
                          {(item.sourceRef || item.evidence) && (
                            <div className="mt-0.5 text-ink-3">
                              {[item.sourceRef, item.evidence].filter(Boolean).join(" · ")}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {brief.regressionRisks.length > 0 && (
                  <div className="rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-ink-2">
                    <div className="inline-flex items-center gap-1 font-medium text-wait">
                      <AlertTriangle className="h-3 w-3" />
                      {t("回归关注点", "Regression Risks")}
                    </div>
                    <ul className="mt-1 list-disc pl-4">
                      {brief.regressionRisks.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {brief.caveats.length > 0 && (
                  <div className="rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-ink-3">
                    <div className="font-medium text-ink-2">{t("边界说明", "Caveats")}</div>
                    <ul className="mt-1 list-disc pl-4">
                      {brief.caveats.map((c, i) => (
                        <li key={i}>{c}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Dev Pre-flight Send Action */}
                {canSendBrief && (
                  <div className="space-y-2 border-t border-rule pt-2">
                    <input
                      value={sendUrlDrafts[brief.id] ?? brief.testEntryUrl ?? ""}
                      onChange={(e) =>
                        setSendUrlDrafts((prev) => ({ ...prev, [brief.id]: e.target.value }))
                      }
                      placeholder={t(
                        "发出前可补充测试 / 预发环境 URL（可选）",
                        "Optional staging URL before sending",
                      )}
                      className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1 font-mono text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                    />
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={busyId === brief.id}
                        onClick={() => void handleSendToReviewers(brief)}
                        className="inline-flex items-center gap-1 rounded-btn bg-ink px-3 py-1 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                      >
                        <Send className="h-3 w-3" />
                        {busyId === brief.id
                          ? t("发送中...", "Sending...")
                          : t("确认测试环境就绪并发给验收方", "Confirm & Send to Reviewers")}
                      </button>
                    </div>
                  </div>
                )}

                {/* Non-dev Reviewer Decision Controls */}
                {brief.status === "awaiting_acceptance" && isReviewer && (
                  <div className="space-y-2 border-t border-rule pt-2">
                    {rejectBoxBriefId === brief.id && (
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
                        className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                      />
                    )}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {rejectBoxBriefId === brief.id ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setRejectBoxBriefId(null)}
                            className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-ink-2 hover:text-ink"
                          >
                            {t("取消", "Cancel")}
                          </button>
                          <button
                            type="button"
                            disabled={busyId === brief.id}
                            onClick={() => void handleDecide(brief, "request_changes")}
                            className="inline-flex items-center gap-1 rounded-btn border border-collide/50 bg-collide-soft px-3 py-1 font-medium text-collide hover:opacity-90 disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            {t("确认打回研发修复", "Confirm Request Changes")}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={busyId === brief.id}
                            onClick={() => setRejectBoxBriefId(brief.id)}
                            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-collide hover:bg-collide-soft disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            {t("有问题打回", "Request Changes")}
                          </button>
                          <button
                            type="button"
                            disabled={busyId === brief.id}
                            onClick={() => void handleDecide(brief, "accept")}
                            className="inline-flex items-center gap-1 rounded-btn bg-ink px-3 py-1 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {t("全部验收通过", "Approve All")}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {brief.decisionNote && (
                  <div className="text-ink-3">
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

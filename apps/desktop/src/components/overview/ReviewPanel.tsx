import { useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type { CoordinatorProposal } from "../../types";
import { canReviewProposal } from "../../utils/overview";
import { CoordinatorProposalCard } from "../shared/CoordinatorProposalCard";
import { InspectLink, person, type OverviewContext } from "./shared";

export function ReviewPanel({ ctx, item }: { ctx: OverviewContext; item: CoordinatorProposal }) {
  const { t, trError } = useI18n();
  const { snapshot, currentMemberId, onRefresh, onToast } = ctx;
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const options = item.actionPayload.decisionOptions ?? [];
  const selected = options.find(o => o.optionId === choice);
  const pending = item.status === "pending";
  const canDecide = pending && canReviewProposal(snapshot, item, currentMemberId);
  const targetId = item.actionPayload.suggestedCommentNodeId ?? item.relatedNodeIds[0];
  const target = snapshot.nodes.find(n => n.id === targetId);

  async function confirm() {
    if (!selected || !canDecide || !target || busy) return;
    setBusy(true);
    try {
      // Record the decision on the node. Personal-agent directives require a separate consent.
      await rossyApi.resolveCoordinatorProposal(item.id, {
        decision: "accept", chosenOptionId: selected.optionId, applySteerings: [],
      });
      onToast(t(`已在${target.title}发布评审结论`, `Decision published to ${target.title}`));
      onRefresh();
    } catch (err) {
      onToast(trError(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  if (!options.length && canDecide) {
    return <CoordinatorProposalCard proposal={item} snapshot={snapshot} compact
      currentMemberId={currentMemberId} onToast={onToast} onRefresh={onRefresh} onSelectNode={ctx.onInspectNode}/>;
  }
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-1">{item.relatedNodeIds.map(id => <InspectLink key={id} ctx={ctx} nodeId={id}/>)}</div>
    <h3 className="text-section font-semibold">{item.title}</h3>
    <p className="text-body leading-relaxed text-ink-2">{item.rationale}</p>
    {!pending && <div className="ov-box">
      <span className="text-body font-medium">
        {item.status === "dismissed" ? t("已忽略", "Dismissed") : item.status === "expired" ? t("已过期", "Expired") :
          t("已采纳", "Accepted")}
        {item.resolvedByMemberId && ` · ${person(snapshot, item.resolvedByMemberId)}`}
      </span>
      {item.resolvedActionNote && <p className="ov-note mt-1">{item.resolvedActionNote}</p>}
    </div>}
    {item.evidence.length > 0 && <details className="text-caption text-ink-2">
      <summary className="cursor-pointer py-1 font-medium text-ink">{t("评审依据", "Evidence")} · {item.evidence.length}</summary>
      {item.evidence.map((e, i) => <p key={i} className="mt-1">{e.label && <strong>{e.label} · </strong>}{e.quote}</p>)}
    </details>}
    {options.map(option =>
      <button type="button" className="ov-choice w-full" key={option.optionId}
        aria-pressed={selected === option && pending}
        disabled={!canDecide || busy} onClick={() => setChoice(option.optionId)}>
        <span className="flex justify-between gap-2 text-body font-semibold">
          {option.label}
          {canDecide && <span className="ov-radio"/>}
        </span>
        <span className="mt-1 block text-caption text-ink-2">{person(snapshot, option.proposedByMemberId)} · {option.proposedByAgentName}</span>
        <span className="mt-2 block text-body">{option.summary}</span>
        {option.hardConstraints.length > 0 && <span className="mt-1 block text-caption text-ink-2">
          <strong>{t("约束", "Constraints")}</strong> {option.hardConstraints.join(" · ")}
        </span>}
        {option.tradeoffs.length > 0 && <span className="mt-1 block text-caption text-ink-2">
          <strong>{t("取舍", "Tradeoffs")}</strong> {option.tradeoffs.join(" · ")}
        </span>}
      </button>)}
    {canDecide && <>
      {selected && target && <p className="ov-note">
        {t(`将以${person(snapshot, currentMemberId)}的身份，把结论发布到${target.title}的讨论中。不会向个人 Agent 发送指令。`,
          `Posts as ${person(snapshot, currentMemberId)} in ${target.title}. No personal agent will receive instructions.`)}
      </p>}
      <button type="button" disabled={!selected || busy || !target} className="ov-btn ov-primary w-full" onClick={() => void confirm()}>
        {selected ? t("确认并发布评审结论", "Confirm and publish") : t("请选择方案", "Select an option")}
      </button>
    </>}
  </div>;
}

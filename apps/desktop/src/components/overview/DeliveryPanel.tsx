import { OutputLinks, VersionWorkspace } from "../delivery/DeliveryVersions";
import { GrantStatus } from "../delivery/Continuation";
import { ArrowRight, Check, Eye, FileClock, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type { Delivery } from "../../utils/overview";
import { canPreviewInline, InlineArtifactPreviewCard } from "../NodeArtifactsSection";
import { InspectLink, Person, Receipt, person, type OverviewContext } from "./shared";

interface DeliveryProps {
  ctx: OverviewContext;
  item: Delivery;
}

export function DeliveryPanel({ ctx, item, onVersions }: DeliveryProps & { onVersions: () => void }) {
  const { t, trError } = useI18n();
  const { snapshot, currentMemberId, onRefresh, onToast } = ctx;
  const { source, target, artifact, memberId, dispatch, status } = item;
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const version = artifact.version ?? 1;
  const signed = item.signedVersion === version;
  const mine = memberId === currentMemberId;
  const sender = artifact.uploadedByMemberId ?? source.ownerMemberIds[0];
  const agent = artifact.uploadedByAgentId && snapshot.agents.find(a => a.id === artifact.uploadedByAgentId);
  const canRead = mine && status !== "queued" && status !== "current";
  const canPreview = canPreviewInline(artifact);

  async function receive(approve: boolean) {
    if (!mine || busy) return;
    setBusy(true);
    try {
      if (approve) {
        if (dispatch?.status === "awaiting_consent") await rossyApi.approveAgentDispatch(dispatch.id);
        else await rossyApi.dispatchArtifactToAgent(source.id, artifact.id, target?.id);
        onToast(t("已授权个人 Agent 读取，等待读取回执", "Approved. Waiting for the agent’s receipt."));
      } else {
        await rossyApi.acknowledgeNodeArtifact(source.id, artifact.id);
        onToast(t(`已签收 ${artifact.title} v${version}`, `Signed for ${artifact.title} v${version}`));
      }
      onRefresh();
    } catch (err) {
      onToast(trError(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-1">
      <InspectLink ctx={ctx} nodeId={source.id} />
      {target && <><ArrowRight size={14} className="text-ink-3"/><InspectLink ctx={ctx} nodeId={target.id}/></>}
    </div>
    {mine && dispatch && <GrantStatus dispatch={dispatch} snapshot={snapshot} onRefresh={onRefresh} onToast={onToast}/>}
    <div className="ov-box space-y-3">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-section font-semibold">{artifact.title}</h3>
        <span className="ov-tag font-mono">v{version}</span>
      </div>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-caption">
        <span className="text-ink-2">{t("提交人", "From")}</span>
        <span>{sender ? person(snapshot, sender) : "—"}{agent && ` · ${agent.name}`}</span>
        <span className="text-ink-2">{t("接收人", "To")}</span>
        <Person snapshot={snapshot} id={memberId} />
      </div>
      {artifact.summary && <p className="whitespace-pre-line text-body leading-relaxed text-ink-2">{artifact.summary}</p>}
      <div className="flex flex-wrap gap-2">
        {canPreview && <button className="ov-btn" type="button" aria-expanded={preview} onClick={() => setPreview(!preview)}>
          <Eye size={14}/>{preview ? t("收起预览", "Close preview") : t("查看成果", "Preview")}
        </button>}
        {!canPreview && /^https?:\/\//i.test(artifact.uri) &&
          <a href={artifact.uri} target="_blank" rel="noreferrer" className="ov-btn">{t("打开原文", "Open file")}</a>}
        <button type="button" className="ov-btn" onClick={onVersions}>
          <FileClock size={14}/>{t("版本追踪", "Version tracking")}
        </button>
      </div>
    </div>
    {preview && <InlineArtifactPreviewCard
      artifact={artifact}
      allSiblingArtifacts={item.revisions}
      targetNodeId={mine && target?.ownerMemberIds.includes(currentMemberId) ? target.id : undefined}
      currentMemberId={currentMemberId}
      onRefresh={onRefresh}
      onToast={onToast}
      onClose={() => setPreview(false)}
    />}
    <div className="space-y-2" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <Receipt item={item} />
        {signed && status !== "signed" && <span className="text-caption text-ink-2">{t("本人已签收", "Signed")}</span>}
      </div>
      {status === "queued" && <p className="ov-note">
        {t("个人 Agent 读取此版本后，回执会显示在这里。", "A receipt will appear here once the personal agent reads this revision.")}
      </p>}
      {canRead && <>
        <p className="ov-note">{t(`授权后，你的个人 Agent 可读取 v${version}。仅签收会记录你已收到成果。`,
          `Approval lets your personal agent read v${version}. Signing only records your receipt.`)}</p>
        <button type="button" disabled={busy} className="ov-btn ov-primary w-full" onClick={() => void receive(true)}>
          <ShieldCheck size={16}/>{t(`授权我的 Agent 读取 v${version}`, `Allow my agent to read v${version}`)}
        </button>
      </>}
      {mine && !signed && <button type="button" disabled={busy} className="ov-btn w-full" onClick={() => void receive(false)}>
        <Check size={15}/>{t("仅本人签收", "Sign for myself only")}
      </button>}
    </div>
  </div>;
}

export function VersionPanel({ ctx, item, deliveries, select, open }: DeliveryProps & {
  deliveries: Delivery[];
  select: (id: string) => void;
  open: (id: string) => void;
}) {
  const { t } = useI18n();
  const { artifact } = item;
  const forArtifact = deliveries.filter(d => d.source.id === item.source.id && d.artifact.id === artifact.id);
  return <div className="space-y-4">
    <InspectLink ctx={ctx} nodeId={item.source.id} />
    <div className="space-y-1">
      <h3 className="text-section font-semibold">{artifact.title} <span className="ov-tag font-mono">v{artifact.version ?? 1}</span></h3>
      <p className="ov-note">{t("回执按接收人和版本记录。签收与 Agent 读取分别统计。", "Each recipient has separate human and agent receipts per revision.")}</p>
    </div>
    <div className="space-y-2">
      {forArtifact.map(row =>
        <button type="button" key={row.id} aria-pressed={row.id === item.id} className="ov-choice w-full" onClick={() => select(row.id)}>
          <span className="flex items-center justify-between gap-1">
            <Person snapshot={ctx.snapshot} id={row.memberId} compact />
            {row.target && <span className="truncate text-caption text-ink-2">{row.target.title}</span>}
          </span>
          <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
            <Receipt item={row} />
            {row.status === "queued" && row.agentVersion && row.agentVersion < (row.artifact.version ?? 1) && (
              <span className="text-caption text-wait">
                {t(`上次读取 v${row.agentVersion}`, `Prior read v${row.agentVersion}`)}
              </span>
            )}
            {(row.pendingImpactCount ?? 0) > (row.unknownImpactCount ?? 0) && (
              <span className="rounded-tag bg-wait-soft px-1.5 py-0.5 text-caption font-medium text-wait">
                {t("待复核", "Review due")}
              </span>
            )}
            {Boolean(row.unknownImpactCount) && (
              <span className="rounded-tag bg-wait-soft px-1.5 py-0.5 text-caption font-medium text-wait">
                {t("影响待确认", "Impact pending")}
              </span>
            )}
            {row.referenceOnly && !row.pendingImpactCount && (
              <span className="text-caption text-ink-3">{t("仅追踪引用","Reference only")}</span>
            )}
            {row.signedVersion && row.status !== "signed" &&
              <span className="text-caption text-ink-2">{t(`本人签收 v${row.signedVersion}`, `Signed v${row.signedVersion}`)}</span>}
          </span>
        </button>)}
    </div>
    {item.target && <OutputLinks target={item.target} ctx={ctx} sourceId={item.source.id} onlyKey={item.artifact.logicalKey??item.artifact.title}/>}
    <VersionWorkspace ctx={ctx} node={item.source} artifactId={item.artifact.id}
      selectedTargetId={item.target?.id} selectedMemberId={item.memberId}/>
    <div className="ov-box space-y-2">
      <h4 className="text-caption font-semibold">{person(ctx.snapshot, item.memberId)} · {t("版本记录", "Revision history")}</h4>
      {[...item.revisions].sort((a, b) => (b.version ?? 1) - (a.version ?? 1)).map(rev => {
        const agentRead = rev.agentReadBy?.[item.memberId];
        const signed = rev.acknowledgedBy?.[item.memberId];
        const reads = (rev.agentReads?.[item.memberId] ?? (agentRead ? [agentRead] : []))
          .filter(r=>r.version === (rev.version ?? 1)).map(r=>r.agentName).join(" / ");
        const ack = signed?.version === (rev.version ?? 1);
        return <div key={rev.id} className="flex items-start gap-2 text-caption text-ink-2">
          <span className="font-mono">v{rev.version ?? 1}</span>
          <span>{[reads && t(`${reads} 已读取`, `Read by ${reads}`),
            ack && t("本人已签收", "Signed")].filter(Boolean).join(" · ") || t("暂无回执", "No receipt")}</span>
        </div>;
      })}
    </div>
    {!item.referenceOnly && <button type="button" className="ov-btn ov-primary w-full" onClick={() => open(item.id)}>
      {t("查看成果交接", "Open handoff")}<ArrowRight size={14}/>
    </button>}
  </div>;
}

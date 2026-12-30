import { isDemoNode } from "../../utils/firstCollaboration";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, LockKeyhole, Settings } from "lucide-react";
import { canReceiveGrant, type DispatchPurpose } from "../../../../../packages/protocol/src/delivery.ts";
import type { ProjectSnapshot } from "../../types";
import { subscribeConsent, type ConsentPrompt } from "../../utils/dispatchConsent";
import { useI18n } from "../../i18n";
import { Dialog } from "../ui/Dialog";

export function DispatchConsent({
  snapshot,
  memberId,
  onOpenAgentSettings,
}: {
  snapshot: ProjectSnapshot;
  memberId: string;
  onOpenAgentSettings?: () => void;
}) {
  const { t } = useI18n();
  const [prompt, setPrompt] = useState<ConsentPrompt | null>(null);
  const [purpose, setPurpose] = useState<DispatchPurpose>("collaboration");
  const [agentId, setAgent] = useState("");
  const pending = useRef<ConsentPrompt | null>(null);
  const cancelText = t("未授权，内容尚未发送", "Cancelled. No material shared.");
  const cancel = useCallback(() => {
    pending.current?.cancel(cancelText);
    pending.current = null;
    setPrompt(null);
  }, [cancelText]);
  useEffect(() => {
    const remove = subscribeConsent(next => {
      if (pending.current) { next.cancel(cancelText); return; }
      pending.current = next;
      setAgent(""); setPurpose("collaboration"); setPrompt(next);
    });
    return () => { remove(); pending.current?.cancel(cancelText); pending.current = null; };
  }, [cancelText]);
  if (!prompt) return null;

  const dispatch = snapshot.agentDispatches?.find(d => d.id === prompt.dispatchId && d.recipientMemberId === memberId);
  const requestId = dispatch?.requestId ?? prompt.requestId;
  const request = requestId && snapshot.threadItems.find(it => it.request?.requestId === requestId);
  const source = snapshot.nodes.find(n => n.id === (dispatch?.sourceNodeId ?? prompt.nodeId ?? (request && request.nodeId)));
  const target = snapshot.nodes.find(n => n.id === (dispatch?.nodeId ?? prompt.targetNodeId));
  const artifact = source?.artifactRefs.find(a => a.id === (dispatch?.artifactId ?? prompt.artifactId));
  const eligibleByPurpose: Record<DispatchPurpose, ProjectSnapshot["agents"]> = {
    collaboration: snapshot.agents.filter(a => canReceiveGrant(a, memberId, snapshot.project.id, "collaboration")),
    analysis: snapshot.agents.filter(a => canReceiveGrant(a, memberId, snapshot.project.id, "analysis")),
    private_draft: snapshot.agents.filter(a => canReceiveGrant(a, memberId, snapshot.project.id, "private_draft")),
  };
  const eligible = eligibleByPurpose[purpose];
  const chosen = eligible.find(a => a.id === agentId) ?? (!agentId && eligible.length === 1 ? eligible[0] : undefined);
  const stale = !source || (!!prompt.dispatchId && (!dispatch || dispatch.status !== "awaiting_consent")) ||
      (!request && !artifact) || artifact?.status === "superseded";
  const content = artifact?.previewText || (request && request.body) || artifact?.summary || dispatch?.summary;
  const hasText = !!artifact?.previewText;
  const sim = source?.id.startsWith("node_sim_") || dispatch?.senderMemberId.startsWith("m_sim_");
  const approve = () => {
    if (pending.current !== prompt || !chosen || stale) return;
    prompt.accept({agentId: chosen.id, purpose});
    pending.current = null;
    setPrompt(null);
  };
  const openAgentSettings = () => {
    cancel();
    onOpenAgentSettings?.();
  };
  const unavailableReason = purpose === "analysis"
    ? t(
        "当前已接入的个人 Agent 均包含写入权限，无法直接用于“仅分析 · Rossy 只读”模式。可前往“设置 → 我的 Agent”新建或调整一个仅含“读取工作流”权限的只读 Agent。",
        "Your connected personal agents include write scopes and cannot run in read-only analysis mode. Open Settings → My Agents to configure a read-only agent.",
      )
    : purpose === "private_draft"
      ? t(
          "当前已接入的个人 Agent 均包含公开写入权限，无法直接用于“仅生成私有草稿”模式。可前往“设置 → 我的 Agent”配置一个仅含“读取工作流 + 私密草稿”权限的受限 Agent。",
          "Your connected personal agents include shared write scopes and cannot run in private-draft-only mode. Open Settings → My Agents to configure a read + private-draft agent.",
        )
      : t(
          "当前没有可用于本项目的个人 Agent。可先由本人签收处理，或前往“设置 → 我的 Agent”接入并授权个人 Agent。",
          "No personal agent is available for this project yet. You can handle it yourself or open Settings → My Agents to connect one.",
        );
  return createPortal(<div className="rd-layer">
    <Dialog open title={t("确认个人 Agent 授权","Review agent access")} onClose={cancel}
      subtitle={snapshot.project.name + (sim ? t(" · 演示数据"," · Demo") : "")}
      footer={<div className="rd-row justify-end">
        <button type="button" className="rd-button" onClick={cancel}>{t("暂不授权","Cancel")}</button>
        <button type="button" className="rd-button" data-primary="true" disabled={!chosen || stale} onClick={approve}>
          <LockKeyhole size={14}/>{t("确认授权","Approve access")}
        </button>
      </div>}>
      <div className="rd-stack">
        {source && isDemoNode(source) && <span className="rd-tip">{t("演示数据 · 不计入真实协作进度","Demo data · excluded from real collaboration")}</span>}
        <div>
          <div className="rd-heading">{artifact?.title ?? dispatch?.title ?? source?.title} {artifact && "v" + (artifact.version ?? 1)}</div>
          <div className="rd-row rd-muted">{source?.title}{target && target.id !== source?.id && <><ArrowRight size={13}/>{target.title}</>}</div>
        </div>
        <div className="rd-muted">
          {source?.groupVisibility === "group_only" ? t("来源可见范围 · 指定小组、节点负责人和管理员","Source · group, owners and admins") :
            t("来源可见范围 · 当前项目成员","Source · project members")}
          <div>{t("本次交接只发送给下方选中的 Agent，不改变原有项目权限。","Only the chosen agent receives this handoff. Existing project access is unchanged.")}</div>
        </div>
        <div className="rd-tip">
          <strong>{artifact ? hasText ? t("将共享正文、摘要和版本信息","Document text, summary and version")
            : t("将共享文件或链接、摘要和版本信息","File or URL, summary and version")
            : t("将共享请求内容和验收标准","Request and acceptance criteria")}</strong>
          {content && <div className="rd-scroll mt-1">{content.slice(0,900)}{content.length > 900 ? "…" : ""}</div>}
          {request && request.request?.acceptanceCriteria.map((line,i) => <div key={i}>· {line}</div>)}
          {artifact && !hasText && <div className="rd-muted">{artifact.sourceUrl ?? artifact.uri}</div>}
        </div>
        <label className="rd-field">{t("允许用途","Allowed purpose")}
          <select className="rd-input" value={purpose} onChange={e=>{setPurpose(e.target.value as DispatchPurpose);setAgent("");}}>
            <option value="collaboration">
              {t("按当前权限协作","Current permissions")}
              {eligibleByPurpose.collaboration.length === 0 ? t("（暂无可用 Agent）"," (no eligible agent)") : ""}
            </option>
            <option value="analysis">
              {t("仅分析 · Rossy 只读","Analysis · read-only in Rossy")}
              {eligibleByPurpose.analysis.length === 0 ? t("（需只读权限 Agent · 当前不可用）"," (requires read-only agent · unavailable)") : ""}
            </option>
            <option value="private_draft">
              {t("仅生成私有草稿","Private drafts only")}
              {eligibleByPurpose.private_draft.length === 0 ? t("（需仅含读取+私密草稿权限 Agent · 当前不可用）"," (requires restricted draft agent · unavailable)") : ""}
            </option>
          </select>
        </label>
        <label className="rd-field">{t("接收方 · 仅限本人的 Agent","Recipient · your agents only")}
          <select className="rd-input" disabled={!eligible.length} value={chosen?.id ?? ""} onChange={e=>setAgent(e.target.value)}>
            <option value="" disabled>{eligible.length ? t("请选择接收方","Choose recipient") : t("没有匹配的 Agent","No matching agent")}</option>
            {eligible.map(a=><option key={a.id} value={a.id}>{a.name} · {a.kind}</option>)}
          </select>
        </label>
        {stale ? <div role="alert" className="rd-error">{t("交接已变化，请关闭后重新查看。","This handoff changed. Reopen it.")}</div> :
          !eligible.length ? (
            <div data-testid="dispatch-consent-empty-callout" className="space-y-2 rounded-btn border border-wait/40 bg-wait-soft/60 p-3 text-caption text-ink">
              <div className="font-medium text-wait">
                {purpose === "collaboration"
                  ? t("暂无可接收此交接的个人 Agent", "No eligible personal agent")
                  : t("当前用途暂无权限匹配的受限 Agent", "No restricted-scope agent matches this purpose")}
              </div>
              <p className="leading-relaxed text-ink-2">{unavailableReason}</p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {purpose !== "collaboration" && eligibleByPurpose.collaboration.length > 0 && (
                  <button
                    type="button"
                    className="rd-button"
                    onClick={() => { setPurpose("collaboration"); setAgent(""); }}
                  >
                    {t("切回按当前权限协作", "Switch back to current permissions")}
                  </button>
                )}
                {onOpenAgentSettings ? (
                  <button type="button" className="rd-button" onClick={openAgentSettings}>
                    <Settings size={14} />
                    {t("前往设置 → 我的 Agent", "Open Settings → My Agents")}
                  </button>
                ) : (
                  <span className="text-caption text-ink-2">
                    {t("提示：可在“设置 → 我的 Agent”中配置受限权限 Agent。", "Tip: configure a restricted-scope agent in Settings → My Agents.")}
                  </span>
                )}
              </div>
            </div>
          ) :
          <div className="rd-muted">{t("仅授权本次内容。限制适用于 Rossy 内的操作，无法约束外部工具。领取前可以撤销。","Access applies to this content. Restrictions apply within Rossy only. Revoke before delivery.")}</div>}
      </div>
    </Dialog>
  </div>,document.body);
}

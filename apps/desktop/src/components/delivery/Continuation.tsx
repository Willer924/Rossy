import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Clock3, RotateCcw, ShieldCheck } from "lucide-react";
import { canReceiveGrant, type ContinuationView, type SessionContinuation } from "../../../../../packages/protocol/src/delivery.ts";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type { AgentDispatchItem, AgentSession, ProjectSnapshot } from "../../types";
import { Dialog } from "../ui/Dialog";

interface Props {
  snapshot: ProjectSnapshot;
  onToast: (s: string) => void;
  onRefresh: () => void;
}
export function GrantStatus({snapshot, dispatch, onToast, onRefresh}: Props & {dispatch: AgentDispatchItem}) {
  const {t} = useI18n();
  const [busy, setBusy] = useState(false);
  if (dispatch.status !== "approved_for_agent") return null;
  const ag = snapshot.agents.find(a=>a.id === dispatch.grant?.agentId);
  const revoke = async () => {
    setBusy(true);
    try {
      await rossyApi.dismissAgentDispatch(dispatch.id);
      onToast(t("已撤销此次授权","Access revoked"));
    } catch (err) { onToast(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); onRefresh(); }
  };
  return <div className="rd-tip">
    <div className="rd-row">
      <strong>{ag?.name ?? t("个人 Agent","Personal agent")}</strong>
      {dispatch.grant?.purpose === "analysis" ? t("仅分析","Read only") :
        dispatch.grant?.purpose === "private_draft" ? t("私有草稿","Private drafts") : t("当前权限","Current permissions")}
    </div>
    {dispatch.releasedAt ? t("客户端已领取，尚未收到回执。已发出的副本无法撤回。","Delivered, awaiting receipt. Delivered copies cannot be recalled.") :
      <div className="rd-row mt-1">{t("尚未领取","Not collected yet")}
        <button type="button" className="rd-button" disabled={busy} onClick={revoke}>{t("撤销授权","Revoke access")}</button>
      </div>}
  </div>;
}

export function Continuation({snapshot, session, onToast, onRefresh}: Props & {session:AgentSession}) {
  const {t} = useI18n();
  const [open,setOpen] = useState(false);
  const [view,setView] = useState<ContinuationView>();
  const [note,setNote] = useState("");
  const [last,setLast] = useState("");
  const [result,setResult] = useState<SessionContinuation["externalResult"]>("unknown");
  const [checked,setChecked] = useState(false);
  const [method,setMethod] = useState("manual");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const close = useCallback(()=>setOpen(false),[]);
  const [retry,setRetry] = useState(0);
  const agents = snapshot.agents.filter(a=>canReceiveGrant(a,session.memberId,snapshot.project.id,"collaboration"));
  const prior = view?.record;
  const obsolete = !!prior && prior.revision !== view?.revision;
  const locked = prior?.releasedAt && !obsolete;
  const routing = session.continuation && (!prior || session.continuation.savedAt >= prior.savedAt)
    ? session.continuation : prior;
  const saved = session.continuation?.obsolete ? t("接续条件已变，请重新核对","Recheck changed conditions") :
    routing?.status === "manual" ? t("已由本人接手","Taken over manually") :
    routing?.receivedAt ? t("Agent 已回执","Agent receipt received") :
    routing?.releasedAt ? t("已交付，等待回执","Delivered, awaiting receipt") :
    routing?.status === "delegated" ? t("等待指定 Agent 领取","Waiting for selected agent") :
    routing ? t("已保存接续说明","Notes saved") : null;
  useEffect(()=>{
    if (!open) return;
    let ignore = false;
    setView(undefined); setError(""); setChecked(false);
    void rossyApi.getContinuation(session.id).then(v=>{
      if (ignore) return;
      const rec = v.record;
      setView(v);
      if (!retry) {
        setNote(rec?.note ?? ""); setLast(rec?.lastConfirmed ?? "");
        setMethod(rec?.targetAgentId ?? "manual");
      }
      setResult(rec?.revision === v.revision ? rec.externalResult : "unknown");
    },e=>{if (!ignore) setError(e.message);});
    return ()=>{ignore = true;};
  },[open,session.id,retry]);
  async function save(status: SessionContinuation["status"]) {
    if (!view || !note.trim() || !last.trim() || busy) return;
    setBusy(true); setError("");
    try {
      const v = await rossyApi.saveContinuation(session.id,{
        status, revision:view.revision, savedAt:prior?.savedAt, lastConfirmed:last, note, externalResult:result,
        versionsChecked:checked, ...(status === "delegated" ? {targetAgentId:method} : {}),
      });
      setView(v); setOpen(false);
      onToast(status === "delegated" ? t("接续说明已排队，等待个人 Agent 领取","Continuation queued for your agent") :
        status === "manual" ? t("已记录由本人接手","Manual takeover recorded") : t("接续说明已保存，仅本人可见","Private notes saved"));
      onRefresh();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const ready = !!view && !busy && !!last.trim() && !!note.trim() && !locked;
  const node = snapshot.nodes.find(n=>n.id===session.nodeId);
  const latest = node?.artifactRefs.filter(a=>a.role!=="working_draft" && a.status!=="draft" && a.status!=="superseded")
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0];
  return <>
    <div className="rd-tip">
      <div>{t("最近心跳","Last heartbeat")} · {new Date(session.lastHeartbeatAt).toLocaleString()}</div>
      {routing?.savedAt && <div>{t("本人确认","Confirmed by me")} · {new Date(routing.savedAt).toLocaleString()}</div>}
      <div>{latest ? t("最近保存","Latest output") + " · " + latest.title + " v" + (latest.version??1) : t("暂无已保存的交付","No saved output")}</div>
      <div>{session.blockerReason || session.currentStep}</div>
    </div>
    <button type="button" className="rd-button" onClick={()=>{ setRetry(0); setOpen(true); }}>
      <RotateCcw size={14}/>{saved ?? t("接续任务","Resume work")}
    </button>
    {open && createPortal(<div className="rd-layer">
      <Dialog open onClose={close} title={t("任务接续","Resume work")}
        subtitle={snapshot.nodes.find(n=>n.id===session.nodeId)?.title} footer={
          <div className="rd-row justify-end">
            <button className="rd-button" disabled={!ready} onClick={()=>save("saved")}>
              {prior?.status === "delegated" ? t("取消委派并保存","Cancel handoff and save") : t("仅保存说明","Save notes only")}
            </button>
            <button className="rd-button" data-primary="true" disabled={!ready || !checked || result==="unknown" ||
              (method!=="manual" && !agents.some(a=>a.id===method))} onClick={()=>save(method==="manual" ? "manual":"delegated")}>
              {method==="manual"? t("确认本人接手","Take over") : t("确认交给 Agent","Send to agent")}
            </button>
          </div>}>
        <div className="rd-stack">
          <div className="rd-tip">
            {prior && <div>{t("本人最后确认","Last confirmed by me")} · {new Date(prior.savedAt).toLocaleString()}</div>}
            <strong className="rd-row"><Clock3 size={14}/>{session.agentName || session.agentId} · {t("最近心跳","Last heartbeat")} {new Date(session.lastHeartbeatAt).toLocaleString()}</strong>
            <div>{session.currentStep}</div>{session.blockerReason && <div>{session.blockerReason}</div>}
            {saved && <div>{saved} {prior?.savedAt && new Date(prior.savedAt).toLocaleString()}</div>}
            {obsolete && <div className="rd-error">{t("上次记录后版本或任务状态有变化，请重新核对。","Task or evidence changed. Check again.")}</div>}
          </div>
          {error && <div role="alert" className="rd-error">{error} <button type="button" className="rd-button" onClick={()=>setRetry(n=>n+1)}>{t("刷新核对","Reload")}</button></div>}
          {!view && !error && <span>{t("正在核对交接记录…","Loading records…")}</span>}
          {view && <>
            <label className="rd-field">{t("最后确认成功的步骤","Last confirmed step")}
              <input className="rd-input" maxLength={300} readOnly={!!locked} value={last} onChange={e=>setLast(e.target.value)} placeholder={t("例如，邮件草稿 v2 已保存","Example: draft v2 saved")}/>
            </label>
            <label className="rd-field">{t("剩余事项和等待对象","Next actions and dependencies")}
              <textarea className="rd-input" maxLength={1200} readOnly={!!locked} value={note} onChange={e=>setNote(e.target.value)}/>
            </label>
            <label className="rd-field">{t("外部操作结果","External actions")}
              <select className="rd-input" value={result} disabled={!!locked} onChange={e=>setResult(e.target.value as typeof result)}>
                <option value="unknown">{t("尚未核实 · 仅可保存","Unknown · notes only")}</option>
                <option value="none">{t("未发生外部操作","No external action")}</option>
                <option value="verified">{t("已核实结果，不重复执行","Result verified, do not repeat")}</option>
              </select>
            </label>
            <div className="rd-muted">{view.versions.map(a=>a.title+" v"+a.version).join(" · ") || t("暂无已发布成果","No published deliverables")}</div>
            {!locked && <>
              <label className="rd-choice"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/>{t("我已核对当前任务和成果版本","I checked the current work and revisions")}</label>
              <label className="rd-field">{t("接手方式","Continue with")}
                <select className="rd-input" value={method} onChange={e=>setMethod(e.target.value)}>
                  <option value="manual">{t("由本人处理","Handle personally")}</option>
                  {agents.map(a=><option key={a.id} value={a.id}>{a.name}{a.id === session.agentId ? t(" · 原 Agent"," · Original agent") : ""}</option>)}
                </select>
              </label>
            </>}
            <div className="rd-row rd-muted"><ShieldCheck size={14}/>{t("本人保存的说明仅在确认委派后分享给所选 Agent。领取回执不代表执行成功。","A selected agent receives these notes only on confirmation. A receipt does not indicate execution.")}</div>
          </>}
        </div>
      </Dialog>
    </div>,document.body)}
  </>;
}

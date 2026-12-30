import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, FileDiff, Link2, Plus, Split, X } from "lucide-react";
import type { DeliveryRule, ImpactPreview, ImpactPublication, ImpactReview } from "../../../../../packages/protocol/src/delivery.ts";
import type { ArtifactRef, EnrichedWorkNode, ProjectSnapshot } from "../../types";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import { Dialog } from "../ui/Dialog";
import { selectLatestActiveArtifacts } from "../../utils/handoff";

type Ctx = {
  snapshot: ProjectSnapshot; currentMemberId: string; onRefresh: () => void; onToast: (msg: string) => void;
};
type SourceProps = {ctx:Ctx; source:EnrichedWorkNode; base:ArtifactRef};
const keyOf = (a:ArtifactRef)=>a.logicalKey ?? a.title;
const outputs = (n:EnrichedWorkNode)=>selectLatestActiveArtifacts(n.artifactRefs)
  .filter(a=>a.status!=="superseded" && a.status!=="draft" && a.role!=="working_draft");
const person = (s:ProjectSnapshot,id:string)=>s.members.find(m=>m.id===id)?.displayName ?? "—";
const edit = (ctx:Ctx, n:EnrichedWorkNode, art?:ArtifactRef) => n.ownerMemberIds.includes(ctx.currentMemberId) ||
  art?.uploadedByMemberId === ctx.currentMemberId || ctx.snapshot.project.adminMemberIds?.includes(ctx.currentMemberId) ||
  ctx.snapshot.members.some(m=>m.id===ctx.currentMemberId && m.workspaceRole==="admin");
const errorText = (e:unknown)=>e instanceof Error ? e.message : String(e);
function FormLayer({title,subtitle,children,close,footer}: {
  title:string; subtitle:string; children:ReactNode; close:()=>void; footer:ReactNode;
}) {
  return createPortal(<div className="rd-layer"><Dialog open title={title} subtitle={subtitle} maxWidth="max-w-xl"
    onClose={close} footer={footer}><div className="rd-stack">{children}</div></Dialog></div>, document.body);
}
function Rules({ctx,source,base,close}:SourceProps & {close:()=>void}) {
  const {t}=useI18n();
  const [items,setItems]=useState<Array<{id?:string;label:string}>>(base.rules?.length ? base.rules : [{label:""}]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const save=async()=>{
    setBusy(true);
    try {
      await rossyApi.setDeliveryRules(source.id,base.id,items);
      ctx.onRefresh(); close(); ctx.onToast(t("规则范围已更新","Rule scope updated"));
    } catch(e){setError(errorText(e));} finally {setBusy(false);}
  };
  return <FormLayer title={t("关键规则","Key rules")} subtitle={base.title+" · v"+(base.version??1)} close={close}
    footer={<button type="button" className="rd-button" data-primary="true" onClick={save} disabled={busy||items.some(i=>!i.label.trim())}>{t("保存规则","Save rules")}</button>}>
    <p className="rd-muted">{t("用稳定的名称标记被下游引用的内容。修改名称会保留原关联，拆分或删除后需要重新确认。","Use stable names for cited sections. Renaming preserves links. Splitting or deleting requires reconfirmation.")}</p>
    {items.map((r,i)=><div className="rd-row" key={r.id??i}>
      <input className="rd-input rd-fill" maxLength={100} placeholder={t("例如，邀请有效期","Example: invitation expiry")}
        aria-label={t("规则","Rule")+" "+(i+1)} value={r.label} onChange={e=>setItems(items.map((x,n)=>n===i?{...x,label:e.target.value}:x))}/>
      <button type="button" className="rd-button" aria-label={t("移除规则","Remove rule")+" "+(i+1)}
        onClick={()=>setItems(items.filter((_,n)=>n!==i))}><X size={14}/></button>
    </div>)}
    <button type="button" className="rd-button self-start" onClick={()=>setItems([...items,{label:""}])} disabled={items.length>=24}><Plus size={14}/>{t("添加规则","Add rule")}</button>
    {!items.length && <div className="rd-error">{t("保存将移除所有规则。后续影响需人工确认。","Saving removes every rule and requires manual confirmation.")}</div>}
    {error && <p role="alert" className="rd-error">{error}</p>}
  </FormLayer>;
}

function RuleChoices({items,selected,update}: {items:DeliveryRule[]; selected:string[];update:(ids:string[])=>void}) {
  return <div className="space-y-2">{items.map(r=><label key={r.id} className="rd-choice">
    <input type="checkbox" checked={selected.includes(r.id)} onChange={e=>update(e.target.checked?
      [...selected,r.id]:selected.filter(id=>id!==r.id))}/>{r.label}
  </label>)}</div>;
}

function PublishRevision({ctx,source,base,close}:SourceProps & {close:()=>void}) {
  const {t}=useI18n();
  const url = /^https?:\/\//i.test(base.uri);
  const [mode,setMode]=useState<"link"|"markdown">(url?"link":"markdown");
  const [body,setBody]=useState(url?base.uri:"");
  const [loading,setLoading]=useState(!!base.previewText && !url);
  const [summary,setSummary]=useState("");
  const [ids,setIds]=useState<string[]>([]);
  const [format,setFormat]=useState(false);
  const [preview,setPreview]=useState<ImpactPreview>();
  const [changes,setChanges]=useState<NonNullable<ImpactPublication["overrides"]>>([]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const spec={baseId:base.id,changedRuleIds:ids,formattingOnly:format};
  useEffect(()=>{
    if (!base.previewText || url) return;
    let cancelled=false;
    const read = base.uri.startsWith("/api/v1/artifacts/") ?
      rossyApi.fetchArtifactBlob(base.uri).then(x=>x.blob.text()) : Promise.resolve(base.previewText);
    void read.then(text=>{if(!cancelled)setBody(text);},e=>{if(!cancelled)setError(errorText(e));})
      .finally(()=>{if(!cancelled)setLoading(false);});
    return ()=>{cancelled=true;};
  },[base.id]);
  async function submit(){
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (!preview) {
        const result = await rossyApi.previewImpact(source.id,spec);
        setChanges([]); setPreview(result);
      } else {
        const result=await rossyApi.addNodeArtifact(source.id,{
          title:base.title, logicalKey:keyOf(base), mode, ...(mode==="link"?{uri:body.trim()}:{content:body}),
          summary:summary.trim(), role:"handoff", uploadedByMemberId:ctx.currentMemberId,
          impact:{...spec,revision:preview.revision,overrides:changes},
        });
        ctx.onToast(t("已发布新版","Published revision")+" v"+result.artifact.version);
        ctx.onRefresh(); close();
      }
    } catch(e){setError(errorText(e)); if(preview)setPreview(undefined);}
    finally{setBusy(false);}
  }
  const final = (preview?.rows??[]).map(row=>{
    const match = changes.find(ch=>ch.nodeId===row.nodeId && ch.outputId===row.outputId);
    return {row,match,decision:match?.decision??row.decision};
  });
  const recipients = [...new Set(final.filter(r=>r.decision==="review").flatMap(r=>r.row.memberIds))].filter(id=>id!==ctx.currentMemberId);
  const unknown = final.filter(r=>r.decision==="unknown").length;
  return <FormLayer title={preview?t("确认变更影响","Confirm impact"):t("发布新版本","Publish revision")}
    subtitle={base.title+" · v"+(base.version??1)+" → v"+((base.version??1)+1)}
    close={close} footer={<div className="rd-row justify-end">
      {preview && <button type="button" className="rd-button" disabled={busy} onClick={()=>{setPreview(undefined);setChanges([]);}}>{t("返回编辑","Edit")}</button>}
      <button type="button" className="rd-button" data-primary="true" disabled={busy||loading||!body.trim()||(!ids.length&&!format)||changes.some(x=>!x.note.trim())}
        onClick={submit}>{preview?<Check size={15}/>:<Split size={15}/>}{preview?t("确认发布","Confirm publication"):t("预览变更影响","Preview impact")}</button>
    </div>}>
    {!preview ? <>
      <label className="rd-field">{t("新版内容","New content")}
        <select className="rd-input" value={mode} disabled={loading} onChange={e=>{setMode(e.target.value as typeof mode);setBody("");}}>
          <option value="markdown">{t("Markdown 文档","Markdown")}</option>
          <option value="link">{t("外部链接 · 仅关联","External link · link only")}</option>
        </select>
        {mode==="link"? <input type="url" placeholder="https://" className="rd-input" value={body} onChange={e=>setBody(e.target.value)}/> :
          <textarea className="rd-input" rows={7} value={body} disabled={loading} placeholder={t("填写新版正文","Enter the new revision")} onChange={e=>setBody(e.target.value)}/>}
      </label>
      <label className="rd-field">{t("本次变更摘要","Change summary")}<input className="rd-input" maxLength={500} value={summary} onChange={e=>setSummary(e.target.value)}/></label>
      <div className="rd-heading">{t("哪些规则发生变化？","Which rules changed?")}</div>
      {!base.rules?.length && <div className="rd-muted">{t("请先在关键规则中标记文档范围。","Define key rules before selecting affected sections.")}</div>}
      <RuleChoices items={base.rules??[]} selected={ids} update={v=>{setIds(v);setFormat(false);}}/>
      <label className="rd-choice"><input type="checkbox" checked={format} onChange={e=>{setIds([]);setFormat(e.target.checked);}}/>{t("仅调整排版，确认规则与含义均未变化","Formatting only. Rules and meaning are unchanged.")}</label>
    </> : <>
      <div className="rd-tip">
        <strong>{t("计划站内通知","Will notify in Rossy")} · {recipients.map(id=>person(ctx.snapshot,id)).join(", ")||t("无","None")}</strong>
        <div>{t("待发布人确认","For the publisher to check")} · {unknown}　{t("此预览不会发送消息或启动 Agent。","Preview does not notify anyone or start agents.")}</div>
      </div>
      {!final.length && <p className="rd-muted">{t("当前范围内没有直接下游。","No direct downstream branches in view.")}</p>}
      {final.map(({row,match,decision})=>{
        const target=ctx.snapshot.nodes.find(n=>n.id===row.nodeId);
        const out=target?.artifactRefs.find(a=>a.id===row.outputId);
        const scope=row.ruleIds.map(id=>base.rules?.find(r=>r.id===id)?.label).filter(Boolean).join(" · ");
        const others=changes.filter(c=>c!==match);
        return <div key={row.nodeId+":"+row.outputId} className="rd-line">
          <div className="rd-row">
            <strong className="rd-fill">{row.title}{out && " · "+out.title}</strong>
            <select aria-label={row.title+t("复核范围"," review scope")} className="rd-input rd-fill" value={decision} disabled={format}
              onChange={e=>setChanges(e.target.value===row.decision ? others :
                [...others,{nodeId:row.nodeId,outputId:row.outputId,decision:e.target.value as "review"|"keep",note:""}])}>
              {row.decision==="unknown" && <option value="unknown">{t("影响待确认","Unknown impact")}</option>}
              <option value="review" disabled={!row.memberIds.length}>{t("需复核","Review")}</option>
              <option value="keep">{t("维持原结论","Keep result")}</option>
            </select>
          </div>
          <div className="rd-muted">{row.memberIds.map(id=>person(ctx.snapshot,id)).join(", ")||t("待指定负责人","Needs an owner")}
            {" · "}{row.citedVersion ? "v"+row.citedVersion+" · " : ""}{scope||t("缺少明确条款引用","No explicit rule reference")}</div>
          {match && <input aria-label={t("调整依据","Justification")} className="rd-input" placeholder={t("填写调整依据","Explain this change")}
            value={match.note} onChange={e=>setChanges([...others,{...match,note:e.target.value}])}/>}
        </div>;
      })}
    </>}
    {error && <div className="rd-error" role="alert">{error}</div>}
  </FormLayer>;
}

export function SourceTools({ctx,source,base}:SourceProps){
  const {t}=useI18n();
  const [mode,setMode]=useState<"rules"|"publish" | null>(null);
  const close = useCallback(()=>setMode(null),[]);
  if (!edit(ctx,source,base) || base.status==="superseded" || base.role==="working_draft" || base.status==="draft") return null;
  return <div className="rd-row">
    <button className="rd-button" type="button" onClick={()=>setMode("rules")}>
      <Link2 size={14}/>{t("关键规则","Key rules")} · {base.rules?.length??0}
    </button>
    {!!base.rules?.length && <button className="rd-button" type="button" onClick={()=>setMode("publish")}>
      <FileDiff size={14}/>{t("发布新版并预览影响","Publish with impact preview")}
    </button>}
    {mode==="rules" && <Rules ctx={ctx} source={source} base={base} close={close}/>}
    {mode==="publish" && <PublishRevision ctx={ctx} source={source} base={base} close={close}/>}
  </div>;
}

function LinkRevision({ctx,target,upstream,output,close}:{
  ctx:Ctx; target:EnrichedWorkNode; upstream:EnrichedWorkNode[]; output:ArtifactRef; close:()=>void;
}){
  const {t}=useI18n();
  const artifacts=upstream.flatMap(n=>n.artifactRefs.filter(a=>a.role!=="working_draft" && a.status!=="draft")
    .map(a=>({node:n,artifact:a}))).sort((a,b)=>b.artifact.updatedAt.localeCompare(a.artifact.updatedAt));
  const refs=ctx.snapshot.deliveryReferences?.filter(r=>r.outputId===output.id)??[];
  const [selected,setSelected]=useState(refs[0]?.artifactId??artifacts[0]?.artifact.id);
  const [rules,setRules]=useState<string[]>(refs[0]?.ruleIds??[]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const current=artifacts.find(x=>x.artifact.id===selected);
  const prior=refs.find(r=>r.artifactId===selected);
  async function save(remove=false){
    if(!current || busy) return;
    setBusy(true);
    try {
      await rossyApi.linkDelivery(target.id,{sourceNodeId:current.node.id,outputId:output.id,artifactId:current.artifact.id,ruleIds:rules,remove});
      ctx.onRefresh(); close();
    } catch(e){setError(errorText(e));} finally {setBusy(false);}
  }
  return <FormLayer title={t("关联交付依据","Link supporting version")} subtitle={output.title+" v"+(output.version??1)}
    close={close} footer={<>
      {prior && <button className="rd-button" type="button" disabled={busy} onClick={()=>save(true)}>{t("移除此引用","Remove link")}</button>}
      <button className="rd-button" data-primary="true" type="button" disabled={!current || busy} onClick={()=>save()}>{t("确认引用","Confirm link")}</button>
    </>}>
    <label className="rd-field">{t("交付实际采用的上游版本","Upstream version actually used")}
      <select className="rd-input" value={selected} onChange={e=>{
        setSelected(e.target.value);setRules(refs.find(r=>r.artifactId===e.target.value)?.ruleIds??[]);
      }}>
        {artifacts.map(x=><option key={x.artifact.id} value={x.artifact.id}>{x.node.title} · {x.artifact.title} v{x.artifact.version??1}{x.artifact.status==="superseded"?t(" · 历史版本"," · Earlier"):""}</option>)}
      </select>
    </label>
    {current?.artifact.rules?.length ? <RuleChoices items={current.artifact.rules} selected={rules} update={setRules}/> : null}
    {!rules.length && <div className="rd-tip">{t("将引用整份文档。未来变更的影响范围需人工确认。","The whole document will be linked. Future changes require a manual scope check.")}</div>}
    {error && <p role="alert" className="rd-error">{error}</p>}
  </FormLayer>;
}

export function OutputLinks({ctx,target,onlyKey,sourceId}:{ctx:Ctx;target:EnrichedWorkNode;onlyKey?:string;sourceId?:string}){
  const {t}=useI18n();
  const [outputId,setOutputId]=useState("");
  const close=useCallback(()=>setOutputId(""),[]);
  const upstream=ctx.snapshot.nodes.filter(n=>target.dependsOn.includes(n.id) && outputs(n).length &&
    (!sourceId||n.id===sourceId));
  const all=outputs(target);
  const selected=all.find(a=>a.id===outputId);
  if(!upstream.length) return null;
  return <div className="rd-stack">
    <div className="rd-heading"><Link2 size={15}/>{t("当前交付引用","Current output references")}</div>
    {!all.length && <p className="rd-muted">{t("下游提交成果后可关联实际采用的版本。","Attach the version used once a downstream output exists.")}</p>}
    {all.map(out=>{
      const links=ctx.snapshot.deliveryReferences?.filter(r=>r.outputId===out.id).flatMap(r=>{
        const parent=upstream.find(n=>n.id===r.sourceNodeId);
        const art=parent?.artifactRefs.find(a=>a.id===r.artifactId);
        if(!art || (onlyKey && keyOf(art)!==onlyKey)) return [];
        return [{r,art}];
      })??[];
      return <div key={out.id}>
        <div className="rd-row">
          <span className="rd-fill">{out.title} v{out.version??1}</span>
          {edit(ctx,target,out)&& <button type="button" className="rd-button" onClick={()=>setOutputId(out.id)}>
            {t("关联依据","Link source")}</button>}
        </div>
        {links.length ? links.map(({r,art})=><div className="rd-muted" key={r.artifactId}>
          {art.title} v{art.version??1} · {r.ruleIds.map(id=>art.rules?.find(x=>x.id===id)?.label??t("规则已变更","Rule changed")).join(" / ")||t("整份文档","Entire document")}
          {" · "}{person(ctx.snapshot,r.confirmedBy)}
        </div>):<div className="rd-muted">{t("尚未声明采用版本","No version declared")}</div>}
      </div>;
    })}
    {selected && <LinkRevision ctx={ctx} upstream={upstream} output={selected} target={target} close={close}/>}
  </div>;
}

export function ReviewItem({ctx,row,selected}: {ctx:Ctx;row:ImpactReview;selected?:boolean}){
  const {snapshot,currentMemberId}=ctx;
  const {t}=useI18n();
  const [note,setNote]=useState("");
  const [result,setResult]=useState("");
  const [busy,setBusy]=useState(false);
  const source=snapshot.nodes.find(n=>n.id===row.sourceNodeId);
  const target=snapshot.nodes.find(n=>n.id===row.nodeId);
  const art=source?.artifactRefs.find(a=>a.id===row.artifactId);
  if(!art||!target||!source) return null;
  const prior=target.artifactRefs.find(a=>a.id===row.outputId);
  const subject = prior ? target.title + " · " + prior.title + " v" + (prior.version ?? 1) : target.title;
  const candidates = outputs(target)
    .filter(a => a.role !== "reference" || (prior && keyOf(a) === keyOf(prior)))
    .sort((a, b) => prior ? Number(keyOf(b) === keyOf(prior)) - Number(keyOf(a) === keyOf(prior)) : 0);
  const unknown=row.decision==="unknown";
  const canReview=unknown ? row.createdBy===currentMemberId : edit(ctx,target,prior);
  const done=row.resolution||row.decision==="keep";
  const label=row.resolution==="adopted"?t("已声明采用","Adopted"):
    row.resolution==="superseded"?t("已有新版","Superseded"):
    done?t("维持原结论","Unchanged"):unknown?t("影响待确认","Confirm scope"):t("需复核","Review");
  async function resolve(action:"review"|"keep"|"adopted"|"unaffected"){
    setBusy(true);
    try {
      await rossyApi.resolveImpact(snapshot.project.id,row.id,{action,resultId:result,note});
      ctx.onRefresh();ctx.onToast(t("已记录复核结论","Review recorded"));
    } catch(e){ctx.onToast(errorText(e));}finally{setBusy(false);}
  }
  return <div className="rd-stack rd-panel" role="group" aria-label={subject}>
    <div className="rd-row">
      {selected && <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-caption text-ink-2">{t("当前分支","Selected branch")}</span>}
      <strong className="rd-fill">{subject}</strong>
      <b className={done?"text-caption text-ink-2":"text-caption text-wait"}>{label}</b>
    </div>
    <div className="rd-muted">
      {t("上游变更","Upstream change")} · {art.title} v{art.version??1} ·{" "}
      {row.changedRuleIds.map(id=>art.rules?.find(r=>r.id===id)?.label||t("规则有调整","Rule changed")).join(" / ")||t("仅排版","Formatting only")}
    </div>
    {(row.note || row.resolvedBy) && <div className="rd-muted">{[row.note,row.resolvedBy && person(snapshot,row.resolvedBy)].filter(Boolean).join(" · ")}</div>}
    {canReview && !done && <>
      {!unknown && <div className="rd-row">
        <select aria-label={t("采用新版的成果","Output using new version")} className="rd-input rd-fill" value={result} onChange={e=>setResult(e.target.value)}>
          <option value="">{t("选择采用新版的成果","Select updated output")}</option>
          {candidates.map(x=><option key={x.id} value={x.id}>{x.title} v{x.version??1}</option>)}
        </select>
        <button className="rd-button" type="button" disabled={!result||busy} onClick={()=>resolve("adopted")}>{t("确认采用","Confirm use")}</button>
      </div>}
      <input className="rd-input" placeholder={t("填写判断依据","Explain this decision")} aria-label={t("判断依据","Decision evidence")} value={note} onChange={e=>setNote(e.target.value)} maxLength={320}/>
      <div className="rd-row">
        {unknown && <button type="button" className="rd-button" data-primary="true" disabled={!note.trim()||busy} onClick={()=>resolve("review")}>{t("交由下游复核","Route to owner")}</button>}
        <button type="button" className="rd-button" disabled={!note.trim()||busy} onClick={()=>resolve(unknown?"keep":"unaffected")}>{t("确认无需修改","No changes needed")}</button>
      </div>
    </>}
  </div>;
}

export function VersionWorkspace({ctx,node,artifactId,selectedTargetId,selectedMemberId}: {
  ctx:Ctx;node:EnrichedWorkNode;artifactId?:string;selectedTargetId?:string;selectedMemberId?:string;
}) {
  const {t}=useI18n();
  const docs=outputs(node).filter(a=>(!artifactId||a.id===artifactId)&&edit(ctx,node,a));
  const focused = new Set(selectedTargetId ? [selectedTargetId] : selectedMemberId
    ? ctx.snapshot.nodes.filter(n => n.ownerMemberIds.includes(selectedMemberId)).map(n => n.id) : []);
  const pending = (r: ImpactReview) => !r.resolution && r.decision !== "keep";
  const reviews=(ctx.snapshot.impactReviews??[]).filter(r=>
    (r.sourceNodeId===node.id||r.nodeId===node.id)&&(!artifactId||r.artifactId===artifactId) && r.resolution!=="superseded")
    .sort((a,b) => Number(focused.has(b.nodeId)) - Number(focused.has(a.nodeId)) ||
      Number(pending(b)) - Number(pending(a)));
  const canLink=node.dependsOn.length>0 && outputs(node).length>0 && !artifactId;
  if(!docs.length && !reviews.length && !canLink) return null;
  return <details className="rd-panel">
    <summary className="rd-heading"><span className="rd-fill">{t("版本依据与变更复核","Version references & review")}</span>
      {reviews.some(r=>pending(r) && r.decision==="unknown")
        ? <span className="text-caption text-wait">{t("影响待确认","Impact pending")}</span>
        : reviews.some(pending) && <span className="text-caption text-wait">{t("待复核","Review due")}</span>}
    </summary>
    <div className="rd-stack">
      {docs.map(art=><div key={art.id} className="space-y-1">
        <div className="rd-muted">{art.title} v{art.version??1}</div>
        <SourceTools ctx={ctx} source={node} base={art}/>
      </div>)}
      {canLink&&<OutputLinks ctx={ctx} target={node}/>}
      {reviews.map(r=><ReviewItem key={r.id} row={r} ctx={ctx} selected={focused.has(r.nodeId)}/>)}
    </div>
  </details>;
}

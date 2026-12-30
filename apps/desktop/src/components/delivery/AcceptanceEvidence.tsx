import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { Images, RotateCcw, X } from "lucide-react";
import type { EvidenceMark } from "../../../../../packages/protocol/src/delivery.ts";
import type { AcceptanceBrief, AcceptanceCheckItem, ArtifactRef, ProjectSnapshot } from "../../types";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import { Dialog } from "../ui/Dialog";

interface Props {
  brief:AcceptanceBrief;
  snapshot:ProjectSnapshot;
  onRefresh:()=>void;
  onToast:(message:string)=>void;
}
function Screenshot({art,marks,update}: {art:ArtifactRef;marks:EvidenceMark[];update?:(next:EvidenceMark[])=>void}) {
  const {t}=useI18n();
  const [url,setUrl]=useState("");
  const [error,setError]=useState("");
  const [rect,setRect]=useState<EvidenceMark>();
  const start=useRef<{x:number;y:number} | null>(null);
  useEffect(()=>{
    let cancelled=false;
    let objectUrl="";
    void rossyApi.fetchArtifactBlob(art.uri).then(({blob})=>{
      if(cancelled) return;
      objectUrl=URL.createObjectURL(blob);setUrl(objectUrl);
    },e=>{if(!cancelled)setError(e.message);});
    return ()=>{cancelled=true;if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[art.uri]);
  const point=(e:PointerEvent<HTMLDivElement>)=>{
    const r=e.currentTarget.getBoundingClientRect();
    const unit=(x:number)=>Math.max(0, Math.min(1,x));
    return {x:unit((e.clientX-r.left)/r.width), y:unit((e.clientY-r.top)/r.height)};
  };
  const shape=(e:PointerEvent<HTMLDivElement>)=>{
    if(!start.current) return;
    const dst=point(e),src=start.current;
    return {x:Math.min(src.x,dst.x),y:Math.min(src.y,dst.y),width:Math.abs(src.x-dst.x),height:Math.abs(src.y-dst.y),note:""};
  };
  if(!url) return <div className="rd-muted">{error||t("正在读取截图…","Loading image…")}</div>;
  return <div className="relative w-full overflow-hidden rounded-btn" style={{touchAction:update?"none":"auto",cursor:update?"crosshair":"auto"}}
    onPointerDown={e=>{
      if(!update||marks.length>=12||!e.isPrimary||e.button!==0) return;
      start.current=point(e);e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e=>{if(start.current && e.isPrimary)setRect(shape(e));}}
    onPointerCancel={()=>{start.current=null;setRect(undefined);}}
    onPointerUp={e=>{
      if(!update||!start.current||!e.isPrimary) return;
      const area=shape(e);
      start.current=null;setRect(undefined);
      if(area && area.width>.015 && area.height>.015)update([...marks,area]);
    }}>
    <img src={url} alt={art.title} draggable={false} className="pointer-events-none block h-auto w-full select-none"/>
    {[...marks,...(rect?[rect]:[])].map((m,i)=><div key={i} className="pointer-events-none absolute rounded-tag border-2 border-collide bg-collide/10"
      style={{left:m.x*100+"%",top:m.y*100+"%",width:m.width*100+"%",height:m.height*100+"%"}}>
      <span className="rounded-tag bg-collide px-1 text-caption text-ink-fg">{i+1}</span>
    </div>)}
  </div>;
}

function serializedMarksNote(marks?: EvidenceMark[]): string {
  return (marks ?? []).map((m, i) => `${i + 1}. ${m.note.trim()}`).join(" / ");
}

function distinctReviewerNote(note?: string, marks?: EvidenceMark[]): string | null {
  const trimmed = note?.trim();
  if (!trimmed) return null;
  if (!marks?.length) return trimmed;
  if (trimmed === serializedMarksNote(marks)) return null;
  return trimmed;
}

export function CheckEvidence({snapshot,brief,item,editable,onRefresh,onToast}:Props & {item:AcceptanceCheckItem;editable:boolean}){
  const {t}=useI18n();
  const [open,setOpen]=useState(false);
  const [target,setTarget]=useState("");
  const [evidence,setEvidence]=useState("");
  const [imageId,setImage]=useState("");
  const [marks,setMarks]=useState<EvidenceMark[]>([]);
  const [status,setStatus]=useState(item.status);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const close=useCallback(()=>setOpen(false),[]);
  const previous=item.previous;
  const prior=previous && snapshot.acceptanceBriefs?.find(b=>b.id===previous.briefId)?.checklist.find(i=>i.id===previous.itemId);
  const priorNote=prior ? distinctReviewerNote(prior.reviewerNote, prior.verification?.marks) : null;
  const all=snapshot.nodes.find(n=>n.id===brief.sourceNodeId)?.artifactRefs.filter(a=>
    a.uri.startsWith("/api/v1/artifacts/")&&/^image\/(?:png|jpeg|webp|gif)$/.test(a.mimeType??"")&&a.role!=="working_draft"&&a.status!=="draft")??[];
  const old=all.find(a=>a.id===prior?.verification?.imageId);
  const current=all.find(a=>a.id===imageId);
  function show(){
    setTarget(item.verification?.target??"");setEvidence(item.evidence??"");setImage(item.verification?.imageId??"");
    setMarks(item.verification?.marks??[]);setStatus(item.status);setError("");setOpen(true);
  }
  async function save(){
    setBusy(true); setError("");
    try {
      const notes=serializedMarksNote(marks);
      await rossyApi.updateAcceptanceCheckItem(brief.id,item.id,{status,evidence,
        ...(notes?{note:notes}:{}),verification:{target:target.trim(), ...(imageId?{imageId,marks}:{})}});
      onRefresh();close();onToast(t("核验记录已保存","Evidence saved"));
    } catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  if(!editable&&!item.verification&&!prior&&!item.reviewerNote&&!item.evidence)return null;
  return <div className="mt-2 space-y-1">
    {previous && <div className="rd-muted">{previous.carried?t("沿用","Retained from"):previous.status==="failed"?t("上次未通过","Failed in"):t("重新核验","Recheck from")} v{previous.version}
      {prior?.reviewerNote && !previous.carried && " · "+prior.reviewerNote}</div>}
    {item.verification && <div className="rd-muted">{item.verification.target}
      {item.verification.marks?.length ? " · "+item.verification.marks.length+t(" 条批注"," annotations"):""}</div>}
    {item.reviewerNote && <div className="rd-muted">{item.reviewerNote}</div>}
    <button type="button" className="rd-button" onClick={show}><Images size={14}/>
      {editable?t("核验证据与批注","Evidence & annotation"):t("查看证据","View evidence")}</button>
    {open && createPortal(<div className="rd-layer"><Dialog open onClose={close} maxWidth="max-w-2xl"
      title={item.title} subtitle={item.expectedBehavior}
      footer={<div className="rd-row justify-end">
        <button type="button" className="rd-button" onClick={close}>
          {editable ? t("取消","Cancel") : t("关闭","Close")}
        </button>
        {editable && <button type="button" className="rd-button" data-primary="true" disabled={busy||!target.trim()||marks.some(m=>!m.note.trim())}
          onClick={save}>{t("保存核验记录","Save check")}</button>}
      </div>}>
      <div className="rd-stack">
        {prior && <div className="rd-tip space-y-1">
          <strong>{t("上一版","Previous")} v{previous?.version}{prior.verification?.target ? ` · ${prior.verification.target}` : ""}</strong>
          {prior.evidence?.trim() && <p>{prior.evidence}</p>}
          {priorNote && <p>{priorNote}</p>}
          {prior.verification?.marks?.map((m,i)=><p key={i}>{i+1}. {m.note}</p>)}
        </div>}
        {editable ? (
          <>
            <label className="rd-field">{t("构建、页面或素材版本","Build, page or asset revision")}
              <input className="rd-input" maxLength={200} placeholder={t("例如，邀请邮件 v3 或 build 42","e.g. Invitation v3 or build 42")}
                value={target} onChange={e=>setTarget(e.target.value)}/>
            </label>
            <label className="rd-field">{t("验证说明或结果链接","Check notes or evidence link")}
              <textarea className="rd-input" maxLength={500} value={evidence} onChange={e=>setEvidence(e.target.value)}/>
            </label>
          </>
        ) : (
          <>
            <div className="rd-field">
              <span>{t("构建、页面或素材版本","Build, page or asset revision")}</span>
              <div className="rounded-btn border border-rule bg-paper px-3 py-2 text-body font-normal text-ink">
                {target || <span className="text-ink-3">{t("未填写","Not specified")}</span>}
              </div>
            </div>
            <div className="rd-field">
              <span>{t("验证说明或结果链接","Check notes or evidence link")}</span>
              <div className="whitespace-pre-wrap rounded-btn border border-rule bg-paper px-3 py-2 text-body font-normal text-ink">
                {evidence || <span className="text-ink-3">{t("无验证说明","No check notes")}</span>}
              </div>
            </div>
          </>
        )}
        {editable && <label className="rd-field">{t("本节点截图 · 可选","Screenshot on this node · optional")}
          <select className="rd-input" value={imageId} disabled={marks.length>0}
            onChange={e=>{setImage(e.target.value);setMarks([]);}}>
            <option value="">{t("不关联截图","No image")}</option>{all.map(a=><option key={a.id} value={a.id}>{a.title} v{a.version??1}</option>)}
          </select>
          {!all.length && <span>{t("在本节点交付文档中上传 PNG、JPG 或 WebP 截图后即可选择。","Upload a screenshot as a deliverable on this node first.")}</span>}
          {!!marks.length && <span>{t("移除当前批注后可更换截图。","Remove annotations before changing images.")}</span>}
        </label>}
        {(old || current) && <div className="rd-pair">
          {old && <div><p className="rd-muted">{t("上一版","Previous")} · {old.title} v{old.version??1}</p>
            <Screenshot key={old.id} art={old} marks={prior?.verification?.marks??[]}/></div>}
          {current && <div><p className="rd-muted">{t("本次","Current")} · {current.title} v{current.version??1}</p>
            <Screenshot key={current.id} art={current} marks={marks} update={editable?setMarks:undefined}/></div>}
        </div>}
        {current && editable && <div className="rd-row rd-muted">{t("在本次截图上拖动圈选，或添加整图批注。","Drag to annotate, or comment on the entire image.")}
          <button type="button" className="rd-button" disabled={marks.length>=12} onClick={()=>setMarks([...marks,{x:0,y:0,width:1,height:1,note:""}])}>{t("整图批注","Full image")}</button>
        </div>}
        {marks.map((m,i)=> editable ? (
          <div className="rd-row" key={i}>
            {i+1}<input aria-label={t("批注","Annotation")+" "+(i+1)} className="rd-input rd-fill" maxLength={240}
              value={m.note} onChange={e=>setMarks(marks.map((v,n)=>n===i?{...v,note:e.target.value}:v))}/>
            <button type="button" className="rd-button" aria-label={t("删除批注","Remove annotation")} onClick={()=>setMarks(marks.filter((_,n)=>n!==i))}><X size={14}/></button>
          </div>
        ) : (
          <div className="rd-row rounded-btn border border-rule bg-paper px-3 py-2 text-body text-ink" key={i}>
            <span className="font-mono text-caption font-semibold text-ink-2 tabular-nums">{i+1}.</span>
            <span className="rd-fill">{m.note}</span>
          </div>
        ))}
        {editable&&<label className="rd-field">{t("条目结论","Item result")}
          <select className="rd-input" value={status} onChange={e=>setStatus(e.target.value as typeof status)}>
            <option value="pending">{t("待核验","Pending")}</option><option value="passed">{t("通过","Passed")}</option>
            <option value="failed">{t("未通过","Failed")}</option><option value="na">{t("不适用","Not applicable")}</option>
          </select>
        </label>}
        {error&&<p className="rd-error" role="alert">{error}</p>}
      </div>
    </Dialog></div>,document.body)}
  </div>;
}

export function Retest({brief,onToast,onRefresh,snapshot,onCreated}:Props & {onCreated?:(id:string)=>void}) {
  const {t}=useI18n();
  const [open,setOpen]=useState(false);
  const [target,setTarget]=useState("");
  const [ids,setIds]=useState<string[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const close=useCallback(()=>setOpen(false),[]);
  const must=(i:AcceptanceCheckItem)=>(brief.status==="accepted"&&!brief.decisionMode)||!i.reviewedAt||
    !(i.evidence || i.verification?.target || i.reviewerNote) || (i.status!=="passed" && i.status!=="na");
  const selected=brief.checklist.filter(i=>must(i)||ids.includes(i.id)).map(i=>i.id);
  if (snapshot.acceptanceBriefs?.some(b=>b.sourceNodeId===brief.sourceNodeId&&b.version>brief.version))return null;
  async function save(){
    setBusy(true);setError("");
    try{
      const response=await rossyApi.retestAcceptance(brief.id,target,selected);
      onRefresh();close();onCreated?.(response.brief.id);onToast(t("已生成复验草稿","Retest drafted")+" v"+response.brief.version);
    }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  return <>
    <button type="button" className="rd-button" onClick={()=>setOpen(true)}><RotateCcw size={14}/>{t("发起按项复验","Retest selected items")}</button>
    {open&&createPortal(<div className="rd-layer"><Dialog open onClose={close} title={t("选择复验范围","Select retest scope")}
      subtitle={t("未通过、未核验和没有证据的条目必须复验。其余未选项保留来源版本。","Failed checks, pending items and items without evidence require a retest. Unselected results retain their sources.")}
      footer={<button type="button" className="rd-button" data-primary="true" onClick={save} disabled={!target.trim()||!selected.length||busy}>
        {t("生成复验草稿","Create retest draft")} · {selected.length}/{brief.checklist.length}</button>}>
      <div className="rd-stack">
        <label className="rd-field">{t("新版构建或素材标识","New build or asset")}
          <input className="rd-input" maxLength={200} value={target} onChange={e=>setTarget(e.target.value)}/>
        </label>
        {brief.checklist.map(i=><label key={i.id} className="rd-choice"><input type="checkbox" checked={selected.includes(i.id)}
          disabled={must(i)} onChange={e=>setIds(e.target.checked?[...ids,i.id]:ids.filter(id=>id!==i.id))}/>
          <span>{i.title}<span className="rd-muted"> · {i.status==="failed"?t("上次未通过","Failed"):must(i)?t("需复验","Required"):
            selected.includes(i.id)?t("已选择","Selected"):t("沿用原证据","Keep evidence")}</span></span>
        </label>)}
        {error && <p role="alert" className="rd-error">{error}</p>}
      </div>
    </Dialog></div>,document.body)}
  </>;
}

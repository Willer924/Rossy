import { useState } from "react";
import { CheckCircle2, Circle, Copy } from "lucide-react";
import { getActiveProfile } from "../../authStorage";
import { getServerUrl, isTauriRuntime, rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type { ProjectSnapshot } from "../../types";
import { firstCollaboration, webTaskUrl } from "../../utils/firstCollaboration";
import { viewKey } from "../../utils/overviewState";

export function FirstCollaboration({ snapshot, me, onRefresh, onToast }: {
  snapshot: ProjectSnapshot; me: string; onRefresh: () => void; onToast: (msg: string) => void;
}) {
  const { t } = useI18n();
  const state = firstCollaboration(snapshot, me);
  const demo = getActiveProfile()?.authMode === "demo";
  const key = viewKey(snapshot, me, "first-task");
  const [target, setTarget] = useState("");
  const [title, setTitle] = useState(t("确认本周交付范围","Confirm this week's scope"));
  const [body, setBody] = useState(t("请回复本周最重要的一项交付，以及还需要我确认的问题。没有问题时请注明。","Reply with your main deliverable this week and any questions I need to resolve."));
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(() => {
    try {
      const stored = localStorage.getItem(key);
      return snapshot.nodes.some(n => n.id === stored) ? stored : null;
    } catch { return null; }
  });
  const [error, setError] = useState("");
  const person = state.teammates.find(m => m.id === target);
  const evidence = snapshot.threadItems.filter(r => r.nodeId === created);
  const req = evidence.find(r => r.request && me === r.authorMemberId);
  const reply = evidence.find(r => r.reply?.inReplyToRequestId && req?.request?.requestId === r.reply.inReplyToRequestId &&
    req.request.targetMemberIds.includes(r.authorMemberId) && r.body.trim());
  const steps = [
    [state.connected, t("当前连接","Connected")],
    [state.authorized, t("本人授权","Authorized")],
    [state.read, demo ? t("演示读取","Demo receipt") : t("真实读取","Read receipt")],
    [state.output, t("首次交付","First result")],
  ] as const;
  const readiness = [
    [t("账号","Account"), state.account, snapshot.members.find(m=>m.id===me)?.displayName ?? t("核对登录账号","Check signed-in account")],
    [t("项目访问","Access"), state.access && state.eligible.length > 0,
      !state.access ? t("请管理员确认项目成员名单","Check project membership") :
      state.eligible.length > 0 ? snapshot.project.name :
      state.mine.length ? t("检查授权项目和读取权限","Check project and read scopes") : t("可先选择 Web 协作","Web collaboration is available")],
    [t("插件","Plugin"), state.connected && !state.outdated, state.outdated ? t("需更新插件并重启","Update the plugin and restart") :
      state.connected ? t("已收到近期心跳","Recent heartbeat received") : t("检查插件接入，在个人 Agent 中发起一次对话","Check the plugin, then send a message to your Agent")],
    [t("回执","Receipt"), state.read, state.read ? (demo ? t("已收到演示项目读取回执","Demo read confirmed") : t("已收到真实项目读取回执","Real read confirmed")) :
      state.waiting ? t("请在获授权的 Agent 发起对话，等待读取回执","Start a chat in the selected Agent and wait for a receipt") :
      t("在待处理中确认同事发来的交付或请求","Approve a teammate's handoff or request in your inbox")],
  ] as const;

  async function send() {
    if (!person || busy || !body.trim() || !title.trim() || created) return;
    setBusy(true); setError("");
    try {
      const response = await rossyApi.createNode({
        projectId: snapshot.project.id, title:title.trim(), description:body.trim(), track:"general", priority:"P2",
        dependsOn: [], ownerMemberIds:[person.id],
        initialRequest: {authorMemberId:me, targetMemberIds:[person.id], body:body.trim(), blocking:false},
      });
      setCreated(response.node.id);
      try { localStorage.setItem(key, response.node.id); } catch { /* link remains available */ }
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  }
  async function copy() {
    if (!created) return;
    try {
      const base = isTauriRuntime() ? getServerUrl() : window.location.origin + window.location.pathname;
      const url = webTaskUrl(base, snapshot.project.id, created);
      await navigator.clipboard.writeText(url);
      onToast(t("已复制 Web 链接，打开时需要项目访问权限","Web link copied. Project access required."));
    } catch { setError(t("无法复制链接。同事可登录同一项目，在待处理中查看。","Could not copy. Open the same project inbox instead.")); }
  }
  return <section className="rd-panel rd-stack" data-testid="first-collaboration">
    <div className="rd-row"><strong className="rd-fill">{t("首次协作","First collaboration")}</strong>
      <span className="rd-muted">{demo ? t("演示环境 · 以下为示例进度","Demo workspace · sample progress") : t("仅统计当前项目，演示数据除外","Current project · demos excluded")}</span>
    </div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {steps.map(([done,label]) => <div key={label} className={`flex items-center gap-1.5 text-caption ${done ? "text-done" : "text-ink-2"}`}>
        {done ? <CheckCircle2 size={15} /> : <Circle size={15} />}
        <span className="sr-only">{done ? t("完成","Complete") : t("待完成","Pending")}</span>{label}
      </div>)}
    </div>
    <span className="rd-muted">{t("同事的有效回复或已交接的成果可计入首次交付。Web 回复无需安装插件。","A teammate reply or shared result counts. No plugin needed to reply on the web.")}</span>
    <details className="rd-panel">
      <summary>{t("接入诊断","Connection checks")}</summary>
      {readiness.map(([label,ok,hint]) => <div className="rd-row py-1" key={label}>
        {ok ? <CheckCircle2 size={14} className="text-done"/> : <Circle size={14} className="text-wait"/>}
        <span className="text-caption font-medium">{label}</span><span className="rd-fill rd-muted">{hint}</span>
      </div>)}
    </details>
    <details className="rd-panel">
      <summary>{t("用 Web 与同事完成一个小任务","Start a small web task with a teammate")}</summary>
      <div className="rd-stack">
        {created ? <>
          <div className="rd-tip">
            <strong>{snapshot.nodes.find(n=>n.id===created)?.title ?? title}</strong>
            <p>{reply ? t("已收到回复","Reply received") + " · " + reply.body :
              req?.request?.status === "resolved" ? t("请求已关闭，尚无书面回复","Closed without a written reply") :
              t("任务已创建。同事登录项目后，打开待处理，选择回复并解决。","Created. Sign in, open Inbox and choose Reply & Resolve.")}</p>
          </div>
          <div className="rd-row">
            <button type="button" className="rd-button" onClick={copy}><Copy size={14}/>{t("复制 Web 链接","Copy web link")}</button>
            <button type="button" className="rd-button" onClick={onRefresh}>{t("刷新结果","Refresh")}</button>
            {req?.request?.status === "resolved" && <button type="button" className="rd-button" onClick={()=>setCreated(null)}>
              {t("新建另一项","Start another")}
            </button>}
          </div>
          <span className="rd-muted">{t("同事需能访问同一 Web 服务。本机地址仅限本机使用。","Teammates need access to this Web service. Localhost works on this device only.")}</span>
        </> : !state.teammates.length ? <div className="rd-tip">
          {t("请先邀请一位同事加入当前项目。此处只列出已有访问权限的真实成员。","Invite a teammate to this project. Only members with access are listed.")}
        </div> : <>
          <label className="rd-field">{t("接收同事","Teammate")}
            <select className="rd-input" value={target} onChange={e=>setTarget(e.target.value)}>
              <option value="">{t("请选择同事","Select someone")}</option>
              {state.teammates.map(m=><option key={m.id} value={m.id}>{m.displayName}</option>)}
            </select>
          </label>
          <label className="rd-field">{t("任务名称","Task name")}
            <input className="rd-input" maxLength={90} value={title} onChange={e=>setTitle(e.target.value)}/>
          </label>
          <label className="rd-field">{t("希望对方回复什么","What should they reply with?")}
            <textarea className="rd-input" rows={3} maxLength={800} value={body} onChange={e=>setBody(e.target.value)}/>
          </label>
          <div className="rd-tip">{t("将在当前项目新建一个对项目成员可见的节点，并按项目通知设置发送请求。请先确认接收人和内容。","Creates a project-visible task and sends a request using project notification settings. Check the recipient and message first.")}</div>
          <button type="button" className="rd-button" data-primary="true" disabled={busy || !person || !state.access || !title.trim() || !body.trim()} onClick={send}>
            {busy ? t("创建中…","Creating…") : t("创建并发送给","Create and send to") + " " + (person?.displayName ?? t("同事","teammate"))}
          </button>
        </>}
        {error && <p className="rd-error" role="alert">{error}</p>}
      </div>
    </details>
  </section>;
}

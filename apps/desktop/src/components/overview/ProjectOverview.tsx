import {
  ArrowLeft, ArrowRight, ChevronRight, GitBranch, Layers, Network, Plus, ScanSearch,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useI18n } from "../../i18n";
import type { GraphChangeSet } from "../../types";
import { isMyConsent, overviewData, type OverviewData } from "../../utils/overview";
import { NodeAcceptanceSection } from "../NodeAcceptanceSection";
import { InferredStatusBadge } from "../StatusBadge";
import { DeliveryPanel, VersionPanel } from "./DeliveryPanel";
import { OverviewMap } from "./OverviewMap";
import { PanelArt } from "./PanelArt";
import { ReviewPanel } from "./ReviewPanel";
import {
  InspectLink, Person, panelTitles, person, type Focus, type OverviewContext, type Panel,
} from "./shared";
import "./overview.css";

import type { ActionQueue } from "../../hooks/useActionQueue";

import type { OverviewPanel } from "../../utils/navHistory";
import { useVisitChanges } from "../../hooks/useVisitChanges";
import { viewKey, type Change } from "../../utils/overviewState";

interface Props extends OverviewContext {
  panel: OverviewPanel | null;
  selectedNodeId: string | null;
  active: boolean;
  onPanelChange: (next: OverviewPanel) => void;
  actionQueue: ActionQueue;
  openInbox: () => void;
  filteredNodeIds?: Set<string>;
  hideUnmatched: boolean;
  onClearFilter: () => void;
  onCreateNode: () => void;
  pendingGraphChangeSets?: GraphChangeSet[];
  onOpenChangeSetReview?: (changeSetId: string) => void;
}

const modes = ["handoff", "versions", "acceptance", "review"] as const;
type Open = (next: Focus) => void;

function DockHome({ data, me, open, count, openInbox }: { count: number; openInbox: () => void; data: OverviewData; me: string; open: Open }) {
  const { t } = useI18n();
  const { deliveries, versions, briefs, proposals } = data;
  const requests = deliveries.filter(d => isMyConsent(d, me));
  const first = deliveries[0];
  const older = deliveries.filter(d => d.status === "older");
  const { reviewCount, unknownCount } = data;
  const revision = versions.find(d => d.unknownImpactCount) ?? versions.find(d => d.pendingImpactCount) ?? older[0] ?? first;
  const impactCaption = [
    unknownCount ? t(`${unknownCount} 项需我确认范围`, `${unknownCount} scope to confirm`) : "",
    reviewCount ? t(`${reviewCount} 项待复核`, `${reviewCount} to review`) : "",
  ].filter(Boolean).join(" · ");
  const checks = briefs.filter(b => !b.superseded && b.status === "awaiting_acceptance");
  const planProposals = proposals.filter(p => p.actionPayload.driftRole !== "unknown_scope_assist");
  const reviews = planProposals.filter(p => p.status === "pending");
  const agentsRead = deliveries.filter(d => d.status === "current").length;
  const firstCheck = checks[0];
  const checkSource = firstCheck && data.byId.get(firstCheck.sourceNodeId);
  const firstReview = reviews[0];
  const reviewNode = firstReview && data.byId.get(firstReview.relatedNodeIds[0]);
  const optionCount = firstReview?.actionPayload.decisionOptions?.length ?? 0;
  const captions: Record<Panel, string> = {
    handoff: requests.length === 1 ? t(`${requests[0].source.title} v${requests[0].artifact.version ?? 1} · 待授权`,
      `${requests[0].source.title} v${requests[0].artifact.version ?? 1} · Pending`)
      : requests.length ? t(`${requests.length} 份成果待你授权`, `${requests.length} awaiting consent`)
      : first ? t(`${deliveries.length} 条交接记录`, `${deliveries.length} handoff records`) : t("暂无交接记录", "No handoffs yet"),
    versions: impactCaption ? impactCaption : older.length === 1 ? t(`已读 v${revision.agentVersion} · 最新 v${revision.artifact.version ?? 1}`,
      `Read v${revision.agentVersion} · Latest v${revision.artifact.version ?? 1}`)
      : older.length ? t(`${older.length} 条回执仍为旧版`, `${older.length} older receipts`)
      : first ? t(`${agentsRead}/${deliveries.length} 已读取最新版`, `${agentsRead}/${deliveries.length} read the latest`)
      : versions.length ? t(`${versions.length} 条版本追踪记录`, `${versions.length} version records`)
      : t("暂无版本回执", "No receipts yet"),
    acceptance: checks.length === 1 && checkSource
      ? t(`${checkSource.title} · ${firstCheck.checklist.length} 项核验`, `${checkSource.title} · ${firstCheck.checklist.length} checks`)
      : checks.length ? t(`${checks.length} 项交付待验收`, `${checks.length} awaiting acceptance`)
      : briefs.length ? t(`${briefs.length} 份验收记录`, `${briefs.length} acceptance records`) : t("暂无验收记录", "No checklists yet"),
    review: reviews.length === 1 && reviewNode && optionCount > 0 ?
      t(`${reviewNode.title} · ${optionCount} 个方案`, `${reviewNode.title} · ${optionCount} options`)
      : reviews.length ? t(`${reviews.length} 项方案待评审`, `${reviews.length} pending review`)
      : planProposals.length ? t(`${planProposals.length} 项方案记录`, `${planProposals.length} proposals`) : t("暂无评审记录", "No proposals yet"),
  };
  const ids = { handoff: first?.id, versions: revision?.id ?? data.versions[0]?.id, acceptance: briefs[0]?.id, review: planProposals[0]?.id ?? proposals[0]?.id };
  return <div className="ov-home">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-title font-semibold tracking-tight">{t("项目概览", "Project overview")}</h2>
      {count > 0 && <button type="button" className="ov-mine" onClick={openInbox}>
        {t("待我处理", "For me")} · {count}<ArrowRight size={13}/>
      </button>}
    </div>
    <p className="ov-note">
      {data.join ? t(`${data.join.title} · ${data.ready}/${data.join.dependsOn.length} 条分支就绪`,
        `${data.join.title} · ${data.ready}/${data.join.dependsOn.length} branches ready`) :
        t("选择节点或交接图标，查看协作详情。", "Select a node or handoff to view details.")}
    </p>
    <div className="ov-entries">
      {modes.map(kind => <button type="button" key={kind} className="ov-entry" onClick={() => open({ kind, id: ids[kind] ?? "" })}>
        <PanelArt panel={kind} />
        <span className="min-w-0 flex-1">
          <span className="block text-section font-semibold">{t(panelTitles[kind][0], panelTitles[kind][1])}</span>
          <span title={captions[kind]} className="mt-1 block line-clamp-2 text-caption text-ink-2">{captions[kind]}</span>
        </span>
        <ChevronRight size={16} className="shrink-0 text-ink-3"/>
      </button>)}
    </div>
  </div>;
}

function NodePanel({ id, data, ctx, open }: { id: string; data: OverviewData; ctx: OverviewContext; open: Open }) {
  const { t } = useI18n();
  const n = data.byId.get(id);
  if (!n) return <p className="ov-note">{t("节点已移出当前视图", "This node is outside this view.")}</p>;
  const deps = n.dependsOn.flatMap(dep => data.byId.get(dep) ?? []);
  const items = data.deliveries.filter(d => d.source.id === id || d.target?.id === id);
  const versionItems = data.versions.filter(d => d.source.id === id || d.target?.id === id);
  const tasks = data.briefs.filter(b => b.sourceNodeId === id || b.targetNodeIds.includes(id));
  const reviews = data.proposals.filter(p => p.relatedNodeIds.includes(id));
  return <div className="space-y-4">
    <h3 className="text-section font-semibold">{n.title}</h3>
    <div className="flex flex-wrap items-center gap-2">
      {n.ownerMemberIds.map(owner => <Person key={owner} snapshot={ctx.snapshot} id={owner}/>)}
      <InferredStatusBadge status={n.derivedState.status} isManualOverride={n.derivedState.isManualOverride}
        waitingOnPredecessor={n.derivedState.waitingOnPredecessorsOnly}/>
    </div>
    {n.derivedState.businessAcceptance && <p className="rd-tip">{n.derivedState.businessAcceptance === "merged"
      ? t("工程已合并，业务验收通过后才能完成节点。", "Code merged. Business approval is still required.")
      : t("工作已提交，正在等待业务验收。", "Work submitted. Awaiting business approval.")}</p>}
    {n.description && <p className="text-body leading-relaxed text-ink-2">{n.description}</p>}
    {deps.length > 0 && <div className="space-y-1">
      <h4 className="text-caption font-semibold text-ink-2">{t("前置依赖", "Prerequisites")}</h4>
      {deps.map(dep => <button key={dep.id} type="button" className="ov-row" onClick={() => open({ kind: "node", id: dep.id })}>
        <span className="truncate">{dep.title}</span>
        <InferredStatusBadge status={dep.derivedState.status} waitingOnPredecessor={dep.derivedState.waitingOnPredecessorsOnly}/>
      </button>)}
    </div>}
    <div className="space-y-1">
      {items.length > 0 && (
        <button type="button" className="ov-row" onClick={() => open({ kind: "handoff", id: items[0].id })}>
          {t("成果交接", "Handoffs")} · {items.length} <ChevronRight size={15}/>
        </button>
      )}
      {versionItems.length > 0 && (
        <button type="button" className="ov-row" onClick={() => open({ kind: "versions", id: (items[0] ?? versionItems[0]).id })}>
          {t("版本追踪", "Version tracking")}<ChevronRight size={15}/>
        </button>
      )}
      {tasks.map(b => <button type="button" className="ov-row" key={b.id} onClick={() => open({ kind: "acceptance", id: b.id })}>
        {t("成果验收", "Acceptance")} · v{b.version}<ChevronRight size={15}/>
      </button>)}
      {reviews.map(p => <button type="button" className="ov-row" key={p.id} onClick={() => open({ kind: "review", id: p.id })}>
        <span className="truncate">{p.title}</span><ChevronRight size={15}/>
      </button>)}
    </div>
    <button type="button" className="ov-btn ov-primary w-full" onClick={() => ctx.onInspectNode(id)}>
      {t("打开节点详情", "Open node details")}<ArrowRight size={14}/>
    </button>
  </div>;
}

function DockPage({ ctx, data, page, open, back }: {
  ctx: OverviewContext; data: OverviewData; page: Focus; open: Open; back: () => void;
}) {
  const { t } = useI18n();
  const { snapshot, currentMemberId } = ctx;
  const { kind, id } = page;
  const row = data.versions.find(d => d.id === id);
  const brief = data.briefs.find(b => b.id === id);
  const proposal = data.proposals.find(p => p.id === id);
  const anchor = brief && (data.byId.get(brief.sourceNodeId) ?? brief.targetNodeIds.map(target => data.byId.get(target)).find(Boolean));
  const choices = kind === "review" ? data.proposals.map(p => ({ id: p.id, name: p.title })) :
    kind === "acceptance" ? data.briefs.map(b => ({
      id: b.id, name: `${data.byId.get(b.sourceNodeId)?.title ?? b.humanSummary} · v${b.version}`,
    })) : kind === "node" ? [] : (kind === "versions" ? data.versions : data.deliveries).map(d => ({
      id: d.id, name: `${d.artifact.title} · v${d.artifact.version ?? 1} → ${person(snapshot, d.memberId)}`,
    }));
  const empty = {
    handoff: t("在节点详情中提交成果后，交接记录会显示在这里。", "Submit a deliverable on a node to see handoff records."),
    versions: t("提交成果后，可以在这里核对每位接收人的版本。", "Publish a deliverable to track each recipient’s revision."),
    acceptance: t("在研发节点发起验收后，可以在这里核对验收清单。", "Request acceptance on an engineering node to see its checklist."),
    review: t("项目中可见的协调提案会显示在这里。", "Visible project proposals will appear here."),
    node: "",
  };
  return <>
    <div className="ov-dock-head">
      <button type="button" onClick={back}><ArrowLeft size={15}/>{t("项目概览", "Overview")}</button>
      <span className="text-ink-3">/</span><h2 className="text-body font-semibold">{t(panelTitles[kind][0], panelTitles[kind][1])}</h2>
    </div>
    <div className="ov-scroll space-y-4" key={kind === "versions" ? kind : id}>
      {(choices.length > 1 || (choices.length && !choices.some(c => c.id === id))) ? (
        <select aria-label={t("切换记录", "Select record")} className="ov-select" value={id} onChange={e => open({ kind, id: e.target.value })}>
          {!choices.some(c => c.id === id) && <option value="" disabled>{t("请选择记录", "Select record")}</option>}
          {choices.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>) : null}
      {kind === "node" ? <NodePanel ctx={ctx} id={id} data={data} open={open}/> :
        kind === "handoff" && row ? <DeliveryPanel ctx={ctx} item={row} onVersions={() => open({ kind: "versions", id })}/> :
        kind === "versions" && row ? <VersionPanel ctx={ctx} item={row} deliveries={data.versions}
          select={id => open({ kind, id })} open={id => open({ kind: "handoff", id })}/> :
        kind === "acceptance" && brief && anchor ? <>
          <InspectLink ctx={ctx} nodeId={anchor.id}/>
          <NodeAcceptanceSection onOpenBrief={id=>open({kind:"acceptance",id})} node={anchor} briefId={brief.id} snapshot={snapshot} currentMemberId={currentMemberId}
            memberName={id => person(snapshot, id)} onRefresh={ctx.onRefresh} onToast={ctx.onToast}/>
        </> :
        kind === "review" && proposal ? <ReviewPanel ctx={ctx} item={proposal}/> :
        <div className="ov-box space-y-3">
          <PanelArt panel={kind}/>
          <p className="ov-note">{choices.length ? t("当前记录已更新，请重新选择。", "Select an available record.") : empty[kind]}</p>
        </div>}
    </div>
  </>;
}

function related(data: OverviewData, selection: Focus | null) {
  if (!selection) return [];
  const { kind, id } = selection;
  if (kind === "node") return [id];
  if (kind === "review") return data.proposals.find(p => p.id === id)?.relatedNodeIds ?? [];
  if (kind === "acceptance") {
    const brief = data.briefs.find(b => b.id === id);
    return brief ? [brief.sourceNodeId, ...brief.targetNodeIds] : [];
  }
  const row = data.versions.find(d => d.id === id);
  return row ? [row.source.id, ...(row.target ? [row.target.id] : [])] : [];
}

export default function ProjectOverview(ctx: Props) {
  const { t } = useI18n();
  const { snapshot, currentMemberId, filteredNodeIds, hideUnmatched } = ctx;
  const nodes = useMemo(() => filteredNodeIds && hideUnmatched
    ? snapshot.nodes.filter(n => filteredNodeIds.has(n.id) || n.id === ctx.selectedNodeId) : snapshot.nodes,
  [snapshot.nodes, filteredNodeIds, hideUnmatched, ctx.selectedNodeId]);
  const data = useMemo(() => overviewData(snapshot, nodes, currentMemberId), [snapshot, nodes, currentMemberId]);
  const { changed, markSeen } = useVisitChanges(snapshot, currentMemberId, ctx.active);
  const [showChanges, setShowChanges] = useState(false);
  const types: Record<Change, string> = {
    new: t("新增节点", "New node"), decision: t("评审或验收", "Review"),
    request: t("阻塞请求", "Blocking request"), status: t("节点状态", "Status"), release: t("交付版本", "Release"),
  };
  const panel = ctx.panel?.node === ctx.selectedNodeId ? ctx.panel : null;
  const selection: Focus | null = panel?.selection ?? (ctx.selectedNodeId ? {kind:"node", id:ctx.selectedNodeId} : null);
  const version = panel?.version ?? null;
  const setVersion = (v:string | null) => ctx.onPanelChange({selection, version:v, node:ctx.selectedNodeId});
  const versions = version !== null;
  const versionItem = data.versions.find(d => d.id === version);
  const current: Focus | null = versions ? { kind: "versions", id: version } : selection;
  const focus = related(data, current);
  const branchFocus = useMemo(() => related(data, selection), [data, selection]);
  const open: Open = next => {
    if (next.kind === "versions") setVersion(next.id);
    else {
      const ids = related(data, next);
      const node = ctx.selectedNodeId && ids.includes(ctx.selectedNodeId) ? ctx.selectedNodeId : ids[0] ?? null;
      ctx.onPanelChange({selection: next, version:null, node});
    }
  };
  const home = () => ctx.onPanelChange({ selection:null, version:null, node:null });
  const actions = new Map<string, Focus>();
  for (const d of data.deliveries) {
    if (d.target && isMyConsent(d, currentMemberId) && !actions.has(d.target.id)) {
      actions.set(d.target.id, { kind: "handoff", id: d.id });
    }
  }
  for (const b of data.briefs) {
    if (b.superseded || b.status !== "awaiting_acceptance") continue;
    for (const id of b.targetNodeIds.length ? b.targetNodeIds : [b.sourceNodeId]) {
      if (!actions.has(id)) actions.set(id, { kind: "acceptance", id: b.id });
    }
  }
  for (const p of data.proposals) {
    if (p.status !== "pending") continue;
    for (const id of p.relatedNodeIds) {
      if (!actions.has(id)) actions.set(id, { kind: "review", id: p.id });
    }
  }
  // A decision is visible on its own node without changing the task's derived completion.
  for (const b of data.briefs) {
    if (b.status !== "accepted" && b.status !== "changes_requested") continue;
    for (const id of b.targetNodeIds.length ? b.targetNodeIds : [b.sourceNodeId]) {
      if (!actions.has(id)) actions.set(id, { kind: "acceptance", id: b.id });
    }
  }
  for (const p of data.proposals) {
    if (p.status !== "accepted" && p.status !== "edited_and_accepted") continue;
    for (const id of p.relatedNodeIds) {
      if (!actions.has(id)) actions.set(id, { kind: "review", id: p.id });
    }
  }
  const pendingProposals = useMemo(
    () =>
      (ctx.pendingGraphChangeSets ?? snapshot.pendingGraphChangeSets ?? []).filter(
        (cs) => cs.status === "pending" || cs.status === "partially_applied",
      ),
    [ctx.pendingGraphChangeSets, snapshot.pendingGraphChangeSets],
  );
  const pendingDraftNodeCount = useMemo(
    () =>
      pendingProposals.reduce(
        (acc, cs) =>
          acc +
          cs.ops.filter((op, idx) => op.op === "add_node" && (cs.opStates[idx] ?? "pending") === "pending")
            .length,
        0,
      ),
    [pendingProposals],
  );

  if (!nodes.length) return <div className="atelier-grid-bg flex h-full flex-col items-center justify-center gap-4 p-6">
    <ScanSearch size={32} className="text-ink-2"/>
    <h2 className="text-section font-semibold">{snapshot.nodes.length ? t("没有符合筛选条件的节点", "No matching nodes") : t("项目还没有节点", "No nodes yet")}</h2>
    {pendingProposals.length > 0 && ctx.onOpenChangeSetReview && (
      <div
        data-testid="overview-pending-changeset-bar"
        className="flex flex-wrap items-center justify-center gap-2 rounded-btn border border-ghost/30 bg-ghost-soft px-3 py-2 text-caption text-ink"
      >
        <Layers className="h-3.5 w-3.5 shrink-0 text-ghost" />
        <span className="font-medium">
          {pendingDraftNodeCount > 0
            ? t(
                `有 ${pendingProposals.length} 份 AI 建图提案（含 ${pendingDraftNodeCount} 个待确认节点）`,
                `${pendingProposals.length} AI graph proposal(s) (${pendingDraftNodeCount} draft nodes)`,
              )
            : t(
                `有 ${pendingProposals.length} 份 AI 建图提案待确认`,
                `${pendingProposals.length} AI graph proposal(s) awaiting confirmation`,
              )}
        </span>
        <button
          type="button"
          data-testid="overview-open-changeset-btn"
          onClick={() => ctx.onOpenChangeSetReview?.(pendingProposals[0]!.id)}
          className="inline-flex items-center gap-1 rounded-btn border border-ghost/40 bg-surface px-3 py-1 font-medium text-ghost transition-colors hover:bg-ghost hover:text-accent-fg"
        >
          <span>{t("前往画布确认", "Review on Canvas")}</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </div>
    )}
    <button type="button" className="ov-btn ov-primary" onClick={snapshot.nodes.length ? ctx.onClearFilter : ctx.onCreateNode}>
      {snapshot.nodes.length ? t("清除筛选", "Clear filters") : <><Plus size={15}/>{t("新建首个节点", "Create first node")}</>}
    </button>
  </div>;
  return <div className="ov-shell" data-testid="project-overview">
    <div className="ov-layout">
      <section className="ov-board atelier-grid-bg" aria-label={t("项目流程", "Project flow")}>
        <div className="ov-map-head">
          <div className="ov-tools">
            <button type="button" aria-pressed={!versions} onClick={() => setVersion(null)}>
              <Network size={15}/>{t("项目流程", "Project flow")}
            </button>
            <button type="button" aria-pressed={versions} onClick={() => {
              if (versions) return;
              const chosen = data.versions.find(d => d.id === selection?.id)
                ?? data.versions.find(d => focus.includes(d.source.id) || (d.target && focus.includes(d.target.id)))
                ?? data.versions[0];
              setVersion(chosen?.id ?? "");
            }}><GitBranch size={15}/>{t("版本追踪", "Version tracking")}</button>
          </div>
          <div className="ov-progress">
            <span><strong className="font-mono">{data.complete}/{nodes.length}</strong> {t("节点完成", "complete")}</span>
            {data.join && <span className="ov-join-progress">
              {t(`${data.join.dependsOn.length - data.ready} 条分支待汇合`, `${data.join.dependsOn.length - data.ready} pending branches`)}
            </span>}
          </div>
        </div>
        {pendingProposals.length > 0 && ctx.onOpenChangeSetReview && (
          <div
            data-testid="overview-pending-changeset-bar"
            className="mx-5 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-btn border border-ghost/30 bg-ghost-soft px-3 py-2 text-caption"
          >
            <div className="flex min-w-0 items-center gap-2 text-ink">
              <Layers className="h-3.5 w-3.5 shrink-0 text-ghost" />
              <span className="truncate font-medium">
                {pendingDraftNodeCount > 0
                  ? t(
                      `有 ${pendingProposals.length} 份 AI 建图提案待确认（含 ${pendingDraftNodeCount} 个建议节点）`,
                      `${pendingProposals.length} AI graph proposal(s) awaiting confirmation (${pendingDraftNodeCount} draft nodes)`,
                    )
                  : t(
                      `有 ${pendingProposals.length} 份 AI 建图提案待前往画布确认`,
                      `${pendingProposals.length} AI graph proposal(s) awaiting confirmation on Canvas`,
                    )}
              </span>
            </div>
            <button
              type="button"
              data-testid="overview-open-changeset-btn"
              onClick={() => ctx.onOpenChangeSetReview?.(pendingProposals[0]!.id)}
              className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-ghost/40 bg-surface px-3 py-1 font-medium text-ghost transition-colors hover:bg-ghost hover:text-accent-fg"
            >
              <span>{t("前往画布确认", "Review on Canvas")}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {changed.size > 0 && <div className="ov-updates">
          <div className="flex items-center justify-between gap-2">
            <button type="button" aria-expanded={showChanges} onClick={() => setShowChanges(!showChanges)}
              className="text-left font-medium text-accent">
              {t("自上次访问以来","Since your last visit")} · {changed.size} {t("处变化","changed")} {showChanges ? "−" : "+"}
            </button>
            <button type="button" onClick={() => { markSeen(); setShowChanges(false); }}>{t("全部已看","Mark seen")}</button>
          </div>
          {showChanges && <div className="mt-1 max-h-32 overflow-auto">
            {[...changed].map(([id, list]) => <button type="button" key={id}
              className="flex w-full justify-between gap-2 rounded-tag py-1 text-left hover:bg-sunken"
              onClick={() => { open({kind:"node",id}); setShowChanges(false); }}>
              <strong className="truncate text-ink">{snapshot.nodes.find(n=>n.id === id)?.title}</strong>
              <span className="shrink-0">{list.map(c=>types[c]).join(" · ")}</span>
            </button>)}
          </div>}
        </div>}
        <OverviewMap changed={changed} pending={ctx.actionQueue.active}
          storageKey={viewKey(snapshot,currentMemberId,"overview")}
          selected={ctx.selectedNodeId} snapshot={snapshot} data={data} filtered={filteredNodeIds} nodes={nodes} focus={focus} branchFocus={branchFocus}
          versions={versions} versionItem={versionItem} activeItem={current?.id} actions={actions} open={open}/>
      </section>
      <aside className="ov-dock" aria-label={t("项目协作", "Collaboration")}>
        <div className={versions ? "hidden" : "ov-page"}>
          {selection ? <DockPage page={selection} data={data} ctx={ctx} open={open} back={home}/> :
            <DockHome count={ctx.actionQueue.inboxCount} openInbox={ctx.openInbox} data={data} me={currentMemberId} open={open}/>}
        </div>
        {versions && <div className="ov-page">
          <DockPage page={{ kind: "versions", id: version }} data={data} ctx={ctx} open={open} back={home}/>
        </div>}
      </aside>
    </div>
  </div>;
}

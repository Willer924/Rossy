import {
  BaseEdge, EdgeLabelRenderer, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider,
  getBezierPath, useReactFlow, useStore, type Edge, type EdgeProps, type Node, type NodeProps,
} from "@xyflow/react";
import {
  ArrowRight, CheckCircle2, ClipboardCheck, Code2, FileText, GitMerge, GitPullRequest,
  Layers, Mail, Maximize, Minus, Plus, Rows3,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { resolveNodeAccountability } from "../../../../../packages/protocol/src/permissions.ts";
import { useI18n } from "../../i18n";
import type { EnrichedWorkNode, ProjectSnapshot } from "../../types";
import type { Delivery, OverviewData } from "../../utils/overview";
import { overviewGeometry, overviewGraph, type OverviewCluster } from "../../utils/overviewGraph";
import { InferredStatusBadge } from "../StatusBadge";
import { Person, Receipt, receiptText, type Focus } from "./shared";

import { branchSummary, readCamera, saveCamera, type Change } from "../../utils/overviewState";
import type { ActionGroup } from "../../utils/actionQueue";

type Tile = Node<{
  summary?: ReturnType<typeof branchSummary>;
  changed: boolean;
  snapshot: ProjectSnapshot;
  cluster: OverviewCluster;
  vertical: boolean;
  active: boolean;
  faded: boolean;
  isJoin: boolean;
  waiting: number;
  action?: Focus;
  current?: Delivery;
  open: () => void;
}, "overview">;
type Link = Edge<{
  label: string;
  delivery?: Delivery;
  vertical: boolean;
  active: boolean;
  versions: boolean;
  open: () => void;
}, "dependency">;

function OverviewTile({ data, width }: NodeProps<Tile>) {
  const { t } = useI18n();
  const { snapshot, cluster, active, faded, current, action, isJoin, waiting, vertical } = data;
  const { members } = cluster;
  const n = members[0];
  const folded = members.length > 1;
  const done = members.filter(m => m.derivedState.status === "completed").length;
  const accountability = resolveNodeAccountability(n);
  const owner = accountability.primaryOwnerId;
  const multiOwnerNoPrimary = !owner && n.ownerMemberIds.length > 1;
  const isReview = action?.kind === "review";
  const isAcceptance = action?.kind === "acceptance";
  const brief = isAcceptance ? snapshot.acceptanceBriefs?.find(b => b.id === action.id) : undefined;
  const proposal = isReview ? snapshot.coordinatorProposals?.find(p => p.id === action.id) : undefined;
  const published = n.artifactRefs.filter(a => a.status !== "draft" && a.status !== "superseded" && a.role !== "working_draft");
  const showIcons = !vertical && (width ?? 0) >= 132;
  const showVersion = !vertical && !folded && published.length === 1 && n.title.length < 8;
  const Icon = folded ? Layers : isJoin ? GitMerge : isReview ? GitPullRequest :
    isAcceptance ? ClipboardCheck : n.track === "engineering" ? Code2 : FileText;
  const first = data.summary?.firstBlocker;
  const latest = data.summary?.latest;
  const label = first ? t("阻塞 · ","Blocked · ") + first.title : t(`${done}/${members.length} 完成`,`${done}/${members.length} done`);
  const count = t("待我确认 ","For me ") + (data.summary?.pending ?? 0);
  const release = latest ? latest.title + " v" + (latest.version ?? 1) : t("暂无交付","No release");
  const title = folded ? [members.map(m => m.title).join(" → "), label, count, release].join("\n") : n.title;
  return <>
    <Handle position={vertical ? Position.Top : Position.Left} type="target" className="invisible" />
    <button type="button" onClick={data.open} title={title} data-changed={data.changed} data-folded={folded}
      aria-label={title + (data.changed ? t(" · 有变化"," · updated") : "")} aria-pressed={active}
      className={`ov-tile nodrag nopan ${vertical ? "ov-compact" : ""} ${isJoin ? "ov-join" : ""} ${faded ? "opacity-40" : ""}`}>
      {!folded && <span className="flex w-full items-center gap-1.5">
        {showIcons && <Icon className="shrink-0" size={16} strokeWidth={1.8}/>}
        <strong className="min-w-0 truncate text-body">{n.title}</strong>
        {showVersion && <span className="ml-auto font-mono text-caption opacity-75">v{published[0].version ?? 1}</span>}
        {showIcons && !showVersion && done === members.length && <CheckCircle2 size={15} className="ml-auto shrink-0 text-done" />}
      </span>}
      {folded ? <>
        <strong className={`max-w-full truncate text-caption leading-tight ${first ? "text-collide" : ""}`}>{label}</strong>
        <span className="flex max-w-full items-center gap-1 truncate text-caption leading-tight">
          {!vertical && <Layers size={12}/>}{count} · {members.length}{t("项"," nodes")}
        </span>
        <span className="flex max-w-full gap-1 text-caption leading-tight text-ink-2">
          <span className="truncate">{latest?.title ?? release}</span>{latest && <span>v{latest.version ?? 1}</span>}
        </span>
      </> : <>
        {!vertical && <span className="flex max-w-full items-center gap-1">
          {owner ? (
            <>
              <Person snapshot={snapshot} id={owner} compact/>
              {n.ownerMemberIds.length > 1 && <span className="text-caption">+{n.ownerMemberIds.length - 1}</span>}
            </>
          ) : multiOwnerNoPrimary ? (
            <span className="truncate text-caption opacity-80">
              {t(`共 ${n.ownerMemberIds.length} 人 · 待定主责`, `${n.ownerMemberIds.length} owners · primary TBD`)}
            </span>
          ) : (
            <span className="text-caption opacity-75">{t("未分配", "Unassigned")}</span>
          )}
        </span>}
        <span className="ov-compact-label max-w-full truncate text-caption">
          {n.derivedState.businessAcceptance ? <span className="text-wait">{n.derivedState.businessAcceptance === "merged"
            ? t("已合并 · 待验收", "Merged · review due") : t("业务待验收", "Review due")}</span>
            : current ? <Receipt item={current} /> : isJoin ?
            t(`${n.dependsOn.length - waiting}/${n.dependsOn.length} 前置已完成`, `${n.dependsOn.length - waiting}/${n.dependsOn.length} dependencies done`)
            : proposal?.status === "pending" ? <span className="text-wait">{t("待评审", "Review pending")}</span>
            : isReview ? <span className="text-done">{t("方案已采纳", "Accepted")}</span>
            : brief?.status === "accepted" ? <span className="text-done">{brief.decisionMode === "verified" ? t("逐项验收通过", "Verified")
              : brief.decisionMode === "overall" ? t("整体通过", "Overall approval") : t("历史整体通过", "Legacy approval")}</span>
            : brief?.status === "changes_requested" ? <span className="text-collide">{t("已退回修改", "Changes requested")}</span>
            : isAcceptance ? <span className="text-wait">{t("待验收", "Awaiting acceptance")}</span>
            : action?.kind === "handoff" ? <span className="text-accent">{t("交接待授权", "Consent needed")}</span>
            : <InferredStatusBadge status={n.derivedState.status} isManualOverride={n.derivedState.isManualOverride}
                waitingOnPredecessor={n.derivedState.waitingOnPredecessorsOnly}/>}
        </span>
      </>}
    </button>
    <Handle position={vertical ? Position.Bottom : Position.Right} type="source" className="invisible" />
  </>;
}

function Dependency({ data, id, markerEnd, style, ...props }: EdgeProps<Link>) {
  const [path, x, y] = getBezierPath(props);
  const row = data?.delivery;
  return <>
    <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />
    {row && data && <EdgeLabelRenderer>
      <button type="button" className={`ov-pin nodrag nopan ${data.vertical ? "ov-compact" : ""}`} style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
        title={data.label} aria-label={data.label} aria-pressed={data.active} data-receipt={row.status} onClick={data.open}>
        {data.versions ? row.agentVersion || row.signedVersion ? `v${row.agentVersion ?? row.signedVersion}` : "—" : <Mail size={16}/>}
      </button>
    </EdgeLabelRenderer>}
  </>;
}

const nodeTypes = { overview: OverviewTile };
const edgeTypes = { dependency: Dependency };
const fit = { padding: 0.065, maxZoom: 1.14, minZoom: 0.09 };
interface MapProps {
  storageKey: string;
  selected: string | null;
  pending: ActionGroup[];
  changed: Map<string, Change[]>;
  snapshot: ProjectSnapshot;
  nodes: EnrichedWorkNode[];
  data: OverviewData;
  filtered?: Set<string>;
  focus: string[];
  branchFocus: string[];
  versionItem?: Delivery;
  versions: boolean;
  activeItem?: string;
  actions: Map<string, Focus>;
  open: (next: Focus) => void;
}

function MapBody({ storageKey, selected, pending, changed, snapshot, nodes, data, filtered, focus, branchFocus, versionItem, versions, activeItem, actions, open }: MapProps) {
  const { t } = useI18n();
  const flow = useReactFlow();

  const [fold, setFold] = useState(() => {
    try { return sessionStorage.getItem(storageKey + ":fold") === "1"; } catch { return false; }
  });
  useEffect(() => {
    try { sessionStorage.setItem(storageKey + ":fold", fold ? "1" : "0"); } catch { /* optional */ }
  }, [storageKey, fold]);
  const graph = useMemo(() => overviewGraph(nodes, fold, branchFocus), [nodes, fold, branchFocus]);
  const width = useStore(state => state.width);
  const height = useStore(state => state.height);
  const vertical = width > 0 && width < 570;
  // Fit using this render's geometry. React Flow can still hold the old horizontal boxes during rotation.
  const cameraKey = storageKey + (vertical ? ":portrait" : ":landscape");
  const lastBoard = useRef<{key: string; width:number; height:number} | null>(null);
  const lastSelection = useRef<string | null>(null);
  const manualCameraRef = useRef<boolean>(false);
  const programmaticMoveRef = useRef<boolean>(false);
  const TOP_SAFE_INSET = 56;
  const graphBounds = useMemo(() => {
    const boxes = graph.clusters.map(c => overviewGeometry(c, width, height, graph.size));
    const left = Math.min(...boxes.map(b => b.position.x));
    const top = Math.min(...boxes.map(b => b.position.y));
    const right = Math.max(...boxes.map(b => b.position.x + b.width));
    const bottom = Math.max(...boxes.map(b => b.position.y + b.height));
    return { left, top, right, bottom };
  }, [width, height, graph]);
  const viewport = useMemo(() => {
    const { left, top, right, bottom } = graphBounds;
    const usableHeight = Math.max(80, height - TOP_SAFE_INSET - 24);
    const zoom = Math.max(fit.minZoom, Math.min(fit.maxZoom,
      (width - 32) / Math.max(1, right - left), usableHeight / Math.max(1, bottom - top)));
    const x = (width - (right + left) * zoom) / 2;
    const centeredY = TOP_SAFE_INSET + (usableHeight - (bottom - top) * zoom) / 2 - top * zoom;
    const y = Math.max(centeredY, TOP_SAFE_INSET - top * zoom);
    return { x, y, zoom };
  }, [width, height, graphBounds]);
  useEffect(() => {
    if (width < 100 || height < 80 || !flow.viewportInitialized) return;
    const frame = requestAnimationFrame(() => {
      const previous = lastBoard.current;
      const keyChanged = !previous || previous.key !== cameraKey;
      const sizeChanged = Boolean(previous && (previous.width !== width || previous.height !== height));
      const largeResize = Boolean(
        previous && (Math.abs(previous.width - width) > width * .25 || Math.abs(previous.height - height) > height * .35),
      );
      if (keyChanged) {
        const saved = readCamera(cameraKey);
        manualCameraRef.current = Boolean(saved);
        lastBoard.current = { key: cameraKey, width, height };
        const targetView = saved
          ? {
              ...saved,
              y: Math.max(saved.y, TOP_SAFE_INSET - graphBounds.top * saved.zoom),
            }
          : viewport;
        programmaticMoveRef.current = true;
        void flow.setViewport(targetView).finally(() => {
          programmaticMoveRef.current = false;
        });
        if (!saved) { lastSelection.current = selected; return; }
      } else if (sizeChanged && (!manualCameraRef.current || largeResize)) {
        lastBoard.current = { key: cameraKey, width, height };
        programmaticMoveRef.current = true;
        void flow.setViewport(viewport).finally(() => {
          programmaticMoveRef.current = false;
        });
        if (!manualCameraRef.current) { lastSelection.current = selected; return; }
      }
      if (selected !== lastSelection.current) {
        lastSelection.current = selected;
        const target = selected && graph.clusters.find(c=>c.members.some(m=>m.id===selected));
        if (!target) return;
        const box = overviewGeometry(target,width,height,graph.size);
        const { x, y, zoom } = flow.getViewport();
        const cx = box.position.x + box.width / 2;
        const cy = box.position.y + box.height / 2;
        if (cx * zoom + x < 36 || cx * zoom + x > width - 36 || cy * zoom + y < TOP_SAFE_INSET + 16 || cy * zoom + y > height - 26) {
          programmaticMoveRef.current = true;
          void flow.setCenter(cx, cy, { zoom }).finally(() => {
            programmaticMoveRef.current = false;
          });
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [flow, selected, cameraKey, viewport, width, height, graph, graphBounds]);

  const receipts = new Map<string, Delivery>();
  const deliveries = versions && versionItem
    ? data.versions.filter(d => d.source.id === versionItem.source.id && d.artifact.id === versionItem.artifact.id)
    : data.deliveries;
  for (const d of deliveries) {
    if (!d.target || !d.target.dependsOn.includes(d.source.id)) continue;
    const key = JSON.stringify([d.source.id, d.target.id]);
    if (!receipts.has(key) || d.id === activeItem) receipts.set(key, d);
  }
  const incoming = new Map<string, Delivery>();
  for (const d of receipts.values()) {
    if (d.target && (!incoming.has(d.target.id) || d.id === activeItem)) incoming.set(d.target.id, d);
  }
  const tiles: Tile[] = graph.clusters.map(cluster => {
    const summary = cluster.members.length > 1 ? branchSummary(cluster.members, pending) : undefined;
    const node = summary?.firstBlocker ?? cluster.members[0];
    const active = cluster.members.some(n => focus.includes(n.id));
    const current = versions ? incoming.get(node.id) : undefined;
    const faded = Boolean(filtered && !cluster.members.some(n => filtered.has(n.id)));
    const action = actions.get(node.id);
    const isJoin = node.dependsOn.length > 1 && node.dependsOn.every(id => data.byId.has(id));
    const waiting = node.dependsOn.filter(id => data.byId.get(id)?.derivedState.status !== "completed").length;
    const isPendingAction =
      action?.kind === "handoff" ||
      (action?.kind === "acceptance" &&
        snapshot.acceptanceBriefs?.find((b) => b.id === action.id && !b.superseded)?.status === "awaiting_acceptance") ||
      (action?.kind === "review" &&
        snapshot.coordinatorProposals?.find((p) => p.id === action.id)?.status === "pending");
    const show = () => {
      if (summary) return open({kind:"node", id:node.id});
      if (versions) {
        const row = current ?? data.deliveries.find(d => d.source.id === node.id);
        if (row) return open({ kind: "versions", id: row.id });
      }
      open(isPendingAction && action ? action : { kind: "node", id: node.id });
    };
    return {
      id: cluster.id, type: "overview", ...overviewGeometry(cluster, width, height, graph.size),
      data: { snapshot, cluster, summary, changed:cluster.members.some(n => changed.has(n.id)), active, isJoin, waiting, current, faded, action, vertical, open: show },
    };
  });
  const links: Link[] = graph.links.map(({ source, target, from, to }) => {
    const item = receipts.get(JSON.stringify([from, to]));
    const active = item ? item.id === activeItem : focus.includes(from) && focus.includes(to);
    const done = data.byId.get(from)?.derivedState.status === "completed";
    const reading = versions && item;
    const color = reading
      ? item.status === "current" ? "done" : item.status === "older" ? "wait"
        : item.status === "signed" ? "id-purple" : "ink-3"
      : active ? "accent" : done ? "done" : "rule-strong";
    const stroke = `var(--color-${color})`;
    const label = item ? `${t("成果交接", "Handoff")} · ${item.source.title} → ${item.target?.title} · ${receiptText(item, t)}` : "";
    return {
      id: JSON.stringify([from, to]), source, target, type: "dependency",
      markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 7, height: 7 },
      style: {
        stroke, strokeWidth: active ? 2.8 : reading ? 2.2 : 1.65,
        strokeDasharray: reading && item.status !== "current" && item.status !== "signed" ? "5 4" : undefined,
        opacity: versions && !item ? 0.55 : 1,
      },
      data: {
        delivery: item, label, active, versions, vertical,
        open: () => item && open({ kind: versions ? "versions" : "handoff", id: item.id }),
      },
    };
  });

  return <>
    <div className="relative min-h-0 flex-1">
      <ReactFlow<Tile, Link> nodes={tiles} edges={links} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        minZoom={fit.minZoom} maxZoom={1.9}
        onMoveEnd={(evt, view)=>{
          if (programmaticMoveRef.current) return;
          if (evt && lastBoard.current?.key === cameraKey) {
            manualCameraRef.current = true;
            saveCamera(cameraKey, view);
          }
        }} nodesDraggable={false}
        nodesConnectable={false} elementsSelectable={false} nodesFocusable={false} edgesFocusable={false}
        deleteKeyCode={null} zoomOnDoubleClick={false} proOptions={{ hideAttribution: true }}
        aria-label={t("项目依赖图", "Project dependency graph")}/>
      {graph.hasCycle && <p className="absolute left-4 top-2 rounded-card bg-wait-soft px-3 py-2 text-caption text-wait">
        {t("部分依赖存在循环，请在画布中检查", "Check circular dependencies on the canvas.")}
      </p>}
    </div>
    <div className="ov-map-footer">
      <div className="ov-legend">
        {versions ? <>
          <span className="text-done">● {t("已读取", "Read")}</span>
          <span className="text-wait">◌ {t("旧版", "Older")}</span>
          <span className="text-id-purple">● {t("本人签收", "Signed")}</span>
        </> : <>
          <span className="inline-flex items-center gap-1"><ArrowRight size={15}/>{t("任务依赖", "Dependency")}</span>
          <span className="inline-flex items-center gap-1"><Mail size={14}/>{t("成果交接", "Handoff")}</span>
        </>}
      </div>
      <div className="flex items-center gap-2">
        {graph.foldable && <button type="button" className="ov-btn" onClick={() => setFold(!fold)} aria-pressed={fold}>
          <Rows3 size={14}/>{fold ? t("全部展开", "Expand all") : focus.length ?
            t("折叠其他分支", "Fold other branches") : t("按分支折叠", "Fold branches")}
        </button>}
        <div className="ov-tools">
          <button type="button" aria-label={t("缩小", "Zoom out")} onClick={() => void flow.zoomOut()}><Minus size={15}/></button>
          <button type="button" aria-label={t("显示全图", "Fit graph")} title={t("显示全图", "Fit graph")}
            onClick={() => {
              manualCameraRef.current = false;
              programmaticMoveRef.current = true;
              void flow.setViewport(viewport).finally(() => {
                programmaticMoveRef.current = false;
              });
            }}><Maximize size={14}/></button>
          <button type="button" aria-label={t("放大", "Zoom in")} onClick={() => void flow.zoomIn()}><Plus size={15}/></button>
        </div>
      </div>
    </div>
  </>;
}

export function OverviewMap(props: MapProps) {
  return <ReactFlowProvider><MapBody {...props}/></ReactFlowProvider>;
}

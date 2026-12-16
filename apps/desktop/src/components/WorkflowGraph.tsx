import {
  Background,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  AlertTriangle,
  Clock,
  GitFork,
  GripVertical,
  HelpCircle,
  Lock,
  Minus,
  Plus,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { rossyApi } from "../api";
import type {
  AgentInfo,
  EnrichedWorkNode,
  FileConflictAdvisory,
  Member,
  NodeGroupVisibility,
  PriorityLevel,
  ProjectGroup,
  ProjectSnapshot,
  ProjectTrack,
  WorktreeSnapshot,
} from "../types";
import {
  GROUP_COLOR_TOKENS,
  classifySubNodeVisibility,
  getAllParentIds,
  getContextNeighborhoodIds,
  getGroupLensSets,
  isNodeStale48h,
  isSharedSubNode,
  isSubNode,
  isWaitingOnPredecessorsOnly,
  suggestPredecessorNodes,
  wouldCreateDependencyCycleLocal,
} from "../utils/workflow";
import { COLOR } from "../tokens";
import { Avatar, GroupSwatch } from "./Identity";
import { MentionTextarea } from "./MentionTextarea";
import { PredecessorPicker } from "./PredecessorPicker";
import { InferredStatusBadge, PriorityBadge, TrackBadge } from "./StatusBadge";

interface RossyFlowNodeData extends Record<string, unknown> {
  workNode: EnrichedWorkNode;
  isSatellite: boolean;
  isShared: boolean;
  parentCount: number;
  visibilityReasons: string[];
  selected: boolean;
  isMine: boolean;
  inContext: boolean;
  dimmed: boolean;
  lensState: "none" | "primary" | "neighbor" | "dimmed";
  activeLensColor?: string;
  activeLensHalo?: string;
  nodeGroups: ProjectGroup[];
  lodMode: "bird" | "standard" | "closeup";
  owners: Member[];
  agents: AgentInfo[];
  currentMemberId: string;
  worktree?: WorktreeSnapshot;
  conflictFile?: string;
  microChildren: EnrichedWorkNode[];
  isDropTarget: boolean;
  onSelectSubNode: (id: string) => void;
  onSelectGroup: (groupId: string | null) => void;
  onClaimNode: (id: string) => void;
  onStartAssignDrag: (id: string) => void;
  onEndAssignDrag: () => void;
  onDropMountSubNode: (targetParentId: string) => void;
  onDragHoverTarget: (targetId: string | null) => void;
}

function statusDotColor(status: EnrichedWorkNode["derivedState"]["status"]): string {
  switch (status) {
    case "completed":
      return "bg-done";
    case "blocked":
      return "bg-collide";
    case "needs_clarification":
    case "pending_owner_confirm":
      return "bg-wait";
    case "active":
      return "bg-ink-3";
    default:
      return "bg-rule-strong";
  }
}

function lensOpacity(lensState: RossyFlowNodeData["lensState"], dimmed: boolean, dimLevel: string) {
  return lensState === "primary"
    ? "opacity-100"
    : lensState === "neighbor"
      ? "opacity-[0.68]"
      : lensState === "dimmed"
        ? "opacity-[0.22]"
        : dimmed
          ? dimLevel
          : "opacity-100";
}

/** Border treatment: selected = 2px ink outline; drop target = dashed ink-2; unowned = dashed rule. */
function cardFrame({
  isDropTarget,
  selected,
  unowned,
}: {
  isDropTarget: boolean;
  selected: boolean;
  unowned: boolean;
}) {
  if (isDropTarget) return "border-2 border-dashed border-ink-2";
  const base = unowned ? "border border-dashed border-rule-strong" : "border border-rule";
  return selected ? `${base} outline-2 -outline-offset-1 outline-ink` : `${base} hover:border-rule-strong`;
}

function lensStyle(
  lensState: RossyFlowNodeData["lensState"],
  activeLensColor?: string,
  activeLensHalo?: string,
): CSSProperties {
  return lensState === "primary" && activeLensColor && activeLensHalo
    ? { borderColor: activeLensColor, boxShadow: `0 0 0 6px ${activeLensHalo}` }
    : {};
}

/** Owner avatars (people filled, agents dashed in their owner's hue) + optional claim. */
function OwnerCluster({
  owners,
  agents,
  currentMemberId,
  canQuickClaim,
  onClaim,
  showAgents,
}: {
  owners: Member[];
  agents: AgentInfo[];
  currentMemberId: string;
  canQuickClaim: boolean;
  onClaim: () => void;
  showAgents: boolean;
}) {
  const people = owners.slice(0, 3);
  const bots = showAgents ? agents.slice(0, 2) : [];
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {canQuickClaim && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClaim();
          }}
          className="nodrag rounded-tag border border-rule bg-surface px-2 text-caption font-medium text-ink hover:bg-sunken"
        >
          认领
        </button>
      )}
      {(people.length > 0 || bots.length > 0) && (
        <span className="flex items-center [&>*+*]:-ml-1.5">
          {people.map((o) => (
            <span key={o.id} className="rounded-full border-2 border-surface">
              <Avatar
                memberId={o.id}
                name={o.displayName}
                isMe={o.id === currentMemberId}
                size={18}
              />
            </span>
          ))}
          {bots.map((a) => (
            <span key={a.id} className="rounded-full border-2 border-surface">
              <Avatar
                memberId={a.ownerMemberId}
                name={AGENT_SHORT[a.kind] ?? a.name}
                title={`${a.name}（Agent）`}
                agent
                size={18}
              />
            </span>
          ))}
          {owners.length > people.length && (
            <span className="pl-2.5 text-caption text-ink-3">+{owners.length - people.length}</span>
          )}
        </span>
      )}
    </div>
  );
}

function DragGrip({
  nodeId,
  onStartAssignDrag,
  onEndAssignDrag,
  title,
}: {
  nodeId: string;
  onStartAssignDrag: (id: string) => void;
  onEndAssignDrag: () => void;
  title: string;
}) {
  return (
    <span
      draggable
      onDragStart={(e) => {
        e.stopPropagation();
        e.dataTransfer.setData("text/rossy-node-id", nodeId);
        e.dataTransfer.effectAllowed = "move";
        onStartAssignDrag(nodeId);
      }}
      onDragEnd={() => onEndAssignDrag()}
      onClick={(e) => e.stopPropagation()}
      title={title}
      className="nodrag inline-flex cursor-grab items-center rounded-tag p-0.5 text-ink-3 opacity-0 hover:bg-sunken hover:text-ink group-hover:opacity-100 active:cursor-grabbing"
    >
      <GripVertical className="h-3.5 w-3.5" />
    </span>
  );
}

const AGENT_SHORT: Record<string, string> = {
  codex: "Codex",
  antigravity: "Antigravity",
  workbuddy: "WorkBuddy",
  openclaw: "OpenClaw",
  langgraph: "LangGraph",
  custom: "Agent",
};

function worktreeSignal(worktree: WorktreeSnapshot): { label: string; tone: string } {
  const pr = worktree.githubPr;
  if (pr?.mergeable === "CONFLICTING") return { label: "有合并冲突", tone: "text-collide" };
  if (pr?.ciStatus === "failing") return { label: "CI 失败", tone: "text-collide" };
  if (pr?.ciStatus === "pending") return { label: "CI 运行中", tone: "text-wait" };
  if (pr?.state === "MERGED") return { label: "已合并", tone: "text-done" };
  if (pr?.ciStatus === "passing") return { label: "CI 通过", tone: "text-done" };
  if (worktree.testStatus === "passing") return { label: "测试通过", tone: "text-done" };
  if (worktree.testStatus === "failing") return { label: "测试失败", tone: "text-collide" };
  return { label: `${worktree.changedFiles.length} 个文件`, tone: "text-ink-3" };
}

function GroupMeta({
  groups,
  onSelectGroup,
}: {
  groups: ProjectGroup[];
  onSelectGroup: (groupId: string | null) => void;
}) {
  return (
    <>
      {groups.map((g) => {
        const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
        return (
          <button
            key={g.id}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectGroup(g.id);
            }}
            title={`只看「${g.name}」小组`}
            className="nodrag inline-flex items-center gap-1 rounded-tag hover:text-ink"
          >
            <GroupSwatch color={gt.spine} />
            {g.name}
          </button>
        );
      })}
    </>
  );
}

function RossyMainNodeCard({ data }: NodeProps<Node<RossyFlowNodeData>>) {
  const {
    workNode,
    selected,
    isMine,
    dimmed,
    lensState,
    activeLensColor,
    activeLensHalo,
    nodeGroups,
    lodMode,
    owners,
    agents,
    currentMemberId,
    worktree,
    conflictFile,
    microChildren,
    isDropTarget,
    onSelectSubNode,
    onSelectGroup,
    onClaimNode,
    onStartAssignDrag,
    onEndAssignDrag,
    onDropMountSubNode,
    onDragHoverTarget,
  } = data;
  const { derivedState } = workNode;

  const opacityClass = lensOpacity(lensState, dimmed, "opacity-[0.30]");
  const isStale = isNodeStale48h(workNode);
  const canQuickClaim =
    !isMine &&
    (derivedState.status === "unassigned" ||
      derivedState.status === "needs_clarification" ||
      owners.length === 0);
  const showMicroList = lodMode === "closeup" || selected;
  const completedMicro = microChildren.filter((c) => c.derivedState.status === "completed").length;
  const bird = lodMode === "bird";

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        onDragHoverTarget(workNode.id);
      }}
      onDragLeave={() => onDragHoverTarget(null)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onDragHoverTarget(null);
        onDropMountSubNode(workNode.id);
      }}
      style={lensStyle(lensState, activeLensColor, activeLensHalo)}
      className={`group w-[278px] rounded-card bg-surface ${bird ? "p-3.5" : "px-3.5 py-3"} ${cardFrame(
        { isDropTarget, selected, unowned: owners.length === 0 },
      )} ${opacityClass}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        title="拖到这里建立先后依赖（成为后续节点）"
        className="!h-2.5 !w-2.5 !cursor-crosshair !border-[1.5px] !border-surface !bg-rule-strong transition-transform hover:!scale-125 hover:!bg-ink"
      />
      <Handle
        type="target"
        id="sub-top"
        isConnectable={false}
        position={Position.Top}
        className="!pointer-events-none !h-1.5 !w-1.5 !border-0 !bg-transparent"
      />

      {/* Top row: state (left) + owners (right) */}
      <div className="mb-1 flex items-center justify-between gap-2">
        <InferredStatusBadge
          status={derivedState.status}
          isManualOverride={derivedState.isManualOverride}
          waitingOnPredecessor={isWaitingOnPredecessorsOnly(workNode)}
        />
        <div className="flex items-center gap-1">
          <OwnerCluster
            owners={owners}
            agents={agents}
            currentMemberId={currentMemberId}
            canQuickClaim={canQuickClaim}
            onClaim={() => onClaimNode(workNode.id)}
            showAgents={!bird}
          />
          <DragGrip
            nodeId={workNode.id}
            onStartAssignDrag={onStartAssignDrag}
            onEndAssignDrag={onEndAssignDrag}
            title="拖到左侧成员上可以指派，拖到另一个节点上可以挂在它下面"
          />
        </div>
      </div>

      {/* Title */}
      <div
        className={`font-semibold text-ink ${
          bird ? "mb-2 text-section" : "line-clamp-2 text-body"
        }`}
      >
        {workNode.title}
      </div>

      {bird ? (
        <div className="mt-1 flex items-center gap-2">
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-sunken">
            <div
              className={`h-full rounded-full ${
                derivedState.status === "completed" ? "bg-done" : "bg-ink-2"
              }`}
              style={{ width: `${derivedState.completionPercent}%` }}
            />
          </div>
          <span className="font-mono text-caption text-ink-2">{derivedState.completionPercent}%</span>
        </div>
      ) : (
        <>
          {/* Why it is in this state */}
          {(derivedState.reasons[0] || workNode.description) && (
            <div className="mt-1 line-clamp-2 text-caption text-ink-2">
              {derivedState.reasons[0] || workNode.description}
            </div>
          )}

          {/* Engineering: branch + PR signal */}
          {workNode.track === "engineering" && worktree && (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-tag bg-sunken px-2 py-1 text-caption">
              <span className="flex min-w-0 items-center gap-1.5 text-ink-2">
                {worktree.githubPr && (
                  <span className="shrink-0 font-mono text-ink">#{worktree.githubPr.number}</span>
                )}
                <span className="truncate font-mono">{worktree.branch}</span>
              </span>
              <span className={`shrink-0 font-medium ${worktreeSignal(worktree).tone}`}>
                {worktreeSignal(worktree).label}
              </span>
            </div>
          )}

          {/* General: deliverable */}
          {workNode.track === "general" && workNode.artifactRefs.length > 0 && (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-tag bg-sunken px-2 py-1 text-caption text-ink-2">
              <span className="truncate">{workNode.artifactRefs[0]?.title}</span>
              <span className="shrink-0 text-ink-3">L3 自动</span>
            </div>
          )}

          {/* One state line at most */}
          {conflictFile ? (
            <div className="mt-2 flex items-center gap-1.5 text-caption font-medium text-collide">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                和别人同时改 <span className="font-mono">{conflictFile.split("/").slice(-1)[0]}</span>
              </span>
            </div>
          ) : derivedState.openElicitationIds.length > 0 ? (
            <div className="mt-2 flex items-center gap-1.5 text-caption font-medium text-wait">
              <HelpCircle className="h-3.5 w-3.5 shrink-0" />
              {derivedState.openElicitationIds.length} 个问题等人回答，先确认谁来做
            </div>
          ) : isStale ? (
            <div className="mt-2 flex items-center gap-1.5 text-caption font-medium text-wait">
              <Clock className="h-3.5 w-3.5 shrink-0" />
              超过 48 小时没有更新
            </div>
          ) : null}
        </>
      )}

      {/* Same-owner internal steps */}
      {microChildren.length > 0 && (
        <div className="mt-2 border-t border-rule pt-2">
          <div className="flex items-center justify-between text-caption text-ink-2">
            <span className="inline-flex items-center gap-1.5">
              内部步骤
              <span className="inline-flex items-center gap-1">
                {microChildren.map((mc) => (
                  <span
                    key={mc.id}
                    title={`${mc.title}（${mc.derivedState.completionPercent}%）`}
                    className={`h-1.5 w-1.5 rounded-full ${statusDotColor(mc.derivedState.status)}`}
                  />
                ))}
              </span>
            </span>
            <span className="font-mono text-ink-3">
              {completedMicro}/{microChildren.length}
            </span>
          </div>
          {showMicroList && (
            <div className="mt-1 space-y-0.5">
              {microChildren.map((mc) => (
                <button
                  key={mc.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectSubNode(mc.id);
                  }}
                  className="nodrag flex w-full items-center justify-between rounded-tag px-1 py-0.5 text-left text-caption text-ink-2 hover:bg-sunken hover:text-ink"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDotColor(
                        mc.derivedState.status,
                      )}`}
                    />
                    <span className="truncate">{mc.title}</span>
                  </span>
                  <span className="shrink-0 pl-1 font-mono text-ink-3">
                    {mc.derivedState.completionPercent}%
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Meta row: neutral 12px */}
      {!bird && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-2">
          <PriorityBadge priority={workNode.priority} />
          <TrackBadge track={workNode.track} />
          <GroupMeta groups={nodeGroups} onSelectGroup={onSelectGroup} />
          {workNode.groupVisibility === "group_only" && (
            <span title="只有小组成员和管理员能看到" className="inline-flex items-center gap-1">
              <Lock className="h-3.5 w-3.5" />
              组内可见
            </span>
          )}
          <span className="ml-auto font-mono text-ink-2">{derivedState.completionPercent}%</span>
        </div>
      )}

      <Handle
        type="source"
        position={Position.Right}
        title="从这里拖到另一个节点左侧，建立先后依赖"
        className="!h-2.5 !w-2.5 !cursor-crosshair !border-[1.5px] !border-surface !bg-ink-2 transition-transform hover:!scale-125 hover:!bg-ink"
      />
      <Handle
        type="source"
        id="sub-bottom"
        isConnectable={false}
        position={Position.Bottom}
        className="!pointer-events-none !h-1.5 !w-1.5 !border-0 !bg-transparent"
      />
    </div>
  );
}

function RossySatelliteNodeCard({ data }: NodeProps<Node<RossyFlowNodeData>>) {
  const {
    workNode,
    isShared,
    parentCount,
    selected,
    isMine,
    dimmed,
    lensState,
    activeLensColor,
    activeLensHalo,
    nodeGroups,
    owners,
    agents,
    currentMemberId,
    isDropTarget,
    onSelectGroup,
    onClaimNode,
    onStartAssignDrag,
    onEndAssignDrag,
    onDropMountSubNode,
    onDragHoverTarget,
  } = data;
  const { derivedState } = workNode;
  const opacityClass = lensOpacity(lensState, dimmed, "opacity-[0.28]");
  const canQuickClaim =
    !isMine &&
    (derivedState.status === "unassigned" ||
      derivedState.status === "needs_clarification" ||
      owners.length === 0);

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        onDragHoverTarget(workNode.id);
      }}
      onDragLeave={() => onDragHoverTarget(null)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onDragHoverTarget(null);
        onDropMountSubNode(workNode.id);
      }}
      style={lensStyle(lensState, activeLensColor, activeLensHalo)}
      className={`group w-[220px] rounded-card bg-surface px-3 py-2.5 ${cardFrame({
        isDropTarget,
        selected,
        unowned: owners.length === 0,
      })} ${opacityClass}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        title="拖到这里建立先后依赖（成为后续节点）"
        className="!h-2 !w-2 !cursor-crosshair !border !border-surface !bg-rule-strong transition-transform hover:!scale-125 hover:!bg-ink"
      />
      <Handle
        type="target"
        id="sub-top"
        isConnectable={false}
        position={Position.Top}
        className="!pointer-events-none !h-1.5 !w-1.5 !border !border-surface !bg-rule-strong"
      />

      <div className="mb-1 flex items-center justify-between gap-1.5">
        <span title={derivedState.reasons[0]}>
          <InferredStatusBadge
            status={derivedState.status}
            isManualOverride={derivedState.isManualOverride}
            waitingOnPredecessor={isWaitingOnPredecessorsOnly(workNode)}
          />
        </span>
        <div className="flex items-center gap-1">
          <OwnerCluster
            owners={owners}
            agents={agents}
            currentMemberId={currentMemberId}
            canQuickClaim={canQuickClaim}
            onClaim={() => onClaimNode(workNode.id)}
            showAgents={false}
          />
          <DragGrip
            nodeId={workNode.id}
            onStartAssignDrag={onStartAssignDrag}
            onEndAssignDrag={onEndAssignDrag}
            title="拖给成员可以指派，拖到另一个节点上可以同时挂在它下面"
          />
        </div>
      </div>

      <div className="line-clamp-2 text-body font-semibold text-ink">{workNode.title}</div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-2">
        <PriorityBadge priority={workNode.priority} />
        {isShared ? (
          <span className="inline-flex items-center gap-1">
            <GitFork className="h-3.5 w-3.5" />
            挂在 {parentCount} 处
          </span>
        ) : (
          <span>子项</span>
        )}
        <GroupMeta groups={nodeGroups} onSelectGroup={onSelectGroup} />
        <span className="ml-auto font-mono">{derivedState.completionPercent}%</span>
      </div>

      <Handle
        type="source"
        position={Position.Right}
        title="从这里拖到另一个节点左侧，建立先后依赖"
        className="!h-2 !w-2 !cursor-crosshair !border !border-surface !bg-ink-2 transition-transform hover:!scale-125 hover:!bg-ink"
      />
      <Handle
        type="source"
        id="sub-bottom"
        isConnectable={false}
        position={Position.Bottom}
        className="!pointer-events-none !h-1.5 !w-1.5 !border !border-surface !bg-rule-strong"
      />
    </div>
  );
}

const nodeTypes = {
  rossyNode: RossyMainNodeCard,
  rossySatellite: RossySatelliteNodeCard,
};

function SpatialWorkflowCanvas({
  snapshot,
  currentMemberId,
  selectedNodeId,
  activeGroupId,
  filteredNodeIds,
  hasActiveFilter,
  expandAllSubNodes,
  onToggleExpandAllSubNodes,
  onSelectNode,
  onSelectGroup,
  onRefresh,
  onToast,
  draggingNodeId,
  onStartAssignDrag,
  onEndAssignDrag,
  showNewNodeModal,
  newNodePreset = null,
  onCloseNewNodeModal,
}: {
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  selectedNodeId: string | null;
  activeGroupId: string | null;
  filteredNodeIds: Set<string>;
  hasActiveFilter: boolean;
  expandAllSubNodes: boolean;
  onToggleExpandAllSubNodes: () => void;
  onSelectNode: (nodeId: string | null) => void;
  onSelectGroup: (groupId: string | null) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
  draggingNodeId: string | null;
  onStartAssignDrag: (nodeId: string) => void;
  onEndAssignDrag: () => void;
  showNewNodeModal: boolean;
  newNodePreset?: {
    dependsOnIds?: string[];
    groupIds?: string[];
    track?: ProjectTrack;
  } | null;
  onCloseNewNodeModal: () => void;
}) {
  const reactFlow = useReactFlow();
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<RossyFlowNodeData>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [zoom, setZoom] = useState(0.85);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [edgeBusy, setEdgeBusy] = useState(false);
  const [layoutBusy, setLayoutBusy] = useState(false);

  // New Node Modal state
  const [newTitle, setNewTitle] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newTrack, setNewTrack] = useState<ProjectTrack>("general");
  const [newPriority, setNewPriority] = useState<PriorityLevel>("P2");
  const [newManualDepIds, setNewManualDepIds] = useState<string[]>([]);
  const [newDismissedAutoDepIds, setNewDismissedAutoDepIds] = useState<string[]>([]);
  const [newParentId, setNewParentId] = useState("");
  const [newOwnerId, setNewOwnerId] = useState("");
  const [newGroupIds, setNewGroupIds] = useState<string[]>([]);
  const [newGroupVis, setNewGroupVis] = useState<NodeGroupVisibility>("project");
  const [creating, setCreating] = useState(false);

  // Apply preset whenever the New Node Modal opens (e.g. "+ 后续节点" or active group).
  useEffect(() => {
    if (!showNewNodeModal) return;
    setNewManualDepIds(newNodePreset?.dependsOnIds ?? []);
    setNewDismissedAutoDepIds([]);
    setNewGroupIds(
      newNodePreset?.groupIds ?? (activeGroupId ? [activeGroupId] : []),
    );
    setNewTrack(newNodePreset?.track ?? snapshot.project.defaultTrack);
  }, [showNewNodeModal, newNodePreset, activeGroupId, snapshot.project.defaultTrack]);

  const modalActiveGroupId = newGroupIds[0] ?? activeGroupId ?? null;
  const modalPredecessorSuggestions = useMemo(
    () =>
      suggestPredecessorNodes(snapshot.nodes, `${newTitle} ${newDesc}`.trim(), {
        activeGroupId: modalActiveGroupId,
      }),
    [snapshot.nodes, newTitle, newDesc, modalActiveGroupId],
  );
  const modalAutoDepIds = useMemo(
    () =>
      modalPredecessorSuggestions
        .filter(
          (s) =>
            s.autoSelect &&
            !newDismissedAutoDepIds.includes(s.nodeId) &&
            !newManualDepIds.includes(s.nodeId),
        )
        .map((s) => s.nodeId),
    [modalPredecessorSuggestions, newDismissedAutoDepIds, newManualDepIds],
  );
  const effectiveNewDepIds = useMemo(
    () => Array.from(new Set([...newManualDepIds, ...modalAutoDepIds])),
    [newManualDepIds, modalAutoDepIds],
  );

  const selectedDepEdge = useMemo(() => {
    if (!selectedEdgeId || !selectedEdgeId.startsWith("dep_")) return null;
    const raw = selectedEdgeId.slice(4);
    const arrowIdx = raw.indexOf("->");
    if (arrowIdx <= 0) return null;
    const sourceId = raw.slice(0, arrowIdx);
    const targetId = raw.slice(arrowIdx + 2);
    const sourceNode = snapshot.nodes.find((n) => n.id === sourceId);
    const targetNode = snapshot.nodes.find((n) => n.id === targetId);
    if (!sourceNode || !targetNode || !targetNode.dependsOn.includes(sourceId)) return null;
    return { sourceNode, targetNode };
  }, [selectedEdgeId, snapshot.nodes]);

  const handleConnectDependency = useCallback(
    async (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      if (connection.source === connection.target) {
        onToast("不能把节点连到自己");
        return;
      }
      if (
        connection.sourceHandle === "sub-bottom" ||
        connection.targetHandle === "sub-top"
      ) {
        return;
      }
      const src = snapshot.nodes.find((n) => n.id === connection.source);
      const dst = snapshot.nodes.find((n) => n.id === connection.target);
      if (!src || !dst) return;
      if (dst.dependsOn.includes(src.id)) {
        onToast(`「${src.title}」已经是「${dst.title}」的前置节点`);
        return;
      }
      const nextDeps = [...dst.dependsOn, src.id];
      if (wouldCreateDependencyCycleLocal(snapshot.nodes, dst.id, nextDeps)) {
        onToast("不能连线：会形成循环依赖");
        return;
      }
      try {
        await rossyApi.updateNode(dst.id, { dependsOn: nextDeps });
        onToast(`已连接先后顺序：「${src.title}」→「${dst.title}」`);
        onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    },
    [onRefresh, onToast, snapshot.nodes],
  );

  async function handleDisconnectSelectedEdge() {
    if (!selectedDepEdge || edgeBusy) return;
    setEdgeBusy(true);
    try {
      const { sourceNode, targetNode } = selectedDepEdge;
      const nextDeps = targetNode.dependsOn.filter((id) => id !== sourceNode.id);
      await rossyApi.updateNode(targetNode.id, { dependsOn: nextDeps });
      setSelectedEdgeId(null);
      onToast(`已断开「${sourceNode.title}」→「${targetNode.title}」的依赖连线`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setEdgeBusy(false);
    }
  }

  const prevFocusedRef = useRef<string | null>(null);
  const prevGroupRef = useRef<string | null>(null);
  // F9: positions the user dragged locally that the snapshot hasn't caught up with yet,
  // plus the pre-drag position so a failed save can be reverted.
  const localPositionsRef = useRef<
    Map<string, { x: number; y: number; savedWithSnapshot?: ProjectSnapshot }>
  >(new Map());
  const dragOriginRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const latestSnapshotRef = useRef(snapshot);
  latestSnapshotRef.current = snapshot;

  const activeGroup = useMemo(
    () => (activeGroupId ? snapshot.groups.find((g) => g.id === activeGroupId) ?? null : null),
    [snapshot.groups, activeGroupId],
  );
  const activeGroupTokens = activeGroup
    ? GROUP_COLOR_TOKENS[activeGroup.color] ?? GROUP_COLOR_TOKENS.terracotta
    : null;
  const groupLens = useMemo(
    () => getGroupLensSets(snapshot.nodes, activeGroupId),
    [snapshot.nodes, activeGroupId],
  );

  const lodMode: "bird" | "standard" | "closeup" =
    !selectedNodeId && !activeGroupId && zoom < 0.56
      ? "bird"
      : zoom >= 0.96
        ? "closeup"
        : "standard";

  const handleClaimNode = useCallback(
    async (nodeId: string) => {
      try {
        await rossyApi.assignNode({
          nodeId,
          memberIds: [currentMemberId],
          actorMemberId: currentMemberId,
          mode: "claim",
        });
        const nodeTitle = snapshot.nodes.find((n) => n.id === nodeId)?.title ?? "";
        onToast(`已认领「${nodeTitle}」`);
        onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    },
    [currentMemberId, onRefresh, onToast, snapshot.nodes],
  );

  const handleDropMountSubNode = useCallback(
    async (targetParentId: string) => {
      if (!draggingNodeId || draggingNodeId === targetParentId) return;
      try {
        await rossyApi.linkSharedSubNode({
          targetParentId,
          subNodeId: draggingNodeId,
          actorMemberId: currentMemberId,
        });
        const srcTitle = snapshot.nodes.find((n) => n.id === draggingNodeId)?.title ?? "";
        const dstTitle = snapshot.nodes.find((n) => n.id === targetParentId)?.title ?? "";
        onToast(`「${srcTitle}」现在也挂在「${dstTitle}」下`);
        onEndAssignDrag();
        onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
        onEndAssignDrag();
      }
    },
    [currentMemberId, draggingNodeId, onEndAssignDrag, onRefresh, onToast, snapshot.nodes],
  );

  // Classify every sub-node into Canvas Satellite vs Parent Micro-Track Strip
  const visibilityMap = useMemo(() => {
    const map = new Map<string, { displayMode: "satellite" | "micro_track"; reasons: string[] }>();
    for (const wn of snapshot.nodes) {
      if (isSubNode(wn)) {
        map.set(
          wn.id,
          classifySubNodeVisibility({
            node: wn,
            allNodes: snapshot.nodes,
            viewerMemberId: currentMemberId,
            expandAll: expandAllSubNodes,
          }),
        );
      }
    }
    return map;
  }, [snapshot.nodes, currentMemberId, expandAllSubNodes]);

  const contextIds = useMemo(
    () => getContextNeighborhoodIds(snapshot.nodes, selectedNodeId),
    [snapshot.nodes, selectedNodeId],
  );

  const myAssignedCount = useMemo(
    () => snapshot.nodes.filter((n) => n.ownerMemberIds.includes(currentMemberId)).length,
    [snapshot.nodes, currentMemberId],
  );

  useEffect(() => {
    const visibleCanvasNodes = snapshot.nodes.filter((wn) => {
      if (!isSubNode(wn)) return true;
      const vis = visibilityMap.get(wn.id);
      return vis?.displayMode === "satellite" || wn.id === selectedNodeId;
    });
    const visibleIdSet = new Set(visibleCanvasNodes.map((n) => n.id));

    const flowNodes: Node<RossyFlowNodeData>[] = visibleCanvasNodes.map((wn) => {
      const owners = snapshot.members.filter((m) => wn.ownerMemberIds.includes(m.id));
      const agents = snapshot.agents.filter((a) => wn.ownerMemberIds.includes(a.ownerMemberId));
      const worktree = snapshot.worktrees.find((wt) => wt.nodeId === wn.id);
      const conflict = snapshot.conflicts.find((c: FileConflictAdvisory) =>
        c.participants.some((p) => p.nodeId === wn.id),
      );
      const childSub = isSubNode(wn);
      const parentIds = getAllParentIds(wn);
      const vis = visibilityMap.get(wn.id);

      // Same-owner micro-track children stay embedded inside this parent card when not rendered on canvas
      const microChildren = snapshot.nodes.filter(
        (c) =>
          isSubNode(c) &&
          getAllParentIds(c).includes(wn.id) &&
          visibilityMap.get(c.id)?.displayMode === "micro_track",
      );

      const isMine = wn.ownerMemberIds.includes(currentMemberId);
      const matchesFilter = filteredNodeIds.has(wn.id);
      const inCtx = selectedNodeId ? contextIds.has(wn.id) : true;
      const nodeGroups = snapshot.groups.filter(
        (g) => !g.archivedAt && (wn.groupIds ?? []).includes(g.id),
      );

      let lensState: RossyFlowNodeData["lensState"] = "none";
      if (!selectedNodeId && activeGroupId) {
        if (groupLens.primaryIds.has(wn.id)) {
          lensState = "primary";
        } else if (groupLens.neighborIds.has(wn.id)) {
          lensState = "neighbor";
        } else {
          lensState = "dimmed";
        }
      }

      let dimmed = false;
      if (selectedNodeId) {
        dimmed = !inCtx;
      } else if (hasActiveFilter) {
        dimmed = !matchesFilter;
      } else if (!activeGroupId && myAssignedCount === 0) {
        // Fallback when user has 0 assigned items: gently highlight unassigned/clarification items
        const needsAttention =
          wn.derivedState.status === "unassigned" ||
          wn.derivedState.status === "needs_clarification";
        dimmed = !needsAttention;
      }

      return {
        id: wn.id,
        type: childSub ? "rossySatellite" : "rossyNode",
        position: { x: wn.posX, y: wn.posY },
        data: {
          workNode: wn,
          isSatellite: childSub,
          isShared: isSharedSubNode(wn),
          parentCount: parentIds.length,
          visibilityReasons: vis?.reasons ?? [],
          selected: wn.id === selectedNodeId,
          isMine,
          inContext: inCtx,
          dimmed,
          lensState,
          ...(activeGroupTokens
            ? {
                activeLensColor: activeGroupTokens.spine,
                activeLensHalo: activeGroupTokens.halo,
              }
            : {}),
          nodeGroups,
          lodMode,
          owners,
          agents,
          currentMemberId,
          worktree,
          ...(conflict ? { conflictFile: conflict.filePath } : {}),
          microChildren,
          isDropTarget: dropTargetId === wn.id,
          onSelectSubNode: (id: string) => onSelectNode(id),
          onSelectGroup,
          onClaimNode: (id: string) => void handleClaimNode(id),
          onStartAssignDrag,
          onEndAssignDrag,
          onDropMountSubNode: (pid: string) => void handleDropMountSubNode(pid),
          onDragHoverTarget: setDropTargetId,
        },
      };
    });

    const flowEdges: Edge[] = [];
    // 1. Primary workflow dependency edges
    for (const wn of visibleCanvasNodes) {
      for (const depId of wn.dependsOn) {
        if (!visibleIdSet.has(depId)) continue;
        const sourceStatus = snapshot.nodes.find((n) => n.id === depId)?.derivedState.status;
        const isDone = sourceStatus === "completed";
        const isPending =
          sourceStatus === "pending_owner_confirm" || sourceStatus === "active";
        const touchesGroup =
          Boolean(activeGroupId) &&
          (groupLens.primaryIds.has(depId) || groupLens.primaryIds.has(wn.id));
        const bothInGroup =
          Boolean(activeGroupId) &&
          groupLens.primaryIds.has(depId) &&
          groupLens.primaryIds.has(wn.id);
        const stroke =
          bothInGroup && activeGroupTokens
            ? activeGroupTokens.spine
            : isDone
              ? COLOR.done
              : isPending
                ? COLOR.ink2
                : COLOR.ruleStrong;
        const inCtxEdge = selectedNodeId
          ? contextIds.has(depId) && contextIds.has(wn.id)
          : activeGroupId
            ? touchesGroup
            : true;
        const edgeId = `dep_${depId}->${wn.id}`;
        const isEdgeSelected = selectedEdgeId === edgeId;
        const effectiveStroke = isEdgeSelected ? COLOR.ink : stroke;
        flowEdges.push({
          id: edgeId,
          source: depId,
          target: wn.id,
          animated: !isDone && isPending && inCtxEdge,
          interactionWidth: 22,
          style: {
            stroke: effectiveStroke,
            strokeWidth: isEdgeSelected
              ? 2.8
              : (selectedNodeId || bothInGroup) && inCtxEdge
                ? 2.3
                : isDone
                  ? 1.8
                  : 1.6,
            opacity: isEdgeSelected
              ? 1
              : inCtxEdge
                ? activeGroupId && !bothInGroup
                  ? 0.72
                  : 1
                : 0.14,
            ...(isDone && !(activeGroupId && !bothInGroup) ? {} : { strokeDasharray: "5 4" }),
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: effectiveStroke,
          },
        });
      }

      // 2. Parent -> Satellite Sub-Node DAG connector edges (shows shared multi-parent topology clearly!)
      if (isSubNode(wn)) {
        const parentIds = getAllParentIds(wn);
        const shared = parentIds.length >= 2;
        for (const pid of parentIds) {
          if (!visibleIdSet.has(pid)) continue;
          const touchesGroup =
            Boolean(activeGroupId) &&
            (groupLens.primaryIds.has(pid) || groupLens.primaryIds.has(wn.id));
          const inCtxEdge = selectedNodeId
            ? contextIds.has(pid) && contextIds.has(wn.id)
            : activeGroupId
              ? touchesGroup
              : true;
          const stroke = shared ? COLOR.ink3 : COLOR.ruleStrong;
          flowEdges.push({
            id: `sub_${pid}->${wn.id}`,
            source: pid,
            sourceHandle: "sub-bottom",
            target: wn.id,
            targetHandle: "sub-top",
            style: {
              stroke,
              strokeWidth: shared ? 1.8 : 1.3,
              strokeDasharray: "4 3",
              opacity: inCtxEdge ? 0.92 : 0.14,
            },
            label: shared ? "共享" : undefined,
            labelStyle: shared
              ? { fill: COLOR.ink2, fontSize: 12, fontFamily: "var(--font-sans)" }
              : undefined,
            labelBgStyle: shared
              ? { fill: COLOR.surface, fillOpacity: 0.95 }
              : undefined,
          });
        }
      }
    }

    setNodes((prevNodes) => {
      const prevById = new Map(prevNodes.map((n) => [n.id, n]));
      const localPositions = localPositionsRef.current;
      return flowNodes.map((next) => {
        const prev = prevById.get(next.id);
        if (!prev) return next;
        // F9: never yank a node out from under the cursor, and keep a just-dropped
        // position until the snapshot reflects it.
        let position = next.position;
        const local = localPositions.get(next.id);
        if (prev.dragging) {
          position = prev.position;
        } else if (local) {
          const matches =
            Math.abs(local.x - next.position.x) < 0.5 &&
            Math.abs(local.y - next.position.y) < 0.5;
          // Once the save succeeded, any *newer* snapshot is authoritative again.
          const superseded =
            local.savedWithSnapshot !== undefined && local.savedWithSnapshot !== snapshot;
          if (matches || superseded) {
            localPositions.delete(next.id);
          } else {
            position = { x: local.x, y: local.y };
          }
        }
        return {
          ...prev,
          type: next.type,
          position,
          data: next.data,
        };
      });
    });
    setEdges(flowEdges);
  }, [
    snapshot,
    selectedNodeId,
    activeGroupId,
    activeGroupTokens,
    groupLens,
    currentMemberId,
    filteredNodeIds,
    hasActiveFilter,
    visibilityMap,
    contextIds,
    lodMode,
    myAssignedCount,
    dropTargetId,
    selectedEdgeId,
    handleClaimNode,
    handleDropMountSubNode,
    onSelectNode,
    onSelectGroup,
    onStartAssignDrag,
    onEndAssignDrag,
    setNodes,
    setEdges,
  ]);

  // Smooth Camera Auto-Focus when activeGroupId (Group Lens) changes!
  useEffect(() => {
    if (prevGroupRef.current === activeGroupId) return;
    prevGroupRef.current = activeGroupId;
    if (selectedNodeId) return;
    const timer = setTimeout(() => {
      if (activeGroupId && groupLens.primaryIds.size > 0) {
        const targetIds = Array.from(
          new Set([...groupLens.primaryIds, ...groupLens.neighborIds]),
        ).map((id) => ({ id }));
        void reactFlow.fitView({
          nodes: targetIds,
          padding: 0.18,
          duration: 420,
          minZoom: 0.65,
          maxZoom: 1.02,
        });
      } else {
        void reactFlow.fitView({
          padding: 0.14,
          duration: 380,
          maxZoom: 0.96,
        });
      }
    }, 45);
    return () => clearTimeout(timer);
  }, [activeGroupId, groupLens, reactFlow, selectedNodeId]);

  // Smooth Camera Auto-Focus when selectedNodeId changes!
  useEffect(() => {
    if (prevFocusedRef.current === selectedNodeId) return;
    prevFocusedRef.current = selectedNodeId;

    const timer = setTimeout(() => {
      if (selectedNodeId) {
        const focusedNode = snapshot.nodes.find((n) => n.id === selectedNodeId);
        if (focusedNode) {
          // Smoothly zoom IN on the focused node & its immediate neighborhood so details stay crisp!
          const focusTargets = Array.from(contextIds).map((id) => ({ id }));
          if (focusTargets.length <= 3) {
            void reactFlow.fitView({
              nodes: focusTargets,
              padding: 0.2,
              duration: 420,
              minZoom: 0.88,
              maxZoom: 1.15,
            });
          } else {
            const targetZoom = 0.92;
            void reactFlow.setCenter(focusedNode.posX + 145, focusedNode.posY + 135, {
              zoom: targetZoom,
              duration: 420,
            });
            setZoom(targetZoom);
          }
        }
      } else {
        void reactFlow.fitView({
          padding: 0.14,
          duration: 380,
          maxZoom: 0.96,
        });
      }
    }, 45);
    return () => clearTimeout(timer);
  }, [selectedNodeId, contextIds, reactFlow, snapshot.nodes]);

  // Keyboard shortcuts: Esc = Overview, Cmd+0 = Overview, Cmd+1 = Focus Mine
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape" && (selectedNodeId || activeGroupId || selectedEdgeId)) {
        setSelectedEdgeId(null);
        onSelectNode(null);
        onSelectGroup(null);
      } else if ((e.metaKey || e.ctrlKey) && e.key === "0") {
        e.preventDefault();
        onSelectNode(null);
        onSelectGroup(null);
        void reactFlow.fitView({ padding: 0.15, duration: 360 });
      } else if ((e.metaKey || e.ctrlKey) && e.key === "1") {
        e.preventDefault();
        const mine = snapshot.nodes.find((n) => n.ownerMemberIds.includes(currentMemberId));
        if (mine) onSelectNode(mine.id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedNodeId, activeGroupId, selectedEdgeId, onSelectNode, onSelectGroup, reactFlow, snapshot.nodes, currentMemberId]);

  async function handleAutoLayout() {
    setLayoutBusy(true);
    try {
      await rossyApi.autoLayoutProject(snapshot.project.id);
      onToast("已按依赖关系重新排布");
      onRefresh();
      setTimeout(() => {
        void reactFlow.fitView({ padding: 0.15, duration: 380 });
      }, 150);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setLayoutBusy(false);
    }
  }

  async function handleCreateNode() {
    if (!newTitle.trim()) return;
    setCreating(true);
    try {
      await rossyApi.createNode({
        projectId: snapshot.project.id,
        title: newTitle.trim(),
        description: newDesc.trim(),
        track: newTrack,
        priority: newPriority,
        ...(newParentId ? { parentId: newParentId } : {}),
        dependsOn: effectiveNewDepIds,
        ownerMemberIds: newOwnerId ? [newOwnerId] : [],
        groupIds:
          newGroupIds.length > 0 ? newGroupIds : activeGroupId ? [activeGroupId] : [],
        groupVisibility: newGroupVis,
      });
      setNewTitle("");
      setNewDesc("");
      setNewManualDepIds([]);
      setNewDismissedAutoDepIds([]);
      setNewParentId("");
      setNewOwnerId("");
      setNewGroupIds([]);
      setNewGroupVis("project");
      setNewPriority("P2");
      onCloseNewNodeModal();
      onToast(
        newParentId
          ? "已创建子项"
          : effectiveNewDepIds.length > 0
            ? `已创建节点，并自动关联 ${effectiveNewDepIds.length} 个前置依赖`
            : "已创建节点",
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  const microSubCount = useMemo(
    () =>
      snapshot.nodes.filter(
        (n) => isSubNode(n) && visibilityMap.get(n.id)?.displayMode === "micro_track",
      ).length,
    [snapshot.nodes, visibilityMap],
  );

  const selectedWorkNode = snapshot.nodes.find((n) => n.id === selectedNodeId);
  const currentMemberName =
    snapshot.members.find((m) => m.id === currentMemberId)?.displayName ?? "";

  return (
    <div className="relative h-full w-full bg-paper">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={(connection) => void handleConnectDependency(connection)}
        onEdgeClick={(_e, edge) => {
          if (edge.id.startsWith("dep_")) {
            setSelectedEdgeId((prev) => (prev === edge.id ? null : edge.id));
          }
        }}
        onNodeClick={(_e, node) => {
          setSelectedEdgeId(null);
          onSelectNode(node.id);
        }}
        onPaneClick={() => {
          setSelectedEdgeId(null);
          if (selectedNodeId) onSelectNode(null);
        }}
        onNodeDragStart={(_e, node) => {
          if (!dragOriginRef.current.has(node.id)) {
            dragOriginRef.current.set(node.id, { ...node.position });
          }
        }}
        onNodeDragStop={(_e, node) => {
          const nodeId = node.id;
          const position: { x: number; y: number; savedWithSnapshot?: ProjectSnapshot } = {
            x: node.position.x,
            y: node.position.y,
          };
          const origin = dragOriginRef.current.get(nodeId);
          dragOriginRef.current.delete(nodeId);
          localPositionsRef.current.set(nodeId, position);
          rossyApi
            .updateNodePosition(nodeId, position.x, position.y)
            .then(() => {
              position.savedWithSnapshot = latestSnapshotRef.current;
            })
            .catch((err: unknown) => {
              // F9: surface the failure and put the node back where the server thinks it is.
              if (localPositionsRef.current.get(nodeId) === position) {
                localPositionsRef.current.delete(nodeId);
                if (origin) {
                  setNodes((prev) =>
                    prev.map((n) => (n.id === nodeId ? { ...n, position: origin } : n)),
                  );
                }
              }
              onToast(
                `节点位置没保存上，已放回原处：${err instanceof Error ? err.message : String(err)}`,
              );
            });
        }}
        onMove={(_ev, viewport) => setZoom(viewport.zoom)}
        zoomOnScroll
        zoomOnPinch
        panOnDrag
        minZoom={0.35}
        maxZoom={1.75}
        proOptions={{ hideAttribution: true }}
        fitView
        fitViewOptions={{ padding: 0.14, maxZoom: 0.96 }}
      >
        <Background color={COLOR.ruleStrong} gap={22} size={1.15} />
        <MiniMap
          pannable
          zoomable
          nodeColor={(n) => {
            const d = n.data as RossyFlowNodeData | undefined;
            if (!d) return COLOR.ruleStrong;
            if (d.selected) return COLOR.ink;
            if (d.lensState === "primary" && d.activeLensColor) return d.activeLensColor;
            if (d.lensState === "dimmed") return COLOR.rule;
            if (d.workNode.derivedState.status === "blocked") {
              return isWaitingOnPredecessorsOnly(d.workNode) ? COLOR.ink3 : COLOR.collide;
            }
            if (d.workNode.derivedState.status === "needs_clarification") return COLOR.wait;
            if (d.workNode.derivedState.status === "completed") return COLOR.done;
            if (d.isMine) return COLOR.ink3;
            return COLOR.ruleStrong;
          }}
          maskColor="color-mix(in srgb, var(--color-paper) 72%, transparent)"
          style={{ width: 204, height: 124 }}
        />
      </ReactFlow>

      {/* Top-left: what the canvas is showing */}
      <div className="pointer-events-none absolute left-4 top-3 z-10 flex items-center gap-2">
        <div className="pointer-events-auto inline-flex items-center gap-2 rounded-btn border border-rule bg-surface px-3 py-1 text-caption text-ink-2">
          {selectedWorkNode ? (
            <span>
              正在看 <span className="font-medium text-ink">{selectedWorkNode.title}</span> 和它的上下游
            </span>
          ) : activeGroup && activeGroupTokens ? (
            <span className="inline-flex items-center gap-1.5">
              <GroupSwatch color={activeGroupTokens.spine} />
              <span className="font-medium text-ink">{activeGroup.name}</span>
              <span>
                {groupLens.primaryIds.size} 个节点，其他组的上下游以淡色显示
              </span>
            </span>
          ) : (
            <span>全部节点。点一个节点或小组可以聚焦，按 Esc 返回</span>
          )}
        </div>
        {(selectedWorkNode || activeGroup) && (
          <button
            type="button"
            onClick={() => {
              setSelectedEdgeId(null);
              onSelectNode(null);
              onSelectGroup(null);
            }}
            className="pointer-events-auto rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink hover:bg-sunken"
          >
            {selectedWorkNode ? "看全部" : "退出小组视图"}
          </button>
        )}
      </div>

      {/* Selected dependency edge disconnect pill */}
      {selectedDepEdge && (
        <div className="absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-2 rounded-btn border border-ink bg-surface px-3 py-1.5 text-caption shadow-pop">
          <span className="max-w-[340px] truncate text-ink">
            先后顺序：
            <span className="font-medium">{selectedDepEdge.sourceNode.title}</span>
            <span className="mx-1.5 text-ink-3">→</span>
            <span className="font-medium">{selectedDepEdge.targetNode.title}</span>
          </span>
          <button
            type="button"
            disabled={edgeBusy}
            onClick={() => void handleDisconnectSelectedEdge()}
            className="rounded-btn border border-collide/40 bg-surface px-2 py-0.5 font-medium text-collide hover:bg-sunken disabled:opacity-50"
          >
            {edgeBusy ? "正在断开…" : "断开连线"}
          </button>
          <button
            type="button"
            onClick={() => setSelectedEdgeId(null)}
            className="rounded-btn px-1.5 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
          >
            取消
          </button>
        </div>
      )}

      {/* Bottom-Left Spatial Controls: Zoom + LOD + Tiered Sub-Node Expand + Auto-Layout */}
      <div className="absolute bottom-4 left-4 z-10 flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-1 py-0.5">
          <button
            type="button"
            onClick={() => void reactFlow.zoomOut({ duration: 200 })}
            title="缩小"
            aria-label="缩小"
            className="rounded-btn p-1 text-ink-2 hover:bg-sunken hover:text-ink"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <span className="w-10 text-center font-mono text-caption text-ink">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => void reactFlow.zoomIn({ duration: 200 })}
            title="放大"
            aria-label="放大"
            className="rounded-btn p-1 text-ink-2 hover:bg-sunken hover:text-ink"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <span className="mx-0.5 h-3.5 w-px bg-rule" />
          <span className="px-1.5 text-caption text-ink-3">
            {lodMode === "bird" ? "概览" : lodMode === "closeup" ? "细节" : "标准"}
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleExpandAllSubNodes}
          aria-pressed={expandAllSubNodes}
          className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
          title="默认只把跨人、共享、P0 或阻塞的子项画在画布上，同一个人的内部步骤收在父节点里"
        >
          {expandAllSubNodes
            ? "收起内部步骤"
            : `显示全部子项${microSubCount > 0 ? `（还有 ${microSubCount} 个）` : ""}`}
        </button>

        <button
          type="button"
          disabled={layoutBusy}
          onClick={() => void handleAutoLayout()}
          className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
          title="按依赖关系重新排布整张图"
        >
          {layoutBusy ? "正在排布…" : "自动排布"}
        </button>
      </div>

      {/* New Dual-Track Node / Sub-Node Modal */}
      {showNewNodeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/35 p-4">
          <div className="w-full max-w-md rounded-modal border border-rule bg-surface p-6 shadow-modal">
            <h3 className="mb-4 text-title font-semibold text-ink">新建节点</h3>
            <div className="space-y-3.5 text-caption">
              <div>
                <label className="mb-1.5 block font-medium text-ink-2">类型</label>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setNewTrack("engineering")}
                    aria-pressed={newTrack === "engineering"}
                    className={`rounded-card border p-3 text-left ${
                      newTrack === "engineering"
                        ? "border-ink outline-1 outline-ink"
                        : "border-rule hover:border-rule-strong"
                    }`}
                  >
                    <div className="text-body font-semibold text-ink">研发</div>
                    <div className="mt-0.5 text-caption text-ink-2">
                      关联分支，检测文件冲突。完成后先等负责人确认（L2）
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewTrack("general")}
                    aria-pressed={newTrack === "general"}
                    className={`rounded-card border p-3 text-left ${
                      newTrack === "general"
                        ? "border-ink outline-1 outline-ink"
                        : "border-rule hover:border-rule-strong"
                    }`}
                  >
                    <div className="text-body font-semibold text-ink">非研发</div>
                    <div className="mt-0.5 text-caption text-ink-2">
                      文档等交付物。Agent 把握高时直接推进（L3）
                    </div>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="mb-1 block font-medium text-ink-2">标题</label>
                  <input
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="例如：写灰度发布方案"
                    className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-ink-2">优先级</label>
                  <select
                    value={newPriority}
                    onChange={(e) => setNewPriority(e.target.value as PriorityLevel)}
                    className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none focus:border-ink"
                  >
                    <option value="P0">P0 最高</option>
                    <option value="P1">P1 高</option>
                    <option value="P2">P2 常规</option>
                    <option value="P3">P3 低</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-ink-2">目标和验收标准</label>
                <MentionTextarea
                  value={newDesc}
                  onChange={setNewDesc}
                  members={snapshot.members}
                  groups={snapshot.groups}
                  nodes={snapshot.nodes}
                  activeGroupId={modalActiveGroupId}
                  onReferenceNodeId={(nid) => {
                    setNewDismissedAutoDepIds((prev) => prev.filter((id) => id !== nid));
                    setNewManualDepIds((prev) => (prev.includes(nid) ? prev : [...prev, nid]));
                  }}
                  rows={2}
                  placeholder="做完是什么样子（写「在…之后」会自动识别前置，输入 # 可选前置节点）"
                  className="w-full resize-none rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>

              <div className="rounded-tag border border-rule bg-surface p-2.5">
                <PredecessorPicker
                  nodes={snapshot.nodes}
                  groups={snapshot.groups}
                  activeGroupId={modalActiveGroupId}
                  selectedIds={effectiveNewDepIds}
                  autoSelectedIds={modalAutoDepIds}
                  suggestions={modalPredecessorSuggestions}
                  onAdd={(nid) => {
                    setNewDismissedAutoDepIds((prev) => prev.filter((id) => id !== nid));
                    setNewManualDepIds((prev) => (prev.includes(nid) ? prev : [...prev, nid]));
                  }}
                  onRemove={(nid) => {
                    setNewManualDepIds((prev) => prev.filter((id) => id !== nid));
                    setNewDismissedAutoDepIds((prev) =>
                      prev.includes(nid) ? prev : [...prev, nid],
                    );
                  }}
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block font-medium text-ink-2">放在哪个节点下（可选）</label>
                  <select
                    value={newParentId}
                    onChange={(e) => setNewParentId(e.target.value)}
                    className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none focus:border-ink"
                  >
                    <option value="">不放，作为主节点</option>
                    {snapshot.nodes
                      .filter((n) => !isSubNode(n))
                      .map((n) => (
                        <option key={n.id} value={n.id}>
                          放在「{n.title}」下
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-ink-2">负责人</label>
                  <select
                    value={newOwnerId}
                    onChange={(e) => setNewOwnerId(e.target.value)}
                    className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none focus:border-ink"
                  >
                    <option value="">先不指定，让 Agent 判断谁合适</option>
                    {snapshot.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.displayName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {snapshot.groups.filter((g) => !g.archivedAt).length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="font-medium text-ink-2">小组（可选）</label>
                    <label className="inline-flex cursor-pointer items-center gap-1 text-caption text-ink-2">
                      <input
                        type="checkbox"
                        checked={newGroupVis === "group_only"}
                        onChange={(e) =>
                          setNewGroupVis(e.target.checked ? "group_only" : "project")
                        }
                        className="accent-ink"
                      />
                      只让小组成员和管理员看到
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {snapshot.groups
                      .filter((g) => !g.archivedAt)
                      .map((g) => {
                        const checked = newGroupIds.includes(g.id);
                        const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
                        return (
                          <button
                            key={g.id}
                            type="button"
                            onClick={() =>
                              setNewGroupIds((prev) =>
                                prev.includes(g.id)
                                  ? prev.filter((id) => id !== g.id)
                                  : [...prev, g.id],
                              )
                            }
                            aria-pressed={checked}
                            className={`inline-flex items-center gap-1.5 rounded-tag border px-2 py-0.5 text-caption font-medium ${
                              checked
                                ? "border-ink text-ink"
                                : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                            }`}
                          >
                            <GroupSwatch color={gt.spine} />
                            {g.name}
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={onCloseNewNodeModal}
                className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken"
              >
                取消
              </button>
              <button
                type="button"
                disabled={creating || !newTitle.trim()}
                onClick={() => void handleCreateNode()}
                className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
              >
                {creating ? "正在创建…" : "创建"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function WorkflowGraph(
  props: Parameters<typeof SpatialWorkflowCanvas>[0],
) {
  return (
    <ReactFlowProvider>
      <SpatialWorkflowCanvas {...props} />
    </ReactFlowProvider>
  );
}

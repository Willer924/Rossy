import { viewKey, saveCamera, readCamera } from "../utils/overviewState";
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  MiniMap,
  PanOnScrollMode,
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
  Bot,
  Check,
  Clock,
  Code2,
  Compass,
  Crosshair,
  FileText,
  Flag,
  GitBranch,
  GitFork,
  HelpCircle,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  Map as MapIcon,
  Minus,
  MousePointer2,
  Plus,
  Radio,
  Save,
  ShieldCheck,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  memo,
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
  AgentSession,
  CanvasInputMode,
  CanvasLayoutMode,
  EdgeOriginRecord,
  EnrichedWorkNode,
  FileConflictAdvisory,
  FileLease,
  GraphChangeSet,
  GraphOp,
  GraphOpOverride,
  Member,
  PriorityLevel,
  ProjectGroup,
  ProjectPresenceMember,
  ProjectSnapshot,
  ProjectTrack,
  WorktreeSnapshot,
} from "../types";
import {
  GROUP_COLOR_TOKENS,
  canMemberApproveChangeSetOp,
  canMemberDeleteNode,
  classifySubNodeVisibility,
  computeGhostPreviewLayout,
  getAllParentIds,
  getContextNeighborhoodIds,
  getGroupLensSets,
  isNodeStale48h,
  isSharedSubNode,
  isSubNode,
  isWaitingOnPredecessorsOnly,
  wouldCreateDependencyCycleLocal,
} from "../utils/workflow";
import {
  SWIMLANE_CONSTANTS,
  computeSwimlaneLayout,
  type SwimlaneGhostInput,
  type SwimlaneLaneMetrics,
} from "../utils/swimlaneLayout";
import { COLOR, identityColor } from "../tokens";
import { useI18n } from "../i18n";
import {
  AssigneePickerPopover,
  type AssigneePickerAnchor,
} from "./AssigneePickerPopover";
import { DyadBadge } from "./DyadBadge";
import { Avatar, GroupSwatch } from "./Identity";
import {
  NodeContextMenu,
  type NodeContextMenuAnchor,
} from "./NodeContextMenu";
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
  pendingOwners: Member[];
  agents: AgentInfo[];
  currentMemberId: string;
  reusedInPreview?: boolean;
  worktree?: WorktreeSnapshot;
  conflictFile?: string;
  activeLeases?: FileLease[];
  activeSession?: AgentSession;
  pendingConsentCount?: number;
  pendingPrivateDraftCount?: number;
  acceptanceProgress?: { passed: number; total: number; status: string; decisionMode?: "overall" | "verified" } | null;
  pendingSteeringCount?: number;
  pendingStewardCount?: number;
  presentMembers?: ProjectPresenceMember[];
  microChildren: EnrichedWorkNode[];
  assigneePickerOpen: boolean;
  onSelectSubNode: (id: string) => void;
  onSelectGroup: (groupId: string | null) => void;
  onToggleAssigneePicker: (id: string, rect: DOMRect) => void;
}

interface GhostFlowNodeData extends Record<string, unknown> {
  isGhost: true;
  changeSetId: string;
  opIndex: number;
  title: string;
  track: ProjectTrack;
  priority: PriorityLevel;
  suggestedOwnerNames: string[];
  proposerLabel?: string;
  quote?: string;
  attachedEdgeCount: number;
  canApprove: boolean;
  isReviewing: boolean;
  busy: boolean;
  onConfirm: () => void;
  onReject: () => void;
  onInspect: () => void;
}

interface LaneFlowNodeData extends Record<string, unknown> {
  isLane: true;
  lane: SwimlaneLaneMetrics;
}

type RossyAnyNodeData = RossyFlowNodeData | GhostFlowNodeData | LaneFlowNodeData;

function isGhostNodeData(data: unknown): data is GhostFlowNodeData {
  return Boolean(data && typeof data === "object" && (data as { isGhost?: unknown }).isGhost === true);
}

function isLaneNodeData(data: unknown): data is LaneFlowNodeData {
  return Boolean(data && typeof data === "object" && (data as { isLane?: unknown }).isLane === true);
}

const LAYOUT_MODE_STORAGE_KEY = "rossy_canvas_layout_v1";

function loadSavedLayoutMode(
  projectId: string,
  fallback: CanvasLayoutMode = "free",
): CanvasLayoutMode {
  try {
    const raw = localStorage.getItem(LAYOUT_MODE_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const mode = parsed[projectId];
    return mode === "member" || mode === "track" || mode === "free" ? mode : fallback;
  } catch {
    return fallback;
  }
}

function saveLayoutMode(projectId: string, mode: CanvasLayoutMode): void {
  try {
    const raw = localStorage.getItem(LAYOUT_MODE_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    parsed[projectId] = mode;
    localStorage.setItem(LAYOUT_MODE_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // ignore storage errors
  }
}

const RossySwimlaneBackdrop = memo(function RossySwimlaneBackdrop({
  data,
}: NodeProps<Node<LaneFlowNodeData>>) {
  const { t } = useI18n();
  const { lane } = data;
  const headerColor =
    lane.kind === "member" && lane.memberId
      ? identityColor(lane.memberId)
      : lane.track === "engineering"
        ? COLOR.ink
        : COLOR.accent;

  return (
    <div
      data-testid={`swimlane-${lane.id}`}
      style={{ width: lane.width, height: lane.height }}
      className="pointer-events-none flex overflow-hidden rounded-card border border-rule bg-surface/55 shadow-card"
    >
      <div
        style={{ width: SWIMLANE_CONSTANTS.LANE_HEADER_WIDTH }}
        className="flex shrink-0 flex-col justify-between border-r border-rule bg-sunken/85 p-4"
      >
        <div className="space-y-2">
          <div className="flex items-center gap-2.5">
            {lane.kind === "member" && lane.memberId ? (
              <Avatar name={lane.label} memberId={lane.memberId} size={28} />
            ) : (
              <div
                style={{ color: headerColor }}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-btn border border-rule bg-surface"
              >
                {lane.track === "engineering" ? (
                  <Code2 className="h-4 w-4" />
                ) : lane.isUnassigned ? (
                  <HelpCircle className="h-4 w-4 text-ink-3" />
                ) : (
                  <FileText className="h-4 w-4" />
                )}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-body font-semibold text-ink">{lane.label}</span>
                {lane.isCurrentMember && (
                  <span className="shrink-0 rounded-tag bg-ink px-1.5 py-0.5 text-caption font-medium text-ink-fg">
                    {t("我", "Me")}
                  </span>
                )}
              </div>
              <div className="truncate text-caption text-ink-3">{lane.subtitle}</div>
            </div>
          </div>

          {lane.onlineAgentNames.length > 0 && (
            <div className="inline-flex max-w-full items-center gap-1 rounded-tag border border-done/35 bg-done-soft px-2 py-0.5 text-caption text-done">
              <Bot className="h-3 w-3 shrink-0" />
              <span className="truncate">{lane.onlineAgentNames[0]}</span>
            </div>
          )}
        </div>

        <div className="space-y-1.5 pt-3">
          <div className="flex items-center justify-between text-caption text-ink-2">
            <span>
              {t(`${lane.nodeCount} 个节点`, `${lane.nodeCount} nodes`)}
            </span>
            <span className="font-mono font-semibold text-ink">{lane.avgProgressPct}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface">
            <div
              className="h-full rounded-full bg-done transition-all"
              style={{ width: `${Math.min(100, lane.avgProgressPct)}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-caption">
            <span className="text-done">
              {t(`${lane.completedCount} 完成`, `${lane.completedCount} done`)}
            </span>
            {lane.activeCount > 0 && (
              <span className="text-ink-2">
                · {t(`${lane.activeCount} 进行中`, `${lane.activeCount} active`)}
              </span>
            )}
            {lane.blockedCount > 0 && (
              <span className="text-collide">
                · {t(`${lane.blockedCount} 阻塞`, `${lane.blockedCount} blocked`)}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="flex-1 bg-paper/30" />
    </div>
  );
});

function edgeOriginLabel(origin: EdgeOriginRecord | undefined, isEn: boolean): string | null {
  if (!origin) return null;
  switch (origin.originType) {
    case "request_rule":
      return isEn ? "From blocking request" : "来自阻塞请求";
    case "changeset":
      return isEn ? "From AI proposal" : "来自建图提案";
    case "manual":
      return isEn ? "Manual link" : "手动连线";
    default:
      return null;
  }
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
  // Respect active search/filter dimming even when a group lens is active!
  if (dimmed) return dimLevel;
  return lensState === "primary"
    ? "opacity-100"
    : lensState === "neighbor"
      ? "opacity-[0.68]"
      : lensState === "dimmed"
        ? "opacity-[0.22]"
        : "opacity-100";
}

/** Atelier Instrument node plate frame: crisp hairline plate, signal-accent ring when selected. */
function cardFrame({
  selected,
  unowned,
}: {
  selected: boolean;
  unowned: boolean;
  isGeneral?: boolean;
}) {
  const base = unowned
    ? "border border-dashed border-rule-strong"
    : "surface-plate";
  return selected
    ? "border border-accent ring-2 ring-accent/25 shadow-paper"
    : `${base} transition-[border-color,box-shadow] hover:border-rule-strong`;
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

/** Clickable owner avatars (people filled, agents dashed) or a recessed unassigned / pending-claim capsule. */
function OwnerCluster({
  owners,
  pendingOwners = [],
  agents,
  currentMemberId,
  pickerOpen,
  compact = false,
  onTogglePicker,
  showAgents,
}: {
  owners: Member[];
  pendingOwners?: Member[];
  agents: AgentInfo[];
  currentMemberId: string;
  pickerOpen: boolean;
  compact?: boolean;
  onTogglePicker: (rect: DOMRect) => void;
  showAgents: boolean;
}) {
  const { t } = useI18n();
  const people = owners.slice(0, 3);
  const bots = showAgents ? agents.slice(0, 2) : [];

  if (people.length === 0 && bots.length === 0) {
    const firstPending = pendingOwners[0];
    if (firstPending) {
      return (
        <button
          type="button"
          data-assignee-trigger="true"
          aria-haspopup="dialog"
          aria-expanded={pickerOpen}
          title={t(
            `已邀请 ${pendingOwners.map((m) => m.displayName).join("、")} 认领，点击可调整负责人`,
            `Invited ${pendingOwners.map((m) => m.displayName).join(", ")} to claim. Click to change owners`,
          )}
          onClick={(e) => {
            e.stopPropagation();
            onTogglePicker(e.currentTarget.getBoundingClientRect());
          }}
          className={`nodrag nopan inline-flex h-6 max-w-[126px] shrink-0 items-center gap-1 rounded-full border border-dashed px-2 text-caption transition-colors ${
            pickerOpen
              ? "border-ink bg-hover text-ink"
              : "border-wait/50 bg-wait-soft text-wait hover:border-ink hover:text-ink"
          }`}
        >
          <span className="truncate">
            {compact ? t("待认领", "Pending") : t(`待 ${firstPending.displayName} 认领`, `For ${firstPending.displayName}`)}
          </span>
        </button>
      );
    }
    return (
      <button
        type="button"
        data-assignee-trigger="true"
        aria-haspopup="dialog"
        aria-expanded={pickerOpen}
        title={t("点击指派负责人", "Click to assign owners")}
        onClick={(e) => {
          e.stopPropagation();
          onTogglePicker(e.currentTarget.getBoundingClientRect());
        }}
        className={`nodrag nopan inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-dashed px-2 text-caption transition-colors ${
          pickerOpen
            ? "border-ink bg-hover text-ink"
            : "border-rule-strong bg-sunken text-ink-3 hover:border-ink hover:bg-hover hover:text-ink"
        }`}
      >
        <UserPlus className="h-3 w-3 shrink-0" />
        <span>{compact ? t("指派", "Assign") : t("待指派", "Unassigned")}</span>
      </button>
    );
  }

  const primaryOwner = people[0];
  const primaryAgent = primaryOwner
    ? bots.find((a) => a.ownerMemberId === primaryOwner.id && a.presence === "online") ??
      bots.find((a) => a.ownerMemberId === primaryOwner.id) ??
      null
    : null;
  const extraPeople = people.slice(1);

  return (
    <button
      type="button"
      data-assignee-trigger="true"
      aria-haspopup="dialog"
      aria-expanded={pickerOpen}
      title={t("点击修改负责人", "Click to edit owners")}
      onClick={(e) => {
        e.stopPropagation();
        onTogglePicker(e.currentTarget.getBoundingClientRect());
      }}
      className={`nodrag nopan inline-flex shrink-0 items-center gap-1 rounded-full transition-colors ${
        pickerOpen
          ? "bg-sunken ring-1 ring-rule-strong"
          : "hover:opacity-90"
      }`}
    >
      {primaryOwner && (
        <DyadBadge
          memberId={primaryOwner.id}
          memberName={primaryOwner.displayName}
          agent={showAgents ? primaryAgent : null}
          isMe={primaryOwner.id === currentMemberId}
          size="sm"
        />
      )}
      {extraPeople.length > 0 && (
        <span className="flex items-center [&>*+*]:-ml-1.5">
          {extraPeople.map((o) => (
            <span key={o.id} className="rounded-full border border-surface">
              <Avatar
                memberId={o.id}
                name={o.displayName}
                isMe={o.id === currentMemberId}
                size={18}
              />
            </span>
          ))}
        </span>
      )}
      {owners.length > people.length && (
        <span className="pr-0.5 font-mono text-caption text-ink-3 tabular-nums">
          +{owners.length - people.length}
        </span>
      )}
    </button>
  );
}

function worktreeSignal(worktree: WorktreeSnapshot, isEn: boolean): { label: string; tone: string } {
  const pr = worktree.githubPr;
  if (pr?.mergeable === "CONFLICTING") return { label: isEn ? "Merge conflict" : "有合并冲突", tone: "text-collide" };
  if (pr?.ciStatus === "failing") return { label: isEn ? "CI failing" : "CI 失败", tone: "text-collide" };
  if (pr?.ciStatus === "pending") return { label: isEn ? "CI running" : "CI 运行中", tone: "text-wait" };
  if (pr?.state === "MERGED") return { label: isEn ? "Merged" : "已合并", tone: "text-done" };
  if (pr?.ciStatus === "passing") return { label: isEn ? "CI passing" : "CI 通过", tone: "text-done" };
  if (worktree.testStatus === "passing") return { label: isEn ? "Tests pass" : "测试通过", tone: "text-done" };
  if (worktree.testStatus === "failing") return { label: isEn ? "Tests fail" : "测试失败", tone: "text-collide" };
  return {
    label: isEn ? `${worktree.changedFiles.length} files` : `${worktree.changedFiles.length} 个文件`,
    tone: "text-ink-3",
  };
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
            title={`筛选小组 ${g.name}`}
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

const RossyMainNodeCard = memo(function RossyMainNodeCard({
  data,
}: NodeProps<Node<RossyFlowNodeData>>) {
  const { isEn, t, trReason } = useI18n();
  const {
    workNode,
    selected,
    dimmed,
    lensState,
    activeLensColor,
    activeLensHalo,
    nodeGroups,
    lodMode,
    owners,
    pendingOwners,
    agents,
    currentMemberId,
    reusedInPreview,
    worktree,
    conflictFile,
    activeSession,
    pendingConsentCount = 0,
    pendingPrivateDraftCount = 0,
    acceptanceProgress,
    pendingStewardCount = 0,
    microChildren,
    assigneePickerOpen,
    onSelectSubNode,
    onSelectGroup,
    onToggleAssigneePicker,
  } = data;
  const { derivedState } = workNode;

  const opacityClass = lensOpacity(lensState, dimmed, "opacity-[0.30]");
  const isStale = isNodeStale48h(workNode);
  const showMicroList = (lodMode === "closeup" || selected) && microChildren.length > 0;
  const completedMicro = microChildren.filter((c) => c.derivedState.status === "completed").length;
  const bird = lodMode === "bird";
  const isGeneral = workNode.track !== "engineering";
  const latestDeliverable =
    [...workNode.artifactRefs].reverse().find((a) => a.status !== "superseded") ??
    workNode.artifactRefs[0];

  return (
    <div
      style={lensStyle(lensState, activeLensColor, activeLensHalo)}
      className={`group w-[276px] overflow-hidden rounded-card bg-surface ${cardFrame({
        selected,
        unowned: owners.length === 0,
        isGeneral,
      })} ${opacityClass}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        title={t("拖到这里建立先后依赖（成为后续节点）", "Drop here to add a dependency")}
        className="!h-2.5 !w-2.5 !cursor-crosshair !border-[1.5px] !border-surface !bg-rule-strong transition-transform hover:!scale-125 hover:!bg-accent"
      />
      <Handle
        type="target"
        id="sub-top"
        isConnectable={false}
        position={Position.Top}
        className="!pointer-events-none !h-1.5 !w-1.5 !border-0 !bg-transparent"
      />

      {/* Bands 1-3: Quiet machined surface body */}
      <div className={bird ? "p-3" : "px-3.5 pb-2.5 pt-3"}>
        {/* Band 1: Status + Priority (left) | Human x Agent DyadBadge (right) */}
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <InferredStatusBadge
              status={derivedState.status}
              isManualOverride={derivedState.isManualOverride}
              waitingOnPredecessor={isWaitingOnPredecessorsOnly(workNode)}
            />
            {!bird && (workNode.priority === "P0" || workNode.priority === "P1") && (
              <PriorityBadge priority={workNode.priority} />
            )}
            {reusedInPreview && (
              <span className="shrink-0 rounded-tag bg-ghost-soft px-1.5 py-0.5 text-caption font-medium text-ghost">
                {t("拟复用", "Reused")}
              </span>
            )}
          </div>
          <OwnerCluster
            owners={owners}
            pendingOwners={pendingOwners}
            agents={agents}
            currentMemberId={currentMemberId}
            pickerOpen={assigneePickerOpen}
            compact={bird}
            onTogglePicker={(rect) => onToggleAssigneePicker(workNode.id, rect)}
            showAgents={!bird}
          />
        </div>

        {/* Band 2: Crisp 1-2 line title */}
        <div
          className={`font-semibold leading-snug tracking-tight text-ink ${
            bird ? "mb-2 text-section" : "line-clamp-2 text-body"
          }`}
        >
          {workNode.title}
        </div>

        {bird ? (
          <div className="mt-1.5 flex items-center gap-2">
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-sunken">
              <div
                className={`h-full rounded-full ${
                  derivedState.status === "completed" ? "bg-done" : "bg-accent"
                }`}
                style={{ width: `${derivedState.completionPercent}%` }}
              />
            </div>
            <span className="font-mono text-caption text-ink-2 tabular-nums">
              {derivedState.completionPercent}%
            </span>
          </div>
        ) : (
          <>
            {/* Band 3: Single highest-priority live signal (never 8 stacked pill rows!) */}
            <div className="mt-1.5 min-h-5">
              {conflictFile ? (
                <div className="flex items-center gap-1.5 text-caption font-medium text-collide">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {t("文件冲突", "Conflict")}{" "}
                    <span className="font-mono">{conflictFile.split("/").slice(-1)[0]}</span>
                  </span>
                </div>
              ) : derivedState.businessAcceptance ? (
                <div className="truncate text-caption font-medium text-wait">
                  {derivedState.businessAcceptance === "merged" ? t("工程已合并，业务待验收", "Merged · business review pending") : t("业务待验收", "Business review pending")}
                </div>
              ) : pendingConsentCount > 0 ? (
                <div className="flex items-center gap-1.5 text-caption font-medium text-accent">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {t(
                      `${pendingConsentCount} 份交接待批准直读`,
                      `${pendingConsentCount} handoff awaiting consent`,
                    )}
                  </span>
                </div>
              ) : pendingPrivateDraftCount > 0 ? (
                <div className="flex items-center gap-1.5 text-caption font-medium text-wait">
                  <Lock className="h-3 w-3 shrink-0" />
                  <span className="truncate">
                    {t(
                      `${pendingPrivateDraftCount} 份私密草稿待你放行`,
                      `${pendingPrivateDraftCount} private draft pending`,
                    )}
                  </span>
                </div>
              ) : activeSession && activeSession.state !== "complete" ? (
                <span
                  title={`${activeSession.agentName ?? activeSession.agentId}: ${activeSession.currentStep || activeSession.state}`}
                  className={`inline-flex max-w-full items-center gap-1 rounded-tag px-1.5 py-0.5 text-caption font-medium ${
                    activeSession.state === "error"
                      ? "bg-collide-soft text-collide"
                      : activeSession.state === "awaiting_input" || activeSession.state === "stale"
                        ? "bg-wait-soft text-wait"
                        : "bg-done-soft text-done"
                  }`}
                >
                  <Radio className="h-3 w-3 shrink-0" />
                  <span className="truncate">
                    {activeSession.agentName ?? activeSession.agentId}
                    {activeSession.currentStep ? ` · ${activeSession.currentStep}` : ""}
                  </span>
                </span>
              ) : pendingStewardCount > 0 ? (
                <div className="flex items-center gap-1.5 text-caption font-medium text-wait">
                  <Compass className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {t(`协商待拍板 (${pendingStewardCount})`, `Steward pending (${pendingStewardCount})`)}
                  </span>
                </div>
              ) : derivedState.openElicitationIds.length > 0 ? (
                <div className="flex items-center gap-1.5 text-caption font-medium text-wait">
                  <HelpCircle className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {derivedState.openElicitationIds.length === 1
                      ? t("待确认负责人", "Owner confirmation needed")
                      : t(`${derivedState.openElicitationIds.length} 项分工待确认`, `${derivedState.openElicitationIds.length} triage items`)}
                  </span>
                </div>
              ) : isStale ? (
                <div className="flex items-center gap-1.5 text-caption font-medium text-wait">
                  <Clock className="h-3.5 w-3.5 shrink-0" />
                  <span>{t("超过 48 小时无更新", "Stale >48h")}</span>
                </div>
              ) : derivedState.reasons[0] || workNode.description ? (
                <div className="line-clamp-1 text-caption text-ink-2">
                  {derivedState.reasons[0] ? trReason(derivedState.reasons[0]) : workNode.description}
                </div>
              ) : null}
            </div>

            {/* Expandable same-owner micro-steps ONLY in closeup or selected state */}
            {showMicroList && (
              <div className="mt-2 border-t border-rule pt-1.5">
                <div className="mb-1 flex items-center justify-between text-caption text-ink-3">
                  <span>{t("内部步骤", "Steps")}</span>
                  <span className="font-mono tabular-nums">
                    {completedMicro}/{microChildren.length}
                  </span>
                </div>
                <div className="space-y-0.5">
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
                      <span className="shrink-0 pl-1 font-mono text-ink-3 tabular-nums">
                        {mc.derivedState.completionPercent}%
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Band 4: Hairline bottom telemetry strip (distinct dev plate vs general archival deliverable) */}
      {!bird && (
        <div className="flex items-center justify-between gap-2 border-t border-rule bg-sunken/40 px-3.5 py-2 text-caption">
          {workNode.track === "engineering" ? (
            <>
              <span className="inline-flex min-w-0 max-w-[172px] items-center gap-1.5 font-mono text-ink-2">
                {nodeGroups[0] && (
                  <GroupSwatch
                    color={(GROUP_COLOR_TOKENS[nodeGroups[0].color] ?? GROUP_COLOR_TOKENS.terracotta).spine}
                  />
                )}
                <GitBranch className="h-3 w-3 shrink-0 text-ink-3" />
                {worktree?.githubPr && (
                  <span className="shrink-0 font-semibold text-ink">#{worktree.githubPr.number}</span>
                )}
                <span className="truncate">
                  {worktree ? worktree.branch : t("研发分支", "dev branch")}
                </span>
              </span>
              {worktree ? (
                <span className={`shrink-0 font-medium ${worktreeSignal(worktree, isEn).tone}`}>
                  {worktreeSignal(worktree, isEn).label}
                </span>
              ) : (
                <span className="shrink-0 font-mono text-ink-3 tabular-nums">
                  {derivedState.completionPercent}%
                </span>
              )}
            </>
          ) : (
            <>
              <span className="inline-flex min-w-0 max-w-[168px] items-center gap-1.5 text-ink-2">
                {nodeGroups[0] && (
                  <GroupSwatch
                    color={(GROUP_COLOR_TOKENS[nodeGroups[0].color] ?? GROUP_COLOR_TOKENS.terracotta).spine}
                  />
                )}
                <FileText className="h-3 w-3 shrink-0 text-ink-3" />
                <span className="truncate">
                  {latestDeliverable?.title ?? t("非研发交付", "Deliverable")}
                </span>
              </span>
              {acceptanceProgress && acceptanceProgress.total > 0 ? (
                <span
                  className={`shrink-0 font-mono font-medium tabular-nums ${
                    acceptanceProgress.status === "accepted" ||
                    acceptanceProgress.passed === acceptanceProgress.total
                      ? "text-done"
                      : acceptanceProgress.status === "changes_requested"
                        ? "text-collide"
                        : "text-ink-2"
                  }`}
                >
                  {acceptanceProgress.status === "accepted" && acceptanceProgress.decisionMode !== "verified"
                    ? acceptanceProgress.decisionMode === "overall" ? t("整体通过", "Overall approval") : t("历史整体通过", "Legacy approval")
                    : <>{acceptanceProgress.passed}/{acceptanceProgress.total} {t("通过", "passed")}</>}
                </span>
              ) : (
                <span className="shrink-0 font-mono text-ink-3 tabular-nums">
                  {derivedState.completionPercent}%
                </span>
              )}
            </>
          )}
          {nodeGroups.length > 0 && (
            <span className="sr-only">
              <GroupMeta groups={nodeGroups} onSelectGroup={onSelectGroup} />
            </span>
          )}
        </div>
      )}

      <Handle
        type="source"
        position={Position.Right}
        title={t("从这里拖到另一个节点左侧，建立先后依赖", "Drag to another node to link dependency")}
        className="!h-2.5 !w-2.5 !cursor-crosshair !border-[1.5px] !border-surface !bg-ink-2 transition-transform hover:!scale-125 hover:!bg-accent"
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
});

const RossySatelliteNodeCard = memo(function RossySatelliteNodeCard({
  data,
}: NodeProps<Node<RossyFlowNodeData>>) {
  const { t } = useI18n();
  const {
    workNode,
    isShared,
    parentCount,
    selected,
    dimmed,
    lensState,
    activeLensColor,
    activeLensHalo,
    nodeGroups,
    owners,
    pendingOwners,
    agents,
    currentMemberId,
    assigneePickerOpen,
    onSelectGroup,
    onToggleAssigneePicker,
  } = data;
  const { derivedState } = workNode;
  const opacityClass = lensOpacity(lensState, dimmed, "opacity-[0.28]");

  return (
    <div
      style={lensStyle(lensState, activeLensColor, activeLensHalo)}
      className={`group w-[220px] rounded-card bg-surface px-3 py-2.5 ${cardFrame({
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
        <OwnerCluster
          owners={owners}
          pendingOwners={pendingOwners}
          agents={agents}
          currentMemberId={currentMemberId}
          pickerOpen={assigneePickerOpen}
          compact
          onTogglePicker={(rect) => onToggleAssigneePicker(workNode.id, rect)}
          showAgents={false}
        />
      </div>

      <div className="line-clamp-2 text-body font-semibold text-ink">{workNode.title}</div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-2">
        <PriorityBadge priority={workNode.priority} />
        {isShared ? (
          <span className="inline-flex items-center gap-1">
            <GitFork className="h-3.5 w-3.5" />
            {t(`挂在 ${parentCount} 处`, `Shared (${parentCount})`)}
          </span>
        ) : (
          <span>{t("子项", "Subtask")}</span>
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
});

const RossyGhostNodeCard = memo(function RossyGhostNodeCard({
  data,
}: NodeProps<Node<GhostFlowNodeData>>) {
  const { t } = useI18n();
  return (
    <div
      data-testid="rossy-ghost-node"
      onClick={() => data.onInspect()}
      className={`w-[286px] cursor-pointer overflow-hidden rounded-card border-[1.5px] border-dashed bg-ghost-soft/45 shadow-paper transition-shadow hover:shadow-pop ${
        data.isReviewing
          ? "border-ghost ring-2 ring-ghost/30"
          : "border-ghost/75"
      }`}
    >
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={false}
        className="!pointer-events-none !h-2 !w-2 !border !border-surface !bg-ghost"
      />
      <div className="px-3.5 pb-2.5 pt-3">
        <div className="mb-1.5 flex items-center justify-between gap-2 text-caption">
          <span className="inline-flex items-center gap-1 rounded-tag bg-ghost-soft px-1.5 py-0.5 font-medium text-ghost">
            <Layers className="h-3 w-3" />
            {t("AI 建图提案", "AI Graph Proposal")}
          </span>
          {data.suggestedOwnerNames.length > 0 ? (
            <span className="truncate rounded-full bg-wait-soft px-2 py-0.5 font-medium text-wait">
              {t(`待 ${data.suggestedOwnerNames[0]} 认领`, `For ${data.suggestedOwnerNames[0]}`)}
            </span>
          ) : data.proposerLabel ? (
            <span className="truncate text-ink-3">{data.proposerLabel}</span>
          ) : null}
        </div>
        <div className="line-clamp-2 text-body font-semibold leading-snug text-ink">
          {data.title}
        </div>
        {data.quote && (
          <div className="mt-1 line-clamp-2 text-caption text-ink-2">
            {t(`依据：${data.quote}`, `Basis: ${data.quote}`)}
          </div>
        )}
        <div className="mt-2.5 flex items-center justify-between gap-2 text-caption">
          <span className="inline-flex items-center gap-1.5">
            <PriorityBadge priority={data.priority} />
            <TrackBadge track={data.track} />
          </span>
          {data.attachedEdgeCount > 0 && (
            <span className="font-mono text-ink-3 tabular-nums">
              {t(`含 ${data.attachedEdgeCount} 条连线`, `${data.attachedEdgeCount} link(s)`)}
            </span>
          )}
        </div>
      </div>

      {/* Inline Human Confirmation Action Bar (Accept / Ignore directly on canvas!) */}
      <div
        className="nodrag nopan flex items-center gap-1.5 border-t border-dashed border-ghost/35 bg-ghost-soft/35 px-3 py-2 text-caption"
        onClick={(e) => e.stopPropagation()}
      >
        {data.canApprove ? (
          <>
            <button
              type="button"
              disabled={data.busy}
              data-testid="ghost-node-confirm-btn"
              onClick={(e) => {
                e.stopPropagation();
                data.onConfirm();
              }}
              className="inline-flex flex-1 items-center justify-center gap-1 rounded-btn bg-ink px-2.5 py-1.5 font-semibold text-ink-fg transition-colors hover:bg-ink-hover disabled:opacity-50"
            >
              {data.busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              <span>{data.busy ? t("处理中…", "Saving…") : t("确认落图", "Confirm Node")}</span>
            </button>
            <button
              type="button"
              disabled={data.busy}
              data-testid="ghost-node-reject-btn"
              onClick={(e) => {
                e.stopPropagation();
                data.onReject();
              }}
              className="inline-flex items-center justify-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1.5 font-medium text-ink-2 transition-colors hover:border-collide/40 hover:bg-collide-soft hover:text-collide disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
              <span>{t("忽略", "Ignore")}</span>
            </button>
            <button
              type="button"
              disabled={data.busy}
              onClick={(e) => {
                e.stopPropagation();
                data.onInspect();
              }}
              className="rounded-btn px-2 py-1.5 font-medium text-ink-2 transition-colors hover:bg-surface hover:text-ink disabled:opacity-50"
              title={t("打开右侧面板修改标题、负责人或依赖后再确认", "Open right panel to edit before confirming")}
            >
              {t("编辑", "Edit")}
            </button>
          </>
        ) : (
          <div className="flex w-full items-center justify-between gap-2">
            <span className="font-medium text-ghost">
              {t("待相关负责人确认", "Awaiting owner approval")}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                data.onInspect();
              }}
              className="rounded-btn border border-rule bg-surface px-2 py-1 font-medium text-ink hover:bg-sunken"
            >
              {t("查看详情", "Details")}
            </button>
          </div>
        )}
      </div>
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
        className="!pointer-events-none !h-2 !w-2 !border !border-surface !bg-ghost"
      />
    </div>
  );
});

const nodeTypes = {
  rossyNode: RossyMainNodeCard,
  rossySatellite: RossySatelliteNodeCard,
  rossyGhost: RossyGhostNodeCard,
  rossyLane: RossySwimlaneBackdrop,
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
  canvasInputMode = "auto",
  onOpenFollowUpModal,
  onRequestDeleteNode,
  onFocusNodeComposer,
  unmatchedDisplay = "dim",
  onToggleUnmatchedDisplay,
  isVisible = true,
  hasOpenModal = false,
  reviewingChangeSet = null,
  reviewOverrides = {},
  onOpenChangeSetReview,
  onFlagWrongEdge,
  livePresence,
  onCursorMove,
  defaultLayoutMode = "free",
  canvasOverlays,
  collisionLensActive,
  onToggleCollisionLens,
  onOpenWorktrees,
  onCreateFirstNode,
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
  onToast: (
    msg: string,
    undo?: { label?: string; onUndo: () => void | Promise<void> },
  ) => void;
  canvasInputMode?: CanvasInputMode;
  onOpenFollowUpModal?: (node: EnrichedWorkNode) => void;
  onRequestDeleteNode: (node: EnrichedWorkNode) => void;
  onFocusNodeComposer?: (nodeId: string) => void;
  unmatchedDisplay?: "dim" | "hide";
  onToggleUnmatchedDisplay?: () => void;
  isVisible?: boolean;
  hasOpenModal?: boolean;
  reviewingChangeSet?: GraphChangeSet | null;
  reviewOverrides?: Record<number, GraphOpOverride>;
  onOpenChangeSetReview?: (changeSetId: string) => void;
  onFlagWrongEdge?: (nodeId: string, depNodeId: string) => void | Promise<void>;
  livePresence?: ProjectPresenceMember[];
  onCursorMove?: (flowX: number, flowY: number) => void;
  defaultLayoutMode?: CanvasLayoutMode;
  canvasOverlays?: {
    showLeases: boolean;
    showPresence: boolean;
    showCoordinatorBadges: boolean;
  };
  collisionLensActive?: boolean;
  onToggleCollisionLens?: () => void;
  onOpenWorktrees?: () => void;
  onCreateFirstNode?: () => void;
}) {
  const { isEn, t } = useI18n();
  const reactFlow = useReactFlow();
  const cameraKey = viewKey(snapshot, currentMemberId, "canvas:" + (activeGroupId ?? "all") + ":" + (selectedNodeId ?? "all"));
  const [initialCamera] = useState(() => readCamera(cameraKey));
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastPaneClickAtRef = useRef(0);
  const [canvasWidth, setCanvasWidth] = useState(1000);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<RossyAnyNodeData>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [zoom, setZoom] = useState(0.85);
  const lastZoomRef = useRef(0.85);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [edgeBusy, setEdgeBusy] = useState(false);
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [minimapOverride, setMinimapOverride] = useState<boolean | null>(null);
  const [internalCollisionLens, setInternalCollisionLens] = useState<boolean | null>(null);
  const [layoutMode, setLayoutMode] = useState<CanvasLayoutMode>(() =>
    loadSavedLayoutMode(snapshot.project.id, defaultLayoutMode),
  );

  const collisionLensEffective =
    collisionLensActive ?? internalCollisionLens ?? snapshot.conflicts.length > 0;
  const handleToggleCollisionLens = useCallback(() => {
    if (onToggleCollisionLens) {
      onToggleCollisionLens();
    } else {
      setInternalCollisionLens((prev) => !(prev ?? snapshot.conflicts.length > 0));
    }
  }, [onToggleCollisionLens, snapshot.conflicts.length]);
  const [swimlaneHintDismissed, setSwimlaneHintDismissed] = useState(false);
  const prevLayoutModeRef = useRef<CanvasLayoutMode>(layoutMode);
  const lastSwimlanePositionsRef = useRef<Record<string, { x: number; y: number }>>({});
  const [assigneeAnchor, setAssigneeAnchor] = useState<AssigneePickerAnchor | null>(null);
  const [contextMenuAnchor, setContextMenuAnchor] = useState<NodeContextMenuAnchor | null>(null);
  const [autoDetectedMouse, setAutoDetectedMouse] = useState(false);
  const [busyGhostKey, setBusyGhostKey] = useState<string | null>(null);
  const lastCursorEmitRef = useRef(0);
  const effectivePresence = useMemo(
    () => livePresence ?? snapshot.presence ?? [],
    [livePresence, snapshot.presence],
  );

  const visiblePendingChangeSets = useMemo(() => {
    const list = [...(snapshot.pendingGraphChangeSets ?? [])];
    if (reviewingChangeSet && !list.some((c) => c.id === reviewingChangeSet.id)) {
      list.unshift(reviewingChangeSet);
    }
    return list;
  }, [snapshot.pendingGraphChangeSets, reviewingChangeSet]);

  const currentMemberObj = useMemo(
    () => snapshot.members.find((m) => m.id === currentMemberId),
    [snapshot.members, currentMemberId],
  );
  const isProjectAdmin = Boolean(
    currentMemberObj?.workspaceRole === "admin" ||
      (snapshot.project.adminMemberIds ?? []).includes(currentMemberId),
  );

  const collectAttachedEdgeOps = useCallback(
    (cs: GraphChangeSet, nodeOpIndex: number, forApprove: boolean): number[] => {
      const targetOp = cs.ops[nodeOpIndex];
      if (!targetOp || targetOp.op !== "add_node") return [nodeOpIndex];
      const tempId = targetOp.tempId;
      const priorIdMap = new Map<string, string>();
      for (const b of cs.batches) {
        if (!b.revertedAt) {
          for (const [tmp, realId] of Object.entries(b.idMap)) {
            priorIdMap.set(tmp, realId);
          }
        }
      }
      const existingNodeIds = new Set(snapshot.nodes.map((n) => n.id));
      const isResolvedOtherEndpoint = (ref: string) =>
        ref === tempId || existingNodeIds.has(priorIdMap.get(ref) ?? ref);

      const indexes = [nodeOpIndex];
      cs.ops.forEach((op, idx) => {
        if (idx === nodeOpIndex) return;
        const st = cs.opStates[idx];
        if (st !== "pending" && st !== "awaiting_others") return;
        let touchesTemp = false;
        let otherReady = true;
        if (op.op === "add_edge") {
          touchesTemp = op.fromRef === tempId || op.toRef === tempId;
          otherReady = isResolvedOtherEndpoint(op.fromRef) && isResolvedOtherEndpoint(op.toRef);
        } else if (op.op === "link_parent") {
          touchesTemp = op.parentRef === tempId || op.childRef === tempId;
          otherReady = isResolvedOtherEndpoint(op.parentRef) && isResolvedOtherEndpoint(op.childRef);
        }
        if (!touchesTemp) return;
        if (forApprove && !otherReady) return;
        const appr = cs.approvals.find((a) => a.opIndex === idx);
        if (forApprove && !canMemberApproveChangeSetOp(currentMemberId, appr, isProjectAdmin)) {
          return;
        }
        indexes.push(idx);
      });
      return indexes;
    },
    [snapshot.nodes, currentMemberId, isProjectAdmin],
  );

  const handleConfirmGhostNode = useCallback(
    async (cs: GraphChangeSet, opIndex: number) => {
      const key = `${cs.id}:${opIndex}`;
      if (busyGhostKey) return;
      setBusyGhostKey(key);
      try {
        const acceptedOpIndexes = collectAttachedEdgeOps(cs, opIndex, true);
        const relevantOverrides: Record<number, GraphOpOverride> = {};
        if (reviewingChangeSet?.id === cs.id) {
          for (const idx of acceptedOpIndexes) {
            if (reviewOverrides[idx] && Object.keys(reviewOverrides[idx]!).length > 0) {
              relevantOverrides[idx] = reviewOverrides[idx]!;
            }
          }
        }
        const res = await rossyApi.applyGraphChangeSet(cs.id, {
          acceptedOpIndexes,
          ...(Object.keys(relevantOverrides).length > 0 ? { opOverrides: relevantOverrides } : {}),
        });
        onRefresh();
        const msg =
          res.awaitingOps.length > 0
            ? "已记录你的确认，等待其他相关负责人确认后落图"
            : res.createdNodes.length > 0
              ? `已确认新建 ${res.createdNodes[0]!.title}`
              : "已确认新建节点";
        if (res.batchId) {
          const batchId = res.batchId;
          onToast(msg, {
            label: "撤销",
            onUndo: async () => {
              try {
                await rossyApi.revertGraphChangeSet(cs.id, { batchId, mode: "full" });
                onToast("已撤回本次新建节点");
                onRefresh();
              } catch (err) {
                onToast(err instanceof Error ? err.message : "撤回失败");
              }
            },
          });
        } else {
          onToast(msg);
        }
      } catch (err) {
        const e = err as Error & { code?: string };
        if (e.code === "new_since_proposal") {
          onToast("画布刚有新变化，请在右侧核对细节后确认");
          onOpenChangeSetReview?.(cs.id);
        } else {
          onToast(e.message || "确认新建节点失败");
        }
      } finally {
        setBusyGhostKey(null);
      }
    },
    [
      busyGhostKey,
      collectAttachedEdgeOps,
      reviewingChangeSet?.id,
      reviewOverrides,
      onRefresh,
      onToast,
      onOpenChangeSetReview,
    ],
  );

  const handleRejectGhostNode = useCallback(
    async (cs: GraphChangeSet, opIndex: number) => {
      const key = `${cs.id}:${opIndex}`;
      if (busyGhostKey) return;
      setBusyGhostKey(key);
      try {
        const opIndexes = collectAttachedEdgeOps(cs, opIndex, false);
        await rossyApi.rejectGraphChangeSet(cs.id, { opIndexes });
        onToast("已忽略该 AI 拟建节点");
        onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : "忽略失败");
      } finally {
        setBusyGhostKey(null);
      }
    },
    [busyGhostKey, collectAttachedEdgeOps, onRefresh, onToast],
  );

  const totalActionableChangeSetOps = useMemo(() => {
    let count = 0;
    for (const cs of visiblePendingChangeSets) {
      cs.ops.forEach((_, idx) => {
        const st = cs.opStates[idx];
        if (st !== "pending" && st !== "awaiting_others") return;
        const appr = cs.approvals.find((a) => a.opIndex === idx);
        if (canMemberApproveChangeSetOp(currentMemberId, appr, isProjectAdmin)) {
          count += 1;
        }
      });
    }
    return count;
  }, [visiblePendingChangeSets, currentMemberId, isProjectAdmin]);

  const handleConfirmAllPending = useCallback(async () => {
    if (busyGhostKey || visiblePendingChangeSets.length === 0) return;
    setBusyGhostKey("__all__");
    let createdTotal = 0;
    let lastBatch: { csId: string; batchId: string } | null = null;
    let needsManualReviewCsId: string | null = null;
    try {
      for (const cs of visiblePendingChangeSets) {
        const acceptedOpIndexes: number[] = [];
        cs.ops.forEach((_, idx) => {
          const st = cs.opStates[idx];
          if (st !== "pending" && st !== "awaiting_others") return;
          const appr = cs.approvals.find((a) => a.opIndex === idx);
          if (canMemberApproveChangeSetOp(currentMemberId, appr, isProjectAdmin)) {
            acceptedOpIndexes.push(idx);
          }
        });
        if (acceptedOpIndexes.length === 0) continue;
        try {
          const res = await rossyApi.applyGraphChangeSet(cs.id, { acceptedOpIndexes });
          createdTotal += res.createdNodes.length;
          if (res.batchId) lastBatch = { csId: cs.id, batchId: res.batchId };
        } catch (err) {
          const e = err as Error & { code?: string };
          if (e.code === "new_since_proposal") {
            needsManualReviewCsId = cs.id;
          } else {
            throw err;
          }
        }
      }
      onRefresh();
      if (needsManualReviewCsId) {
        onToast("部分提案检测到画布冲突，请在右侧核对细节");
        onOpenChangeSetReview?.(needsManualReviewCsId);
      } else if (lastBatch && visiblePendingChangeSets.length === 1) {
        const undoTarget = lastBatch;
        onToast(createdTotal > 0 ? `已确认新建 ${createdTotal} 个节点` : "已确认全部变更", {
          label: "撤销",
          onUndo: async () => {
            try {
              await rossyApi.revertGraphChangeSet(undoTarget.csId, {
                batchId: undoTarget.batchId,
                mode: "full",
              });
              onToast("已撤回本次新建节点");
              onRefresh();
            } catch (err) {
              onToast(err instanceof Error ? err.message : "撤回失败");
            }
          },
        });
      } else {
        onToast(createdTotal > 0 ? `已全部确认新建 ${createdTotal} 个节点` : "已全部确认");
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : "批量确认失败");
    } finally {
      setBusyGhostKey(null);
    }
  }, [
    busyGhostKey,
    visiblePendingChangeSets,
    currentMemberId,
    isProjectAdmin,
    onRefresh,
    onToast,
    onOpenChangeSetReview,
  ]);

  const useTrackpadPan =
    canvasInputMode === "trackpad" ||
    (canvasInputMode === "auto" && !autoDetectedMouse);

  const handleToggleAssigneePicker = useCallback((nodeId: string, rect: DOMRect) => {
    setContextMenuAnchor(null);
    setAssigneeAnchor((prev) => (prev?.nodeId === nodeId ? null : { nodeId, rect }));
  }, []);

  useEffect(() => {
    if (!isVisible) {
      setAssigneeAnchor(null);
      setContextMenuAnchor(null);
    }
  }, [isVisible, snapshot.project.id]);

  // Auto-detect stepped mouse wheel vs smooth trackpad scroll inside the canvas
  useEffect(() => {
    const el = containerRef.current;
    if (!el || canvasInputMode !== "auto") return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      if (e.deltaMode === 1) {
        setAutoDetectedMouse(true);
      } else if (
        e.deltaMode === 0 &&
        (Math.abs(e.deltaX) > 0 || (Math.abs(e.deltaY) > 0 && Math.abs(e.deltaY) < 40))
      ) {
        setAutoDetectedMouse(false);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: true, capture: true });
    return () => el.removeEventListener("wheel", onWheel, true);
  }, [canvasInputMode]);

  // Responsive MiniMap guard: measure available canvas width so zoom controls never overlap MiniMap
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (typeof w === "number" && w > 0) setCanvasWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const edgeOriginMap = useMemo(() => {
    const map = new Map<string, EdgeOriginRecord>();
    for (const rec of snapshot.edgeOrigins ?? []) {
      map.set(`${rec.kind}:${rec.depNodeId}->${rec.nodeId}`, rec);
    }
    return map;
  }, [snapshot.edgeOrigins]);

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
    const origin = edgeOriginMap.get(`blocks:${sourceId}->${targetId}`);
    return { sourceNode, targetNode, origin };
  }, [selectedEdgeId, snapshot.nodes, edgeOriginMap]);

  const selectedRelEdge = useMemo(() => {
    if (!selectedEdgeId || !selectedEdgeId.startsWith("rel_")) return null;
    const raw = selectedEdgeId.slice(4);
    const arrowIdx = raw.indexOf("->");
    if (arrowIdx <= 0) return null;
    const sourceId = raw.slice(0, arrowIdx);
    const targetId = raw.slice(arrowIdx + 2);
    const sourceNode = snapshot.nodes.find((n) => n.id === sourceId);
    const targetNode = snapshot.nodes.find((n) => n.id === targetId);
    if (!sourceNode || !targetNode || !(targetNode.relatedTo ?? []).includes(sourceId)) return null;
    const origin = edgeOriginMap.get(`related:${sourceId}->${targetId}`);
    return { sourceNode, targetNode, origin };
  }, [selectedEdgeId, snapshot.nodes, edgeOriginMap]);

  const selectedConflictEdge = useMemo(() => {
    if (!selectedEdgeId || !selectedEdgeId.startsWith("conflict_")) return null;
    const raw = selectedEdgeId.slice("conflict_".length);
    const sep = raw.indexOf("__");
    if (sep <= 0) return null;
    const nodeAId = raw.slice(0, sep);
    const nodeBId = raw.slice(sep + 2);
    const nodeA = snapshot.nodes.find((n) => n.id === nodeAId);
    const nodeB = snapshot.nodes.find((n) => n.id === nodeBId);
    if (!nodeA || !nodeB) return null;
    const matching = snapshot.conflicts.filter((c) => {
      const ids = new Set(c.participants.map((p) => p.nodeId));
      return ids.has(nodeAId) && ids.has(nodeBId);
    });
    if (matching.length === 0) return null;
    return { nodeA, nodeB, files: matching.map((c) => c.filePath) };
  }, [selectedEdgeId, snapshot.nodes, snapshot.conflicts]);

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
        onToast(`${src.title} 已是前置节点`);
        return;
      }
      if (wouldCreateDependencyCycleLocal(snapshot.nodes, dst.id, [...dst.dependsOn, src.id])) {
        onToast("无法连线：存在循环依赖");
        return;
      }
      try {
        // B-6 fix: atomic server add-dependency instead of overwriting full dependsOn array
        await rossyApi.addNodeDependency(dst.id, src.id);
        onToast(`已关联前置：${src.title} → ${dst.title}`, {
          label: "撤销",
          onUndo: async () => {
            await rossyApi.removeNodeDependency(dst.id, src.id);
            onRefresh();
          },
        });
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
      // B-6 fix: atomic dependency removal with undo
      await rossyApi.removeNodeDependency(targetNode.id, sourceNode.id);
      setSelectedEdgeId(null);
      onToast(`已断开依赖：${sourceNode.title} → ${targetNode.title}`, {
        label: "撤销",
        onUndo: async () => {
          await rossyApi.addNodeDependency(targetNode.id, sourceNode.id);
          onRefresh();
        },
      });
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setEdgeBusy(false);
    }
  }

  async function handleFlagSelectedEdge() {
    if (!selectedDepEdge || edgeBusy) return;
    setEdgeBusy(true);
    try {
      const { sourceNode, targetNode } = selectedDepEdge;
      if (onFlagWrongEdge) {
        await onFlagWrongEdge(targetNode.id, sourceNode.id);
      } else {
        await rossyApi.flagWrongEdge(targetNode.id, sourceNode.id, "用户在画布标记连线不准确");
        onToast(`已降级为软关联：${sourceNode.title} — ${targetNode.title}`);
        onRefresh();
      }
      setSelectedEdgeId(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setEdgeBusy(false);
    }
  }

  async function handleDisconnectSelectedRelEdge() {
    if (!selectedRelEdge || edgeBusy) return;
    setEdgeBusy(true);
    try {
      const { sourceNode, targetNode } = selectedRelEdge;
      await rossyApi.removeNodeRelated(targetNode.id, sourceNode.id);
      setSelectedEdgeId(null);
      onToast(`已移除软关联：${sourceNode.title} — ${targetNode.title}`, {
        label: "撤销",
        onUndo: async () => {
          await rossyApi.addNodeRelated(targetNode.id, sourceNode.id);
          onRefresh();
        },
      });
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setEdgeBusy(false);
    }
  }

  const prevFocusedRef = useRef<string | null>(initialCamera ? selectedNodeId : null);
  const prevGroupRef = useRef<string | null>(initialCamera ? activeGroupId : null);
  const prevProjectRef = useRef<string>(snapshot.project.id);
  const prevReviewIdRef = useRef<string | null>(null);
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
      // Unified filter display mode: when user chooses "隐藏", hide unmatched nodes unless selected
      if (
        hasActiveFilter &&
        unmatchedDisplay === "hide" &&
        wn.id !== selectedNodeId &&
        !filteredNodeIds.has(wn.id)
      ) {
        return false;
      }
      if (!isSubNode(wn)) return true;
      const vis = visibilityMap.get(wn.id);
      return vis?.displayMode === "satellite" || wn.id === selectedNodeId;
    });
    const visibleIdSet = new Set(visibleCanvasNodes.map((n) => n.id));

    const reusedExistingIds = new Set<string>();
    for (const cs of visiblePendingChangeSets) {
      const overridesForCs = cs.id === reviewingChangeSet?.id ? reviewOverrides : {};
      cs.ops.forEach((op, idx) => {
        if (op.op !== "add_node") return;
        const st = cs.opStates[idx];
        if (st !== "pending" && st !== "awaiting_others") return;
        const ovr = overridesForCs[idx];
        const reuseId =
          ovr?.reuseExistingNodeId !== undefined
            ? ovr.reuseExistingNodeId ?? undefined
            : op.reuseExistingNodeId;
        if (reuseId) reusedExistingIds.add(reuseId);
      });
    }

    const swimlaneGhostInputs: SwimlaneGhostInput[] = [];
    if (layoutMode !== "free" && visiblePendingChangeSets.length > 0) {
      for (const cs of visiblePendingChangeSets) {
        const overridesForCs = cs.id === reviewingChangeSet?.id ? reviewOverrides : {};
        const refToGhostId = new Map<string, string>();
        for (const b of cs.batches) {
          if (!b.revertedAt) {
            for (const [tmp, realId] of Object.entries(b.idMap)) {
              refToGhostId.set(tmp, realId);
            }
          }
        }
        cs.ops.forEach((op, idx) => {
          if (op.op !== "add_node") return;
          const st = cs.opStates[idx];
          if (st !== "pending" && st !== "awaiting_others") return;
          const ovr = overridesForCs[idx];
          const reuseId =
            ovr?.reuseExistingNodeId !== undefined
              ? ovr.reuseExistingNodeId ?? undefined
              : op.reuseExistingNodeId;
          if (reuseId) {
            refToGhostId.set(op.tempId, reuseId);
            return;
          }
          refToGhostId.set(op.tempId, `ghost_${cs.id}__${op.tempId}`);
        });

        cs.ops.forEach((op, idx) => {
          if (op.op !== "add_node") return;
          const st = cs.opStates[idx];
          if (st !== "pending" && st !== "awaiting_others") return;
          const ovr = overridesForCs[idx];
          const reuseId =
            ovr?.reuseExistingNodeId !== undefined
              ? ovr.reuseExistingNodeId ?? undefined
              : op.reuseExistingNodeId;
          if (reuseId) return;
          const ghostId = `ghost_${cs.id}__${op.tempId}`;
          const ownerIds = ovr?.suggestedOwnerMemberIds ?? op.suggestedOwnerMemberIds ?? [];
          const dependsOnIds: string[] = [];
          cs.ops.forEach((edgeOp, eIdx) => {
            if (edgeOp.op !== "add_edge") return;
            const est = cs.opStates[eIdx];
            if (est !== "pending" && est !== "awaiting_others") return;
            if (edgeOp.toRef === op.tempId) {
              const src = refToGhostId.get(edgeOp.fromRef) ?? edgeOp.fromRef;
              if (src) dependsOnIds.push(src);
            }
          });
          swimlaneGhostInputs.push({
            id: ghostId,
            track: ovr?.track ?? op.track,
            ...(ownerIds[0] ? { ownerMemberId: ownerIds[0] } : {}),
            dependsOnIds,
          });
        });
      }
    }

    const swimlaneLayout =
      layoutMode !== "free"
        ? computeSwimlaneLayout({
            nodes: visibleCanvasNodes,
            members: snapshot.members,
            agents: snapshot.agents,
            currentMemberId,
            mode: layoutMode,
            isEn,
            ghosts: swimlaneGhostInputs,
          })
        : null;
    lastSwimlanePositionsRef.current = swimlaneLayout ? swimlaneLayout.positions : {};

    const flowNodes: Node<RossyAnyNodeData>[] = [];
    if (swimlaneLayout) {
      for (const lane of swimlaneLayout.lanes) {
        flowNodes.push({
          id: lane.id,
          type: "rossyLane",
          position: { x: lane.x, y: lane.y },
          draggable: false,
          selectable: false,
          connectable: false,
          focusable: false,
          zIndex: -10,
          data: {
            isLane: true,
            lane,
          },
        });
      }
    }

    const mappedWorkNodes: Node<RossyAnyNodeData>[] = visibleCanvasNodes.map((wn) => {
      const owners = snapshot.members.filter((m) => wn.ownerMemberIds.includes(m.id));
      const pendingOwners = snapshot.members.filter((m) =>
        (wn.pendingOwnerMemberIds ?? []).includes(m.id),
      );
      const agents = snapshot.agents.filter((a) => wn.ownerMemberIds.includes(a.ownerMemberId));
      const worktree = snapshot.worktrees.find((wt) => wt.nodeId === wn.id);
      const conflict = snapshot.conflicts.find((c: FileConflictAdvisory) =>
        c.participants.some((p) => p.nodeId === wn.id),
      );
      const activeLeases =
        canvasOverlays?.showLeases === false
          ? []
          : (snapshot.fileLeases ?? []).filter((l) => l.nodeId === wn.id);
      const activeSession = (snapshot.agentSessions ?? []).find(
        (s) => s.nodeId === wn.id && s.state !== "complete",
      );
      const pendingConsentCount = (snapshot.agentDispatches ?? []).filter(
        (d) =>
          d.nodeId === wn.id &&
          d.status === "awaiting_consent" &&
          (d.recipientMemberId === currentMemberId || wn.ownerMemberIds.includes(d.recipientMemberId)),
      ).length;
      const pendingPrivateDraftCount = (snapshot.ownerDrafts ?? []).filter(
        (d) => d.nodeId === wn.id && d.status === "pending_owner",
      ).length;
      const relatedBrief = (snapshot.acceptanceBriefs ?? [])
        .filter((b) => b.sourceNodeId === wn.id || b.targetNodeIds.includes(wn.id))
        .sort((a, b) => b.version - a.version)[0];
      const acceptanceProgress = relatedBrief
        ? {
            passed: relatedBrief.checklist.filter((item) => item.status === "passed").length,
            total: relatedBrief.checklist.length,
            status: relatedBrief.status,
            decisionMode: relatedBrief.decisionMode,
          }
        : null;
      const pendingSteeringCount = (snapshot.steeringDirectives ?? []).filter(
        (d) => d.nodeId === wn.id && (d.status === "pending" || d.status === "delivered"),
      ).length;
      const pendingStewardCount =
        canvasOverlays?.showCoordinatorBadges === false
          ? 0
          : (snapshot.coordinatorProposals ?? []).filter(
              (p) => p.status === "pending" && p.relatedNodeIds.includes(wn.id),
            ).length;
      const presentMembers =
        canvasOverlays?.showPresence === false
          ? []
          : effectivePresence.filter(
              (p) => p.focusedNodeId === wn.id && p.memberId !== currentMemberId,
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
        // When a group filter is active, preserve direct cross-group neighbors lightly via lensState
        // unless another filter criterion (member/priority/search) explicitly filtered them out.
        dimmed = !matchesFilter && !(activeGroupId && groupLens.neighborIds.has(wn.id));
      } else if (!activeGroupId && myAssignedCount === 0) {
        // Fallback when user has 0 assigned items: gently highlight unassigned/clarification items
        const needsAttention =
          wn.derivedState.status === "unassigned" ||
          wn.derivedState.status === "needs_clarification";
        dimmed = !needsAttention;
      }

      const lanePos = swimlaneLayout?.positions[wn.id];
      return {
        id: wn.id,
        type: childSub ? "rossySatellite" : "rossyNode",
        draggable: layoutMode === "free",
        selectable: true,
        zIndex: 1,
        position: lanePos ? { x: lanePos.x, y: lanePos.y } : { x: wn.posX, y: wn.posY },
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
          pendingOwners,
          agents,
          currentMemberId,
          reusedInPreview: reusedExistingIds.has(wn.id),
          worktree,
          ...(conflict ? { conflictFile: conflict.filePath } : {}),
          activeLeases,
          ...(activeSession ? { activeSession } : {}),
          pendingConsentCount,
          pendingPrivateDraftCount,
          acceptanceProgress,
          pendingSteeringCount,
          pendingStewardCount,
          presentMembers,
          microChildren,
          assigneePickerOpen: assigneeAnchor?.nodeId === wn.id,
          onSelectSubNode: (id: string) => onSelectNode(id),
          onSelectGroup,
          onToggleAssigneePicker: handleToggleAssigneePicker,
        },
      };
    });
    flowNodes.push(...mappedWorkNodes);

    const flowEdges: Edge[] = [];
    // Handoff state map across edges (sourceNodeId -> nodeId): awaiting_consent > verified
    const edgeHandoffMap = new Map<string, "awaiting_consent" | "verified">();
    for (const d of snapshot.agentDispatches ?? []) {
      if (!d.sourceNodeId || !d.nodeId || d.sourceNodeId === d.nodeId) continue;
      const key = `${d.sourceNodeId}->${d.nodeId}`;
      if (d.status === "awaiting_consent") {
        edgeHandoffMap.set(key, "awaiting_consent");
      } else if (
        (d.status === "consumed_by_agent" || d.status === "approved_for_agent") &&
        edgeHandoffMap.get(key) !== "awaiting_consent"
      ) {
        edgeHandoffMap.set(key, "verified");
      }
    }

    // 1. Primary workflow dependency edges (with handoff consent / verified SVG semantics)
    for (const wn of visibleCanvasNodes) {
      for (const depId of wn.dependsOn) {
        if (!visibleIdSet.has(depId)) continue;
        const sourceStatus = snapshot.nodes.find((n) => n.id === depId)?.derivedState.status;
        const isDone = sourceStatus === "completed";
        const isPending =
          sourceStatus === "pending_owner_confirm" || sourceStatus === "active";
        const handoffState = edgeHandoffMap.get(`${depId}->${wn.id}`);
        const touchesGroup =
          Boolean(activeGroupId) &&
          (groupLens.primaryIds.has(depId) || groupLens.primaryIds.has(wn.id));
        const bothInGroup =
          Boolean(activeGroupId) &&
          groupLens.primaryIds.has(depId) &&
          groupLens.primaryIds.has(wn.id);
        const stroke =
          handoffState === "awaiting_consent"
            ? COLOR.accent
            : handoffState === "verified"
              ? COLOR.done
              : bothInGroup && activeGroupTokens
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
        const origin = edgeOriginMap.get(`blocks:${depId}->${wn.id}`);
        const autoOriginLabel =
          origin && origin.originType !== "manual" ? edgeOriginLabel(origin, isEn) : null;
        const handoffLabel =
          handoffState === "awaiting_consent"
            ? isEn
              ? "Awaiting consent"
              : "待批准直读"
            : handoffState === "verified" && isEdgeSelected
              ? isEn
                ? "Read verified"
                : "已直读"
              : null;
        const resolvedLabel =
          handoffLabel ??
          (Boolean(autoOriginLabel) &&
          (isEdgeSelected || selectedNodeId === wn.id || selectedNodeId === depId)
            ? autoOriginLabel
            : null);
        const isDashed =
          handoffState === "awaiting_consent"
            ? true
            : handoffState === "verified"
              ? false
              : !(isDone && !(activeGroupId && !bothInGroup));

        flowEdges.push({
          id: edgeId,
          source: depId,
          target: wn.id,
          animated:
            handoffState === "awaiting_consent"
              ? inCtxEdge
              : !isDone && isPending && inCtxEdge,
          interactionWidth: 22,
          style: {
            stroke: effectiveStroke,
            strokeWidth: isEdgeSelected
              ? 2.8
              : handoffState === "awaiting_consent"
                ? 2.1
                : handoffState === "verified"
                  ? 1.9
                  : (selectedNodeId || bothInGroup) && inCtxEdge
                    ? 2.2
                    : isDone
                      ? 1.7
                      : 1.5,
            opacity: isEdgeSelected
              ? 1
              : inCtxEdge
                ? activeGroupId && !bothInGroup
                  ? 0.72
                  : 1
                : 0.14,
            ...(isDashed ? { strokeDasharray: handoffState === "awaiting_consent" ? "6 4" : "5 4" } : {}),
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: effectiveStroke,
          },
          ...(resolvedLabel
            ? {
                label: resolvedLabel,
                labelStyle: {
                  fill: handoffState === "awaiting_consent" ? COLOR.accent : handoffState === "verified" ? COLOR.done : COLOR.ink3,
                  fontSize: 12,
                  fontWeight: handoffState === "awaiting_consent" ? 600 : 400,
                  fontFamily: "var(--font-sans)",
                },
                labelBgStyle: { fill: COLOR.surface, fillOpacity: 0.96 },
              }
            : {}),
        });
      }

      // 1b. Soft related reference edges (non-blocking dashed line, clickable to remove)
      for (const relId of wn.relatedTo ?? []) {
        if (!visibleIdSet.has(relId) || wn.dependsOn.includes(relId)) continue;
        const touchesGroup =
          Boolean(activeGroupId) &&
          (groupLens.primaryIds.has(relId) || groupLens.primaryIds.has(wn.id));
        const inCtxEdge = selectedNodeId
          ? contextIds.has(relId) && contextIds.has(wn.id)
          : activeGroupId
            ? touchesGroup
            : true;
        const relEdgeId = `rel_${relId}->${wn.id}`;
        const isRelSelected = selectedEdgeId === relEdgeId;
        flowEdges.push({
          id: relEdgeId,
          source: relId,
          target: wn.id,
          interactionWidth: 18,
          style: {
            stroke: isRelSelected ? COLOR.ink : COLOR.ruleStrong,
            strokeWidth: isRelSelected ? 2.2 : 1.35,
            strokeDasharray: "3 4",
            opacity: isRelSelected ? 1 : inCtxEdge ? 0.85 : 0.12,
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

    // 3. Always-visible AI draft/ghost nodes & edges for ALL pending GraphChangeSets (direct-on-canvas!)
    if (visiblePendingChangeSets.length > 0) {
      const memberName = (id: string) =>
        snapshot.members.find((m) => m.id === id)?.displayName ?? id;
      const agentName = (id?: string) =>
        id ? snapshot.agents.find((a) => a.id === id)?.name : undefined;
      const virtualPlacedNodes: EnrichedWorkNode[] = [...snapshot.nodes];

      for (const cs of visiblePendingChangeSets) {
        const overridesForCs = cs.id === reviewingChangeSet?.id ? reviewOverrides : {};
        const ghostPositions = computeGhostPreviewLayout(virtualPlacedNodes, cs, overridesForCs);
        const refToCanvasId = new Map<string, string>();
        for (const b of cs.batches) {
          if (!b.revertedAt) {
            for (const [tmp, realId] of Object.entries(b.idMap)) {
              refToCanvasId.set(tmp, realId);
            }
          }
        }
        const proposerLabel =
          agentName(cs.proposedByAgentId) ??
          (cs.proposedByMemberId ? `${memberName(cs.proposedByMemberId)} 的 AI` : undefined);

        cs.ops.forEach((op, idx) => {
          if (op.op !== "add_node") return;
          const st = cs.opStates[idx];
          if (st !== "pending" && st !== "awaiting_others") return;
          const ovr = overridesForCs[idx];
          const reuseId =
            ovr?.reuseExistingNodeId !== undefined
              ? ovr.reuseExistingNodeId ?? undefined
              : op.reuseExistingNodeId;
          if (reuseId) {
            refToCanvasId.set(op.tempId, reuseId);
            return;
          }
          const ghostId = `ghost_${cs.id}__${op.tempId}`;
          refToCanvasId.set(op.tempId, ghostId);
          const laneGhostPos = swimlaneLayout?.positions[ghostId];
          const pos = laneGhostPos
            ? { posX: laneGhostPos.x, posY: laneGhostPos.y }
            : ghostPositions[op.tempId] ?? { posX: 48, posY: 48 + idx * 240 };
          const ownerIds = ovr?.suggestedOwnerMemberIds ?? op.suggestedOwnerMemberIds ?? [];
          const appr = cs.approvals.find((a) => a.opIndex === idx);
          const canApprove = canMemberApproveChangeSetOp(currentMemberId, appr, isProjectAdmin);
          const attachedEdgeCount = cs.ops.filter((otherOp, oIdx) => {
            const ost = cs.opStates[oIdx];
            if (ost !== "pending" && ost !== "awaiting_others") return false;
            if (otherOp.op === "add_edge") {
              return otherOp.fromRef === op.tempId || otherOp.toRef === op.tempId;
            }
            if (otherOp.op === "link_parent") {
              return otherOp.parentRef === op.tempId || otherOp.childRef === op.tempId;
            }
            return false;
          }).length;
          const opKey = `${cs.id}:${idx}`;
          const isBusy = busyGhostKey === opKey || busyGhostKey === "__all__";

          flowNodes.push({
            id: ghostId,
            type: "rossyGhost",
            draggable: false,
            selectable: false,
            zIndex: 2,
            position: { x: pos.posX, y: pos.posY },
            data: {
              isGhost: true,
              changeSetId: cs.id,
              opIndex: idx,
              title: ovr?.title ?? op.title,
              track: ovr?.track ?? op.track,
              priority: ovr?.priority ?? op.priority ?? "P2",
              suggestedOwnerNames: ownerIds.map(memberName),
              ...(proposerLabel ? { proposerLabel } : {}),
              ...(op.quote ? { quote: op.quote } : {}),
              attachedEdgeCount,
              canApprove,
              isReviewing: reviewingChangeSet?.id === cs.id,
              busy: isBusy,
              onConfirm: () => void handleConfirmGhostNode(cs, idx),
              onReject: () => void handleRejectGhostNode(cs, idx),
              onInspect: () => onOpenChangeSetReview?.(cs.id),
            },
          });

          // Reserve coordinate slot so subsequent ChangeSets never overlap this ghost node
          virtualPlacedNodes.push({
            ...(snapshot.nodes[0] ?? ({} as EnrichedWorkNode)),
            id: ghostId,
            posX: pos.posX,
            posY: pos.posY,
          });
        });

        const canvasNodeIds = new Set(flowNodes.map((n) => n.id));
        cs.ops.forEach((op: GraphOp, idx: number) => {
          if (op.op !== "add_edge") return;
          const st = cs.opStates[idx];
          if (st !== "pending" && st !== "awaiting_others") return;
          const ovr = overridesForCs[idx];
          const effectiveKind = ovr?.kind ?? op.kind;
          const src = refToCanvasId.get(op.fromRef) ?? op.fromRef;
          const dst = refToCanvasId.get(op.toRef) ?? op.toRef;
          if (!canvasNodeIds.has(src) || !canvasNodeIds.has(dst) || src === dst) return;
          flowEdges.push({
            id: `ghost_edge_${cs.id}__${idx}`,
            source: src,
            target: dst,
            animated: effectiveKind === "blocks",
            style: {
              stroke: effectiveKind === "blocks" ? COLOR.ghost : COLOR.ink3,
              strokeWidth: effectiveKind === "blocks" ? 1.9 : 1.5,
              strokeDasharray: effectiveKind === "blocks" ? "6 4" : "3 4",
              opacity: 0.92,
            },
            ...(effectiveKind === "blocks"
              ? { markerEnd: { type: MarkerType.ArrowClosed, color: COLOR.ghost } }
              : {}),
          });
        });
      }
    }

    // 4. Collision Lens: Hazard Crimson dashed SVG tension edges between nodes with overlapping uncommitted files
    if (collisionLensEffective && snapshot.conflicts.length > 0) {
      const pairFiles = new Map<string, { a: string; b: string; files: Set<string> }>();
      for (const c of snapshot.conflicts) {
        const nodeIds = Array.from(
          new Set(c.participants.map((p) => p.nodeId).filter((id) => visibleIdSet.has(id))),
        );
        for (let i = 0; i < nodeIds.length; i += 1) {
          for (let j = i + 1; j < nodeIds.length; j += 1) {
            const [a, b] = [nodeIds[i]!, nodeIds[j]!].sort();
            const key = `${a}__${b}`;
            let entry = pairFiles.get(key);
            if (!entry) {
              entry = { a, b, files: new Set() };
              pairFiles.set(key, entry);
            }
            entry.files.add(c.filePath);
          }
        }
      }
      const pairs = Array.from(pairFiles.values());
      for (const pair of pairs) {
        const cid = `conflict_${pair.a}__${pair.b}`;
        const isSel = selectedEdgeId === cid;
        const firstFile = Array.from(pair.files)[0] ?? "";
        const shortName = firstFile.split("/").slice(-1)[0] ?? firstFile;
        const suffix = pair.files.size > 1 ? ` +${pair.files.size - 1}` : "";
        const showLabel = isSel || pairs.length <= 4;
        flowEdges.push({
          id: cid,
          source: pair.a,
          target: pair.b,
          animated: true,
          interactionWidth: 22,
          style: {
            stroke: COLOR.collide,
            strokeWidth: isSel ? 2.8 : 2,
            strokeDasharray: "4 3",
            opacity: 0.95,
          },
          ...(showLabel
            ? {
                label: `▲ ${shortName}${suffix}`,
                labelStyle: {
                  fill: COLOR.collide,
                  fontSize: 12,
                  fontWeight: 600,
                  fontFamily: "var(--font-mono)",
                },
                labelBgStyle: { fill: COLOR.collideSoft, fillOpacity: 0.96 },
              }
            : {}),
        });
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
        const local = layoutMode === "free" ? localPositions.get(next.id) : undefined;
        if (layoutMode === "free" && prev.dragging) {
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
          draggable: next.draggable,
          selectable: next.selectable,
          connectable: next.connectable,
          focusable: next.focusable,
          zIndex: next.zIndex,
          position,
          data: next.data,
        };
      });
    });
    setEdges(flowEdges);
  }, [
    snapshot,
    layoutMode,
    isEn,
    selectedNodeId,
    activeGroupId,
    activeGroupTokens,
    groupLens,
    currentMemberId,
    filteredNodeIds,
    hasActiveFilter,
    unmatchedDisplay,
    visibilityMap,
    contextIds,
    lodMode,
    effectivePresence,
    canvasOverlays?.showLeases,
    canvasOverlays?.showPresence,
    canvasOverlays?.showCoordinatorBadges,
    myAssignedCount,
    assigneeAnchor?.nodeId,
    selectedEdgeId,
    collisionLensEffective,
    edgeOriginMap,
    visiblePendingChangeSets,
    reviewingChangeSet,
    reviewOverrides,
    isProjectAdmin,
    busyGhostKey,
    handleConfirmGhostNode,
    handleRejectGhostNode,
    onOpenChangeSetReview,
    handleToggleAssigneePicker,
    onSelectNode,
    onSelectGroup,
    setNodes,
    setEdges,
  ]);

  const ghostNodeIds = useMemo(
    () => nodes.filter((n) => n.id.startsWith("ghost_")).map((n) => n.id),
    [nodes],
  );

  const handleFocusGhostNodes = useCallback(() => {
    const targetIds: Array<{ id: string }> = ghostNodeIds.map((id) => ({ id }));
    if (targetIds.length === 0) {
      for (const cs of visiblePendingChangeSets) {
        cs.ops.forEach((op, idx) => {
          const st = cs.opStates[idx];
          if (st !== "pending" && st !== "awaiting_others") return;
          if (op.op === "add_edge") {
            if (!op.fromRef.startsWith("tmp_")) targetIds.push({ id: op.fromRef });
            if (!op.toRef.startsWith("tmp_")) targetIds.push({ id: op.toRef });
          }
        });
      }
    }
    if (targetIds.length > 0) {
      void reactFlow.fitView({
        nodes: targetIds,
        padding: 0.28,
        duration: 420,
        minZoom: 0.5,
        maxZoom: 0.95,
      });
    }
  }, [ghostNodeIds, visiblePendingChangeSets, reactFlow]);

  // Smooth Camera Auto-Focus when a GraphChangeSet review panel opens (wait until ghost nodes mount & measure)
  const ghostNodeCount = useMemo(
    () => nodes.filter((n) => n.id.startsWith("ghost_") && Boolean(n.measured?.width)).length,
    [nodes],
  );
  useEffect(() => {
    const revId = reviewingChangeSet?.id ?? null;
    if (!revId) {
      prevReviewIdRef.current = null;
      return;
    }
    if (prevReviewIdRef.current === revId) return;
    const expectedGhosts = reviewingChangeSet!.ops.filter((op, idx) => {
      if (op.op !== "add_node") return false;
      const st = reviewingChangeSet!.opStates[idx];
      if (st !== "pending" && st !== "awaiting_others") return false;
      const ovr = reviewOverrides[idx];
      const reuseId =
        ovr?.reuseExistingNodeId !== undefined
          ? ovr.reuseExistingNodeId ?? undefined
          : op.reuseExistingNodeId;
      return !reuseId;
    }).length;
    if (expectedGhosts > 0 && ghostNodeCount < expectedGhosts) return;
    prevReviewIdRef.current = revId;
    const timer = setTimeout(() => {
      const targetIds: Array<{ id: string }> = [];
      reviewingChangeSet!.ops.forEach((op, idx) => {
        const st = reviewingChangeSet!.opStates[idx];
        if (st !== "pending" && st !== "awaiting_others") return;
        if (op.op === "add_node") {
          const ovr = reviewOverrides[idx];
          const reuseId =
            ovr?.reuseExistingNodeId !== undefined
              ? ovr.reuseExistingNodeId ?? undefined
              : op.reuseExistingNodeId;
          targetIds.push({ id: reuseId ?? `ghost_${reviewingChangeSet!.id}__${op.tempId}` });
        } else if (op.op === "add_edge") {
          if (!op.fromRef.startsWith("tmp_")) targetIds.push({ id: op.fromRef });
          if (!op.toRef.startsWith("tmp_")) targetIds.push({ id: op.toRef });
        }
      });
      if (targetIds.length > 0) {
        void reactFlow.fitView({
          nodes: targetIds,
          padding: 0.24,
          duration: 380,
          minZoom: 0.5,
          maxZoom: 0.92,
        });
      }
    }, 60);
    return () => clearTimeout(timer);
  }, [reviewingChangeSet, reviewOverrides, ghostNodeCount, reactFlow]);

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

    const connectedGhostIds = selectedNodeId
      ? Array.from(
          new Set(
            edges
              .filter(
                (e) =>
                  (e.source === selectedNodeId && e.target.startsWith("ghost_")) ||
                  (e.target === selectedNodeId && e.source.startsWith("ghost_")),
              )
              .map((e) => (e.source.startsWith("ghost_") ? e.source : e.target)),
          ),
        )
      : [];
    const hasGhostTarget = connectedGhostIds.length > 0;

    const timer = setTimeout(() => {
      if (selectedNodeId) {
        const focusedNode = snapshot.nodes.find((n) => n.id === selectedNodeId);
        if (focusedNode) {
          // Smoothly zoom IN on the focused node & its immediate neighborhood so details stay crisp!
          const focusTargets = Array.from(
            new Set([...contextIds, ...connectedGhostIds]),
          ).map((id) => ({ id }));
          if (focusTargets.length <= 3 || (hasGhostTarget && focusTargets.length <= 4)) {
            void reactFlow.fitView({
              nodes: focusTargets,
              padding: hasGhostTarget ? 0.16 : 0.2,
              duration: 420,
              minZoom: hasGhostTarget ? 0.52 : 0.88,
              maxZoom: hasGhostTarget ? 0.92 : 1.15,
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
    }, hasGhostTarget ? 85 : 45);
    return () => clearTimeout(timer);
  }, [selectedNodeId, contextIds, edges, reactFlow, snapshot.nodes]);

  // Re-fit camera cleanly when switching projects & restore saved project layout mode
  useEffect(() => {
    if (prevProjectRef.current === snapshot.project.id) return;
    prevProjectRef.current = snapshot.project.id;
    const saved = loadSavedLayoutMode(snapshot.project.id);
    setLayoutMode(saved);
    prevLayoutModeRef.current = saved;
    setSwimlaneHintDismissed(false);
    const timer = setTimeout(() => {
      void reactFlow.fitView({ padding: 0.14, duration: 360, maxZoom: 0.96 });
    }, 60);
    return () => clearTimeout(timer);
  }, [snapshot.project.id, reactFlow]);

  // Smoothly fit camera whenever switching between Free / Member / Track swimlane views
  useEffect(() => {
    if (prevLayoutModeRef.current === layoutMode) return;
    prevLayoutModeRef.current = layoutMode;
    const timer = setTimeout(() => {
      void reactFlow.fitView({ padding: 0.12, duration: 360, maxZoom: 0.92 });
    }, 70);
    return () => clearTimeout(timer);
  }, [layoutMode, reactFlow]);

  const handleSelectLayoutMode = useCallback(
    (nextMode: CanvasLayoutMode) => {
      setLayoutMode(nextMode);
      saveLayoutMode(snapshot.project.id, nextMode);
    },
    [snapshot.project.id],
  );

  async function handlePersistSwimlanePositions() {
    if (layoutMode === "free" || layoutBusy) return;
    const projected = lastSwimlanePositionsRef.current;
    const updates = snapshot.nodes
      .filter((n) => Boolean(projected[n.id]))
      .map((n) => ({
        nodeId: n.id,
        posX: projected[n.id]!.x,
        posY: projected[n.id]!.y,
      }));
    if (updates.length === 0) return;
    const previousPositions = snapshot.nodes.map((n) => ({
      nodeId: n.id,
      posX: n.posX,
      posY: n.posY,
    }));
    setLayoutBusy(true);
    try {
      await rossyApi.batchUpdateNodePositions(snapshot.project.id, updates);
      onToast(
        t(
          "已将当前泳道坐标保存为默认画布位置",
          "Saved current swimlane positions as default canvas layout",
        ),
        {
          label: t("撤销", "Undo"),
          onUndo: async () => {
            await rossyApi.batchUpdateNodePositions(snapshot.project.id, previousPositions);
            onRefresh();
          },
        },
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setLayoutBusy(false);
    }
  }

  // Scoped keyboard shortcuts: ONLY active when canvas is visible and no dialog/settings is open!
  useEffect(() => {
    if (!isVisible || hasOpenModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") {
        // Layered Esc exit: selected edge -> selected node -> active group
        if (selectedEdgeId) {
          setSelectedEdgeId(null);
        } else if (selectedNodeId) {
          onSelectNode(null);
        } else if (activeGroupId) {
          onSelectGroup(null);
        }
      } else if ((e.metaKey || e.ctrlKey) && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        void reactFlow.zoomIn({ duration: 180 });
      } else if ((e.metaKey || e.ctrlKey) && e.key === "-") {
        e.preventDefault();
        void reactFlow.zoomOut({ duration: 180 });
      } else if ((e.metaKey || e.ctrlKey) && e.key === "0") {
        e.preventDefault();
        void reactFlow.fitView({ padding: 0.15, duration: 360 });
      } else if ((e.metaKey || e.ctrlKey) && e.key === "1") {
        e.preventDefault();
        const mine = snapshot.nodes.filter((n) => n.ownerMemberIds.includes(currentMemberId));
        if (mine.length > 0) {
          void reactFlow.fitView({
            nodes: mine.map((n) => ({ id: n.id })),
            padding: 0.2,
            duration: 360,
            maxZoom: 1.05,
          });
        }
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        setMinimapOverride((prev) => !(prev ?? snapshot.nodes.length > 12));
      } else if ((e.metaKey || e.ctrlKey) && e.key === "Backspace" && selectedNodeId) {
        const target = snapshot.nodes.find((n) => n.id === selectedNodeId);
        if (!target) return;
        e.preventDefault();
        if (!canMemberDeleteNode(snapshot, target, currentMemberId)) {
          onToast("只有节点负责人或管理员可以删除已有负责人的节点");
          return;
        }
        onRequestDeleteNode(target);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isVisible, hasOpenModal, selectedNodeId, activeGroupId, selectedEdgeId, onSelectNode, onSelectGroup, onRequestDeleteNode, onToast, reactFlow, snapshot, currentMemberId]);

  async function handleAutoLayout() {
    const previousPositions = snapshot.nodes.map((n) => ({
      nodeId: n.id,
      posX: n.posX,
      posY: n.posY,
    }));
    setLayoutBusy(true);
    try {
      await rossyApi.autoLayoutProject(snapshot.project.id);
      onToast("已按依赖关系重新排布", {
        label: "撤销",
        onUndo: async () => {
          await rossyApi.batchUpdateNodePositions(snapshot.project.id, previousPositions);
          onRefresh();
        },
      });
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

  const microSubCount = useMemo(
    () =>
      snapshot.nodes.filter(
        (n) => isSubNode(n) && visibilityMap.get(n.id)?.displayMode === "micro_track",
      ).length,
    [snapshot.nodes, visibilityMap],
  );

  const visibleMainNodeCount = useMemo(
    () => nodes.filter((n) => !n.id.startsWith("lane_") && !n.id.startsWith("ghost_")).length,
    [nodes],
  );
  const showMiniMap = canvasWidth >= 680 && (minimapOverride ?? visibleMainNodeCount > 12);

  return (
    <div
      ref={containerRef}
      data-rossy-canvas="true"
      className="atelier-grid-bg relative h-full w-full"
      onPointerMove={(e) => {
        if (!onCursorMove) return;
        const now = Date.now();
        if (now - lastCursorEmitRef.current < 1200) return;
        lastCursorEmitRef.current = now;
        try {
          const pt = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
          onCursorMove(pt.x, pt.y);
        } catch {
          // ignore before viewport init
        }
      }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onlyRenderVisibleElements
        deleteKeyCode={null}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={(connection) => void handleConnectDependency(connection)}
        onEdgeClick={(_e, edge) => {
          setContextMenuAnchor(null);
          if (
            edge.id.startsWith("dep_") ||
            edge.id.startsWith("rel_") ||
            edge.id.startsWith("conflict_")
          ) {
            setSelectedEdgeId((prev) => (prev === edge.id ? null : edge.id));
          }
        }}
        onNodeClick={(_e, node) => {
          if (node.id.startsWith("ghost_") || node.id.startsWith("lane_")) return;
          setSelectedEdgeId(null);
          setAssigneeAnchor(null);
          setContextMenuAnchor(null);
          onSelectNode(node.id);
        }}
        onNodeDoubleClick={(_e, node) => {
          if (node.id.startsWith("ghost_") || node.id.startsWith("lane_")) return;
          setSelectedEdgeId(null);
          setAssigneeAnchor(null);
          setContextMenuAnchor(null);
          onSelectNode(node.id);
          onFocusNodeComposer?.(node.id);
        }}
        onNodeContextMenu={(e, node) => {
          if (node.id.startsWith("ghost_") || node.id.startsWith("lane_")) return;
          e.preventDefault();
          setSelectedEdgeId(null);
          setAssigneeAnchor(null);
          setContextMenuAnchor({ nodeId: node.id, x: e.clientX, y: e.clientY });
        }}
        onPaneClick={(e) => {
          setSelectedEdgeId(null);
          setAssigneeAnchor(null);
          setContextMenuAnchor(null);
          const now = Date.now();
          const isDbl = e.detail >= 2 || now - lastPaneClickAtRef.current < 320;
          lastPaneClickAtRef.current = now;
          if (isDbl) {
            if (selectedNodeId) onSelectNode(null);
            if (activeGroupId) onSelectGroup(null);
            void reactFlow.fitView({ padding: 0.14, duration: 360, maxZoom: 0.96 });
            return;
          }
          if (selectedNodeId) onSelectNode(null);
        }}
        onMoveStart={() => {
          setAssigneeAnchor(null);
          setContextMenuAnchor(null);
        }}
        onNodeDragStart={(_e, node, draggedNodes) => {
          if (layoutMode !== "free" || node.id.startsWith("lane_")) return;
          setAssigneeAnchor(null);
          setContextMenuAnchor(null);
          const all = draggedNodes && draggedNodes.length > 0 ? draggedNodes : [node];
          for (const item of all) {
            if (!dragOriginRef.current.has(item.id)) {
              dragOriginRef.current.set(item.id, { ...item.position });
            }
          }
        }}
        onNodeDragStop={(_e, node, draggedNodes) => {
          if (layoutMode !== "free" || node.id.startsWith("ghost_") || node.id.startsWith("lane_")) return;
          // B-7 fix: save ALL dragged nodes when multi-selecting on canvas
          const moved = (draggedNodes && draggedNodes.length > 0 ? draggedNodes : [node]).filter(
            (m) => !m.id.startsWith("ghost_") && !m.id.startsWith("lane_"),
          );
          if (moved.length === 0) return;
          const entries = moved.map((m) => {
            const pos: { x: number; y: number; savedWithSnapshot?: ProjectSnapshot } = {
              x: m.position.x,
              y: m.position.y,
            };
            const origin = dragOriginRef.current.get(m.id);
            dragOriginRef.current.delete(m.id);
            localPositionsRef.current.set(m.id, pos);
            return { nodeId: m.id, pos, origin };
          });

          const savePromise =
            entries.length === 1
              ? rossyApi.updateNodePosition(
                  entries[0]!.nodeId,
                  entries[0]!.pos.x,
                  entries[0]!.pos.y,
                )
              : rossyApi.batchUpdateNodePositions(
                  snapshot.project.id,
                  entries.map((e) => ({ nodeId: e.nodeId, posX: e.pos.x, posY: e.pos.y })),
                );

          savePromise
            .then(() => {
              for (const e of entries) {
                e.pos.savedWithSnapshot = latestSnapshotRef.current;
              }
            })
            .catch((err: unknown) => {
              // F9: surface the failure and put nodes back where the server thinks they are.
              const revertMap = new Map<string, { x: number; y: number }>();
              for (const e of entries) {
                if (localPositionsRef.current.get(e.nodeId) === e.pos) {
                  localPositionsRef.current.delete(e.nodeId);
                  if (e.origin) revertMap.set(e.nodeId, e.origin);
                }
              }
              if (revertMap.size > 0) {
                setNodes((prev) =>
                  prev.map((n) => {
                    const orig = revertMap.get(n.id);
                    return orig ? { ...n, position: orig } : n;
                  }),
                );
              }
              onToast(
                `节点位置没保存上，已放回原处：${err instanceof Error ? err.message : String(err)}`,
              );
            });
        }}
        onMove={(_ev, viewport) => {
          if (Math.abs(viewport.zoom - lastZoomRef.current) >= 0.03) {
            lastZoomRef.current = viewport.zoom;
            setZoom(viewport.zoom);
          }
        }}
        panOnScroll={useTrackpadPan}
        panOnScrollMode={PanOnScrollMode.Free}
        zoomOnScroll={!useTrackpadPan}
        zoomOnPinch
        zoomOnDoubleClick={false}
        panOnDrag
        panActivationKeyCode="Space"
        minZoom={0.35}
        maxZoom={1.75}
        proOptions={{ hideAttribution: true }}
        defaultViewport={initialCamera}
        onMoveEnd={(_, camera) => saveCamera(cameraKey, camera)}
        fitView={!initialCamera}
        fitViewOptions={{ padding: 0.14, maxZoom: 0.96 }}
      >
        <Background
          variant={BackgroundVariant.Lines}
          color="color-mix(in srgb, var(--color-rule) 36%, transparent)"
          gap={32}
          lineWidth={1}
        />
        {showMiniMap && (
          <MiniMap
            pannable
            zoomable
            nodeColor={(n) => {
              if (isLaneNodeData(n.data)) return "transparent";
              if (isGhostNodeData(n.data)) return COLOR.ghost;
              const d = n.data as RossyFlowNodeData | undefined;
              if (!d || !d.workNode) return COLOR.ruleStrong;
              if (d.selected) return COLOR.accent;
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
            style={{ width: 184, height: 112 }}
          />
        )}
      </ReactFlow>

      {/* Multiplayer Remote Cursors Overlay */}
      {effectivePresence
        .filter(
          (p) =>
            p.memberId !== currentMemberId &&
            typeof p.cursorX === "number" &&
            typeof p.cursorY === "number",
        )
        .map((p) => {
          const rect = containerRef.current?.getBoundingClientRect();
          if (!rect) return null;
          let screenPt: { x: number; y: number };
          try {
            screenPt = reactFlow.flowToScreenPosition({ x: p.cursorX!, y: p.cursorY! });
          } catch {
            return null;
          }
          const left = screenPt.x - rect.left;
          const top = screenPt.y - rect.top;
          if (left < 0 || top < 0 || left > rect.width || top > rect.height) return null;
          const color = identityColor(p.memberId);
          return (
            <div
              key={p.memberId}
              className="pointer-events-none absolute z-30 flex items-start gap-1 transition-all duration-300"
              style={{ transform: `translate(${Math.round(left)}px, ${Math.round(top)}px)` }}
            >
              <MousePointer2 className="h-4 w-4" style={{ color }} />
              <span
                className="rounded-tag border border-rule bg-surface/95 px-1.5 py-0.5 text-caption font-medium text-ink shadow-card"
              >
                {p.displayName}
              </span>
            </div>
          );
        })}

      {/* Top-center floating bar: quick locate + 1-click confirm all for live on-canvas AI draft nodes */}
      {!selectedDepEdge &&
        !selectedRelEdge &&
        !reviewingChangeSet &&
        visiblePendingChangeSets.length > 0 && (
          <div
            data-testid="pending-ghost-floating-bar"
            className="absolute left-1/2 top-3 z-20 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-2 overflow-x-auto whitespace-nowrap rounded-btn border border-rule-strong bg-surface/95 px-3 py-1.5 text-caption shadow-pop backdrop-blur-sm"
          >
            <Layers className="h-3.5 w-3.5 shrink-0 text-ghost" />
            <span className="shrink-0 font-medium text-ink">
              {ghostNodeIds.length > 0
                ? t(
                    `画布上有 ${ghostNodeIds.length} 个 AI 待确认节点`,
                    `${ghostNodeIds.length} AI draft node(s) awaiting confirmation`,
                  )
                : t(
                    `有 ${visiblePendingChangeSets.length} 份 AI 连线变更待确认`,
                    `${visiblePendingChangeSets.length} AI link proposal(s) awaiting review`,
                  )}
            </span>
            <button
              type="button"
              onClick={handleFocusGhostNodes}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-btn border border-rule bg-paper px-2 py-0.5 font-medium text-ink transition-colors hover:bg-sunken"
            >
              <Crosshair className="h-3 w-3 shrink-0" />
              {t("定位查看", "Locate")}
            </button>
            {totalActionableChangeSetOps > 0 && (
              <button
                type="button"
                disabled={busyGhostKey !== null}
                data-testid="confirm-all-ghost-btn"
                onClick={() => void handleConfirmAllPending()}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-btn bg-ink px-2.5 py-0.5 font-semibold text-ink-fg transition-colors hover:bg-ink-hover disabled:opacity-50"
              >
                {busyGhostKey === "__all__" ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                ) : (
                  <Check className="h-3 w-3 shrink-0" />
                )}
                {t("全部确认", "Confirm All")}
              </button>
            )}
            {onOpenChangeSetReview && (
              <button
                type="button"
                onClick={() => onOpenChangeSetReview(visiblePendingChangeSets[0]!.id)}
                className="shrink-0 whitespace-nowrap rounded-btn px-1.5 py-0.5 text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
              >
                {t("详情", "Details")}
              </button>
            )}
          </div>
        )}

      {/* Empty Project Cold-Start Plate */}
      {snapshot.nodes.length === 0 && visiblePendingChangeSets.length === 0 && (
        <div
          data-testid="empty-canvas-quickstart"
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6"
        >
          <div className="surface-plate pointer-events-auto w-full max-w-md space-y-4 rounded-card p-6 text-center shadow-paper">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-btn border border-rule bg-paper text-accent">
              <Compass className="h-5 w-5" />
            </div>
            <div className="space-y-1.5">
              <h3 className="text-section font-semibold tracking-tight text-ink">
                {t("画布已就绪，开始拆解第一个事项", "Canvas ready — start your first workflow")}
              </h3>
              <p className="text-body leading-relaxed text-ink-2">
                {t(
                  "手动新建首个研发或非研发节点，或直接让你的个人 AI 阅读 PRD 自动生成待确认的虚线工作流草图。",
                  "Create your first node manually, or ask your personal AI to read a PRD and propose a draft workflow graph.",
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {onCreateFirstNode && (
                <button
                  type="button"
                  data-testid="empty-canvas-create-btn"
                  onClick={onCreateFirstNode}
                  className="inline-flex h-10 items-center gap-1.5 rounded-btn bg-ink px-4 text-body font-semibold text-ink-fg transition-colors hover:bg-ink-hover"
                >
                  <Plus className="h-4 w-4" />
                  <span>{t("新建首个事项节点", "Create First Node")}</span>
                </button>
              )}
              <button
                type="button"
                data-testid="empty-canvas-copy-ai-prompt-btn"
                onClick={() => {
                  const promptText = isEn
                    ? `Please read our current requirements/PRD and call rossy_get_graph_context(projectId="${snapshot.project.id}") followed by rossy_propose_graph_changes(projectId="${snapshot.project.id}", planFromDocument=true) to propose initial workflow nodes and dependencies on Rossy.`
                    : `请阅读当前需求文档，先调用 rossy_get_graph_context(projectId="${snapshot.project.id}")，再调用 rossy_propose_graph_changes(projectId="${snapshot.project.id}", planFromDocument=true) 为项目 ${snapshot.project.name} 生成首批研发与非研发双轨虚线节点提案。`;
                  void navigator.clipboard
                    ?.writeText(promptText)
                    .then(() =>
                      onToast(
                        t(
                          "已复制 AI 自动建图提示词，直接发给你的个人 AI 即可生成画布草图",
                          "Copied AI graph-planning prompt — send it to your personal AI.",
                        ),
                      ),
                    )
                    .catch(() => onToast(promptText));
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-btn border border-rule-strong bg-surface px-3.5 text-body font-medium text-ink transition-colors hover:bg-sunken"
              >
                <Bot className="h-4 w-4 text-ink-2" />
                <span>{t("复制 AI 自动建图指令", "Copy AI Plan Prompt")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Selected dependency edge disconnect + flag-wrong-edge pill */}
      {selectedDepEdge && (
        <div className="absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-2 rounded-btn border border-ink bg-surface px-3 py-1.5 text-caption shadow-pop">
          <span className="max-w-[300px] truncate text-ink">
            {t("先后顺序：", "Depends: ")}
            <span className="font-medium">{selectedDepEdge.sourceNode.title}</span>
            <span className="mx-1.5 text-ink-3">→</span>
            <span className="font-medium">{selectedDepEdge.targetNode.title}</span>
          </span>
          {selectedDepEdge.origin && edgeOriginLabel(selectedDepEdge.origin, isEn) && (
            <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-ink-2">
              {edgeOriginLabel(selectedDepEdge.origin, isEn)}
            </span>
          )}
          <button
            type="button"
            disabled={edgeBusy}
            onClick={() => void handleFlagSelectedEdge()}
            title={t("标记这条硬依赖不准确，降级为软关联参考", "Downgrade to soft reference link")}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 font-medium text-wait hover:bg-wait-soft disabled:opacity-50"
          >
            <Flag className="h-3 w-3" />
            {t("这条线不对", "Wrong Link")}
          </button>
          <button
            type="button"
            disabled={edgeBusy}
            onClick={() => void handleDisconnectSelectedEdge()}
            className="rounded-btn border border-collide/40 bg-surface px-2 py-0.5 font-medium text-collide hover:bg-sunken disabled:opacity-50"
          >
            {edgeBusy ? t("正在断开…", "Removing…") : t("断开连线", "Disconnect")}
          </button>
          <button
            type="button"
            onClick={() => setSelectedEdgeId(null)}
            className="rounded-btn px-1.5 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
          >
            {t("取消", "Cancel")}
          </button>
        </div>
      )}

      {/* Selected soft related edge remove pill */}
      {selectedRelEdge && (
        <div className="absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-2 rounded-btn border border-ink bg-surface px-3 py-1.5 text-caption shadow-pop">
          <span className="max-w-[320px] truncate text-ink">
            {t("软关联参考：", "Related: ")}
            <span className="font-medium">{selectedRelEdge.sourceNode.title}</span>
            <span className="mx-1.5 text-ink-3">—</span>
            <span className="font-medium">{selectedRelEdge.targetNode.title}</span>
          </span>
          <button
            type="button"
            disabled={edgeBusy}
            onClick={() => void handleDisconnectSelectedRelEdge()}
            className="rounded-btn border border-collide/40 bg-surface px-2 py-0.5 font-medium text-collide hover:bg-sunken disabled:opacity-50"
          >
            {edgeBusy ? t("移除中…", "Removing…") : t("移除关联", "Remove")}
          </button>
          <button
            type="button"
            onClick={() => setSelectedEdgeId(null)}
            className="rounded-btn px-1.5 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
          >
            {t("取消", "Cancel")}
          </button>
        </div>
      )}

      {/* Selected Collision Lens tension edge action bar */}
      {selectedConflictEdge && (
        <div className="absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-2 rounded-btn border border-collide/50 bg-surface px-3 py-1.5 text-caption shadow-pop">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-collide" />
          <span className="max-w-[340px] truncate text-ink">
            <span className="font-mono font-semibold text-collide">
              {selectedConflictEdge.files[0]?.split("/").slice(-1)[0]}
            </span>
            {selectedConflictEdge.files.length > 1 && (
              <span className="ml-1 font-mono text-ink-3">+{selectedConflictEdge.files.length - 1}</span>
            )}
            <span className="mx-1.5 text-ink-3">·</span>
            <span>{selectedConflictEdge.nodeA.title}</span>
            <span className="mx-1 text-ink-3">↔</span>
            <span>{selectedConflictEdge.nodeB.title}</span>
          </span>
          {onOpenWorktrees && (
            <button
              type="button"
              onClick={() => {
                setSelectedEdgeId(null);
                onOpenWorktrees();
              }}
              className="rounded-btn bg-collide px-2 py-0.5 font-medium text-white hover:opacity-90"
            >
              {t("去对齐冲突", "Resolve")}
            </button>
          )}
          <button
            type="button"
            onClick={() => setSelectedEdgeId(null)}
            className="rounded-btn px-1.5 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
          >
            {t("关闭", "Close")}
          </button>
        </div>
      )}

      {/* Bottom-Left Unified Atelier Micro-Dock */}
      <div className="absolute bottom-3.5 left-3.5 z-10 flex flex-wrap items-center gap-1.5">
        <div className="surface-plate inline-flex items-center gap-0.5 rounded-btn px-1 py-0.5 shadow-paper">
          <button
            type="button"
            onClick={() => void reactFlow.zoomOut({ duration: 200 })}
            title={t("缩小", "Zoom out")}
            aria-label={t("缩小", "Zoom out")}
            className="rounded-tag p-1 text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <span className="w-10 text-center font-mono text-caption text-ink tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => void reactFlow.zoomIn({ duration: 200 })}
            title={t("放大", "Zoom in")}
            aria-label={t("放大", "Zoom in")}
            className="rounded-tag p-1 text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          <span aria-hidden className="mx-1 h-3.5 w-px bg-rule" />

          {/* Swimlane / Free Canvas Layout Switcher */}
          <div
            role="tablist"
            aria-label={t("画布排布模式", "Canvas layout mode")}
            data-testid="canvas-layout-mode-switcher"
            className="inline-flex items-center gap-0.5 text-caption"
          >
            {(
              [
                {
                  id: "free" as const,
                  label: t("自由", "Free"),
                  icon: LayoutGrid,
                  title: t("自由拓扑画布（支持手动拖拽坐标）", "Free topology canvas (drag nodes freely)"),
                },
                {
                  id: "member" as const,
                  label: t("成员", "Member"),
                  icon: Users,
                  title: t("按负责人分泳道横向排布，20+ 节点更清爽", "Group nodes into horizontal member swimlanes"),
                },
                {
                  id: "track" as const,
                  label: t("双轨", "Track"),
                  icon: Layers,
                  title: t("按研发 / 非研发双轨道分泳道排布", "Group nodes into Engineering vs General track swimlanes"),
                },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = layoutMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`layout-mode-${opt.id}`}
                  onClick={() => handleSelectLayoutMode(opt.id)}
                  title={opt.title}
                  className={`inline-flex items-center gap-1 rounded-tag px-2 py-0.5 font-medium transition-colors ${
                    active
                      ? "bg-ink text-ink-fg"
                      : "text-ink-2 hover:bg-sunken hover:text-ink"
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>

          <span aria-hidden className="mx-1 h-3.5 w-px bg-rule" />

          {layoutMode === "free" ? (
            <button
              type="button"
              disabled={layoutBusy}
              onClick={() => void handleAutoLayout()}
              className="rounded-tag px-2 py-0.5 text-caption font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink disabled:opacity-50"
              title={t("按依赖关系重新排布整张图（支持撤销）", "Auto-arrange layout by dependencies (undoable)")}
            >
              {layoutBusy ? t("排布中…", "Arranging…") : t("自动排布", "Layout")}
            </button>
          ) : (
            <button
              type="button"
              disabled={layoutBusy}
              onClick={() => void handlePersistSwimlanePositions()}
              className="inline-flex items-center gap-1 rounded-tag px-2 py-0.5 text-caption font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink disabled:opacity-50"
              title={t("把当前泳道排布坐标保存为自由视图默认坐标", "Save swimlane positions as default canvas coordinates")}
            >
              <Save className="h-3 w-3" />
              {layoutBusy ? t("保存中…", "Saving…") : t("保存坐标", "Save")}
            </button>
          )}

          <span aria-hidden className="mx-1 h-3.5 w-px bg-rule" />

          {/* Collision Lens toggle */}
          <button
            type="button"
            data-testid="collision-lens-toggle"
            aria-pressed={collisionLensEffective}
            onClick={handleToggleCollisionLens}
            title={t(
              "冲突透视镜：在画布上用红色虚线直连存在未提交文件重叠的节点",
              "Collision Lens: draw crimson tension arcs between nodes touching overlapping files",
            )}
            className={`inline-flex items-center gap-1.5 rounded-tag px-2 py-0.5 text-caption font-medium transition-colors ${
              collisionLensEffective && snapshot.conflicts.length > 0
                ? "bg-collide-soft text-collide"
                : collisionLensEffective
                  ? "bg-sunken text-ink"
                  : "text-ink-2 hover:bg-sunken hover:text-ink"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                snapshot.conflicts.length > 0
                  ? "bg-collide"
                  : collisionLensEffective
                    ? "bg-done"
                    : "bg-rule-strong"
              }`}
            />
            <span>{t("冲突透视镜", "Collision Lens")}</span>
            {snapshot.conflicts.length > 0 && (
              <span className="font-mono tabular-nums">{snapshot.conflicts.length}</span>
            )}
          </button>

          {canvasWidth >= 680 && (
            <>
              <span aria-hidden className="mx-1 h-3.5 w-px bg-rule" />
              <button
                type="button"
                data-testid="minimap-toggle-btn"
                aria-pressed={showMiniMap}
                onClick={() => setMinimapOverride((prev) => !(prev ?? visibleMainNodeCount > 12))}
                title={t("切换缩略图（快捷键 M，≤12 节点默认隐藏）", "Toggle MiniMap (Shortcut M; hidden when <=12 nodes)")}
                className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 text-caption font-medium transition-colors ${
                  showMiniMap
                    ? "bg-sunken text-ink"
                    : "text-ink-3 hover:bg-sunken hover:text-ink"
                }`}
              >
                <MapIcon className="h-3 w-3" />
                <span className="font-mono">M</span>
              </button>
            </>
          )}
        </div>

        {(microSubCount > 0 || expandAllSubNodes) && (
          <button
            type="button"
            onClick={onToggleExpandAllSubNodes}
            aria-pressed={expandAllSubNodes}
            className="surface-plate rounded-btn px-2.5 py-1 text-caption font-medium text-ink-2 shadow-paper transition-colors hover:bg-sunken hover:text-ink"
            title={t(
              "默认只把跨人、共享、P0 或阻塞的子项画在画布上，同一个人的内部步骤收在父节点里",
              "By default only cross-owner, shared, P0, or blocked subtasks appear on canvas",
            )}
          >
            {expandAllSubNodes
              ? t("收起内部步骤", "Collapse Subtasks")
              : t(`展开子项 (+${microSubCount})`, `Subtasks (+${microSubCount})`)}
          </button>
        )}

        {hasActiveFilter && onToggleUnmatchedDisplay && (
          <button
            type="button"
            onClick={onToggleUnmatchedDisplay}
            className="surface-plate rounded-btn px-2.5 py-1 text-caption font-medium text-ink-2 shadow-paper transition-colors hover:bg-sunken hover:text-ink"
            title={t(
              "切换未命中筛选节点的显示方式：淡显可保留上下游关系，隐藏更聚焦",
              "Toggle unmatched nodes: Dim preserves context, Hide focuses strictly",
            )}
          >
            {t("筛选外：", "Unmatched: ")}
            {unmatchedDisplay === "dim" ? t("淡显", "Dim") : t("隐藏", "Hide")}
          </button>
        )}

        {layoutMode === "free" && snapshot.nodes.length >= 20 && !swimlaneHintDismissed && (
          <div className="inline-flex items-center gap-1.5 rounded-btn border border-accent/40 bg-accent-soft px-2.5 py-1 text-caption text-ink">
            <button
              type="button"
              onClick={() => handleSelectLayoutMode("member")}
              className="font-medium text-accent hover:underline"
            >
              {t(
                `${snapshot.nodes.length} 个节点，切成员泳道更清爽`,
                `${snapshot.nodes.length} nodes — try Member Swimlanes`,
              )}
            </button>
            <button
              type="button"
              aria-label={t("关闭提示", "Dismiss tip")}
              onClick={() => setSwimlaneHintDismissed(true)}
              className="text-ink-3 hover:text-ink"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>

      <AssigneePickerPopover
        anchor={assigneeAnchor}
        snapshot={snapshot}
        currentMemberId={currentMemberId}
        onClose={() => setAssigneeAnchor(null)}
        onRefresh={onRefresh}
        onAfterTriage={(nid) => onSelectNode(nid)}
        onToast={onToast}
      />

      <NodeContextMenu
        anchor={contextMenuAnchor}
        snapshot={snapshot}
        currentMemberId={currentMemberId}
        onClose={() => setContextMenuAnchor(null)}
        onOpenAssigneePicker={(nid, rect) => setAssigneeAnchor({ nodeId: nid, rect })}
        onOpenFollowUpModal={onOpenFollowUpModal}
        onRequestDeleteNode={onRequestDeleteNode}
        onRefresh={onRefresh}
        onToast={onToast}
      />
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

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
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  GitFork,
  GripVertical,
  Hand,
  Layers,
  LayoutGrid,
  Lock,
  Maximize2,
  Minus,
  Plus,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
} from "../utils/workflow";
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

const AGENT_SHORT: Record<string, string> = {
  codex: "Codex",
  antigravity: "Antigravity",
  workbuddy: "WorkBuddy",
  openclaw: "OpenClaw",
  langgraph: "LangGraph",
  custom: "Agent",
};

function statusDotColor(status: EnrichedWorkNode["derivedState"]["status"]): string {
  switch (status) {
    case "completed":
      return "bg-[#2D6A4F]";
    case "blocked":
      return "bg-[#B83B3B]";
    case "needs_clarification":
      return "bg-[#A86411]";
    case "pending_owner_confirm":
    case "active":
      return "bg-[#C96442]";
    default:
      return "bg-[#BDB6A8]";
  }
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

  const primaryGroup = nodeGroups[0];
  const primaryGroupTokens = primaryGroup
    ? GROUP_COLOR_TOKENS[primaryGroup.color] ?? GROUP_COLOR_TOKENS.terracotta
    : null;
  const opacityClass =
    lensState === "primary"
      ? "opacity-100"
      : lensState === "neighbor"
        ? "opacity-[0.68]"
        : lensState === "dimmed"
          ? "opacity-[0.22]"
          : dimmed
            ? "opacity-[0.30]"
            : "opacity-100";

  const ownerText = owners.length > 0 ? owners.map((o) => o.displayName).join("、") : "待认领";
  const agentText = agents[0] ? AGENT_SHORT[agents[0].kind] ?? agents[0].kind : "";
  const isStale = isNodeStale48h(workNode);
  const canQuickClaim =
    !isMine &&
    (derivedState.status === "unassigned" ||
      derivedState.status === "needs_clarification" ||
      owners.length === 0);
  const showMicroList = lodMode === "closeup" || selected;
  const completedMicro = microChildren.filter((c) => c.derivedState.status === "completed").length;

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
      style={{
        ...(primaryGroupTokens
          ? { borderLeftWidth: "3.5px", borderLeftColor: primaryGroupTokens.spine }
          : {}),
        ...(lensState === "primary" && activeLensColor && activeLensHalo
          ? {
              borderColor: activeLensColor,
              boxShadow: `0 0 0 3px ${activeLensHalo}, 0 8px 22px rgba(27,26,24,0.08)`,
            }
          : {}),
      }}
      className={`group w-[278px] rounded-[13px] bg-white transition-all duration-200 ${
        lodMode === "bird" ? "p-3.5" : "p-4"
      } ${
        isDropTarget
          ? "border-2 border-dashed border-[#C96442] bg-[#FFFBF8] shadow-[0_0_0_3px_rgba(201,100,66,0.16)]"
          : selected
            ? "border-[1.8px] border-[#C96442] shadow-[0_0_0_3px_rgba(201,100,66,0.16),0_10px_28px_rgba(27,26,24,0.08)]"
            : isMine
              ? "border-[1.4px] border-[#C96442]/65 shadow-[0_0_0_2px_rgba(201,100,66,0.10),0_3px_12px_rgba(27,26,24,0.05)]"
              : "border border-[#E5DFD3] shadow-[0_1px_2px_rgba(27,26,24,0.04)] hover:border-[#D1C9BA]"
      } ${opacityClass}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-2 !w-2 !border-[1.5px] !border-white !bg-[#B5AFA3]"
      />
      <Handle
        type="target"
        id="sub-top"
        position={Position.Top}
        className="!h-1.5 !w-1.5 !border-0 !bg-transparent"
      />

      {/* Top Row: Priority + Track + Status + Drag-to-Assign Grip */}
      <div className="mb-2 flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5">
          <PriorityBadge priority={workNode.priority} />
          {lodMode !== "bird" && <TrackBadge track={workNode.track} />}
        </div>
        <div className="flex items-center gap-1.5">
          <InferredStatusBadge
            status={derivedState.status}
            isManualOverride={derivedState.isManualOverride}
          />
          <span
            draggable
            onDragStart={(e) => {
              e.stopPropagation();
              e.dataTransfer.setData("text/rossy-node-id", workNode.id);
              e.dataTransfer.effectAllowed = "move";
              onStartAssignDrag(workNode.id);
            }}
            onDragEnd={() => onEndAssignDrag()}
            onClick={(e) => e.stopPropagation()}
            title="拖拽到左侧成员可直接指派（触发智能建议），或拖到其他节点下共享挂载"
            className="nodrag inline-flex cursor-grab items-center rounded border border-transparent px-0.5 py-0.5 text-[#938E82] transition hover:border-[#E5DFD3] hover:bg-[#F3F0E8] hover:text-[#C96442] active:cursor-grabbing"
          >
            <GripVertical className="h-3.5 w-3.5" />
          </span>
        </div>
      </div>

      {/* Editorial Serif Title */}
      <div
        className={`font-editorial font-semibold leading-snug text-[#1B1A18] ${
          lodMode === "bird" ? "mb-2 text-[17px]" : "mb-1.5 text-[15.5px]"
        }`}
      >
        {workNode.title}
      </div>

      {/* Bird's-Eye Mode: Clean Progress Bar only */}
      {lodMode === "bird" ? (
        <div className="mb-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#EFECE3]">
          <div
            className={`h-full rounded-full transition-all ${
              derivedState.status === "completed" ? "bg-[#2D6A4F]" : "bg-[#C96442]"
            }`}
            style={{ width: `${derivedState.completionPercent}%` }}
          />
        </div>
      ) : (
        <>
          {/* Concise Derivation Reason / Description */}
          <div className="mb-2.5 line-clamp-2 text-[11.5px] leading-relaxed text-[#625E55]">
            {derivedState.reasons[0] || workNode.description}
          </div>

          {/* Engineering: Warm Mono Worktree + GitHub PR Box */}
          {workNode.track === "engineering" && worktree && (
            <div className="font-tech mb-2 flex items-center justify-between gap-2 rounded-[7px] bg-[#F2EFE7] px-2.5 py-1.5 text-[10.5px] text-[#625E55]">
              <span className="truncate">
                {worktree.githubPr ? `PR #${worktree.githubPr.number} · ` : ""}
                {worktree.branch}
              </span>
              <span
                className={`shrink-0 ${
                  worktree.githubPr?.ciStatus === "failing" ||
                  worktree.githubPr?.mergeable === "CONFLICTING" ||
                  worktree.testStatus === "failing"
                    ? "text-[#B83B3B]"
                    : worktree.githubPr?.ciStatus === "pending"
                      ? "text-[#A86411]"
                      : worktree.githubPr?.ciStatus === "passing" ||
                          worktree.testStatus === "passing"
                        ? "text-[#2D6A4F]"
                        : "text-[#938E82]"
                }`}
              >
                {worktree.githubPr?.mergeable === "CONFLICTING"
                  ? "PR conflict"
                  : worktree.githubPr?.ciStatus === "failing"
                    ? "CI fail"
                    : worktree.githubPr?.ciStatus === "pending"
                      ? "CI running"
                      : worktree.githubPr?.state === "MERGED"
                        ? "PR merged"
                        : worktree.githubPr?.ciStatus === "passing"
                          ? "CI pass"
                          : worktree.testStatus === "passing"
                            ? "tests pass"
                            : worktree.testStatus === "failing"
                              ? "tests fail"
                              : `${worktree.changedFiles.length} files`}
              </span>
            </div>
          )}

          {/* General: Warm Mono Deliverable Box */}
          {workNode.track === "general" && workNode.artifactRefs.length > 0 && (
            <div className="font-tech mb-2 flex items-center justify-between rounded-[7px] bg-[#F2EFE7] px-2.5 py-1.5 text-[10.5px] text-[#625E55]">
              <span className="truncate">{workNode.artifactRefs[0]?.title}</span>
              <span className="shrink-0 pl-2 text-[#2D6A4F]">L3 自动</span>
            </div>
          )}

          {/* Restrained Inline Callout (max 1) */}
          {conflictFile ? (
            <div className="mb-2 rounded-[7px] bg-[#FCECEC] px-2.5 py-1.5 text-[11px] font-medium text-[#B83B3B]">
              热点冲突：共改 {conflictFile.split("/").slice(-1)[0]}
            </div>
          ) : derivedState.openElicitationIds.length > 0 ? (
            <div className="mb-2 rounded-[7px] bg-[#FBF1DF] px-2.5 py-1.5 text-[11px] font-medium text-[#A86411]">
              统一澄清卡 ×{derivedState.openElicitationIds.length} · 建议确认归属
            </div>
          ) : isStale ? (
            <div className="mb-2 rounded-[7px] bg-[#FBF1DF]/75 px-2.5 py-1 text-[10.5px] font-medium text-[#A86411]">
              卡滞预警 · 超过 48 小时未更新
            </div>
          ) : null}
        </>
      )}

      {/* Always-Visible Micro-Track Strip for Same-Owner Internal Steps */}
      {microChildren.length > 0 && (
        <div className="mb-2 rounded-[8px] border border-[#ECE7DC] bg-[#FAF8F3] px-2.5 py-1.5">
          <div className="flex items-center justify-between text-[10.5px] text-[#625E55]">
            <span className="inline-flex items-center gap-1.5">
              <span className="font-medium">内部微步骤</span>
              <span className="inline-flex items-center gap-1">
                {microChildren.map((mc) => (
                  <span
                    key={mc.id}
                    title={`${mc.title} (${mc.derivedState.completionPercent}%)`}
                    className={`h-2 w-2 rounded-full ${statusDotColor(mc.derivedState.status)}`}
                  />
                ))}
              </span>
            </span>
            <span className="font-tech text-[10px] text-[#938E82]">
              {completedMicro}/{microChildren.length}
            </span>
          </div>
          {showMicroList && (
            <div className="mt-1.5 space-y-1 border-t border-[#ECE7DC] pt-1.5">
              {microChildren.map((mc) => (
                <button
                  key={mc.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectSubNode(mc.id);
                  }}
                  className="nodrag flex w-full items-center justify-between rounded px-1.5 py-0.5 text-left text-[10.5px] text-[#625E55] transition hover:bg-white hover:text-[#1B1A18]"
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDotColor(
                        mc.derivedState.status,
                      )}`}
                    />
                    <span className="truncate">{mc.title}</span>
                  </span>
                  <span className="font-tech shrink-0 pl-1 text-[9.5px] text-[#938E82]">
                    {mc.derivedState.completionPercent}%
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Node-Level Peer Group Chips (Group belongs to WorkNode, clickable to open Group Lens) */}
      {(nodeGroups.length > 0 || workNode.groupVisibility === "group_only") && lodMode !== "bird" && (
        <div className="mb-2 flex flex-wrap items-center gap-1">
          {nodeGroups.map((g) => {
            const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
            return (
              <button
                key={g.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectGroup(g.id);
                }}
                style={{
                  backgroundColor: gt.bg,
                  borderColor: gt.border,
                  color: gt.text,
                }}
                title={`点击开启「#${g.name}」小组透镜`}
                className="nodrag inline-flex items-center gap-1 rounded-full border px-1.5 py-[1px] text-[9.5px] font-medium transition hover:brightness-95"
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: gt.spine }}
                />
                #{g.name}
              </button>
            );
          })}
          {workNode.groupVisibility === "group_only" && (
            <span
              title="仅小组同伴与管理员可见"
              className="inline-flex items-center gap-0.5 rounded-full bg-[#EFECE4] px-1.5 py-[1px] text-[9.5px] font-medium text-[#625E55]"
            >
              <Lock className="h-2.5 w-2.5" />
              组内可见
            </span>
          )}
        </div>
      )}

      {/* Footer: Human + Agent + Mine/Claim Pill + Completion % */}
      <div className="flex items-center justify-between gap-1.5 border-t border-[#ECE7DC] pt-2 text-[11px] text-[#938E82]">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">
            {ownerText}
            {agentText && lodMode !== "bird" ? ` · ${agentText}` : ""}
          </span>
          {isMine && (
            <span className="shrink-0 rounded-full bg-[#F9EAE3] px-1.5 py-[1px] text-[9.5px] font-semibold text-[#C96442]">
              指派给我
            </span>
          )}
          {canQuickClaim && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClaimNode(workNode.id);
              }}
              className="nodrag inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[#C96442]/45 bg-[#F9EAE3]/70 px-1.5 py-[1px] text-[9.5px] font-semibold text-[#C96442] hover:bg-[#C96442] hover:text-white"
            >
              <Hand className="h-2.5 w-2.5" />
              认领
            </button>
          )}
        </div>
        <span className="font-tech shrink-0 font-medium text-[#625E55]">
          {derivedState.completionPercent}%
        </span>
      </div>

      <Handle
        type="source"
        position={Position.Right}
        className="!h-2 !w-2 !border-[1.5px] !border-white !bg-[#C96442]"
      />
      <Handle
        type="source"
        id="sub-bottom"
        position={Position.Bottom}
        className="!h-1.5 !w-1.5 !border-0 !bg-transparent"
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
    isDropTarget,
    onSelectGroup,
    onClaimNode,
    onStartAssignDrag,
    onEndAssignDrag,
    onDropMountSubNode,
    onDragHoverTarget,
  } = data;
  const { derivedState } = workNode;
  const primaryGroup = nodeGroups[0];
  const primaryGroupTokens = primaryGroup
    ? GROUP_COLOR_TOKENS[primaryGroup.color] ?? GROUP_COLOR_TOKENS.terracotta
    : null;
  const opacityClass =
    lensState === "primary"
      ? "opacity-100"
      : lensState === "neighbor"
        ? "opacity-[0.68]"
        : lensState === "dimmed"
          ? "opacity-[0.22]"
          : dimmed
            ? "opacity-[0.28]"
            : "opacity-100";
  const ownerText = owners.length > 0 ? owners.map((o) => o.displayName).join("、") : "待认领";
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
      style={{
        ...(primaryGroupTokens
          ? { borderLeftWidth: "3px", borderLeftColor: primaryGroupTokens.spine }
          : {}),
        ...(lensState === "primary" && activeLensColor && activeLensHalo
          ? {
              borderColor: activeLensColor,
              boxShadow: `0 0 0 2.5px ${activeLensHalo}, 0 6px 16px rgba(27,26,24,0.07)`,
            }
          : {}),
      }}
      className={`w-[220px] rounded-[11px] bg-[#FFFDFA] px-3 py-2.5 transition-all duration-200 ${
        isDropTarget
          ? "border-2 border-dashed border-[#C96442]"
          : selected
            ? "border-[1.6px] border-[#C96442] shadow-[0_0_0_2.5px_rgba(201,100,66,0.16),0_8px_20px_rgba(27,26,24,0.08)]"
            : isMine
              ? "border border-[#C96442]/65 border-l-[3px] border-l-[#C96442] shadow-[0_2px_8px_rgba(27,26,24,0.05)]"
              : isShared
                ? "border border-[#E5DFD3] border-l-[3px] border-l-[#A86411] shadow-[0_1px_3px_rgba(27,26,24,0.04)]"
                : "border border-dashed border-[#D1C9BA] shadow-[0_1px_2px_rgba(27,26,24,0.03)] hover:border-[#B5AFA3]"
      } ${opacityClass}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-1.5 !w-1.5 !border !border-white !bg-[#A86411]"
      />
      <Handle
        type="target"
        id="sub-top"
        position={Position.Top}
        className="!h-1.5 !w-1.5 !border !border-white !bg-[#A86411]"
      />

      <div className="mb-1 flex items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          <PriorityBadge priority={workNode.priority} />
          {isShared ? (
            <span className="font-tech inline-flex items-center gap-0.5 rounded bg-[#FBF1DF] px-1.5 py-[1px] text-[9.5px] font-semibold text-[#A86411]">
              <GitFork className="h-2.5 w-2.5" />
              共享 ×{parentCount}
            </span>
          ) : (
            <span className="font-tech rounded bg-[#F2EFE7] px-1.5 py-[1px] text-[9.5px] text-[#625E55]">
              子项
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <span
            className={`h-1.5 w-1.5 rounded-full ${statusDotColor(derivedState.status)}`}
            title={derivedState.reasons[0]}
          />
          <span
            draggable
            onDragStart={(e) => {
              e.stopPropagation();
              e.dataTransfer.setData("text/rossy-node-id", workNode.id);
              e.dataTransfer.effectAllowed = "move";
              onStartAssignDrag(workNode.id);
            }}
            onDragEnd={() => onEndAssignDrag()}
            onClick={(e) => e.stopPropagation()}
            title="拖拽指派给成员，或拖到另一节点下共享挂载"
            className="nodrag cursor-grab text-[#938E82] hover:text-[#C96442]"
          >
            <GripVertical className="h-3 w-3" />
          </span>
        </div>
      </div>

      <div className="mb-1.5 line-clamp-2 text-[12.5px] font-semibold leading-snug text-[#1B1A18]">
        {workNode.title}
      </div>

      {nodeGroups.length > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1">
          {nodeGroups.map((g) => {
            const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
            return (
              <button
                key={g.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectGroup(g.id);
                }}
                style={{ backgroundColor: gt.bg, color: gt.text }}
                className="nodrag rounded-full px-1.5 py-[0.5px] text-[9px] font-medium"
              >
                #{g.name}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-between gap-1 border-t border-[#EFECE3] pt-1.5 text-[10.5px] text-[#938E82]">
        <div className="flex min-w-0 items-center gap-1">
          <span className="truncate">{ownerText}</span>
          {isMine && (
            <span className="shrink-0 rounded-full bg-[#F9EAE3] px-1.5 text-[9px] font-semibold text-[#C96442]">
              我的
            </span>
          )}
          {canQuickClaim && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClaimNode(workNode.id);
              }}
              className="nodrag shrink-0 rounded-full border border-[#C96442]/45 bg-[#F9EAE3]/70 px-1.5 text-[9px] font-semibold text-[#C96442] hover:bg-[#C96442] hover:text-white"
            >
              认领
            </button>
          )}
        </div>
        <span className="font-tech shrink-0 text-[#625E55]">
          {derivedState.completionPercent}%
        </span>
      </div>

      <Handle
        type="source"
        position={Position.Right}
        className="!h-1.5 !w-1.5 !border !border-white !bg-[#C96442]"
      />
      <Handle
        type="source"
        id="sub-bottom"
        position={Position.Bottom}
        className="!h-1.5 !w-1.5 !border !border-white !bg-[#A86411]"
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
  onCloseNewNodeModal: () => void;
}) {
  const reactFlow = useReactFlow();
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<RossyFlowNodeData>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [zoom, setZoom] = useState(0.85);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [layoutBusy, setLayoutBusy] = useState(false);

  // New Node Modal state
  const [newTitle, setNewTitle] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newTrack, setNewTrack] = useState<ProjectTrack>("general");
  const [newPriority, setNewPriority] = useState<PriorityLevel>("P2");
  const [newDepId, setNewDepId] = useState("");
  const [newParentId, setNewParentId] = useState("");
  const [newOwnerId, setNewOwnerId] = useState("");
  const [newGroupIds, setNewGroupIds] = useState<string[]>([]);
  const [newGroupVis, setNewGroupVis] = useState<NodeGroupVisibility>("project");
  const [creating, setCreating] = useState(false);

  const prevFocusedRef = useRef<string | null>(null);
  const prevGroupRef = useRef<string | null>(null);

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
        onToast(`已主动认领「${nodeTitle}」`);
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
        onToast(`已以单实体共享挂载将「${srcTitle}」关联至「${dstTitle}」下`);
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
              ? "#2D6A4F"
              : isPending
                ? "#C96442"
                : "#CFC8B9";
        const inCtxEdge = selectedNodeId
          ? contextIds.has(depId) && contextIds.has(wn.id)
          : activeGroupId
            ? touchesGroup
            : true;
        flowEdges.push({
          id: `dep_${depId}->${wn.id}`,
          source: depId,
          target: wn.id,
          animated: !isDone && isPending && inCtxEdge,
          style: {
            stroke,
            strokeWidth:
              (selectedNodeId || bothInGroup) && inCtxEdge ? 2.3 : isDone ? 1.8 : 1.6,
            opacity: inCtxEdge ? (activeGroupId && !bothInGroup ? 0.72 : 1) : 0.14,
            ...(isDone && !(activeGroupId && !bothInGroup) ? {} : { strokeDasharray: "5 4" }),
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: stroke,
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
          const stroke = shared ? "#A86411" : "#B5AFA3";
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
              ? { fill: "#A86411", fontSize: 10, fontFamily: "var(--font-mono)" }
              : undefined,
            labelBgStyle: shared
              ? { fill: "#FBF1DF", fillOpacity: 0.95 }
              : undefined,
          });
        }
      }
    }

    setNodes((prevNodes) => {
      const prevById = new Map(prevNodes.map((n) => [n.id, n]));
      return flowNodes.map((next) => {
        const prev = prevById.get(next.id);
        return prev
          ? {
              ...prev,
              type: next.type,
              position: next.position,
              data: next.data,
            }
          : next;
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
      if (e.key === "Escape" && (selectedNodeId || activeGroupId)) {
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
  }, [selectedNodeId, activeGroupId, onSelectNode, onSelectGroup, reactFlow, snapshot.nodes, currentMemberId]);

  async function handleAutoLayout() {
    setLayoutBusy(true);
    try {
      await rossyApi.autoLayoutProject(snapshot.project.id);
      onToast("已按拓扑层级重新排布主节点与卫星子项");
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
        dependsOn: newDepId ? [newDepId] : [],
        ownerMemberIds: newOwnerId ? [newOwnerId] : [],
        groupIds:
          newGroupIds.length > 0 ? newGroupIds : activeGroupId ? [activeGroupId] : [],
        groupVisibility: newGroupVis,
      });
      setNewTitle("");
      setNewDesc("");
      setNewDepId("");
      setNewParentId("");
      setNewOwnerId("");
      setNewGroupIds([]);
      setNewGroupVis("project");
      setNewPriority("P2");
      onCloseNewNodeModal();
      onToast(newParentId ? "已创建子 Request 节点" : "已创建 Workflow 节点");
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
    <div className="relative h-full w-full bg-[#FAF9F5]">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={(_e, node) => onSelectNode(node.id)}
        onPaneClick={() => {
          if (selectedNodeId) onSelectNode(null);
        }}
        onNodeDragStop={(_e, node) => {
          void rossyApi.updateNodePosition(node.id, node.position.x, node.position.y);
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
        <Background color="#DCD5C7" gap={22} size={1.15} />
        <MiniMap
          pannable
          zoomable
          nodeColor={(n) => {
            const d = n.data as RossyFlowNodeData | undefined;
            if (!d) return "#BDB6A8";
            if (d.selected) return "#C96442";
            if (d.lensState === "primary" && d.activeLensColor) return d.activeLensColor;
            if (d.lensState === "dimmed") return "#E5DFD3";
            if (d.workNode.derivedState.status === "blocked") return "#B83B3B";
            if (d.workNode.derivedState.status === "needs_clarification") return "#A86411";
            if (d.workNode.derivedState.status === "completed") return "#2D6A4F";
            if (d.isMine) return "#D47D5E";
            return "#BDB6A8";
          }}
          maskColor="rgba(250, 249, 245, 0.72)"
          style={{ width: 204, height: 124 }}
        />
      </ReactFlow>

      {/* Top-Left Floating Context Pill (Node Focus / Group Lens / Overview) */}
      <div className="pointer-events-none absolute left-4 top-3 z-10 flex items-center gap-2">
        <div className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-[#E5DFD3] bg-white/95 px-3 py-1.5 text-[11px] text-[#625E55] shadow-[0_2px_10px_rgba(27,26,24,0.05)] backdrop-blur-xs">
          <span
            className="h-2 w-2 rounded-full"
            style={{
              backgroundColor: selectedWorkNode
                ? "#C96442"
                : activeGroupTokens
                  ? activeGroupTokens.spine
                  : "#2D6A4F",
            }}
          />
          {selectedWorkNode ? (
            <span>
              上下文聚焦：<strong className="text-[#1B1A18]">{selectedWorkNode.title}</strong>
              （已放大邻域）
            </span>
          ) : activeGroup ? (
            <span>
              小组透镜：<strong className="text-[#1B1A18]">#{activeGroup.name}</strong>
              （本组 {groupLens.primaryIds.size} 节点 · 保留 65% 跨组上下游依赖）
            </span>
          ) : (
            <span>
              全景地图 · 已高亮「<strong className="text-[#1B1A18]">{currentMemberName}</strong>」的节点 · 点击节点或小组聚焦
            </span>
          )}
        </div>
        {(selectedWorkNode || activeGroup) && (
          <button
            type="button"
            onClick={() => {
              onSelectNode(null);
              onSelectGroup(null);
            }}
            className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-[#E5DFD3] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#1B1A18] shadow-xs hover:bg-[#F3F0E8]"
          >
            <Maximize2 className="h-3 w-3 text-[#C96442]" />
            {selectedWorkNode ? "回到全景" : "退出透镜"}
          </button>
        )}
      </div>

      {/* Bottom-Left Spatial Controls: Zoom + LOD + Tiered Sub-Node Expand + Auto-Layout */}
      <div className="absolute bottom-4 left-4 z-10 flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center gap-1 rounded-[10px] border border-[#E5DFD3] bg-white px-1.5 py-1 shadow-[0_2px_8px_rgba(27,26,24,0.06)]">
          <button
            type="button"
            onClick={() => void reactFlow.zoomOut({ duration: 200 })}
            title="缩小画布"
            className="rounded-md p-1 text-[#625E55] hover:bg-[#F3F0E8] hover:text-[#1B1A18]"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <span className="font-tech w-10 text-center text-[11px] font-medium text-[#1B1A18]">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => void reactFlow.zoomIn({ duration: 200 })}
            title="放大画布"
            className="rounded-md p-1 text-[#625E55] hover:bg-[#F3F0E8] hover:text-[#1B1A18]"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <span className="mx-0.5 h-3.5 w-[1px] bg-[#E5DFD3]" />
          <span className="px-1.5 text-[10.5px] text-[#938E82]">
            {lodMode === "bird"
              ? "鸟瞰态"
              : lodMode === "closeup"
                ? "近景展开"
                : "标准态"}
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleExpandAllSubNodes}
          className={`inline-flex items-center gap-1.5 rounded-[10px] border px-2.5 py-1.5 text-[11px] font-medium shadow-[0_2px_8px_rgba(27,26,24,0.05)] transition ${
            expandAllSubNodes
              ? "border-[#C96442] bg-[#F9EAE3] text-[#C96442]"
              : "border-[#E5DFD3] bg-white text-[#625E55] hover:bg-[#F3F0E8] hover:text-[#1B1A18]"
          }`}
          title="默认将跨人/共享/P0/阻塞子项外显为卫星节点，同人微步骤留在父卡微轨条；开启后全部子项平铺到画布"
        >
          <Layers className="h-3.5 w-3.5" />
          {expandAllSubNodes
            ? "已展开全部子项"
            : `展开全部子项${microSubCount > 0 ? ` (+${microSubCount})` : ""}`}
        </button>

        <button
          type="button"
          disabled={layoutBusy}
          onClick={() => void handleAutoLayout()}
          className="inline-flex items-center gap-1.5 rounded-[10px] border border-[#E5DFD3] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#625E55] shadow-[0_2px_8px_rgba(27,26,24,0.05)] hover:bg-[#F3F0E8] hover:text-[#1B1A18] disabled:opacity-50"
          title="按依赖层级自动整图排布"
        >
          <LayoutGrid className="h-3.5 w-3.5" />
          一键整图
        </button>
      </div>

      {/* New Dual-Track Node / Sub-Node Modal */}
      {showNewNodeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1B1A18]/35 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-2xl border border-[#E5DFD3] bg-white p-6 shadow-[0_24px_60px_rgba(27,26,24,0.16)]">
            <h3 className="font-editorial mb-4 text-lg font-semibold text-[#1B1A18]">
              新建双轨 Workflow 节点
            </h3>
            <div className="space-y-3.5 text-xs">
              <div>
                <label className="mb-1.5 block font-medium text-[#625E55]">节点轨道</label>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setNewTrack("engineering")}
                    className={`rounded-xl border p-3 text-left transition ${
                      newTrack === "engineering"
                        ? "border-[#C96442] bg-[#F9EAE3]/60 text-[#1B1A18]"
                        : "border-[#E5DFD3] bg-[#FAF9F5] text-[#625E55] hover:border-[#D1C9BA]"
                    }`}
                  >
                    <div className="font-tech text-[10px] text-[#C96442]">ENGINEERING</div>
                    <div className="mt-0.5 font-semibold">研发 · Worktree</div>
                    <div className="mt-1 text-[10.5px] text-[#625E55]">
                      分支遥测与冲突预警，完工先经本人确认(L2)
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewTrack("general")}
                    className={`rounded-xl border p-3 text-left transition ${
                      newTrack === "general"
                        ? "border-[#2D6A4F] bg-[#E9F3EE]/70 text-[#1B1A18]"
                        : "border-[#E5DFD3] bg-[#FAF9F5] text-[#625E55] hover:border-[#D1C9BA]"
                    }`}
                  >
                    <div className="font-tech text-[10px] text-[#2D6A4F]">GENERAL · L3</div>
                    <div className="mt-0.5 font-semibold">非研发 · 高自主</div>
                    <div className="mt-1 text-[10.5px] text-[#625E55]">
                      文档/通用交付物，高置信直接自动推进
                    </div>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="mb-1 block font-medium text-[#625E55]">节点标题</label>
                  <input
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="例如：编写灰度发布方案 / 实现支付回调"
                    className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-[#625E55]">重要程度</label>
                  <select
                    value={newPriority}
                    onChange={(e) => setNewPriority(e.target.value as PriorityLevel)}
                    className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-2 text-[#1B1A18] outline-none focus:border-[#C96442]"
                  >
                    <option value="P0">P0 · 阻塞/最高</option>
                    <option value="P1">P1 · 高优重点</option>
                    <option value="P2">P2 · 常规推进</option>
                    <option value="P3">P3 · 低优备选</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-[#625E55]">目标与验收说明</label>
                <textarea
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  rows={2}
                  placeholder="简述目标或验收重点..."
                  className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block font-medium text-[#625E55]">挂载父节点（可选）</label>
                  <select
                    value={newParentId}
                    onChange={(e) => setNewParentId(e.target.value)}
                    className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-2 text-[#1B1A18] outline-none focus:border-[#C96442]"
                  >
                    <option value="">作为独立主节点</option>
                    {snapshot.nodes
                      .filter((n) => !isSubNode(n))
                      .map((n) => (
                        <option key={n.id} value={n.id}>
                          挂到「{n.title}」下
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-[#625E55]">前置依赖</label>
                  <select
                    value={newDepId}
                    onChange={(e) => setNewDepId(e.target.value)}
                    className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-2 text-[#1B1A18] outline-none focus:border-[#C96442]"
                  >
                    <option value="">无前置依赖</option>
                    {snapshot.nodes
                      .filter((n) => !isSubNode(n))
                      .map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.title}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-[#625E55]">初始负责人</label>
                <select
                  value={newOwnerId}
                  onChange={(e) => setNewOwnerId(e.target.value)}
                  className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-2 text-[#1B1A18] outline-none focus:border-[#C96442]"
                >
                  <option value="">留空（交由全队 Agent 自动研判认领）</option>
                  {snapshot.members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              </div>

              {snapshot.groups.filter((g) => !g.archivedAt).length > 0 && (
                <div className="space-y-2 rounded-xl border border-[#ECE7DC] bg-[#FAF8F3] p-3">
                  <div className="flex items-center justify-between">
                    <label className="font-medium text-[#625E55]">
                      所属协作小组（可选 · 节点级归属）
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] text-[#625E55]">
                      <input
                        type="checkbox"
                        checked={newGroupVis === "group_only"}
                        onChange={(e) =>
                          setNewGroupVis(e.target.checked ? "group_only" : "project")
                        }
                        className="accent-[#C96442]"
                      />
                      仅小组与管理员可见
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
                            style={
                              checked
                                ? {
                                    backgroundColor: gt.bg,
                                    borderColor: gt.spine,
                                    color: gt.text,
                                  }
                                : undefined
                            }
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition ${
                              checked
                                ? ""
                                : "border-[#E5DFD3] bg-white text-[#625E55] hover:border-[#D1C9BA]"
                            }`}
                          >
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: gt.spine }}
                            />
                            #{g.name}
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
                className="rounded-lg border border-[#E5DFD3] bg-white px-3.5 py-1.5 text-xs font-medium text-[#625E55] hover:bg-[#F3F0E8]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={creating || !newTitle.trim()}
                onClick={() => void handleCreateNode()}
                className="rounded-lg bg-[#C96442] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#B55535] disabled:opacity-50"
              >
                {creating ? "创建中..." : "创建节点"}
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

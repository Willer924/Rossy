import { Check, Plug, Sparkles, Trash2, UserPlus, X } from "lucide-react";
import type { ProjectSnapshot } from "../types";

export function OnboardingBar({
  snapshot,
  currentMemberId,
  dismissed,
  simBusy,
  onDismiss,
  onOpenAgentSetup,
  onRunSimulation,
  onClearSimulation,
  onOpenInvite,
}: {
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  dismissed: boolean;
  simBusy: boolean;
  onDismiss: () => void;
  onOpenAgentSetup: () => void;
  onRunSimulation: () => void;
  onClearSimulation: () => void;
  onOpenInvite: () => void;
}) {
  const myAgents = snapshot.agents.filter(
    (a) => a.ownerMemberId === currentMemberId && !a.revokedAt,
  );
  const agentActive = myAgents.some((a) => Boolean(a.lastHeartbeatAt));
  const agentRegistered = myAgents.length > 0;
  const hasSimulatedDrill = snapshot.nodes.some((n) => n.id.startsWith("node_sim_"));
  const hasConsumedDispatch = (snapshot.agentDispatches ?? []).some(
    (d) => d.status === "consumed_by_agent",
  );
  const realMemberCount = snapshot.members.filter((m) => !m.id.startsWith("m_sim_")).length;
  const teamJoined = realMemberCount >= 2;

  const doneCount =
    (agentActive ? 1 : 0) + (hasConsumedDispatch ? 1 : 0) + (teamJoined ? 1 : 0);
  const allDone = doneCount === 3;

  // Even after dismissal or completion, if a simulation drill is still active, show a slim cleanup bar.
  if (dismissed || allDone) {
    if (!hasSimulatedDrill) return null;
    return (
      <div
        data-testid="simulation-cleanup-bar"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-surface/90 px-4 py-1.5 text-caption"
      >
        <div className="flex items-center gap-2 text-ink-2">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span>
            当前项目包含单人演练数据（演示队友 · 小林），同意推送后可在个人 Agent 实测零复制直读
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={simBusy}
            onClick={onClearSimulation}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-0.5 font-medium text-ink hover:bg-sunken disabled:opacity-50"
          >
            <Trash2 className="h-3 w-3" />
            {simBusy ? "清理中…" : "一键清理演示数据"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="onboarding-checklist-bar"
      className="flex flex-wrap items-center gap-2 border-b border-rule bg-surface/95 px-4 py-2 text-caption"
    >
      <div className="flex items-center gap-1.5 pr-1 font-medium text-ink">
        <Sparkles className="h-3.5 w-3.5 text-accent" />
        <span>快速上手</span>
        <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-ink-2">
          {doneCount}/3
        </span>
      </div>

      <button
        type="button"
        onClick={onOpenAgentSetup}
        className={`inline-flex items-center gap-1.5 rounded-btn border px-2.5 py-1 font-medium transition-colors ${
          agentActive
            ? "border-done/35 bg-done-soft/60 text-done"
            : "border-rule bg-paper text-ink hover:bg-sunken"
        }`}
      >
        {agentActive ? <Check className="h-3.5 w-3.5" /> : <Plug className="h-3.5 w-3.5 text-ink-2" />}
        <span>
          {agentActive
            ? "个人 Agent 已连通"
            : agentRegistered
              ? "1. 安装插件并激活 Agent"
              : "1. 接入个人 Agent"}
        </span>
      </button>

      <button
        type="button"
        disabled={simBusy}
        onClick={onRunSimulation}
        data-testid="onboarding-simulate-btn"
        className={`inline-flex items-center gap-1.5 rounded-btn border px-2.5 py-1 font-medium transition-colors disabled:opacity-50 ${
          hasConsumedDispatch
            ? "border-done/35 bg-done-soft/60 text-done"
            : !agentActive && !agentRegistered
              ? "border-rule bg-paper text-ink-2 hover:bg-sunken hover:text-ink"
              : "border-ink bg-ink text-ink-fg hover:bg-ink-hover"
        }`}
      >
        {hasConsumedDispatch ? (
          <Check className="h-3.5 w-3.5" />
        ) : (
          <Sparkles className="h-3.5 w-3.5" />
        )}
        <span>
          {simBusy
            ? "生成演示中…"
            : hasConsumedDispatch
              ? "已体验零复制直读"
              : hasSimulatedDrill
                ? "2. 重新触发模拟交接"
                : "2. 体验模拟队友交接"}
        </span>
      </button>

      <button
        type="button"
        onClick={onOpenInvite}
        className={`inline-flex items-center gap-1.5 rounded-btn border px-2.5 py-1 font-medium transition-colors ${
          teamJoined
            ? "border-done/35 bg-done-soft/60 text-done"
            : "border-rule bg-paper text-ink hover:bg-sunken"
        }`}
      >
        {teamJoined ? (
          <Check className="h-3.5 w-3.5" />
        ) : (
          <UserPlus className="h-3.5 w-3.5 text-ink-2" />
        )}
        <span>{teamJoined ? `已有 ${realMemberCount} 位成员` : "3. 邀请 1 位队友"}</span>
      </button>

      <div className="ml-auto flex items-center gap-1.5">
        {hasSimulatedDrill && (
          <button
            type="button"
            disabled={simBusy}
            onClick={onClearSimulation}
            data-testid="onboarding-clear-sim-btn"
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-1 text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
          >
            <Trash2 className="h-3 w-3" />
            清理演示
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          title="隐藏新手引导条（随时可在设置页重新演练）"
          aria-label="隐藏新手引导条"
          className="rounded-btn p-1 text-ink-3 hover:bg-sunken hover:text-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

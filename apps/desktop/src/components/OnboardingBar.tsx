import { firstCollaboration } from "../utils/firstCollaboration";
import { Check, Compass, FolderPlus, Plug, Trash2, UserPlus, X } from "lucide-react";
import { isStarterProjectName, useI18n } from "../i18n";
import type { Project, ProjectSnapshot } from "../types";
import type { OnboardingStage } from "./OnboardingSpotlightModal";

export function OnboardingBar({
  snapshot,
  projects,
  currentMemberId,
  showFullJourney,
  dismissed,
  simBusy,
  onDismiss,
  onOpenStage,
  onClearSimulation,
}: {
  snapshot: ProjectSnapshot;
  projects: Project[];
  currentMemberId: string;
  showFullJourney: boolean;
  dismissed: boolean;
  simBusy: boolean;
  onDismiss: () => void;
  onOpenStage: (stage: OnboardingStage) => void;
  onClearSimulation: () => void;
}) {
  const { t } = useI18n();
  const myAgents = snapshot.agents.filter(
    (a) => a.ownerMemberId === currentMemberId && !a.revokedAt,
  );
  const journey = firstCollaboration(snapshot, currentMemberId);
  const agentActive = journey.connected;
  const agentRegistered = myAgents.length > 0;
  const hasSimulatedDrill = snapshot.nodes.some((n) => n.id.startsWith("node_sim_"));
  const realNodesCount = snapshot.nodes.filter((n) => !n.id.startsWith("node_sim_")).length;
  const hasConsumedDispatch = journey.demoRead;
  const realMemberCount = snapshot.members.filter((m) => !m.id.startsWith("m_sim_")).length;
  const teamJoined = realMemberCount >= 2;
  const hasFormalProject = projects.some((p) => !isStarterProjectName(p.name));
  const inStarterProject = isStarterProjectName(snapshot.project.name);

  const totalSteps = showFullJourney ? 4 : 1;
  const doneCount = showFullJourney
    ? (agentActive ? 1 : 0) +
      (hasConsumedDispatch ? 1 : 0) +
      (teamJoined ? 1 : 0) +
      (hasFormalProject ? 1 : 0)
    : agentActive
      ? 1
      : 0;
  const allDone = doneCount === totalSteps;

  // Dissolve naturally once a formal project already has active workflow nodes and no simulation drill is running.
  const dissolvedByLiveWork = !inStarterProject && realNodesCount >= 2 && agentActive && !hasSimulatedDrill;

  if (dismissed || allDone || dissolvedByLiveWork) {
    if (!hasSimulatedDrill) return null;
    return (
      <div
        data-testid="simulation-cleanup-bar"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-surface px-4 py-1.5 text-caption"
      >
        <div className="flex items-center gap-2 text-ink-2">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
          <span>
            {t(
              "当前画布包含演练节点（演示队友 · 小林），批准直读后即可在个人 Agent 中体验零复制注入",
              "Demo handoff drill is active. Approve the handoff to test zero-copy read in your personal Agent.",
            )}
          </span>
        </div>
        <button
          type="button"
          disabled={simBusy}
          onClick={onClearSimulation}
          className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2 py-0.5 font-medium text-ink transition-colors hover:border-rule-strong hover:bg-hover disabled:opacity-50"
        >
          <Trash2 className="h-3 w-3" />
          {simBusy ? t("清理中…", "Cleaning…") : t("清理演示数据", "Clear Demo")}
        </button>
      </div>
    );
  }

  const nextStage: OnboardingStage = !agentActive
    ? "connect"
    : !hasConsumedDispatch
      ? "simulate"
      : !teamJoined
        ? "invite"
        : "graduate";

  const stepBtnCls = (done: boolean, isNext: boolean) =>
    `inline-flex items-center gap-1.5 rounded-btn border px-2 py-0.5 font-medium transition-colors disabled:opacity-50 ${
      done
        ? "border-done/30 bg-done-soft/55 text-done"
        : isNext
          ? "border-ink bg-ink text-ink-fg hover:bg-ink-hover"
          : "border-transparent text-ink-2 hover:border-rule hover:bg-paper hover:text-ink"
    }`;

  return (
    <div
      data-testid="onboarding-checklist-bar"
      className="flex flex-wrap items-center gap-1.5 border-b border-rule bg-surface px-4 py-1.5 text-caption"
    >
      <div className="flex items-center gap-1.5 pr-2 text-ink-2">
        <Compass className="h-3.5 w-3.5 text-accent" />
        <span className="font-medium text-ink">{t("上手引导", "Quickstart")}</span>
        <span className="font-mono text-ink-3 tabular-nums">
          {doneCount}/{totalSteps}
        </span>
      </div>

      <span aria-hidden className="h-3.5 w-px bg-rule" />

      <button
        type="button"
        onClick={() => onOpenStage("connect")}
        className={stepBtnCls(agentActive, nextStage === "connect")}
      >
        {agentActive ? <Check className="h-3 w-3" /> : <Plug className="h-3 w-3" />}
        <span>
          {agentActive
            ? t("已连接 · 首次协作", "Connected · First task")
            : agentRegistered
              ? t("1. 激活个人 AI", "1. Activate AI")
              : t("1. 接入与首次协作", "1. Connect & collaborate")}
        </span>
      </button>

      {showFullJourney && (
        <>
          <button
            type="button"
            disabled={simBusy}
            onClick={() => onOpenStage("simulate")}
            data-testid="onboarding-simulate-btn"
            className={stepBtnCls(hasConsumedDispatch, nextStage === "simulate")}
          >
            {hasConsumedDispatch ? (
              <Check className="h-3 w-3" />
            ) : (
              <Compass className="h-3 w-3" />
            )}
            <span>
              {simBusy
                ? t("生成演练中…", "Starting…")
                : hasConsumedDispatch
                  ? t("演示已读取", "Demo read")
                  : hasSimulatedDrill
                    ? t("2. 继续交接演练", "2. Continue Drill")
                    : t("2. 模拟跨人交接", "2. Try Handoff")}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onOpenStage("invite")}
            data-testid="onboarding-invite-btn"
            className={stepBtnCls(teamJoined, nextStage === "invite")}
          >
            {teamJoined ? (
              <Check className="h-3 w-3" />
            ) : (
              <UserPlus className="h-3 w-3" />
            )}
            <span>
              {teamJoined
                ? t(`${realMemberCount} 位成员`, `${realMemberCount} Members`)
                : t("3. 邀请队友", "3. Invite Team")}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onOpenStage("graduate")}
            data-testid="onboarding-graduate-btn"
            className={stepBtnCls(hasFormalProject, nextStage === "graduate")}
          >
            {hasFormalProject ? (
              <Check className="h-3 w-3" />
            ) : (
              <FolderPlus className="h-3 w-3" />
            )}
            <span>
              {hasFormalProject
                ? t("已建正式项目", "Project Ready")
                : t("4. 建正式项目", "4. New Project")}
            </span>
          </button>
        </>
      )}

      <div className="ml-auto flex items-center gap-1.5">
        {hasSimulatedDrill && (
          <button
            type="button"
            disabled={simBusy}
            onClick={onClearSimulation}
            data-testid="onboarding-clear-sim-btn"
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2 py-0.5 text-ink-2 transition-colors hover:border-rule-strong hover:text-ink disabled:opacity-50"
          >
            <Trash2 className="h-3 w-3" />
            {t("清理演示", "Clear Demo")}
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          title={t("隐藏引导条", "Hide quickstart strip")}
          aria-label={t("隐藏引导条", "Hide quickstart strip")}
          className="rounded-btn p-1 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

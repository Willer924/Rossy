import { Check, FolderPlus, Plug, Sparkles, Trash2, UserPlus, X } from "lucide-react";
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
  const agentActive = myAgents.some((a) => Boolean(a.lastHeartbeatAt));
  const agentRegistered = myAgents.length > 0;
  const hasSimulatedDrill = snapshot.nodes.some((n) => n.id.startsWith("node_sim_"));
  const hasConsumedDispatch = (snapshot.agentDispatches ?? []).some(
    (d) => d.status === "consumed_by_agent",
  );
  const realMemberCount = snapshot.members.filter((m) => !m.id.startsWith("m_sim_")).length;
  const teamJoined = realMemberCount >= 2;
  const hasFormalProject = projects.some((p) => !isStarterProjectName(p.name));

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
            {t(
              "当前项目包含单人演练数据（演示队友 · 小林），同意推送后可在个人 Agent 实测零复制直读",
              "Demo handoff drill is active in this project. Approve the handoff to test zero-copy direct read in your personal Agent.",
            )}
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
            {simBusy ? t("清理中…", "Cleaning…") : t("一键清理演示数据", "Clear Demo Data")}
          </button>
        </div>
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

  return (
    <div
      data-testid="onboarding-checklist-bar"
      className="flex flex-wrap items-center gap-2 border-b border-rule bg-surface/95 px-4 py-2 text-caption"
    >
      <div className="flex items-center gap-1.5 pr-1 font-medium text-ink">
        <Sparkles className="h-3.5 w-3.5 text-accent" />
        <span>{t("快速上手", "Quickstart")}</span>
        <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-ink-2">
          {doneCount}/{totalSteps}
        </span>
      </div>

      <button
        type="button"
        onClick={() => onOpenStage("connect")}
        className={`inline-flex items-center gap-1.5 rounded-btn border px-2.5 py-1 font-medium transition-colors ${
          agentActive
            ? "border-done/35 bg-done-soft/60 text-done"
            : nextStage === "connect"
              ? "border-ink bg-ink text-ink-fg shadow-card hover:bg-ink-hover"
              : "border-rule bg-paper text-ink-2 hover:bg-sunken hover:text-ink"
        }`}
      >
        {agentActive ? <Check className="h-3.5 w-3.5" /> : <Plug className="h-3.5 w-3.5" />}
        <span>
          {agentActive
            ? t("个人 AI 已连通", "Personal AI Connected")
            : agentRegistered
              ? t("1. 激活个人 AI", "1. Activate Personal AI")
              : t("1. 30 秒接入个人 AI", "1. Connect Personal AI (30s)")}
        </span>
      </button>

      {showFullJourney && (
        <>
          <button
            type="button"
            disabled={simBusy}
            onClick={() => onOpenStage("simulate")}
            data-testid="onboarding-simulate-btn"
            className={`inline-flex items-center gap-1.5 rounded-btn border px-2.5 py-1 font-medium transition-colors disabled:opacity-50 ${
              hasConsumedDispatch
                ? "border-done/35 bg-done-soft/60 text-done"
                : nextStage === "simulate"
                  ? "border-ink bg-ink text-ink-fg shadow-card hover:bg-ink-hover"
                  : "border-rule bg-paper text-ink-2 hover:bg-sunken hover:text-ink"
            }`}
          >
            {hasConsumedDispatch ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            <span>
              {simBusy
                ? t("生成演示中…", "Starting demo…")
                : hasConsumedDispatch
                  ? t("已体验模拟交接", "Handoff Tested")
                  : hasSimulatedDrill
                    ? t("2. 继续模拟交接", "2. Continue Handoff Drill")
                    : t("2. 体验模拟队友交接", "2. Try Teammate Handoff")}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onOpenStage("invite")}
            data-testid="onboarding-invite-btn"
            className={`inline-flex items-center gap-1.5 rounded-btn border px-2.5 py-1 font-medium transition-colors ${
              teamJoined
                ? "border-done/35 bg-done-soft/60 text-done"
                : nextStage === "invite"
                  ? "border-ink bg-ink text-ink-fg shadow-card hover:bg-ink-hover"
                  : "border-rule bg-paper text-ink hover:bg-sunken"
            }`}
          >
            {teamJoined ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <UserPlus className="h-3.5 w-3.5" />
            )}
            <span>
              {teamJoined
                ? t(`已有 ${realMemberCount} 位成员`, `${realMemberCount} Members Joined`)
                : t("3. 邀请队友（可选）", "3. Invite Teammates (Optional)")}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onOpenStage("graduate")}
            data-testid="onboarding-graduate-btn"
            className={`inline-flex items-center gap-1.5 rounded-btn border px-2.5 py-1 font-medium transition-colors ${
              hasFormalProject
                ? "border-done/35 bg-done-soft/60 text-done"
                : nextStage === "graduate"
                  ? "border-ink bg-ink text-ink-fg shadow-card hover:bg-ink-hover"
                  : "border-rule bg-paper text-ink hover:bg-sunken"
            }`}
          >
            {hasFormalProject ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <FolderPlus className="h-3.5 w-3.5" />
            )}
            <span>
              {hasFormalProject
                ? t("已建正式项目", "Project Created")
                : t("4. 新建正式项目", "4. Create Real Project")}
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
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-1 text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
          >
            <Trash2 className="h-3 w-3" />
            {t("清理演示", "Clear Demo")}
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          title={t("隐藏新手引导条（随时可在设置页重新演练）", "Hide quickstart bar (reopen anytime in Settings)")}
          aria-label={t("隐藏新手引导条", "Hide quickstart bar")}
          className="rounded-btn p-1 text-ink-3 hover:bg-sunken hover:text-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

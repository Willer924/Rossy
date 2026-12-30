import { firstCollaboration } from "../utils/firstCollaboration";
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Compass,
  Copy,
  FileText,
  FolderPlus,
  GitBranch,
  Link2,
  Loader2,
  Trash2,
  User,
  UserPlus,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { rossyApi } from "../api";
import { isStarterProjectName, useI18n } from "../i18n";
import type {
  Project,
  ProjectSnapshot,
  ProjectTrack,
  SavedAccountProfile,
  WorkspaceInvite,
} from "../types";
import { AgentConnectFlow } from "./AgentConnectWizard";

export type OnboardingStage = "connect" | "simulate" | "invite" | "graduate";

const JOURNEY_STEPS: Array<{ id: OnboardingStage; num: number; zh: string; en: string }> = [
  { id: "connect", num: 1, zh: "接入 AI", en: "Connect AI" },
  { id: "simulate", num: 2, zh: "模拟交接", en: "Demo Handoff" },
  { id: "invite", num: 3, zh: "邀请队友", en: "Invite Team" },
  { id: "graduate", num: 4, zh: "正式项目", en: "Real Project" },
];

async function copyClipboardText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export interface OnboardingSpotlightModalProps {
  open: boolean;
  stage: OnboardingStage;
  welcomeMode: boolean;
  showFullJourney: boolean;
  snapshot: ProjectSnapshot | null;
  projects: Project[];
  activeProfile: SavedAccountProfile;
  simBusy?: boolean;
  onChangeStage: (stage: OnboardingStage) => void;
  onClose: () => void;
  onFinishOnboarding: () => void;
  onDisplayNameUpdated?: (displayName: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
  onStartSimulation: () => Promise<void> | void;
  onOpenFullSettings: () => void;
  onGraduateCreateProject: (input: {
    name: string;
    description: string;
    defaultTrack: ProjectTrack;
    starterProjectId?: string;
    starterCleanupAction: "archive" | "delete" | "keep";
  }) => Promise<boolean>;
}

/**
 * Unified frosted-glass spotlight onboarding flow:
 * 1. Connect personal AI (+ optional nickname)
 * 2. Launch 30-second simulated teammate handoff drill (unobstructed live canvas mission card)
 * 3. Optional 1-click invite link/code for teammates
 * 4. Graduate & create first formal project while hiding (or deleting) the starter sandbox
 */
export function OnboardingSpotlightModal({
  open,
  stage,
  welcomeMode,
  showFullJourney,
  snapshot,
  projects,
  activeProfile,
  simBusy = false,
  onChangeStage,
  onClose,
  onFinishOnboarding,
  onDisplayNameUpdated,
  onRefresh,
  onToast,
  onStartSimulation,
  onOpenFullSettings,
  onGraduateCreateProject,
}: OnboardingSpotlightModalProps) {
  const { t, trError } = useI18n();
  const [nameDraft, setNameDraft] = useState(activeProfile.displayName);
  const [savingName, setSavingName] = useState(false);

  // Stage 3: Invite state
  const [inviteLoading, setInviteLoading] = useState(false);
  const [activeInvite, setActiveInvite] = useState<WorkspaceInvite | null>(null);
  const [inviteCopiedKind, setInviteCopiedKind] = useState<"link" | "code" | null>(null);

  // Stage 4: Graduate & New Formal Project state
  const [projName, setProjName] = useState("");
  const [projDesc, setProjDesc] = useState("");
  const [projTrack, setProjTrack] = useState<ProjectTrack>("engineering");
  const [cleanStarter, setCleanStarter] = useState(true);
  const [starterAction, setStarterAction] = useState<"archive" | "delete">("archive");
  const [creatingFormal, setCreatingFormal] = useState(false);

  useEffect(() => {
    if (open) {
      setNameDraft(activeProfile.displayName);
    }
  }, [open, activeProfile.displayName]);

  // Fetch existing active workspace invite when entering Stage 3
  useEffect(() => {
    if (!open || stage !== "invite") return;
    let cancelled = false;
    setInviteLoading(true);
    rossyApi
      .getWorkspaceOverview()
      .then((res) => {
        if (cancelled) return;
        const valid = (res.invites ?? []).find(
          (inv) =>
            !inv.revokedAt &&
            inv.usedCount < inv.maxUses &&
            Date.parse(inv.expiresAt) > Date.now(),
        );
        setActiveInvite(valid ?? null);
      })
      .catch(() => {
        // Non-fatal: user can still click generate or skip
      })
      .finally(() => {
        if (!cancelled) setInviteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, stage]);

  // Reset graduation draft cleanly when entering Stage 4
  useEffect(() => {
    if (!open || stage !== "graduate") return;
    setCleanStarter(true);
    setStarterAction("archive");
  }, [open, stage]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const isAnyAgentActive = Boolean(
    snapshot?.agents.some(
      (a) =>
        a.ownerMemberId === activeProfile.memberId &&
        !a.revokedAt &&
        Boolean(a.lastHeartbeatAt),
    ),
  );
  const hasConsumedDispatch = snapshot ? firstCollaboration(snapshot, activeProfile.memberId).demoRead : false;
  const realMemberCount = (snapshot?.members ?? []).filter(
    (m) => !m.id.startsWith("m_sim_"),
  ).length;
  const teamJoined = realMemberCount >= 2;

  const starterProject = useMemo(() => {
    const named = projects.find((p) => isStarterProjectName(p.name));
    if (named) return named;
    if (projects.length === 1 && snapshot?.project.id === projects[0]?.id) {
      return projects[0] ?? null;
    }
    return null;
  }, [projects, snapshot?.project.id]);

  const trimmedDraft = nameDraft.trim();
  const isNameDirty = Boolean(trimmedDraft && trimmedDraft !== activeProfile.displayName);

  async function handleSaveWelcomeName() {
    if (!trimmedDraft || trimmedDraft === activeProfile.displayName) return;
    setSavingName(true);
    try {
      await rossyApi.updateMyProfile({ displayName: trimmedDraft });
      onDisplayNameUpdated?.(trimmedDraft);
      onToast(t(`显示昵称已更新为 ${trimmedDraft}`, `Display name updated to ${trimmedDraft}`));
    } catch (err) {
      onToast(trError(err instanceof Error ? err.message : String(err)));
    } finally {
      setSavingName(false);
    }
  }

  async function ensureActiveInvite(): Promise<WorkspaceInvite | null> {
    if (
      activeInvite &&
      !activeInvite.revokedAt &&
      activeInvite.usedCount < activeInvite.maxUses &&
      Date.parse(activeInvite.expiresAt) > Date.now()
    ) {
      return activeInvite;
    }
    setInviteLoading(true);
    try {
      const res = await rossyApi.createInvite({
        role: "member",
        maxUses: 10,
        expiresInHours: 168,
      });
      setActiveInvite(res.invite);
      return res.invite;
    } catch (err) {
      onToast(
        trError(
          err instanceof Error
            ? err.message
            : t("生成邀请链接失败，请稍后重试", "Failed to generate invite link. Please try again."),
        ),
      );
      return null;
    } finally {
      setInviteLoading(false);
    }
  }

  const serverBase = (activeProfile.serverUrl || window.location.origin).replace(/\/+$/, "");
  const inviteLink = activeInvite
    ? `${serverBase}/?invite=${encodeURIComponent(activeInvite.code)}`
    : "";

  async function handleCopyInvite(kind: "link" | "code") {
    const inv = await ensureActiveInvite();
    if (!inv) return;
    const text =
      kind === "link"
        ? `${serverBase}/?invite=${encodeURIComponent(inv.code)}`
        : inv.code;
    const ok = await copyClipboardText(text);
    if (ok) {
      setInviteCopiedKind(kind);
      setTimeout(() => setInviteCopiedKind(null), 3500);
      onToast(
        kind === "link"
          ? t(
              "已复制专属邀请链接，直接发给队友即可加入当前空间",
              "Invite link copied — share it with teammates to join this workspace.",
            )
          : t(
              "已复制邀请码，队友可在登录页选择用邀请码加入",
              "Invite code copied — teammates can paste it on the sign-in screen.",
            ),
      );
    } else {
      onToast(t("已生成邀请信息，请手动复制下方内容", "Invite created — copy it below."));
    }
  }

  async function handleSubmitGraduate(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = projName.trim();
    if (!cleanName || creatingFormal) return;
    setCreatingFormal(true);
    try {
      const ok = await onGraduateCreateProject({
        name: cleanName,
        description: projDesc.trim(),
        defaultTrack: projTrack,
        starterProjectId: starterProject?.id,
        starterCleanupAction: starterProject && cleanStarter ? starterAction : "keep",
      });
      if (ok) {
        setProjName("");
        setProjDesc("");
      }
    } finally {
      setCreatingFormal(false);
    }
  }

  if (!open) return null;

  const hasFormalProject = projects.some((p) => !isStarterProjectName(p.name));

  const headerMeta: Record<
    OnboardingStage,
    { badge: string; title: string; subtitle: string }
  > = {
    connect: {
      badge: showFullJourney
        ? t("新手引导 · 第 1 步", "Quickstart · Step 1")
        : t("欢迎来到 Rossy", "Welcome to Rossy"),
      title: welcomeMode
        ? t("先接上你的个人 AI，再开启同图协作", "Connect your personal AI first")
        : t("30 秒接入你的个人 AI", "Connect your personal AI in 30s"),
      subtitle: t(
        "Rossy 的核心是让每个人自带顺手的 AI 在同一张画布上接力。只需 30 秒完成一次连接。",
        "Everyone keeps their favorite AI agent on one shared canvas. Connect yours once in 30 seconds.",
      ),
    },
    simulate: {
      badge: t("新手引导 · 第 2 步", "Quickstart · Step 2"),
      title: t("30 秒体验模拟队友交接与 AI 建图", "Try a 30s simulated teammate handoff"),
      subtitle: t(
        "不用等真队友上线，先和虚拟队友 小林 实景跑通 Rossy 最核心的两项能力。",
        "No need to wait for a teammate — experience zero-copy handoff & AI draft nodes right now.",
      ),
    },
    invite: {
      badge: t("新手引导 · 第 3 步（可选）", "Quickstart · Step 3 (Optional)"),
      title: t("邀请第一位队友同图协作", "Invite your first teammate"),
      subtitle: t(
        "把邀请链接发给同事，对方接上自己的 AI 后即可与你零复制交接；也可以先跳过独自使用。",
        "Share an invite link so teammates connect their own AI too — or skip for now and explore solo.",
      ),
    },
    graduate: {
      badge: t("新手引导完成 · 最后一步", "Quickstart Complete · Final Step"),
      title: t("创建你的第一个正式项目", "Create your first real project"),
      subtitle: t(
        "快速上手项目与演示队友仅用于熟悉流程。现在建一个真实项目，我们帮你把新手沙盒收拾干净。",
        "The quickstart sandbox is just for practice. Spin up a real project and we will tidy up the demo.",
      ),
    },
  };

  const currentMeta = headerMeta[stage];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-backdrop p-4 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget && !welcomeMode) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={currentMeta.title}
        data-testid="agent-connect-modal"
        data-onboarding-stage={stage}
        className="rossy-fade-up relative flex max-h-[90vh] w-full max-w-[652px] flex-col overflow-hidden rounded-modal border border-rule-strong bg-surface shadow-modal"
      >
        {/* Header with unified 4-stage journey stepper */}
        <div className="border-b border-rule px-6 py-4">
          {showFullJourney && (
            <div
              data-testid="onboarding-stepper"
              className="mb-3 flex flex-wrap items-center gap-1.5"
            >
              {JOURNEY_STEPS.map((s, idx) => {
                const isCurrent = s.id === stage;
                const isDone =
                  (s.id === "connect" && isAnyAgentActive) ||
                  (s.id === "simulate" && hasConsumedDispatch) ||
                  (s.id === "invite" && (teamJoined || Boolean(inviteCopiedKind))) ||
                  (s.id === "graduate" && hasFormalProject);
                return (
                  <div key={s.id} className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid={`onboarding-step-${s.id}`}
                      onClick={() => onChangeStage(s.id)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-caption font-medium transition-colors ${
                        isCurrent
                          ? "border-ink bg-ink text-ink-fg shadow-card"
                          : isDone
                            ? "border-done/35 bg-done-soft/60 text-done hover:bg-done-soft"
                            : "border-rule bg-paper text-ink-2 hover:border-rule-strong hover:text-ink"
                      }`}
                    >
                      <span
                        className={`flex h-4 w-4 items-center justify-center rounded-full font-mono text-caption ${
                          isCurrent
                            ? "bg-surface/20 text-ink-fg"
                            : isDone
                              ? "bg-done text-surface"
                              : "bg-sunken text-ink-3"
                        }`}
                      >
                        {isDone && !isCurrent ? <Check className="h-2.5 w-2.5" /> : s.num}
                      </span>
                      <span>{t(s.zh, s.en)}</span>
                    </button>
                    {idx < JOURNEY_STEPS.length - 1 && (
                      <ChevronRight className="h-3.5 w-3.5 text-ink-3" />
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              {!showFullJourney && (
                <div className="mb-1.5 inline-flex items-center gap-1 rounded-tag bg-accent-soft px-2 py-0.5 text-caption font-medium text-accent">
                  <Compass className="h-3 w-3" />
                  <span>{currentMeta.badge}</span>
                </div>
              )}
              <h2 className="text-title font-semibold tracking-tight text-ink">
                {currentMeta.title}
              </h2>
              <p className="mt-0.5 text-caption text-ink-2">{currentMeta.subtitle}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="shrink-0 rounded-btn p-1.5 text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Stage Body */}
        <div className="space-y-4 overflow-y-auto px-6 py-5">
          {stage === "connect" && (
            <>
              {welcomeMode && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSaveWelcomeName();
                  }}
                  className="flex flex-wrap items-center justify-between gap-2.5 rounded-card border border-rule bg-paper px-3.5 py-2.5 text-caption"
                >
                  <label
                    htmlFor="rossy-welcome-display-name"
                    className="inline-flex shrink-0 items-center gap-1.5 font-medium text-ink-2"
                  >
                    <User className="h-3.5 w-3.5 text-ink-3" />
                    <span>{t("怎么称呼你？", "Your name")}</span>
                  </label>
                  <div className="flex min-w-[200px] flex-1 items-center gap-2">
                    <input
                      id="rossy-welcome-display-name"
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                      maxLength={48}
                      placeholder={t("例如：林晨（可稍后在设置中修改）", "e.g., Alex (editable anytime in Settings)")}
                      className="h-8 flex-1 rounded-btn border border-rule-strong bg-surface px-2.5 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                    />
                    {isNameDirty && (
                      <button
                        type="submit"
                        disabled={savingName}
                        className="h-8 shrink-0 rounded-btn bg-ink px-3 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                      >
                        {savingName ? t("保存中…", "Saving…") : t("保存", "Save")}
                      </button>
                    )}
                  </div>
                </form>
              )}

              <AgentConnectFlow
                snapshot={snapshot}
                activeProfile={activeProfile}
                onRefresh={onRefresh}
                onToast={onToast}
                onConnectedContinue={() => {
                  if (showFullJourney) {
                    onChangeStage("simulate");
                  } else {
                    onFinishOnboarding();
                  }
                }}
                connectedCtaLabel={
                  showFullJourney
                    ? t("下一步：体验模拟队友交接", "Next: Try Simulated Handoff")
                    : t("进入画布开始协作", "Open Canvas")
                }
                onRunSimulation={
                  showFullJourney
                    ? () => onChangeStage("simulate")
                    : undefined
                }
                onCloseModal={onClose}
                simBusy={simBusy}
                variant="modal"
              />
            </>
          )}

          {stage === "simulate" && (
            <div data-testid="onboarding-simulate-stage" className="space-y-4">
              {isAnyAgentActive ? (
                <div className="flex items-center gap-2.5 rounded-card border border-done/35 bg-done-soft/55 px-4 py-2.5 text-caption text-done">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span className="font-medium">
                    {t(
                      "你的个人 AI 已就绪！马上可以亲眼看到文档免复制自动直达你的 AI。",
                      "Your personal AI is connected! Watch a teammate spec stream straight into it with zero copy-paste.",
                    )}
                  </span>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-rule bg-paper px-4 py-2.5 text-caption text-ink-2">
                  <span>
                    {t(
                      "暂未检测到已连通的个人 AI，你依然可以先预览画布交接与 AI 建图体验。",
                      "No active personal AI detected yet — you can still preview the canvas handoff & draft-node flow.",
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => onChangeStage("connect")}
                    className="font-medium text-ink underline decoration-rule-strong decoration-dashed underline-offset-4"
                  >
                    {t("返回接入 AI", "Back to Connect AI")}
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2 rounded-card border border-rule bg-paper p-4">
                  <div className="flex items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-btn border border-rule bg-surface text-accent shadow-card">
                      <FileText className="h-4 w-4" />
                    </span>
                    <div className="text-body font-semibold text-ink">
                      {t("1. 零复制文档直读", "1. Zero-Copy Spec Read")}
                    </div>
                  </div>
                  <p className="text-caption leading-relaxed text-ink-2">
                    {t(
                      "虚拟队友 小林 刚交接了一份登录错误码规范文档。点一下同意推送，再回到你的个人 AI 发一句任意消息，它会自动直读全文。",
                      "A simulated teammate sends you an API handoff spec. Click Approve once, send any message in your AI, and watch it read the spec directly.",
                    )}
                  </p>
                </div>

                <div className="space-y-2 rounded-card border border-rule bg-paper p-4">
                  <div className="flex items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-btn border border-rule bg-surface text-accent shadow-card">
                      <GitBranch className="h-4 w-4" />
                    </span>
                    <div className="text-body font-semibold text-ink">
                      {t("2. AI 直接画图，人来拍板", "2. AI Drafts, You Confirm")}
                    </div>
                  </div>
                  <p className="text-caption leading-relaxed text-ink-2">
                    {t(
                      "AI 顺手在画布生成了一张虚线预览节点。你在画布上直接点一下 确认落图（或忽略），即可决定是否正式落图。",
                      "The agent proposes a dashed preview node on the canvas. Click Confirm (or Ignore) directly on the canvas to accept it.",
                    )}
                  </p>
                </div>
              </div>

              <div className="rounded-card border border-rule bg-paper/60 px-4 py-3 text-caption text-ink-2">
                {t(
                  "点击开始后，弹窗会暂时收起不遮挡画布，左下角会出现一张小任务卡陪你走完这 2 步；完成后会自动弹出下一步（演练数据稍后一键清空，绝不污染正式项目）。",
                  "Starting minimizes this dialog so your canvas stays clear, with a floating bottom-left mission card guiding both steps. Demo data cleans up in one click.",
                )}
              </div>

              <button
                type="button"
                data-testid="onboarding-start-sim-btn"
                disabled={simBusy}
                onClick={() => void onStartSimulation()}
                className="group flex h-11 w-full items-center justify-center gap-2 rounded-btn bg-ink px-5 text-body font-semibold text-ink-fg shadow-card transition-all hover:bg-ink-hover active:scale-[0.99] disabled:opacity-50"
              >
                {simBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>{t("正在生成模拟交接场景…", "Preparing simulated handoff…")}</span>
                  </>
                ) : (
                  <>
                    <Compass className="h-4 w-4" />
                    <span>{t("开始 30 秒模拟队友交接体验", "Start 30s Simulated Handoff")}</span>
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </>
                )}
              </button>
            </div>
          )}

          {stage === "invite" && (
            <div data-testid="onboarding-invite-stage" className="space-y-4">
              {teamJoined ? (
                <div className="flex items-center gap-2.5 rounded-card border border-done/35 bg-done-soft/55 px-4 py-3 text-body font-medium text-done">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>
                    {t(
                      `当前空间已有 ${realMemberCount} 位成员，你也可以继续复制链接邀请更多队友。`,
                      `Your workspace already has ${realMemberCount} members. Copy the link below to invite more.`,
                    )}
                  </span>
                </div>
              ) : (
                <div className="rounded-card border border-rule bg-paper p-4 text-caption leading-relaxed text-ink-2">
                  <div className="flex items-center gap-2 text-body font-semibold text-ink">
                    <UserPlus className="h-4 w-4 text-accent" />
                    <span>
                      {t(
                        "每位队友继续用自己顺手的 AI（Antigravity / Codex / WorkBuddy / Claude Code）",
                        "Each teammate brings their own AI (Antigravity / Codex / WorkBuddy / Claude Code)",
                      )}
                    </span>
                  </div>
                  <p className="mt-1.5">
                    {t(
                      "队友点开邀请链接注册后即可直接进入你的工作空间；如果你现在想先独自整理项目，直接点下方跳过即可，随时可在左侧 成员与权限 页邀请。",
                      "Teammates join your workspace directly via this link. Want to set up solo first? Skip below and invite anytime from Members.",
                    )}
                  </p>
                </div>
              )}

              <div className="space-y-3 rounded-card border border-rule-strong bg-paper p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                  <span className="font-semibold text-ink">
                    {t("工作空间专属邀请链接", "Workspace Invite Link")}
                  </span>
                  <span className="text-ink-3">
                    {t("默认普通成员权限 · 7 天内有效 · 可邀请 10 人", "Member role · Valid 7 days · Up to 10 uses")}
                  </span>
                </div>

                {activeInvite ? (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2 rounded-btn border border-rule bg-surface px-3 py-2 font-mono text-caption text-ink">
                      <Link2 className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                      <span className="min-w-0 flex-1 truncate">{inviteLink}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid="onboarding-copy-invite-link-btn"
                        disabled={inviteLoading}
                        onClick={() => void handleCopyInvite("link")}
                        className={`inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-btn px-4 text-body font-semibold shadow-card transition-colors ${
                          inviteCopiedKind === "link"
                            ? "bg-done text-surface"
                            : "bg-ink text-ink-fg hover:bg-ink-hover"
                        }`}
                      >
                        {inviteCopiedKind === "link" ? (
                          <>
                            <Check className="h-4 w-4" />
                            <span>{t("已复制邀请链接！发给队友即可", "Invite link copied!")}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-4 w-4" />
                            <span>{t("复制邀请链接", "Copy Invite Link")}</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        data-testid="onboarding-copy-invite-code-btn"
                        disabled={inviteLoading}
                        onClick={() => void handleCopyInvite("code")}
                        className="inline-flex h-10 items-center gap-1.5 rounded-btn border border-rule-strong bg-surface px-3.5 text-caption font-medium text-ink hover:bg-sunken"
                      >
                        {inviteCopiedKind === "code" ? (
                          <Check className="h-3.5 w-3.5 text-done" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 text-ink-2" />
                        )}
                        <span className="font-mono">{activeInvite.code}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid="onboarding-generate-invite-btn"
                    disabled={inviteLoading}
                    onClick={() => void handleCopyInvite("link")}
                    className="group flex h-[44px] w-full items-center justify-center gap-2 rounded-btn bg-ink px-4 text-body font-semibold text-ink-fg shadow-card transition-all hover:bg-ink-hover disabled:opacity-50"
                  >
                    {inviteLoading ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>{t("正在生成专属邀请链接…", "Generating invite link…")}</span>
                      </>
                    ) : (
                      <>
                        <Link2 className="h-4 w-4" />
                        <span>{t("一键生成并复制邀请链接", "Generate & Copy Invite Link")}</span>
                        <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          )}

          {stage === "graduate" && (
            <form
              id="rossy-graduate-project-form"
              data-testid="onboarding-graduate-stage"
              onSubmit={(e) => void handleSubmitGraduate(e)}
              className="space-y-4"
            >
              <div className="space-y-3 rounded-card border border-rule bg-paper p-4">
                <div>
                  <label
                    htmlFor="rossy-graduate-project-name"
                    className="mb-1.5 block text-caption font-semibold text-ink"
                  >
                    {t("正式项目名称", "Project Name")}
                  </label>
                  <input
                    id="rossy-graduate-project-name"
                    data-testid="graduate-project-name-input"
                    autoFocus
                    value={projName}
                    onChange={(e) => setProjName(e.target.value)}
                    placeholder={t(
                      "例如：登录模块重构 / 夏季活动上线计划",
                      "e.g., Payment Checkout v2 / Q2 Launch",
                    )}
                    className="h-10 w-full rounded-btn border border-rule-strong bg-surface px-3 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                  />
                </div>

                <div>
                  <label
                    htmlFor="rossy-graduate-project-desc"
                    className="mb-1.5 block text-caption font-medium text-ink-2"
                  >
                    {t("项目简介（可选）", "Description (optional)")}
                  </label>
                  <input
                    id="rossy-graduate-project-desc"
                    value={projDesc}
                    onChange={(e) => setProjDesc(e.target.value)}
                    placeholder={t("一句话描述这个项目的协作目标", "One-line goal for this project")}
                    className="h-9 w-full rounded-btn border border-rule bg-surface px-3 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <span className="text-caption font-medium text-ink-2">
                    {t("默认任务类型", "Default Track")}
                  </span>
                  <div className="inline-flex items-center rounded-btn border border-rule bg-surface p-0.5 text-caption">
                    <button
                      type="button"
                      onClick={() => setProjTrack("engineering")}
                      className={`rounded-tag px-2.5 py-1 font-medium transition-colors ${
                        projTrack === "engineering"
                          ? "bg-ink text-ink-fg"
                          : "text-ink-2 hover:text-ink"
                      }`}
                    >
                      {t("研发协同", "Engineering")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setProjTrack("general")}
                      className={`rounded-tag px-2.5 py-1 font-medium transition-colors ${
                        projTrack === "general"
                          ? "bg-ink text-ink-fg"
                          : "text-ink-2 hover:text-ink"
                      }`}
                    >
                      {t("产品 / 运营 / 通用", "Product / General")}
                    </button>
                  </div>
                </div>
              </div>

              {starterProject && (
                <div
                  data-testid="graduate-starter-cleanup-box"
                  className="space-y-2.5 rounded-card border border-rule-strong bg-paper/90 p-4 text-caption"
                >
                  <label className="flex cursor-pointer items-center gap-2 font-semibold text-ink">
                    <input
                      type="checkbox"
                      checked={cleanStarter}
                      onChange={(e) => setCleanStarter(e.target.checked)}
                      className="h-4 w-4 rounded accent-ink"
                    />
                    <span>
                      {t("创建后同步整理 ", "Clean up ")}
                      <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-medium text-ink">
                        {starterProject.name}
                      </span>
                      {t(" 并清理演示队友数据", " and remove demo data")}
                    </span>
                  </label>

                  {cleanStarter && (
                    <div className="grid grid-cols-1 gap-2 pl-6 sm:grid-cols-2">
                      <button
                        type="button"
                        data-testid="starter-cleanup-archive"
                        aria-pressed={starterAction === "archive"}
                        onClick={() => setStarterAction("archive")}
                        className={`flex items-start gap-2 rounded-btn border p-2.5 text-left transition-colors ${
                          starterAction === "archive"
                            ? "border-ink bg-surface shadow-card"
                            : "border-rule bg-surface/50 text-ink-2 hover:border-rule-strong"
                        }`}
                      >
                        <Archive className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                        <div className="min-w-0">
                          <div className="font-semibold text-ink">
                            {t("隐藏并归档（推荐）", "Hide & Archive (Recommended)")}
                          </div>
                          <div className="mt-0.5 text-ink-3">
                            {t(
                              "从侧边栏隐藏，日后可在设置中恢复或彻底删除",
                              "Hides from sidebar — restore or delete anytime in Settings",
                            )}
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        data-testid="starter-cleanup-delete"
                        aria-pressed={starterAction === "delete"}
                        onClick={() => setStarterAction("delete")}
                        className={`flex items-start gap-2 rounded-btn border p-2.5 text-left transition-colors ${
                          starterAction === "delete"
                            ? "border-ink bg-surface shadow-card"
                            : "border-rule bg-surface/50 text-ink-2 hover:border-rule-strong"
                        }`}
                      >
                        <Trash2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-collide" />
                        <div className="min-w-0">
                          <div className="font-semibold text-ink">{t("彻底删除", "Delete Permanently")}</div>
                          <div className="mt-0.5 text-ink-3">
                            {t(
                              "永久清除快速上手项目及全部示例节点，空间零残留",
                              "Permanently removes the quickstart project and sample nodes",
                            )}
                          </div>
                        </div>
                      </button>
                    </div>
                  )}
                </div>
              )}

              <button
                type="submit"
                data-testid="graduate-create-project-btn"
                disabled={!projName.trim() || creatingFormal}
                className="group flex h-11 w-full items-center justify-center gap-2 rounded-btn bg-ink px-5 text-body font-semibold text-ink-fg shadow-card transition-all hover:bg-ink-hover active:scale-[0.99] disabled:opacity-50"
              >
                {creatingFormal ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>{t("正在创建正式项目…", "Creating project…")}</span>
                  </>
                ) : (
                  <>
                    <FolderPlus className="h-4 w-4" />
                    <span>
                      {starterProject && cleanStarter
                        ? starterAction === "archive"
                          ? t("创建正式项目并隐藏快速上手项目", "Create Project & Archive Sandbox")
                          : t("创建正式项目并删除快速上手项目", "Create Project & Delete Sandbox")
                        : t("创建正式项目并开始协作", "Create Project & Start")}
                    </span>
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </>
                )}
              </button>
            </form>
          )}
        </div>

        {/* Footer navigation */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule bg-paper px-6 py-3 text-caption">
          {stage === "connect" ? (
            <>
              <button
                type="button"
                data-testid="wizard-open-full-settings"
                onClick={() => {
                  onClose();
                  onOpenFullSettings();
                }}
                className="inline-flex items-center gap-0.5 text-ink-3 transition-colors hover:text-ink"
              >
                <span>{t("使用 Cursor / 手动配置或管理全部 Agent", "Cursor / manual config or manage all agents")}</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>

              {isAnyAgentActive ? (
                <button
                  type="button"
                  data-testid="wizard-footer-next-btn"
                  onClick={() => {
                    if (showFullJourney) {
                      onChangeStage("simulate");
                    } else {
                      onFinishOnboarding();
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3.5 py-1.5 font-semibold text-ink-fg shadow-card transition-colors hover:bg-ink-hover"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>
                    {showFullJourney ? t("下一步：模拟交接", "Next: Live Handoff") : t("进入画布开始协作", "Open Canvas")}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="wizard-skip-welcome-btn"
                  onClick={onClose}
                  className="font-medium text-ink-2 underline decoration-rule-strong decoration-dashed underline-offset-4 transition-colors hover:text-ink"
                >
                  {t("稍后再接入，先浏览画布", "Connect later, explore canvas")}
                </button>
              )}
            </>
          ) : stage === "simulate" ? (
            <>
              <button
                type="button"
                onClick={() => onChangeStage("connect")}
                className="inline-flex items-center gap-1 text-ink-2 hover:text-ink"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{t("返回接入 AI", "Back to Connect AI")}</span>
              </button>
              <button
                type="button"
                data-testid="onboarding-skip-sim-btn"
                onClick={() => onChangeStage("invite")}
                className="inline-flex items-center gap-1 font-medium text-ink-2 underline decoration-rule-strong decoration-dashed underline-offset-4 hover:text-ink"
              >
                <span>{t("跳过模拟体验，下一步邀请队友", "Skip drill, invite teammates")}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </>
          ) : stage === "invite" ? (
            <>
              <button
                type="button"
                onClick={() => onChangeStage("simulate")}
                className="inline-flex items-center gap-1 text-ink-2 hover:text-ink"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{t("返回模拟交接", "Back to Handoff Drill")}</span>
              </button>
              <button
                type="button"
                data-testid="onboarding-invite-next-btn"
                onClick={() => onChangeStage("graduate")}
                className={`inline-flex items-center gap-1.5 rounded-btn px-3.5 py-1.5 font-semibold transition-colors ${
                  inviteCopiedKind || teamJoined
                    ? "bg-ink text-ink-fg shadow-card hover:bg-ink-hover"
                    : "border border-rule-strong bg-surface text-ink hover:bg-sunken"
                }`}
              >
                <span>
                  {inviteCopiedKind || teamJoined
                    ? t("下一步：创建我的正式项目", "Next: Create Real Project")
                    : t("暂时跳过，先自己用", "Skip for now")}
                </span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onChangeStage("invite")}
                className="inline-flex items-center gap-1 text-ink-2 hover:text-ink"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{t("返回邀请队友", "Back to Invite")}</span>
              </button>
              <button
                type="button"
                data-testid="onboarding-stay-starter-btn"
                onClick={onFinishOnboarding}
                className="font-medium text-ink-2 underline decoration-rule-strong decoration-dashed underline-offset-4 hover:text-ink"
              >
                {t("暂不新建，留在当前项目", "Stay in current project")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Unobstructed floating mission card shown on the live canvas during Stage 2B
 * so newcomers can interactively click Consent + Confirm AI Draft Node and
 * seamlessly advance to Stage 3 (Invite) when finished.
 */
export function SimulationMissionCard({
  snapshot,
  currentMemberId,
  onContinueToInvite,
  onDismiss,
  onFocusNode,
  onApproveDispatch,
  approvingDispatchId,
}: {
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  onContinueToInvite: () => void;
  onDismiss: () => void;
  onFocusNode: (nodeId: string) => void;
  onApproveDispatch: (dispatchId: string) => void;
  approvingDispatchId: string | null;
}) {
  const { t } = useI18n();
  const simDispatches = (snapshot.agentDispatches ?? []).filter(
    (d) =>
      d.recipientMemberId === currentMemberId &&
      (d.senderMemberId.startsWith("m_sim_") || d.sourceNodeId.startsWith("node_sim_")),
  );
  const latestSimDispatch = simDispatches[0];
  const docApproved = Boolean(
    latestSimDispatch &&
      (latestSimDispatch.status === "approved_for_agent" ||
        latestSimDispatch.status === "consumed_by_agent"),
  );
  const docConsumed = Boolean(
    latestSimDispatch && latestSimDispatch.status === "consumed_by_agent",
  );

  const pendingSimChangeSet = (snapshot.pendingGraphChangeSets ?? []).find(
    (cs) =>
      cs.proposedByMemberId.startsWith("m_sim_") ||
      cs.summary.startsWith("演示提案") ||
      cs.summary.toLowerCase().startsWith("demo proposal"),
  );
  const draftResolved = !pendingSimChangeSet;

  const bothDone = docConsumed && draftResolved;
  const anyProgress = docApproved || draftResolved;

  const downstreamSimNode = snapshot.nodes.find((n) =>
    n.id.startsWith("node_sim_down_"),
  );

  return (
    <div
      data-testid="simulation-mission-card"
      className="rossy-fade-up absolute bottom-14 left-3 right-3 z-30 mx-auto max-w-[740px] rounded-card border border-rule-strong bg-surface/95 p-3 shadow-pop backdrop-blur-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-caption">
          <span className="inline-flex items-center gap-1.5 font-semibold text-accent">
            <Compass className="h-3.5 w-3.5 shrink-0" />
            <span>{t("新手引导 · 第 2 步 实景演练", "Quickstart · Step 2 Live Drill")}</span>
          </span>
          {bothDone ? (
            <span className="inline-flex items-center gap-1 font-medium text-done">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {t("全部完成，正在进入下一步…", "All done! Advancing…")}
            </span>
          ) : (
            <span className="hidden text-ink-3 sm:inline">
              {t("随时可点右侧进入邀请步骤", "Continue to invite anytime")}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="sim-mission-continue-btn"
            onClick={onContinueToInvite}
            className={`inline-flex shrink-0 items-center gap-1 rounded-btn px-2.5 py-1 text-caption font-semibold transition-colors ${
              anyProgress || bothDone
                ? "bg-ink text-ink-fg shadow-card hover:bg-ink-hover"
                : "border border-rule-strong bg-surface text-ink hover:bg-sunken"
            }`}
          >
            <span>{anyProgress ? t("体验完成，下一步", "Next Step") : t("跳过，下一步", "Skip")}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onDismiss}
            aria-label={t("收起演练引导卡", "Dismiss drill card")}
            className="rounded-tag p-1 text-ink-3 hover:bg-sunken hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="mt-2 grid grid-cols-1 gap-2 text-caption sm:grid-cols-2">
        {/* Micro-task 1: Approve doc & let AI read */}
        <div
          className={`rounded-btn border px-3 py-2 transition-colors ${
            docConsumed
              ? "border-done/35 bg-done-soft/50"
              : "border-rule bg-paper"
          }`}
        >
          <div className="flex items-start gap-2">
            <span
              className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                docConsumed
                  ? "bg-done text-surface"
                  : docApproved
                    ? "bg-accent text-surface"
                    : "border border-rule-strong bg-surface text-ink-3"
              }`}
            >
              {docConsumed ? (
                <Check className="h-2.5 w-2.5" />
              ) : (
                <span className="font-mono text-caption">1</span>
              )}
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-ink">
                {docConsumed
                  ? t("个人 AI 已零复制直读交接文档", "Personal AI read the handoff spec!")
                  : docApproved
                    ? t("已推给你的 AI，去对话框发一句话试试", "Pushed! Send any prompt in your AI now")
                    : t("同意推送文档给个人 AI", "Approve handoff to your personal AI")}
              </div>
              <div className="mt-0.5 text-ink-2">
                {docConsumed
                  ? t(
                      "零复制交接已验证成功，无需再手动粘贴。",
                      "Zero-copy handoff verified — no manual copy-paste required.",
                    )
                  : docApproved
                    ? t(
                        "在你的 AI 对话框说一句 看看刚交接的规范文档，这里会自动亮绿灯。",
                        "Ask your AI 'check my latest Rossy handoff' and this card turns green automatically.",
                      )
                    : t(
                        "点击右侧或下方按钮，授权个人 AI 自动直读虚拟队友 小林 的规范文档。",
                        "Click Approve below (or in the inspector) so your AI reads the spec.",
                      )}
              </div>
              {latestSimDispatch && latestSimDispatch.status === "awaiting_consent" && (
                <button
                  type="button"
                  disabled={approvingDispatchId === latestSimDispatch.id}
                  onClick={() => onApproveDispatch(latestSimDispatch.id)}
                  className="mt-1.5 inline-flex items-center gap-1 rounded-btn bg-ink px-2.5 py-1 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                >
                  <Bot className="h-3 w-3" />
                  <span>
                    {approvingDispatchId === latestSimDispatch.id
                      ? t("推送中…", "Approving…")
                      : t("同意并推给个人 AI", "Approve & Push to AI")}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Micro-task 2: Confirm or ignore AI draft node on canvas */}
        <div
          className={`rounded-btn border px-3 py-2 transition-colors ${
            draftResolved
              ? "border-done/35 bg-done-soft/50"
              : "border-rule bg-paper"
          }`}
        >
          <div className="flex items-start gap-2">
            <span
              className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                draftResolved
                  ? "bg-done text-surface"
                  : "border border-rule-strong bg-surface text-ink-3"
              }`}
            >
              {draftResolved ? (
                <Check className="h-2.5 w-2.5" />
              ) : (
                <span className="font-mono text-caption">2</span>
              )}
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-ink">
                {draftResolved
                  ? t("已确认画布上的 AI 待建节点", "AI draft node resolved on canvas")
                  : t("拍板画布上的 AI 虚线新建节点", "Confirm the dashed AI draft node")}
              </div>
              <div className="mt-0.5 text-ink-2">
                {draftResolved
                  ? t(
                      "AI 先建点预览、人一键确认或忽略的协作体验已完成。",
                      "Human-in-the-loop graph confirmation complete.",
                    )
                  : t(
                      "在画布找到虚线卡片 演示后续：登录错误码回归验收，直接点 确认落图 或 忽略。",
                      "Find the dashed draft card on the canvas and click Confirm Node or Ignore.",
                    )}
              </div>
              {!draftResolved && downstreamSimNode && (
                <button
                  type="button"
                  onClick={() => onFocusNode(downstreamSimNode.id)}
                  className="mt-1.5 inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 font-medium text-ink hover:bg-sunken"
                >
                  {t("定位到演练节点", "Locate Draft Node")}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

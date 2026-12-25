import { FolderKanban, Lock, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { isTauriRuntime, nativeBridge, rossyApi } from "../api";
import { LanguageToggle, useI18n } from "../i18n";
import type {
  DetectedLocalAgent,
  DeviceSettingsV2,
  ExecutionRunnerInfo,
  GitHubCliStatus,
  Project,
  ProjectSnapshot,
  SavedAccountProfile,
} from "../types";
import { CoordinatorSettingsSection } from "./CoordinatorSettingsSection";
import { AppearancePreferencesSection } from "./settings/AppearancePreferencesSection";
import { GroupsVisibilitySection } from "./settings/GroupsVisibilitySection";
import { IntegrationsBotsSection } from "./settings/IntegrationsBotsSection";
import { LeasesGuardrailsSection } from "./settings/LeasesGuardrailsSection";
import { MembersInvitesSection } from "./settings/MembersInvitesSection";
import { MyAgentsSection } from "./settings/MyAgentsSection";
import { NotificationsSection } from "./settings/NotificationsSection";
import { ProfileSecuritySection } from "./settings/ProfileSecuritySection";
import { ProjectGeneralSection } from "./settings/ProjectGeneralSection";
import { SecurityAuditSection } from "./settings/SecurityAuditSection";
import { StewardFederationPanel } from "./settings/StewardFederationPanel";
import { TeamLoreSettingsSection } from "./settings/TeamLoreSettingsSection";
import {
  normalizeSettingsSectionId,
  SETTINGS_SECTIONS,
  type AnySettingsSectionId,
  type ConfirmActionSpec,
  type SettingsGroupId,
  type SettingsSectionId,
  type SettingsSharedContext,
  type WorkspaceOverviewState,
} from "./settings/types";
import { WorkbenchSection } from "./settings/WorkbenchSection";
import { WorkspaceGeneralSection } from "./settings/WorkspaceGeneralSection";
import { ConfirmDialog } from "./ui/Dialog";

export type { SettingsSectionId, AnySettingsSectionId };
export { normalizeSettingsSectionId };

/**
 * 3-Group Atelier Navigation Presentation:
 * Consolidates the 4 underlying scopes into 3 crisp logical groups while keeping
 * every single one of the 14 settings pages 100% accessible and searchable.
 */
const NAV_GROUPS: Array<{
  id: "personal" | "agents" | "governance";
  code: string;
  zh: string;
  en: string;
  sourceGroups: SettingsGroupId[];
}> = [
  {
    id: "personal",
    code: "01",
    zh: "个人与外观",
    en: "Personal & Appearance",
    sourceGroups: ["account"],
  },
  {
    id: "agents",
    code: "02",
    zh: "我的 Agent 与本机",
    en: "My Agents & Workbench",
    sourceGroups: ["agents_device"],
  },
  {
    id: "governance",
    code: "03",
    zh: "项目与治理",
    en: "Project & Governance",
    sourceGroups: ["project", "workspace"],
  },
];

const FALLBACK_AGENTS: DetectedLocalAgent[] = [
  {
    kind: "codex",
    displayName: "OpenAI Codex Desktop / CLI",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.codex/plugins/rossy",
    skillPath: "~/.codex/skills/rossy-collab/SKILL.md",
    note: "完整插件（MCP + Skill + 自动注入 Hook + 本机执行）",
  },
  {
    kind: "claude_code",
    displayName: "Claude Code",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.claude/plugins/rossy",
    skillPath: "~/.claude/skills/rossy-collab/SKILL.md",
    note: "完整插件（MCP + Skill + 自动注入 Hook + 本机执行）",
  },
  {
    kind: "cursor",
    displayName: "Cursor",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.cursor/mcp.json",
    skillPath: "~/.cursor/skills/rossy-collab/SKILL.md",
    note: "原生 MCP 接入 IDE 研发流",
  },
  {
    kind: "antigravity",
    displayName: "Google Antigravity",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.gemini/config/plugins/rossy",
    skillPath: "~/.gemini/config/skills/rossy-collab/SKILL.md",
    note: "完整插件（MCP + Skill + PreInvocation 自动注入 Hook + agy CLI）",
  },
  {
    kind: "workbuddy",
    displayName: "腾讯 WorkBuddy Desktop",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.workbuddy/plugins/rossy",
    skillPath: "~/.workbuddy/skills/rossy-collab/SKILL.md",
    note: "完整插件（MCP + Skill + UserPromptSubmit 自动注入 Hook）",
  },
  {
    kind: "openclaw",
    displayName: "OpenClaw",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.openclaw/rossy-mcp.json5",
    skillPath: "~/.openclaw/workspace/skills/rossy-collab/SKILL.md",
    note: "常驻私人助理",
  },
  {
    kind: "langgraph",
    displayName: "LangGraph",
    installed: false,
    rossyConfigured: false,
    configPath: "connectors/langgraph/.env.rossy",
    skillPath: "connectors/langgraph/rossy_langgraph_agent.py",
    note: "自定义编排状态机",
  },
];

export function SettingsCenter({
  open,
  initialSection,
  snapshot,
  projects = [],
  onSelectProject,
  activeProfile,
  serverOnline,
  deviceSettings,
  onUpdateDeviceSettings,
  onSwitchServerLogin,
  onClose,
  onRefresh,
  onToast,
  onRunSimulation,
  onClearSimulation,
  onProjectsChanged,
  simBusy = false,
}: {
  open: boolean;
  initialSection: AnySettingsSectionId;
  snapshot: ProjectSnapshot | null;
  projects?: Project[];
  onSelectProject?: (projectId: string) => void;
  activeProfile: SavedAccountProfile;
  serverOnline: boolean;
  deviceSettings: DeviceSettingsV2;
  onUpdateDeviceSettings: (next: DeviceSettingsV2) => void;
  onSwitchServerLogin: () => void;
  onClose: () => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
  onRunSimulation?: () => void;
  onClearSimulation?: () => void;
  onProjectsChanged?: (removedProjectId?: string) => void;
  simBusy?: boolean;
}) {
  const { isEn, t } = useI18n();
  const [section, setSection] = useState<SettingsSectionId>(
    normalizeSettingsSectionId(initialSection) ?? "my_agents",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [confirmAction, setConfirmAction] = useState<ConfirmActionSpec | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Shared environment & workspace state
  const [detected, setDetected] = useState<DetectedLocalAgent[]>(FALLBACK_AGENTS);
  const [runners, setRunners] = useState<ExecutionRunnerInfo[]>([]);
  const [ghStatus, setGhStatus] = useState<GitHubCliStatus | null>(null);
  const [wsOverview, setWsOverview] = useState<WorkspaceOverviewState | null>(null);
  const [allWorkspaceProjects, setAllWorkspaceProjects] = useState<Project[]>([]);

  useEffect(() => {
    if (open) {
      setSection(normalizeSettingsSectionId(initialSection) ?? "my_agents");
      setSearchQuery("");
    }
  }, [open, initialSection]);

  // Esc closes Settings Center cleanly (unless ConfirmDialog or CommandPalette is open above it)
  useEffect(() => {
    if (!open || confirmAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelector('[data-testid="command-palette-modal"]')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, confirmAction, onClose]);

  const loadLocalEnv = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const [det, rns, gh] = await Promise.all([
      nativeBridge.detectLocalAgents(),
      nativeBridge.detectExecutionRunners(),
      nativeBridge.detectGitHubCli(false),
    ]);
    if (det && det.length > 0) setDetected(det);
    if (rns) setRunners(rns);
    if (gh) setGhStatus(gh);
  }, []);

  const loadWorkspaceOverview = useCallback(async () => {
    if (!serverOnline) return;
    try {
      const [ov, projRes] = await Promise.all([
        rossyApi.getWorkspaceOverview(),
        rossyApi.listProjects({ includeArchived: true }).catch(() => ({ projects: [] })),
      ]);
      setWsOverview(ov);
      setAllWorkspaceProjects(projRes.projects.length > 0 ? projRes.projects : ov.projects);
    } catch {
      // ignore if offline or restricted
    }
  }, [serverOnline]);

  useEffect(() => {
    if (!open) return;
    void loadLocalEnv();
    void loadWorkspaceOverview();
  }, [open, loadLocalEnv, loadWorkspaceOverview]);

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return SETTINGS_SECTIONS;
    return SETTINGS_SECTIONS.filter(
      (s) =>
        s.labelZh.toLowerCase().includes(q) ||
        s.labelEn.toLowerCase().includes(q) ||
        s.groupZh.toLowerCase().includes(q) ||
        s.groupEn.toLowerCase().includes(q) ||
        s.scopeHintZh.toLowerCase().includes(q) ||
        s.scopeHintEn.toLowerCase().includes(q) ||
        s.keywords.toLowerCase().includes(q),
    );
  }, [searchQuery]);

  if (!open) return null;

  const currentMemberId = activeProfile.memberId;
  const currentMember = snapshot?.members.find((m) => m.id === currentMemberId);
  const isWorkspaceAdmin =
    currentMember?.workspaceRole === "admin" || activeProfile.workspaceRole === "admin";
  const isProjectAdmin =
    isWorkspaceAdmin || Boolean(snapshot?.project.adminMemberIds?.includes(currentMemberId));

  const mergedProjects =
    allWorkspaceProjects.length > 0
      ? allWorkspaceProjects
      : projects.length > 0
        ? projects
        : snapshot
          ? [snapshot.project]
          : [];
  const activeSwitcherProjects = mergedProjects.filter((p) => !p.archivedAt);

  const activeMeta = SETTINGS_SECTIONS.find((s) => s.id === section) ?? SETTINGS_SECTIONS[0]!;

  // Live sidebar badges for high-signal awareness
  const activeLoreCount = (snapshot?.projectLore ?? []).filter((e) => e.status === "active").length;
  const activeLeaseCount = (snapshot?.fileLeases ?? []).length;
  const openTicketCount = snapshot?.coordinatorStatus?.openTicketCount ?? 0;

  const badgeForSection = (id: SettingsSectionId): number | null => {
    if (id === "steward" && openTicketCount > 0) return openTicketCount;
    if (id === "team_lore" && activeLoreCount > 0) return activeLoreCount;
    if (id === "leases_guardrails" && activeLeaseCount > 0) return activeLeaseCount;
    return null;
  };

  const sharedCtx: SettingsSharedContext = {
    snapshot,
    allProjects: mergedProjects,
    activeProfile,
    serverOnline,
    deviceSettings,
    onUpdateDeviceSettings,
    currentMemberId,
    currentMember,
    isWorkspaceAdmin,
    isProjectAdmin,
    wsOverview,
    onReloadWorkspace: loadWorkspaceOverview,
    onRefresh,
    onToast,
    onConfirm: (spec) => setConfirmAction(spec),
    onCloseSettings: onClose,
    onSwitchServerLogin,
    ...(onProjectsChanged ? { onProjectsChanged } : {}),
  };

  const renderNavItem = (item: (typeof SETTINGS_SECTIONS)[number]) => {
    const active = section === item.id;
    const badge = badgeForSection(item.id);
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => setSection(item.id)}
        className={`relative flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-body transition-colors ${
          active
            ? "bg-paper font-semibold text-ink"
            : "text-ink-2 hover:bg-paper/60 hover:text-ink"
        }`}
      >
        {/* Crisp 2px Atelier active left cursor */}
        {active && (
          <span
            aria-hidden
            className="absolute bottom-0 left-0 top-0 w-0.5 bg-accent"
          />
        )}
        <span className="truncate">{isEn ? item.labelEn : item.labelZh}</span>
        {badge !== null && (
          <span
            className={`shrink-0 rounded-tag px-1.5 py-0.5 font-mono text-caption tabular-nums ${
              active
                ? "bg-accent-soft text-accent"
                : "bg-sunken text-ink-2"
            }`}
          >
            {badge}
          </span>
        )}
      </button>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("设置中心", "Settings")}
      data-allow-swipe-nav="true"
      className="fixed inset-0 z-50 flex flex-col bg-paper"
    >
      {/* Top Instrument Bar */}
      <div className="flex shrink-0 items-center justify-between gap-4 border-b border-rule bg-surface px-6 py-3">
        <div className="flex min-w-0 items-baseline gap-3">
          <h2 className="text-title font-semibold tracking-tight text-ink">
            {t("设置中心", "Settings")}
          </h2>
          <span className="truncate font-mono text-caption text-ink-3">
            {wsOverview?.workspace?.name || activeProfile.workspaceName} · {activeProfile.displayName}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <LanguageToggle compact />
          <div className="relative w-64">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-3" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("搜索设置项、租约、记忆、工单…", "Search settings, leases, lore…")}
              aria-label={t("搜索设置项", "Search settings")}
              className="w-full rounded-btn border border-rule bg-paper py-1 pl-8 pr-2.5 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink focus:bg-surface"
            />
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("关闭设置", "Close settings")}
            className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
          >
            <span className="hardware-keycap">Esc</span>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Main Split */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left 3-Group Hairline Scope Navigation */}
        <nav className="w-[260px] shrink-0 overflow-y-auto border-r border-rule bg-surface">
          {NAV_GROUPS.map((grp, grpIdx) => {
            const items = filteredSections.filter((s) => grp.sourceGroups.includes(s.group));
            if (items.length === 0) return null;

            const projectItems =
              grp.id === "governance" ? items.filter((s) => s.group === "project") : items;
            const workspaceItems =
              grp.id === "governance" ? items.filter((s) => s.group === "workspace") : [];

            return (
              <div
                key={grp.id}
                className={grpIdx > 0 ? "border-t border-rule py-3.5" : "py-3.5"}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2 px-3.5 text-caption">
                  <div className="flex items-center gap-2 font-semibold text-ink-2">
                    <span className="font-mono text-ink-3 tabular-nums">{grp.code}</span>
                    <span>{isEn ? grp.en : grp.zh}</span>
                  </div>
                </div>

                {/* Inline Project Switcher inside Group 03 ("Project & Governance") */}
                {grp.id === "governance" &&
                  projectItems.length > 0 &&
                  snapshot &&
                  activeSwitcherProjects.length > 0 && (
                    <div className="mb-2 px-3">
                      <div className="flex items-center gap-1.5 rounded-btn border border-rule bg-paper px-2 py-1 text-caption">
                        <FolderKanban className="h-3.5 w-3.5 shrink-0 text-accent" />
                        {activeSwitcherProjects.length > 1 && onSelectProject ? (
                          <select
                            aria-label={t("切换设置所属项目", "Switch project in settings")}
                            value={snapshot.project.id}
                            onChange={(e) => onSelectProject(e.target.value)}
                            className="min-w-0 flex-1 bg-transparent font-medium text-ink outline-none"
                          >
                            {activeSwitcherProjects.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="truncate font-medium text-ink">
                            {snapshot.project.name}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                <div className="divide-y divide-rule/40">
                  {projectItems.map(renderNavItem)}
                </div>

                {/* Sub-divider for Workspace Admin pages inside Group 03 */}
                {workspaceItems.length > 0 && (
                  <div className="mt-3 border-t border-rule/70 pt-2.5">
                    <div className="mb-1 flex items-center justify-between px-3.5 text-caption text-ink-3">
                      <span>{t("空间治理", "Workspace Admin")}</span>
                      {!isWorkspaceAdmin && <Lock className="h-3 w-3" />}
                    </div>
                    <div className="divide-y divide-rule/40">
                      {workspaceItems.map(renderNavItem)}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {/* Right Content Canvas */}
        <div className="min-w-0 flex-1 overflow-y-auto px-8 py-6">
          <div className="mx-auto max-w-3xl space-y-6">
            <div className="border-b border-rule pb-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-display font-semibold tracking-tight text-ink">
                  {isEn ? activeMeta.labelEn : activeMeta.labelZh}
                </h3>
                <span className="rounded-tag border border-rule bg-surface px-2 py-0.5 font-mono text-caption text-ink-3">
                  {isEn ? activeMeta.groupEn : activeMeta.groupZh}
                  {activeMeta.group === "project" && snapshot ? ` · ${snapshot.project.name}` : ""}
                </span>
              </div>
              <p className="mt-1.5 text-body text-ink-2">
                {isEn ? activeMeta.scopeHintEn : activeMeta.scopeHintZh}
              </p>
            </div>

            {/* Group 01: Personal & Appearance */}
            {section === "profile" && <ProfileSecuritySection ctx={sharedCtx} />}
            {section === "preferences" && <AppearancePreferencesSection ctx={sharedCtx} />}
            {section === "notifications" && <NotificationsSection ctx={sharedCtx} />}

            {/* Group 02: My Agents & Workbench */}
            {section === "my_agents" && (
              <MyAgentsSection
                ctx={sharedCtx}
                detected={detected}
                onReloadLocalEnv={loadLocalEnv}
                {...(onRunSimulation ? { onRunSimulation } : {})}
                {...(onClearSimulation ? { onClearSimulation } : {})}
                simBusy={simBusy}
              />
            )}
            {section === "workbench" && (
              <WorkbenchSection
                ctx={sharedCtx}
                runners={runners}
                ghStatus={ghStatus}
                onReloadLocalEnv={loadLocalEnv}
              />
            )}

            {/* Group 03: Project & Workspace Governance */}
            {section === "project_general" && <ProjectGeneralSection ctx={sharedCtx} />}
            {section === "steward" && snapshot && (
              <div className="space-y-5">
                <CoordinatorSettingsSection
                  projectId={snapshot.project.id}
                  projectName={snapshot.project.name}
                  isAdmin={isProjectAdmin}
                  onRefreshSnapshot={onRefresh}
                  onToast={onToast}
                />
                <StewardFederationPanel ctx={sharedCtx} />
              </div>
            )}
            {section === "team_lore" && <TeamLoreSettingsSection ctx={sharedCtx} />}
            {section === "leases_guardrails" && <LeasesGuardrailsSection ctx={sharedCtx} />}
            {section === "groups" && <GroupsVisibilitySection ctx={sharedCtx} />}
            {section === "integrations" && (
              <IntegrationsBotsSection ctx={sharedCtx} ghStatus={ghStatus} />
            )}
            {section === "workspace_general" && <WorkspaceGeneralSection ctx={sharedCtx} />}
            {section === "members_invites" && <MembersInvitesSection ctx={sharedCtx} />}
            {section === "security_audit" && <SecurityAuditSection ctx={sharedCtx} />}
          </div>
        </div>
      </div>

      {confirmAction && (
        <ConfirmDialog
          open
          title={confirmAction.title}
          description={confirmAction.description}
          confirmLabel={confirmAction.confirmLabel}
          danger={confirmAction.danger}
          busy={confirmBusy}
          onCancel={() => setConfirmAction(null)}
          onConfirm={async () => {
            setConfirmBusy(true);
            try {
              await confirmAction.run();
              setConfirmAction(null);
            } catch (err) {
              onToast(err instanceof Error ? err.message : String(err));
            } finally {
              setConfirmBusy(false);
            }
          }}
        />
      )}
    </div>
  );
}

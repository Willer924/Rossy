import { firstCollaboration } from "./utils/firstCollaboration";
import {
  OVERVIEW_PILL_DISMISSED_KEY,
  WORKFLOW_VIEW_MODE_KEY,
  resolveInitialWorkflowViewMode,
} from "./utils/overviewState";
import type { OverviewPanel } from "./utils/navHistory";
import { DispatchConsent } from "./components/delivery/DispatchConsent";
import "./components/delivery/delivery.css";
import {
  ArrowRight,
  ArrowUpCircle,
  BarChart3,
  BookOpen,
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Command,
  Eye,
  FileText,
  GitBranch,
  Inbox,
  ListFilter,
  LogOut,
  Map as MapIcon,
  Monitor,
  Moon,
  Network,
  PanelLeft,
  PanelRightOpen,
  Pencil,
  Plus,
  Settings,
  SlidersHorizontal,
  Sun,
  User,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  isTauriRuntime,
  nativeBridge,
  onAuthUnauthorized,
  rossyApi,
  subscribeRossyEvents,
} from "./api";
import {
  getActiveProfile,
  isProfileSessionValid,
  listSavedProfiles,
  loadDeviceSettings,
  markProfileExpired,
  removeSavedProfile,
  saveDeviceSettings,
  setActiveProfileId,
  updateProfileMemberMetadata,
  upsertSavedProfile,
} from "./authStorage";
import { LanguageToggle, isStarterProjectName, useI18n } from "./i18n";
import { RossyMonogramIcon } from "./components/BrandIcons";
import { Avatar, GroupSwatch } from "./components/Identity";
import type { NodeCreatePreset } from "./components/NodeCreateDialog";
import { OnboardingBar } from "./components/OnboardingBar";
import type { OnboardingStage } from "./components/OnboardingSpotlightModal";
import {
  normalizeSettingsSectionId,
  type SettingsSectionId,
} from "./components/settings/types";
import { playNotificationChime } from "./utils/sound";
import { ConfirmDialog, Dialog } from "./components/ui/Dialog";
import { ToastStack, type ToastNotice } from "./components/ui/ToastStack";

const AdminMetricsView = lazy(() =>
  import("./components/AdminMetricsView").then((m) => ({ default: m.AdminMetricsView })),
);
const CommandPaletteModal = lazy(() =>
  import("./components/CommandPaletteModal").then((m) => ({
    default: m.CommandPaletteModal,
  })),
);
const AuthScreen = lazy(() =>
  import("./components/AuthScreen").then((m) => ({ default: m.AuthScreen })),
);
const GraphChangeSetReviewPanel = lazy(() =>
  import("./components/GraphChangeSetReviewPanel").then((m) => ({
    default: m.GraphChangeSetReviewPanel,
  })),
);
const InboxView = lazy(() =>
  import("./components/InboxView").then((m) => ({ default: m.InboxView })),
);
const MultiFacetSearchView = lazy(() =>
  import("./components/MultiFacetSearchView").then((m) => ({ default: m.MultiFacetSearchView })),
);
const NodeCreateDialog = lazy(() =>
  import("./components/NodeCreateDialog").then((m) => ({ default: m.NodeCreateDialog })),
);
const OnboardingSpotlightModal = lazy(() =>
  import("./components/OnboardingSpotlightModal").then((m) => ({
    default: m.OnboardingSpotlightModal,
  })),
);
const SimulationMissionCard = lazy(() =>
  import("./components/OnboardingSpotlightModal").then((m) => ({
    default: m.SimulationMissionCard,
  })),
);
const RightInspector = lazy(() =>
  import("./components/RightInspector").then((m) => ({ default: m.RightInspector })),
);
const SettingsCenter = lazy(() =>
  import("./components/SettingsCenter").then((m) => ({ default: m.SettingsCenter })),
);
const WeeklyReportModal = lazy(() =>
  import("./components/WeeklyReportModal").then((m) => ({ default: m.WeeklyReportModal })),
);
const TeamLoreModal = lazy(() =>
  import("./components/TeamLoreModal").then((m) => ({ default: m.TeamLoreModal })),
);
const EfficiencyMetricsView = lazy(() =>
  import("./components/EfficiencyMetricsView").then((m) => ({ default: m.EfficiencyMetricsView })),
);
const ProjectOverview = lazy(() => import("./components/overview/ProjectOverview"));
const WorkflowGraph = lazy(() =>
  import("./components/WorkflowGraph").then((m) => ({ default: m.WorkflowGraph })),
);
const WorktreeRadarView = lazy(() =>
  import("./components/WorktreeRadarView").then((m) => ({ default: m.WorktreeRadarView })),
);
import { useTrackpadSwipeNav } from "./hooks/useTrackpadSwipeNav";
import { setIdentityOrder } from "./tokens";
import type { CommandPaletteAction } from "./utils/commandPalette";
import {
  enqueueProactiveTicketEval,
  tryHotInjectToActiveCodex,
} from "./utils/proactiveResponder";
import type {
  DeviceSettingsV2,
  EnrichedWorkNode,
  GraphChangeSet,
  GraphOpOverride,
  GroupColor,
  PriorityLevel,
  ProjectPresenceMember,
  Project,
  ProjectSnapshot,
  ProjectTrack,
  SavedAccountProfile,
  ThemeMode,
  WorkflowFilterState,
} from "./types";
import { applyThemeMode, resolveThemeMode } from "./utils/theme";
import {
  CURRENT_PLUGIN_VERSION,
  selectOutdatedPersonalAgents,
  selectPersonalAgentStatus,
} from "./utils/agentStatus";
import { useActionQueue } from "./hooks/useActionQueue";
import { selectPendingConsentDispatches } from "./utils/handoff";
import {
  clearPendingOpenRouterPkce,
  readPendingOpenRouterPkce,
} from "./utils/openrouterPkce";
import { getShortcutHints } from "./utils/platform";
import {
  canNavBack,
  canNavForward,
  createNavHistory,
  isEditableElement,
  pushNavEntry,
  stepNavBack,
  stepNavForward,
  type NavEntry,
  type NavHistoryState,
  type NavWorkflowViewMode,
} from "./utils/navHistory";
import {
  GROUP_COLOR_TOKENS,
  describeNodeDeleteImpact,
  filterSnapshotNodes,
} from "./utils/workflow";

const SHORTCUTS = getShortcutHints();

const INITIAL_FILTER: WorkflowFilterState = {
  q: "",
  memberId: "all",
  groupId: "all",
  priority: "all",
  timeRange: "all",
  track: "all",
  unmatchedDisplay: "dim",
};

function isInsideDndWindow(startHHMM: string, endHHMM: string): boolean {
  const toMin = (hhmm: string) => {
    const [h, m] = hhmm.split(":").map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return -1;
    return h * 60 + m;
  };
  const s = toMin(startHHMM);
  const e = toMin(endHHMM);
  if (s < 0 || e < 0 || s === e) return false;
  const now = new Date();
  const cur = now.getHours() * 60 + now.getMinutes();
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}

function readInitialQueryParams(): {
  projectId?: string;
  view: "workflow" | "inbox" | "worktrees";
  nodeId: string | null;
  settings: SettingsSectionId | null;
  demoTools: boolean;
  adminMetrics: boolean;
  openRouterAuth: {
    code: string;
    codeVerifier: string;
    projectId: string;
    model: string;
    mode?: "federated_agents" | "byok_llm";
  } | null;
} {
  if (typeof window === "undefined") {
    return {
      view: "workflow",
      nodeId: null,
      settings: null,
      demoTools: false,
      adminMetrics: false,
      openRouterAuth: null,
    };
  }
  try {
    const sp = new URLSearchParams(window.location.search);
    const v = sp.get("view");
    const view = v === "inbox" || v === "worktrees" ? v : "workflow";
    const nodeId = sp.get("node") || null;
    let settings = normalizeSettingsSectionId(sp.get("settings"));
    const demoTools = sp.get("demo") === "1";
    const adminMetrics =
      sp.get("admin") === "metrics" ||
      window.location.hash.toLowerCase() === "#admin-metrics";

    let openRouterAuth: {
      code: string;
      codeVerifier: string;
      projectId: string;
      model: string;
      mode?: "federated_agents" | "byok_llm";
    } | null = null;
    const rawCode = sp.get("code")?.trim();
    const pendingPkce = rawCode ? readPendingOpenRouterPkce() : null;
    if (rawCode && pendingPkce) {
      openRouterAuth = {
        code: rawCode,
        codeVerifier: pendingPkce.codeVerifier,
        projectId: pendingPkce.projectId,
        model: pendingPkce.model,
        ...(pendingPkce.mode ? { mode: pendingPkce.mode } : {}),
      };
      settings = "steward";
      // Strip one-time ?code=... from the address bar immediately so refresh never replays it.
      try {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete("code");
        cleanUrl.searchParams.set("settings", "steward");
        window.history.replaceState(window.history.state, "", cleanUrl.toString());
      } catch {
        // ignore history error
      }
    }

    return { view, nodeId, settings, demoTools, adminMetrics, openRouterAuth, projectId: sp.get("project") || undefined };
  } catch {
    return {
      view: "workflow",
      nodeId: null,
      settings: null,
      demoTools: false,
      adminMetrics: false,
      openRouterAuth: null,
    };
  }
}

export function App() {
  const { locale, t, trError } = useI18n();
  const initialQuery = useMemo(() => readInitialQueryParams(), []);
  const [showAdminMetrics, setShowAdminMetrics] = useState(initialQuery.adminMetrics);

  const [savedProfiles, setSavedProfiles] = useState<SavedAccountProfile[]>(() =>
    listSavedProfiles(),
  );
  const [activeProfile, setActiveProfile] = useState<SavedAccountProfile | null>(() =>
    getActiveProfile(),
  );
  const [showAddAccountModal, setShowAddAccountModal] = useState(false);
  const [reauthTarget, setReauthTarget] = useState<{
    serverUrl: string;
    email?: string;
  } | null>(null);
  const [onboardingModalStage, setOnboardingModalStage] = useState<OnboardingStage | null>(null);
  const [onboardingWelcomeMode, setOnboardingWelcomeMode] = useState(false);
  const [simulationGuideActive, setSimulationGuideActive] = useState(false);
  const welcomeCheckedProfileKeyRef = useRef<string | null>(null);
  const prevHasLiveAgentRef = useRef<boolean | null>(null);
  const simAutoAdvancedRef = useRef(false);
  const simAutoAdvanceTimerRef = useRef<number | null>(null);
  const openRouterAuthHandledRef = useRef(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId | null>(
    initialQuery.settings,
  );
  const [deviceSettings, setDeviceSettings] = useState<DeviceSettingsV2>(() =>
    loadDeviceSettings(),
  );

  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string>("");
  const pendingWebTarget = useRef(initialQuery.projectId);
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(initialQuery.nodeId);
  const [activeTab, setActiveTab] = useState<"workflow" | "inbox" | "worktrees">(
    initialQuery.view,
  );
  // Capture pre-login prior-state classification once at mount so fresh logins do not
  // misclassify AuthScreen's newly written profile keys as returning-user state.
  const [initialWorkflowPref] = useState(() =>
    resolveInitialWorkflowViewMode({
      hasNodeDeepLink: Boolean(initialQuery.nodeId),
      storage: typeof localStorage !== "undefined" ? localStorage : undefined,
    }),
  );
  const [overviewPanel, setOverviewPanel] = useState<OverviewPanel | null>(null);
  const [workflowViewMode, setWorkflowViewMode] = useState<NavWorkflowViewMode>(
    initialWorkflowPref.mode,
  );
  const [showTryOverviewPill, setShowTryOverviewPill] = useState<boolean>(() => {
    if (!initialWorkflowPref.returningUserDefault) return false;
    try {
      return localStorage.getItem(OVERVIEW_PILL_DISMISSED_KEY) !== "1";
    } catch {
      return true;
    }
  });
  const setAndPersistWorkflowViewMode = useCallback((next: NavWorkflowViewMode) => {
    setWorkflowViewMode(next);
    try {
      localStorage.setItem(WORKFLOW_VIEW_MODE_KEY, next);
      if (next === "overview") {
        localStorage.setItem(OVERVIEW_PILL_DISMISSED_KEY, "1");
      }
    } catch {
      // storage unavailable
    }
    if (next === "overview") {
      setShowTryOverviewPill(false);
    }
  }, []);
  const handleDismissTryOverviewPill = useCallback(() => {
    setShowTryOverviewPill(false);
    try {
      localStorage.setItem(OVERVIEW_PILL_DISMISSED_KEY, "1");
    } catch {
      // storage unavailable
    }
  }, []);
  const [filter, setFilter] = useState<WorkflowFilterState>(() => ({
    ...INITIAL_FILTER,
    unmatchedDisplay: loadDeviceSettings().defaultUnmatchedDisplay ?? "dim",
  }));
  const [expandAllSubNodes, setExpandAllSubNodes] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [narrowSidebarOpen, setNarrowSidebarOpen] = useState(false);
  const [simBusy, setSimBusy] = useState(false);
  const [onboardingDismissedMap, setOnboardingDismissedMap] = useState<Record<string, boolean>>({});
  const [showFilterPopover, setShowFilterPopover] = useState(false);
  const filterPopoverRef = useRef<HTMLDivElement | null>(null);
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false,
  );
  const [windowWidth, setWindowWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1440,
  );
  const [statusClockMs, setStatusClockMs] = useState(() => Date.now());

  // Delete confirmation & node composer focus nonce
  const [pendingDeleteNode, setPendingDeleteNode] = useState<EnrichedWorkNode | null>(null);
  const [deletingNode, setDeletingNode] = useState(false);
  const [focusComposerNonce, setFocusComposerNonce] = useState(0);

  // GraphChangeSet ghost preview & review panel state
  const [reviewingChangeSetId, setReviewingChangeSetId] = useState<string | null>(null);
  const reviewingChangeSetIdRef = useRef<string | null>(null);
  reviewingChangeSetIdRef.current = reviewingChangeSetId;
  const [fetchedReviewChangeSet, setFetchedReviewChangeSet] = useState<GraphChangeSet | null>(null);
  const [reviewOverrides, setReviewOverrides] = useState<Record<number, GraphOpOverride>>({});

  // In-app Navigation History Stack (supports ⌘←/⌘→, ⌘[/⌘], mouse side buttons, and macOS non-canvas swipe)
  const [navHistory, setNavHistory] = useState<NavHistoryState>(() =>
    createNavHistory({
      tab: initialQuery.view,
      workflowViewMode,
      groupId: "all",
      nodeId: initialQuery.nodeId,
      settingsSection: initialQuery.settings,
    }),
  );
  const navHistoryRef = useRef(navHistory);
  navHistoryRef.current = navHistory;
  const isApplyingNavRef = useRef(false);

  // Modals
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [requestedListView, setRequestedListView] = useState<{ id: string; nonce: number } | null>(
    null,
  );
  const [showNewNodeModal, setShowNewNodeModal] = useState(false);
  const [showWeeklyReportModal, setShowWeeklyReportModal] = useState(false);
  const [showTeamLoreModal, setShowTeamLoreModal] = useState(false);
  const [showEfficiencyModal, setShowEfficiencyModal] = useState(false);
  const [livePresence, setLivePresence] = useState<ProjectPresenceMember[]>([]);
  const [followingMemberId, setFollowingMemberId] = useState<string | null>(null);
  const followingMemberIdRef = useRef<string | null>(null);
  followingMemberIdRef.current = followingMemberId;
  const [newNodePreset, setNewNodePreset] = useState<NodeCreatePreset | null>(null);
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectDesc, setNewProjectDesc] = useState("");
  const [editingProjectName, setEditingProjectName] = useState(false);
  const [projectNameDraft, setProjectNameDraft] = useState("");
  const [savingProjectName, setSavingProjectName] = useState(false);
  const projectNameInputRef = useRef<HTMLInputElement | null>(null);
  const projectNameCancellingRef = useRef(false);
  const projectNameComposingRef = useRef(false);
  const projectNameSubmittingRef = useRef(false);
  const [showNewGroupModal, setShowNewGroupModal] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupDesc, setNewGroupDesc] = useState("");
  const [newGroupColor, setNewGroupColor] = useState<GroupColor>("terracotta");
  const [newGroupMemberIds, setNewGroupMemberIds] = useState<string[]>([]);

  // Connectivity & toasts
  const [serverOnline, setServerOnline] = useState(true);
  const [offlineFailures, setOfflineFailures] = useState(0);
  const [realtimeState, setRealtimeState] = useState<"connecting" | "live" | "reconnecting">(
    "connecting",
  );
  const [toasts, setToasts] = useState<ToastNotice[]>([]);
  const [approvingBannerId, setApprovingBannerId] = useState<string | null>(null);
  const [collisionLensOverride, setCollisionLensOverride] = useState<boolean | null>(null);

  const currentMemberId = activeProfile?.memberId ?? "";
  // Unified single source of truth for group selection (no split activeGroupId vs filter.groupId!)
  const activeGroupId =
    filter.groupId !== "all" && filter.groupId !== "__ungrouped__" ? filter.groupId : null;

  // Apply persisted appearance theme reactively & track OS color scheme
  const themeMode: ThemeMode = deviceSettings.themeMode ?? "light";
  useEffect(() => {
    const cleanup = applyThemeMode(themeMode);
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      setSystemDark(mq.matches);
      const onChange = (ev: MediaQueryListEvent) => setSystemDark(ev.matches);
      mq.addEventListener("change", onChange);
      return () => {
        cleanup();
        mq.removeEventListener("change", onChange);
      };
    }
    return cleanup;
  }, [themeMode]);

  const resolvedTheme: "light" | "dark" =
    themeMode === "system" ? (systemDark ? "dark" : "light") : resolveThemeMode(themeMode);

  const uiDensity = deviceSettings.uiDensity ?? "comfortable";
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.density = uiDensity;
    }
  }, [uiDensity]);

  // Close filter popover on outside click or Escape
  useEffect(() => {
    if (!showFilterPopover) return;
    const onPointerDown = (e: MouseEvent) => {
      if (filterPopoverRef.current && !filterPopoverRef.current.contains(e.target as Node)) {
        setShowFilterPopover(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowFilterPopover(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [showFilterPopover]);

  // Responsive viewport listener
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const id = setInterval(() => setStatusClockMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const isDrawerInspector = windowWidth < 1260;
  const isNarrowViewport = windowWidth < 1080;
  const desktopSidebarVisible = deviceSettings.sidebarVisible !== false;
  const isSidebarVisible = isNarrowViewport ? narrowSidebarOpen : desktopSidebarVisible;
  const isCompactRail = !isNarrowViewport && !desktopSidebarVisible;

  useEffect(() => {
    if (!isNarrowViewport && narrowSidebarOpen) {
      setNarrowSidebarOpen(false);
    }
  }, [isNarrowViewport, narrowSidebarOpen]);

  // Push navigation state transitions into the history stack (skipped during back/forward restoration)
  useEffect(() => {
    const entry: NavEntry = {
      tab: activeTab, filter, overview: overviewPanel,
      workflowViewMode,
      groupId: filter.groupId,
      nodeId: selectedNodeId,
      settingsSection,
    };
    if (isApplyingNavRef.current) {
      isApplyingNavRef.current = false;
      return;
    }
    setNavHistory((prev) => pushNavEntry(prev, entry));
  }, [activeTab, workflowViewMode, filter, overviewPanel, selectedNodeId, settingsSection]);

  const applyNavEntry = useCallback((entry: NavEntry) => {
    isApplyingNavRef.current = true;
    setActiveTab(entry.tab);
    setWorkflowViewMode(entry.workflowViewMode);
    setFilter(entry.filter ?? { ...INITIAL_FILTER, groupId: entry.groupId });
    setOverviewPanel(entry.overview ?? null);
    setSelectedNodeId(entry.nodeId);
    setSettingsSection(entry.settingsSection as SettingsSectionId | null);
    if (entry.nodeId !== null || entry.groupId !== "all") {
      setInspectorCollapsed(false);
    }
  }, []);

  const handleNavBack = useCallback(() => {
    const { state, entry } = stepNavBack(navHistoryRef.current);
    if (!entry) return;
    navHistoryRef.current = state;
    setNavHistory(state);
    applyNavEntry(entry);
  }, [applyNavEntry]);

  const handleNavForward = useCallback(() => {
    const { state, entry } = stepNavForward(navHistoryRef.current);
    if (!entry) return;
    navHistoryRef.current = state;
    setNavHistory(state);
    applyNavEntry(entry);
  }, [applyNavEntry]);

  // URL query sync (safe in both Web & Tauri because pathname is never modified)
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      // Keep the current project selection across reloads, including when
      // the user entered via the root URL. Leave pending deep links intact.
      if (activeProjectId && (projects.length > 1 || url.searchParams.has("project"))) {
        url.searchParams.set("project", activeProjectId);
      } else if (!activeProjectId && !pendingWebTarget.current) {
        url.searchParams.delete("project");
      }
      if (activeTab === "workflow") url.searchParams.delete("view");
      else url.searchParams.set("view", activeTab);
      if (selectedNodeId) url.searchParams.set("node", selectedNodeId);
      else url.searchParams.delete("node");
      if (settingsSection) url.searchParams.set("settings", settingsSection);
      else url.searchParams.delete("settings");
      window.history.replaceState(window.history.state, "", url.toString());
    } catch {
      // ignore unavailable history
    }
  }, [activeTab, selectedNodeId, settingsSection, activeProjectId, projects.length]);

  // Per-member read/unread tracking for Inbox items
  const [readItemsMap, setReadItemsMap] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!currentMemberId) {
      setReadItemsMap({});
      return;
    }
    try {
      const raw = localStorage.getItem(`rossy_read_items_v1:${currentMemberId}`);
      setReadItemsMap(raw ? (JSON.parse(raw) as Record<string, string>) : {});
    } catch {
      setReadItemsMap({});
    }
  }, [currentMemberId]);

  const isItemRead = useCallback(
    (itemKey: string, fingerprint: string) => readItemsMap[itemKey] === fingerprint,
    [readItemsMap],
  );
  const handleMarkItemRead = useCallback(
    (itemKey: string, fingerprint: string) => {
      if (!currentMemberId) return;
      setReadItemsMap((prev) => {
        if (prev[itemKey] === fingerprint) return prev;
        const next = { ...prev, [itemKey]: fingerprint };
        try {
          localStorage.setItem(`rossy_read_items_v1:${currentMemberId}`, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    [currentMemberId],
  );
  const handleToggleItemRead = useCallback(
    (itemKey: string, fingerprint: string) => {
      if (!currentMemberId) return;
      setReadItemsMap((prev) => {
        const next = { ...prev };
        if (next[itemKey] === fingerprint) delete next[itemKey];
        else next[itemKey] = fingerprint;
        try {
          localStorage.setItem(`rossy_read_items_v1:${currentMemberId}`, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    [currentMemberId],
  );

  const snapshotRef = useRef<ProjectSnapshot | null>(null);
  snapshotRef.current = snapshot;
  const deviceSettingsRef = useRef(deviceSettings);
  deviceSettingsRef.current = deviceSettings;
  const activeProjectIdRef = useRef<string>("");
  const reqSeqRef = useRef(0);
  const notifiedConflictsRef = useRef<Map<string, number>>(new Map());
  const gChordRef = useRef<number>(0);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const locateInOverview = useCallback((nodeId: string) => {
    setActiveTab("workflow");
    setWorkflowViewMode("overview");
    setSelectedNodeId(nodeId);
    setOverviewPanel({ selection: { kind: "node", id: nodeId }, node: nodeId, version: null });
    setReviewingChangeSetId(null);
  }, []);

  const showToast = useCallback(
    (
      message: string,
      undo?: { label?: string; onUndo: () => void | Promise<void> },
    ) => {
      const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [
        ...prev.slice(-2),
        {
          id,
          message,
          ...(undo ? { undoLabel: undo.label ?? "撤销", onUndo: undo.onUndo } : {}),
        },
      ]);
      const ttl = undo ? 8000 : 4200;
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, ttl);
    },
    [],
  );

  const handleUpdateDeviceSettings = useCallback(
    (next: DeviceSettingsV2) => {
      const prev = deviceSettingsRef.current;
      setDeviceSettings(next);
      saveDeviceSettings(next);
      if (prev.autoWatchEnabled && !next.autoWatchEnabled) {
        void nativeBridge.stopWorktreeWatcher();
        showToast("已关闭本机分支自动监听");
      } else if (!prev.autoWatchEnabled && next.autoWatchEnabled) {
        showToast("已开启分支自动同步");
      }
    },
    [showToast],
  );

  const handleToggleSidebar = useCallback(() => {
    if (windowWidth < 1080) {
      setNarrowSidebarOpen((prev) => {
        const next = !prev;
        if (!next) setShowAccountMenu(false);
        return next;
      });
      return;
    }
    const current = deviceSettingsRef.current;
    const nextVisible = current.sidebarVisible === false;
    if (!nextVisible) setShowAccountMenu(false);
    handleUpdateDeviceSettings({ ...current, sidebarVisible: nextVisible });
  }, [windowWidth, handleUpdateDeviceSettings]);

  const closeNarrowSidebar = useCallback(() => {
    if (windowWidth < 1080) {
      setNarrowSidebarOpen(false);
      setShowAccountMenu(false);
    }
  }, [windowWidth]);

  const resetWorkspaceState = useCallback(() => {
    rossyApi.clearSnapshotCache();
    reqSeqRef.current += 1;
    activeProjectIdRef.current = "";
    setProjects([]);
    setProjectsLoaded(false);
    setActiveProjectId("");
    setSnapshot(null);
    setSelectedNodeId(null);
    setReviewingChangeSetId(null);
    setFetchedReviewChangeSet(null);
    setReviewOverrides({});
    setFilter(INITIAL_FILTER);
    setPendingDeleteNode(null);
    setShowNewNodeModal(false);
    setShowNewGroupModal(false);
    const resolvedMode = resolveInitialWorkflowViewMode({
      hasNodeDeepLink: false,
      storage: typeof localStorage !== "undefined" ? localStorage : undefined,
      priorStateHint: initialWorkflowPref.returningUserDefault,
    }).mode;
    setWorkflowViewMode(resolvedMode);
    const freshNav = createNavHistory({
      tab: "workflow",
      workflowViewMode: resolvedMode,
      groupId: "all",
      nodeId: null,
      settingsSection: null,
    });
    navHistoryRef.current = freshNav;
    setNavHistory(freshNav);
    setOverviewPanel(null);
    setServerOnline(true);
    setOfflineFailures(0);
    setRealtimeState("connecting");
    notifiedConflictsRef.current.clear();
    setOnboardingModalStage(null);
    setOnboardingWelcomeMode(false);
    setSimulationGuideActive(false);
    prevHasLiveAgentRef.current = null;
    simAutoAdvancedRef.current = false;
    if (simAutoAdvanceTimerRef.current !== null) {
      window.clearTimeout(simAutoAdvanceTimerRef.current);
      simAutoAdvanceTimerRef.current = null;
    }
    welcomeCheckedProfileKeyRef.current = null;
  }, [initialWorkflowPref.returningUserDefault]);

  const handleSessionExpired = useCallback(
    (profileId: string) => {
      const updated = markProfileExpired(profileId, true);
      resetWorkspaceState();
      setSavedProfiles(updated);
      const cur = updated.find((p) => p.id === profileId) ?? null;
      setActiveProfile(cur);
      setShowAddAccountModal(false);
      setReauthTarget(null);
      setSettingsSection(null);
      setOnboardingModalStage(null);
      setOnboardingWelcomeMode(false);
      setSimulationGuideActive(false);
    },
    [resetWorkspaceState],
  );

  useEffect(() => {
    return onAuthUnauthorized((rejectedToken) => {
      const current = getActiveProfile();
      if (!current || !isProfileSessionValid(current) || current.sessionToken !== rejectedToken) {
        return;
      }
      handleSessionExpired(current.id);
    });
  }, [handleSessionExpired]);

  const loadProjectsAndSnapshot = useCallback(
    async (targetProjectId?: string, memberId?: string): Promise<ProjectSnapshot | null> => {
      const profile = getActiveProfile();
      if (!profile || !isProfileSessionValid(profile)) return null;
      const seq = ++reqSeqRef.current;
      const isStale = () => {
        if (seq !== reqSeqRef.current) return true;
        const current = getActiveProfile();
        return (
          !current ||
          current.id !== profile.id ||
          current.sessionToken !== profile.sessionToken
        );
      };
      const statusOf = (e: unknown) => (e as { status?: number } | null)?.status;
      try {
        const list = await rossyApi.listProjects();
        if (isStale()) return null;
        setServerOnline(true);
        setOfflineFailures(0);
        setProjects(list.projects);
        setProjectsLoaded(true);

        const preferred = targetProjectId || pendingWebTarget.current || activeProjectIdRef.current;
        const preferredValid =
          Boolean(preferred) && list.projects.some((p) => p.id === preferred);
        const firstChoice = preferredValid ? preferred : (list.projects[0]?.id ?? "");
        if (!firstChoice) {
          activeProjectIdRef.current = "";
          setActiveProjectId("");
          setSnapshot(null);
          return null;
        }

        const candidates = [
          firstChoice,
          ...list.projects.map((p) => p.id).filter((id) => id !== firstChoice),
        ].slice(0, 3);
        const effectiveMember = memberId || profile.memberId;
        let snap: ProjectSnapshot | null = null;
        let lastClientError: unknown = null;
        for (const candidateId of candidates) {
          try {
            snap = await rossyApi.getSnapshot(candidateId, effectiveMember);
            break;
          } catch (snapErr) {
            if (isStale()) return null;
            const st = statusOf(snapErr);
            if (st === 401 || !(typeof st === "number" && st >= 400 && st < 500)) throw snapErr;
            lastClientError = snapErr;
          }
        }
        if (isStale()) return null;
        if (!snap) throw lastClientError;
        const loaded: ProjectSnapshot = snap;

        const chosenId = loaded.project.id;
        if (pendingWebTarget.current && pendingWebTarget.current === chosenId && initialQuery.nodeId &&
            loaded.nodes.some(n => n.id === initialQuery.nodeId)) {
          setSelectedNodeId(initialQuery.nodeId);
          setWorkflowViewMode("overview");
          setActiveTab(initialQuery.view);
        }
        pendingWebTarget.current = undefined;
        activeProjectIdRef.current = chosenId;
        setActiveProjectId(chosenId);
        if (preferred && chosenId !== preferred) {
          showToast(`原项目不可访问，已切换到 ${loaded.project.name}`);
        }
        setSnapshot(loaded);
        setSelectedNodeId((prev) =>
          prev && loaded.nodes.some((n) => n.id === prev) ? prev : null,
        );
        setFilter((prev) => {
          if (
            prev.groupId !== "all" &&
            prev.groupId !== "__ungrouped__" &&
            !loaded.groups.some((g) => g.id === prev.groupId && !g.archivedAt)
          ) {
            return { ...prev, groupId: "all" };
          }
          return prev;
        });
        return loaded;
      } catch (err) {
        if (isStale()) return null;
        const status = statusOf(err);
        if (status === 401) {
          handleSessionExpired(profile.id);
          return null;
        }
        if (err instanceof TypeError || (typeof status === "number" && status >= 500)) {
          setServerOnline(false);
          setOfflineFailures((n) => n + 1);
          return null;
        }
        const shownId = snapshotRef.current?.project.id ?? "";
        activeProjectIdRef.current = shownId;
        setActiveProjectId(shownId);
        showToast(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [handleSessionExpired, showToast],
  );

  const refreshWorkspace = useCallback(() => {
    void loadProjectsAndSnapshot();
  }, [loadProjectsAndSnapshot]);

  const handleToggleExpandAllSubNodes = useCallback(() => {
    setExpandAllSubNodes((v) => !v);
  }, []);

  const handleFocusNodeComposer = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId);
    setInspectorCollapsed(false);
    setFocusComposerNonce((n) => n + 1);
  }, []);

  const handleCloseNewNodeModal = useCallback(() => {
    setShowNewNodeModal(false);
    setNewNodePreset(null);
  }, []);

  const handleOpenFollowUpModal = useCallback((upstreamNode: EnrichedWorkNode) => {
    setNewNodePreset({
      dependsOn: [upstreamNode.id],
      groupIds: upstreamNode.groupIds ?? [],
      track: upstreamNode.track,
    });
    setShowNewNodeModal(true);
  }, []);

  const handleOpenChangeSetReview = useCallback(
    (changeSetId: string) => {
      setActiveTab("workflow");
      setWorkflowViewMode("map");
      setSelectedNodeId(null);
      setReviewOverrides({});
      setReviewingChangeSetId(changeSetId);
      setInspectorCollapsed(false);
      const local = snapshotRef.current?.pendingGraphChangeSets?.find((c) => c.id === changeSetId);
      if (local) {
        setFetchedReviewChangeSet(local);
      } else {
        void rossyApi
          .getGraphChangeSet(changeSetId)
          .then((res) => setFetchedReviewChangeSet(res.changeSet))
          .catch(() => {});
      }
    },
    [],
  );

  const handleCloseChangeSetReview = useCallback(() => {
    setReviewingChangeSetId(null);
    setFetchedReviewChangeSet(null);
    setReviewOverrides({});
  }, []);

  const handleFlagWrongEdge = useCallback(
    async (nodeId: string, depNodeId: string) => {
      await rossyApi.flagWrongEdge(nodeId, depNodeId, "画布中标记该依赖不准确");
      showToast("已将该连线降级为软关联参考，并记录反馈");
      void loadProjectsAndSnapshot();
    },
    [loadProjectsAndSnapshot, showToast],
  );

  useEffect(() => {
    if (!activeProfile || !isProfileSessionValid(activeProfile)) return;
    void loadProjectsAndSnapshot(undefined, activeProfile.memberId);
  }, [activeProfile, loadProjectsAndSnapshot]);

  // Offline exponential-backoff auto-retry
  useEffect(() => {
    if (serverOnline || !activeProfile || !isProfileSessionValid(activeProfile)) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(Math.max(offlineFailures, 1), 5));
    const timer = setTimeout(() => {
      void loadProjectsAndSnapshot();
    }, delay);
    return () => clearTimeout(timer);
  }, [serverOnline, offlineFailures, activeProfile, loadProjectsAndSnapshot]);

  const hasBlockingDialog = Boolean(
    showCommandPalette ||
      showNewNodeModal ||
      showWeeklyReportModal ||
      showTeamLoreModal ||
      showEfficiencyModal ||
      showNewProject ||
      showNewGroupModal ||
      showAddAccountModal ||
      onboardingModalStage !== null ||
      pendingDeleteNode,
  );
  const hasOpenModal = Boolean(settingsSection || hasBlockingDialog);

  const canGoBack = canNavBack(navHistory);
  const canGoForward = canNavForward(navHistory);

  // Non-canvas macOS two-finger horizontal swipe navigation (right = back, left = forward)
  const swipeIndicator = useTrackpadSwipeNav({
    enabled: Boolean(isProfileSessionValid(activeProfile) && !hasBlockingDialog),
    canGoBack,
    canGoForward,
    onBack: handleNavBack,
    onForward: handleNavForward,
  });

  // Mouse hardware Back / Forward side buttons (button 3 / button 4)
  useEffect(() => {
    const onMouseUp = (e: MouseEvent) => {
      if (hasBlockingDialog) return;
      if (e.button === 3) {
        e.preventDefault();
        handleNavBack();
      } else if (e.button === 4) {
        e.preventDefault();
        handleNavForward();
      }
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  }, [hasBlockingDialog, handleNavBack, handleNavForward]);

  // Scoped global shortcuts: ⌘←/⌘→ (and ⌘[/⌘]) nav, ⌘K search, ⌘, settings, ⌘\ inspector, N new node, G+I/W/B
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const inEditable =
        isEditableElement(e.target) || isEditableElement(document.activeElement);

      // Primary navigation shortcuts: ⌘← / ⌘→ (macOS) & Alt+← / Alt+→, strictly yielding inside text inputs
      if (
        !hasBlockingDialog &&
        !inEditable &&
        ((e.metaKey && !e.ctrlKey && !e.altKey) || (e.altKey && !e.metaKey && !e.ctrlKey)) &&
        (e.key === "ArrowLeft" || e.key === "ArrowRight")
      ) {
        e.preventDefault();
        if (e.key === "ArrowLeft") handleNavBack();
        else handleNavForward();
        return;
      }

      // Secondary navigation aliases: ⌘[ / ⌘] (or Ctrl+[ / Ctrl+])
      if (
        !hasBlockingDialog &&
        !inEditable &&
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        (e.key === "[" || e.key === "]")
      ) {
        e.preventDefault();
        if (e.key === "[") handleNavBack();
        else handleNavForward();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setSettingsSection((prev) => (prev ? null : "my_agents"));
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowCommandPalette((v) => !v);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        handleToggleSidebar();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        setInspectorCollapsed((v) => !v);
        return;
      }
      if (e.key === "Escape" && isNarrowViewport && narrowSidebarOpen) {
        e.preventDefault();
        setNarrowSidebarOpen(false);
        setShowAccountMenu(false);
        return;
      }
      if (hasOpenModal) return;
      if (inEditable) return;
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setShowCommandPalette(true);
        return;
      }
      if (e.key === "Escape" && reviewingChangeSetId) {
        e.preventDefault();
        handleCloseChangeSetReview();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (k === "n" && snapshotRef.current) {
        e.preventDefault();
        setNewNodePreset(activeGroupId ? { groupIds: [activeGroupId] } : null);
        setShowNewNodeModal(true);
        return;
      }
      if (k === "g") {
        gChordRef.current = Date.now();
        return;
      }
      if (Date.now() - gChordRef.current < 900) {
        if (k === "i") {
          e.preventDefault();
          setActiveTab("inbox");
          gChordRef.current = 0;
        } else if (k === "w") {
          e.preventDefault();
          setActiveTab("workflow");
          gChordRef.current = 0;
        } else if (k === "b") {
          e.preventDefault();
          setActiveTab("worktrees");
          gChordRef.current = 0;
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    hasBlockingDialog,
    hasOpenModal,
    activeGroupId,
    reviewingChangeSetId,
    handleCloseChangeSetReview,
    handleNavBack,
    handleNavForward,
    handleToggleSidebar,
    isNarrowViewport,
    narrowSidebarOpen,
  ]);

  // Multiplayer Canvas Presence (live focus + remote cursors + follow mode)
  const selectedNodeIdRef = useRef<string | null>(null);
  selectedNodeIdRef.current = selectedNodeId;
  const suppressLeavingPresenceRef = useRef(false);

  useEffect(() => {
    if (snapshot?.presence) {
      setLivePresence(snapshot.presence);
    }
  }, [snapshot?.project.id, snapshot?.presence]);

  useEffect(() => {
    if (!activeProfile || !isProfileSessionValid(activeProfile) || !activeProjectId || !serverOnline) {
      setLivePresence([]);
      setFollowingMemberId(null);
      return;
    }
    suppressLeavingPresenceRef.current = false;
    const privacy = deviceSettings.presencePrivacy ?? "full";
    if (privacy === "invisible") {
      void rossyApi.heartbeatPresence(activeProjectId, { leaving: true }).catch(() => {});
      return;
    }
    const projectId = activeProjectId;
    const sendBeat = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void rossyApi
        .heartbeatPresence(projectId, {
          focusedNodeId: privacy === "online_only" ? null : selectedNodeIdRef.current,
          mode:
            privacy === "online_only"
              ? "viewing"
              : selectedNodeIdRef.current
                ? "reviewing"
                : "viewing",
        })
        .then((res) => {
          if (Array.isArray(res.presence)) setLivePresence(res.presence);
        })
        .catch(() => {
          // ephemeral presence errors are non-fatal
        });
    };
    sendBeat();
    const timer = setInterval(sendBeat, 15_000);
    return () => {
      clearInterval(timer);
      if (!suppressLeavingPresenceRef.current) {
        void rossyApi.heartbeatPresence(projectId, { leaving: true }).catch(() => {});
      }
    };
  }, [activeProfile, activeProjectId, serverOnline, selectedNodeId, deviceSettings.presencePrivacy]);

  const handleCanvasCursorMove = useCallback(
    (flowX: number, flowY: number) => {
      if (!activeProfile || !isProfileSessionValid(activeProfile) || !activeProjectId || !serverOnline) {
        return;
      }
      if ((deviceSettingsRef.current.presencePrivacy ?? "full") !== "full") {
        return;
      }
      void rossyApi
        .heartbeatPresence(activeProjectId, {
          focusedNodeId: selectedNodeIdRef.current,
          cursorX: flowX,
          cursorY: flowY,
          mode: selectedNodeIdRef.current ? "reviewing" : "viewing",
        })
        .catch(() => {});
    },
    [activeProfile, activeProjectId, serverOnline],
  );

  // Realtime SSE + Zero-Touch Silent Tier-1 Triage Daemon + Notification Preferences
  const [sseEpoch, setSseEpoch] = useState(0);
  const sseRetryRef = useRef(0);
  useEffect(() => {
    if (!activeProfile || !isProfileSessionValid(activeProfile) || !activeProjectId || !serverOnline) return;
    const memberId = activeProfile.memberId;
    const projectId = activeProjectId;
    let disposed = false;
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    let resubscribeTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingConflictNotify = false;
    let pendingConflictBranch = "";

    const notify = (
      category:
        | "requests"
        | "elicitations"
        | "drafts"
        | "conflicts"
        | "handoffs"
        | "annotations"
        | "coordinatorProposals"
        | "coordinationTickets"
        | "planReviews"
        | "agentErrors"
        | "leaseConflicts"
        | "steering",
      title: string,
      body: string,
      forceBlocking = false,
    ) => {
      const prefs = deviceSettingsRef.current.notifications;
      if (!prefs.desktopEnabled) return;
      if (prefs[category] === false) return;
      if ((prefs.mutedProjectIds ?? []).includes(projectId)) return;
      const canBypass = forceBlocking && (prefs.allowUrgentBypassDnd ?? true);
      if (prefs.dndEnabled && !canBypass && isInsideDndWindow(prefs.dndStart, prefs.dndEnd)) {
        return;
      }
      playNotificationChime(prefs.soundMode);
      nativeBridge.sendDesktopNotification(title, body).catch((err: unknown) => {
        console.warn("[rossy] desktop notification failed", err);
      });
    };

    const notifyNewConflicts = (snap: ProjectSnapshot, branch: string) => {
      const now = Date.now();
      const seen = notifiedConflictsRef.current;
      for (const [key, at] of seen) {
        if (now - at > 10 * 60_000) seen.delete(key);
      }
      const myFresh = snap.conflicts.filter(
        (c) =>
          c.participants.some((p) => p.memberId === memberId) &&
          !seen.has(`${c.repoName}::${c.filePath}`),
      );
      if (myFresh.length === 0) return;
      for (const c of myFresh) seen.set(`${c.repoName}::${c.filePath}`, now);
      const first = myFresh[0]!;
      notify(
        "conflicts",
        "Rossy：有文件冲突",
        myFresh.length === 1
          ? `${first.repoName}/${first.filePath} 和队友的修改重叠${branch ? `（分支 ${branch}）` : ""}`
          : `${first.filePath} 等 ${myFresh.length} 个文件和队友的修改重叠${branch ? `（分支 ${branch}）` : ""}`,
        true,
      );
    };

    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        reloadTimer = null;
        const wantConflictNotify = pendingConflictNotify;
        const branch = pendingConflictBranch;
        pendingConflictNotify = false;
        pendingConflictBranch = "";
        void loadProjectsAndSnapshot(projectId, memberId).then((snap) => {
          if (disposed || !snap || !wantConflictNotify) return;
          notifyNewConflicts(snap, branch);
        });
      }, 250);
    };

    const unsubscribe = subscribeRossyEvents(
      projectId,
      memberId,
      (eventType, data) => {
        if (eventType === "presence.updated") {
          const nextPresence = Array.isArray(data.presence)
            ? (data.presence as ProjectPresenceMember[])
            : [];
          setLivePresence(nextPresence);
          const followId = followingMemberIdRef.current;
          if (followId) {
            const target = nextPresence.find((p) => p.memberId === followId);
            if (target?.focusedNodeId && target.focusedNodeId !== selectedNodeIdRef.current) {
              handleSelectNode(target.focusedNodeId);
            }
          }
          return;
        }
        scheduleReload();
        const ds = deviceSettingsRef.current;

        if (eventType === "request.created") {
          const targets = Array.isArray(data.targetMemberIds)
            ? (data.targetMemberIds as string[])
            : [];
          const requestId = typeof data.requestId === "string" ? data.requestId : "";
          const bodyText = typeof data.body === "string" ? data.body : "";
          const authorMemberId =
            typeof data.authorMemberId === "string" ? data.authorMemberId : "";
          const isBlocking = data.blocking === true;
          const snap = snapshotRef.current;

          if (targets.includes(memberId) && authorMemberId !== memberId) {
            const sender =
              snap?.members.find((m) => m.id === authorMemberId)?.displayName ?? "队友";
            const isConflictReq = /^(?:文件冲突：|\u3010文件冲突\u3011)/.test(bodyText);
            const preview = bodyText.length > 72 ? `${bodyText.slice(0, 72)}…` : bodyText;
            notify(
              isConflictReq ? "conflicts" : "requests",
              isConflictReq
                ? "Rossy：文件冲突提醒"
                : isBlocking
                  ? "Rossy：阻塞请求"
                  : "Rossy：新请求",
              `${sender}：${preview || "请在待处理中查看"}`,
              isBlocking || isConflictReq,
            );
            showToast(
              isConflictReq
                ? `${sender} 发起了文件冲突提醒`
                : `收到 ${sender} 的新请求`,
            );
          }

          if (ds.tier1Enabled && targets.length === 0 && requestId && bodyText && snap) {
            const me = snap.members.find((m) => m.id === memberId);
            const myAgent = snap.agents.find((a) => a.ownerMemberId === memberId && !a.revokedAt);
            if (me && myAgent) {
              void (async () => {
                // Tier-1 API key is loaded securely from macOS Keychain inside Rust when unset
                const res = await nativeBridge.runTier1Triage({
                  requestText: bodyText,
                  memberSummary: me.manifest.summary,
                  keywords: me.manifest.keywords,
                  ...(ds.tier1ApiBase.trim() ? { apiBaseUrl: ds.tier1ApiBase.trim() } : {}),
                  ...(ds.tier1Model.trim() ? { model: ds.tier1Model.trim() } : {}),
                });
                if (res) {
                  await rossyApi.submitOwnershipVote({
                    requestId,
                    agentId: myAgent.id,
                    ownerMemberId: me.id,
                    verdict: res.verdict,
                    confidence: res.confidence,
                    reason: res.reason,
                  });
                }
              })().catch((err: unknown) => {
                console.warn("[rossy] Tier-1 silent triage failed", err);
              });
            }
          }
        } else if (eventType === "elicitation.opened") {
          // B-11 fix: only notify when current member is a candidate or author
          const candIds = Array.isArray(data.candidateMemberIds)
            ? (data.candidateMemberIds as string[])
            : [];
          const authorId = typeof data.authorMemberId === "string" ? data.authorMemberId : "";
          const relevant =
            candIds.length === 0 || candIds.includes(memberId) || authorId === memberId;
          if (relevant) {
            notify(
              "elicitations",
              "Rossy：分工待确认",
              String(data.question ?? "需要确认该事项的负责人"),
            );
          }
        } else if (eventType === "draft.created") {
          notify(
            "drafts",
            "Rossy：有草稿待确认",
            `${String(data.agentName ?? "你的 Agent")} 起草了一条回复，确认后才会发出`,
          );
        } else if (eventType === "worktree.conflict_detected") {
          const branch = typeof data.branch === "string" ? data.branch : "";
          pendingConflictNotify = true;
          if (!pendingConflictBranch && branch) pendingConflictBranch = branch;
        } else if (
          eventType === "graph_changeset.created" ||
          eventType === "graph_changeset.awaiting_you"
        ) {
          const proposerId =
            typeof data.proposedBy === "string"
              ? data.proposedBy
              : typeof data.proposedByMemberId === "string"
                ? data.proposedByMemberId
                : "";
          const csId = typeof data.changeSetId === "string" ? data.changeSetId : "";
          const isAlreadyOpen = Boolean(csId && reviewingChangeSetIdRef.current === csId);
          if (!isAlreadyOpen && (proposerId !== memberId || eventType === "graph_changeset.awaiting_you")) {
            showToast("AI 已在画布上新建待确认节点，可直接点击确认或忽略");
          }
        } else if (eventType === "artifact.handoff_delivered") {
          const recipients = Array.isArray(data.recipientMemberIds)
            ? (data.recipientMemberIds as string[])
            : [];
          const senderId = typeof data.senderMemberId === "string" ? data.senderMemberId : "";
          if (recipients.includes(memberId) && senderId !== memberId) {
            const snap = snapshotRef.current;
            const sender =
              snap?.members.find((m) => m.id === senderId)?.displayName ?? "队友";
            const docTitle = typeof data.title === "string" ? data.title : "交接文档";
            const ver = typeof data.version === "number" ? ` v${data.version}` : "";
            const sum = typeof data.summary === "string" ? data.summary : "";
            notify(
              "handoffs",
              "Rossy：收到新交接文档（待同意直读）",
              `${sender} 交付了 ${docTitle}${ver}${sum ? `：${sum.slice(0, 60)}` : ""}`,
              true,
            );
            showToast(`${sender} 交付了 ${docTitle}${ver}，可一键同意推给个人 Agent`);
          }
        } else if (eventType === "coordinator.proposal_created") {
          const targets = Array.isArray(data.targetMemberIds)
            ? (data.targetMemberIds as string[])
            : [];
          if (targets.length === 0 || targets.includes(memberId)) {
            const propTitle = typeof data.title === "string" ? data.title : "跨人协同建议待确认";
            notify(
              "coordinatorProposals",
              "Rossy 协作助手：新建议待确认",
              propTitle,
              data.severity === "urgent",
            );
          }
        } else if (
          eventType === "coordinator.ticket_opened" ||
          eventType === "coordinator.round_advanced"
        ) {
          const reqMembers = Array.isArray(data.requestedMemberIds)
            ? (data.requestedMemberIds as string[])
            : [];
          const ticketId = typeof data.ticketId === "string" ? data.ticketId : "";
          const roundNum = typeof data.round === "number" ? data.round : 1;
          if (reqMembers.includes(memberId)) {
            notify(
              "coordinationTickets",
              roundNum > 1
                ? `Rossy：第 ${roundNum} 轮多方协商推进`
                : "Rossy：跨成员联合评估工单",
              roundNum > 1
                ? "你的个人 Agent 收到新一轮协商简报，等待复核回应"
                : "你的个人 Agent 收到一份新的跨节点协同评估工单",
            );
            // Phase 3: Opt-in local read-only background responder
            const pCfg = ds.proactiveResponder;
            const dndBlocked = Boolean(
              pCfg?.respectDnd && ds.notifications.dndEnabled,
            );
            if (pCfg?.enabled && pCfg.autoEvalTickets && ticketId && !dndBlocked) {
              const snap = snapshotRef.current;
              const me = snap?.members.find((m) => m.id === memberId);
              enqueueProactiveTicketEval({
                ticketId,
                projectId,
                memberSummary: me?.manifest.summary ?? "研发成员",
                deviceSettings: ds,
                onDirtyWorkspaceDetected: () => {
                  const latestDs = deviceSettingsRef.current;
                  handleUpdateDeviceSettings({
                    ...latestDs,
                    proactiveResponder: {
                      ...(latestDs.proactiveResponder ?? pCfg),
                      enabled: false,
                    },
                  });
                  showToast("安全熔断：后台只读评估检测到工作区变动，已自动关闭主动响应器");
                },
                onSubmitted: (summary) => {
                  showToast(`本地只读 Agent 已自动提交评估：${summary.slice(0, 48)}`);
                },
              });
            }
          }
        } else if (eventType === "acceptance_brief.created") {
          showToast("已生成研发交付验收清单草稿，请确认测试环境后发给验收方");
        } else if (eventType === "acceptance_brief.sent") {
          const reviewers = Array.isArray(data.reviewerMemberIds)
            ? (data.reviewerMemberIds as string[])
            : [];
          if (reviewers.includes(memberId)) {
            notify(
              "handoffs",
              "Rossy：收到研发交付待验收清单",
              "研发已发出新版验收清单，点击打开逐条核验或一键通过",
              true,
            );
            showToast("收到研发交付验收清单，请在节点文档页查看并核验");
          }
        } else if (eventType === "acceptance_brief.decided" && data.decidedByMemberId !== memberId) {
          const dec = typeof data.decision === "string" ? data.decision : "";
          showToast(
            dec === "accept"
              ? "成果验收已通过"
              : "成果已退回修改",
          );
        } else if (eventType === "agent_session.updated") {
          const st = typeof data.state === "string" ? data.state : "";
          const planStatus = typeof data.planStatus === "string" ? data.planStatus : "";
          const agentLabel = typeof data.agentName === "string" ? data.agentName : "Agent";
          if (planStatus === "proposed") {
            notify(
              "planReviews",
              "Rossy：Agent 预执行方案待审批",
              `${agentLabel} 提交了新的执行方案，请确认后继续推进`,
            );
          } else if ((st === "error" || st === "awaiting_input" || st === "stale") && data.memberId === memberId) {
            const id = typeof data.nodeId === "string" ? data.nodeId : "";
            if (id && ds.notifications.agentErrors !== false && !(ds.notifications.mutedProjectIds ?? []).includes(projectId)
              && !(ds.notifications.dndEnabled && isInsideDndWindow(ds.notifications.dndStart, ds.notifications.dndEnd))) {
              showToast(agentLabel + t(" 会话需要处理"," needs attention"), {
                label:t("定位到节点","Show node"),
                onUndo:()=>{ if(activeProjectIdRef.current === projectId) locateInOverview(id); }
              });
            }
            notify(
              "agentErrors",
              st !== "awaiting_input" ? "Rossy：Agent 会话异常中断" : "Rossy：Agent 正在等待你的输入",
              `${agentLabel} 需要关注`,
              st === "error",
            );
          }
        } else if (eventType === "steering.created") {
          const targetMember = typeof data.targetMemberId === "string" ? data.targetMemberId : "";
          const authorId = typeof data.authorMemberId === "string" ? data.authorMemberId : "";
          const isUrgent = data.priority === "urgent";
          if (targetMember === memberId && authorId !== memberId) {
            const steerBody = typeof data.body === "string" ? data.body : "收到新的中途纠偏指令";
            notify(
              "steering",
              isUrgent ? "Rossy：紧急中途纠偏" : "Rossy：中途纠偏指令",
              steerBody.slice(0, 80),
              isUrgent,
            );
            if (ds.proactiveResponder?.enabled && ds.proactiveResponder.activeCodexThreadId?.trim()) {
              void tryHotInjectToActiveCodex({
                deviceSettings: ds,
                projectId,
                targetId: String(data.directiveId ?? "steering"),
                message: `[Rossy 中途纠偏指令] ${steerBody}`,
              });
            }
          }
        } else if (eventType === "file_lease.updated") {
          const conflictCount = Number(data.conflictCount ?? 0);
          const holder = typeof data.holderMemberId === "string" ? data.holderMemberId : "";
          if (conflictCount > 0 && holder !== memberId) {
            notify(
              "leaseConflicts",
              "Rossy：文件租约重叠预警",
              `检测到 ${conflictCount} 处文件租约与队友编辑区域重叠`,
              true,
            );
          }
        } else if (eventType === "agent_dispatch.updated") {
          const reason = typeof data.reason === "string" ? data.reason : "";
          const targetMember = typeof data.memberId === "string" ? data.memberId : "";
          const recipientMember = typeof data.recipientMemberId === "string" ? data.recipientMemberId : "";
          const status = typeof data.status === "string" ? data.status : "";
          const agentLabel = typeof data.agentName === "string" ? data.agentName : "个人 Agent";
          if (
            (reason === "artifact.read_by_agent" || reason === "agent_dispatch.consumed") &&
            targetMember === memberId
          ) {
            showToast(`${agentLabel} 已自动读取你同意的交接内容`);
          } else if (
            status === "approved_for_agent" &&
            recipientMember === memberId &&
            ds.proactiveResponder?.enabled &&
            ds.proactiveResponder.activeCodexThreadId?.trim()
          ) {
            const dspId = typeof data.dispatchId === "string" ? data.dispatchId : "dispatch";
            const artId = typeof data.artifactId === "string" ? data.artifactId : "";
            void tryHotInjectToActiveCodex({
              deviceSettings: ds,
              projectId,
              targetId: dspId,
              message: artId
                ? `我已同意你读取 Rossy 交接文档 (artifactId=${artId})，请调用 rossy_read_artifact 读取完整正文并核对当前实现。`
                : `我已同意你读取 Rossy 最新交接任务 (dispatchId=${dspId})，请调用 rossy_get_my_inbox 同步并处理。`,
            });
          }
        }
      },
      {
        onOpen: (isReconnect) => {
          sseRetryRef.current = 0;
          setRealtimeState("live");
          if (isReconnect) scheduleReload();
        },
        onError: (closed) => {
          setRealtimeState("reconnecting");
          if (closed && !disposed) {
            scheduleReload();
            const delay = Math.min(30_000, 2000 * 2 ** Math.min(sseRetryRef.current, 4));
            sseRetryRef.current += 1;
            resubscribeTimer = setTimeout(() => setSseEpoch((n) => n + 1), delay);
          }
        },
      },
    );
    return () => {
      disposed = true;
      if (reloadTimer) clearTimeout(reloadTimer);
      if (resubscribeTimer) clearTimeout(resubscribeTimer);
      unsubscribe();
    };
  }, [activeProfile, activeProjectId, serverOnline, sseEpoch, loadProjectsAndSnapshot, showToast]);

  // B-14 fix: check `disposed` after EVERY await so stopping auto-watch never leaks listeners or restarts watcher
  const activeProjectRepoPath =
    (activeProjectId && deviceSettings.repoPathsByProject?.[activeProjectId]) ||
    deviceSettings.repoPath;
  const activeWatchInterval = deviceSettings.autoWatchIntervalSec ?? 12;

  useEffect(() => {
    if (
      !isTauriRuntime() ||
      !activeProfile ||
      !isProfileSessionValid(activeProfile) ||
      !deviceSettings.autoWatchEnabled ||
      !activeProjectRepoPath
    ) {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void (async () => {
      const fn = await nativeBridge.listenWorktreeChanges((entries) => {
        if (disposed) return;
        const snap = snapshotRef.current;
        if (!snap || entries.length === 0) return;
        const targetNodeId =
          (deviceSettingsRef.current.autoWatchTargetNodeId &&
          snap.nodes.some((n) => n.id === deviceSettingsRef.current.autoWatchTargetNodeId)
            ? deviceSettingsRef.current.autoWatchTargetNodeId
            : snap.nodes.find((n) => n.track === "engineering")?.id ?? snap.nodes[0]?.id) || "";
        if (!targetNodeId) return;
        const myAgent = snap.agents.find(
          (a) => a.ownerMemberId === activeProfile.memberId && !a.revokedAt,
        );
        void Promise.allSettled(
          entries.map((entry) =>
            rossyApi.reportWorktree({
              ownerMemberId: activeProfile.memberId,
              agentId: myAgent?.id ?? `local_${activeProfile.memberId}`,
              nodeId: targetNodeId,
              repoName: entry.repoName,
              branch: entry.branch,
              worktreePath: entry.worktreePath,
              changedFiles: entry.changedFiles,
              latestCommit: entry.latestCommit,
              testStatus: "unknown",
            }),
          ),
        ).then(() => {
          if (!disposed) void loadProjectsAndSnapshot();
        });
      });

      if (disposed) {
        fn();
        return;
      }
      unlisten = fn;

      const msg = await nativeBridge.startWorktreeWatcher(
        activeProjectRepoPath,
        activeWatchInterval,
      );
      if (disposed) {
        void nativeBridge.stopWorktreeWatcher();
        return;
      }
      if (!msg) {
        console.warn("[rossy] auto worktree watcher failed to start");
      }
    })().catch((err: unknown) => {
      if (!disposed) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    });

    return () => {
      disposed = true;
      if (unlisten) unlisten();
      void nativeBridge.stopWorktreeWatcher();
    };
  }, [
    activeProfile,
    deviceSettings.autoWatchEnabled,
    activeProjectRepoPath,
    activeWatchInterval,
    deviceSettings.autoWatchTargetNodeId,
    loadProjectsAndSnapshot,
    showToast,
  ]);

  const handleSelectNode = useCallback((nodeId: string | null) => {
    setSelectedNodeId(nodeId);
    if (nodeId !== null) {
      setWorkflowViewMode(mode => mode === "overview" ? "map" : mode);
      setReviewingChangeSetId(null);
      setFetchedReviewChangeSet(null);
      setReviewOverrides({});
      setInspectorCollapsed(false);
    }
  }, []);

  // Unified group selection: sets filter.groupId directly (zero split lens vs filter state!)
  const handleSelectGroup = useCallback((groupId: string | null) => {
    setFilter((f) => ({ ...f, groupId: groupId ?? "all" }));
    setSelectedNodeId(null);
    if (groupId !== null) {
      setActiveTab("workflow");
      setInspectorCollapsed(false);
    }
  }, []);

  function handleSwitchAccountProfile(profile: SavedAccountProfile) {
    setShowAccountMenu(false);
    if (!isProfileSessionValid(profile)) {
      if (isProfileSessionValid(activeProfile)) {
        setReauthTarget({ serverUrl: profile.serverUrl, email: profile.email });
        setShowAddAccountModal(true);
        showToast(`${profile.displayName} 登录已失效，请重新验证`);
      } else {
        setActiveProfileId(profile.id);
        setActiveProfile(profile);
      }
      return;
    }
    setActiveProfileId(profile.id);
    resetWorkspaceState();
    setActiveProfile(profile);
    setSavedProfiles(listSavedProfiles());
    showToast(`已切换到 ${profile.displayName}（${profile.workspaceName}）`);
  }

  async function handleLogoutCurrentProfile() {
    if (!activeProfile) return;
    suppressLeavingPresenceRef.current = true;
    if (activeProjectId && serverOnline && isProfileSessionValid(activeProfile)) {
      await rossyApi.heartbeatPresence(activeProjectId, { leaving: true }).catch(() => {});
    }
    try {
      await rossyApi.logout();
    } catch {
      // ignore if already expired
    }
    const next = removeSavedProfile(activeProfile.id);
    resetWorkspaceState();
    setSavedProfiles(listSavedProfiles());
    setActiveProfile(next);
    setShowAccountMenu(false);
    showToast(next ? `已退出，切换到 ${next.displayName}` : "已退出登录");
  }

  async function handleCreatePeerGroup() {
    if (!snapshot || !newGroupName.trim()) return;
    try {
      const res = await rossyApi.createGroup(snapshot.project.id, {
        name: newGroupName.trim(),
        description: newGroupDesc.trim(),
        color: newGroupColor,
        memberIds: Array.from(new Set([currentMemberId, ...newGroupMemberIds])),
      });
      setNewGroupName("");
      setNewGroupDesc("");
      setNewGroupMemberIds([]);
      setShowNewGroupModal(false);
      setFilter((f) => ({ ...f, groupId: res.group.id }));
      setSelectedNodeId(null);
      setActiveTab("workflow");
      setInspectorCollapsed(false);
      showToast(`已创建小组 ${res.group.name}`);
      void loadProjectsAndSnapshot();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleConfirmDeleteNode() {
    if (!pendingDeleteNode || deletingNode) return;
    const target = pendingDeleteNode;
    setDeletingNode(true);
    try {
      await rossyApi.deleteNode(target.id);
      setPendingDeleteNode(null);
      if (selectedNodeId === target.id) {
        setSelectedNodeId(null);
      }
      showToast(`已删除节点 ${target.title}`, {
        label: "撤销",
        onUndo: async () => {
          await rossyApi.restoreNode(target.id);
          void loadProjectsAndSnapshot();
          setSelectedNodeId(target.id);
          showToast(`已恢复节点 ${target.title}`);
        },
      });
      void loadProjectsAndSnapshot();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingNode(false);
    }
  }

  async function handleStartLocalServer() {
    try {
      const res = await nativeBridge.startLocalSyncServer();
      if (res) {
        showToast(res);
        setTimeout(() => void loadProjectsAndSnapshot(), 1000);
      } else {
        showToast("请在终端运行 npm run server:start 启动本机服务器");
      }
    } catch (err) {
      showToast(
        `无法自动启动本机服务器：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async function handleCreateProject() {
    if (!newProjectName.trim()) return;
    try {
      const res = await rossyApi.createProject({
        name: newProjectName.trim(),
        description: newProjectDesc.trim(),
        defaultTrack: "engineering",
      });
      setNewProjectName("");
      setNewProjectDesc("");
      setShowNewProject(false);
      setSelectedNodeId(null);
      setFilter(INITIAL_FILTER);
      try {
        if (!localStorage.getItem(WORKFLOW_VIEW_MODE_KEY)) {
          setWorkflowViewMode("overview");
        }
      } catch {
        setWorkflowViewMode("overview");
      }
      await loadProjectsAndSnapshot(res.project.id, currentMemberId);
      showToast(`已创建项目 ${res.project.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  const currentMember = snapshot?.members.find((m) => m.id === currentMemberId);
  const isCurrentUserWorkspaceAdmin = Boolean(
    activeProfile?.authMode === "demo" ||
      currentMember?.workspaceRole === "admin" ||
      activeProfile?.workspaceRole === "admin",
  );
  const canRenameProject = Boolean(
    snapshot &&
      (isCurrentUserWorkspaceAdmin ||
        snapshot.project.adminMemberIds?.includes(currentMemberId)),
  );

  useEffect(() => {
    setEditingProjectName(false);
    setSavingProjectName(false);
    projectNameCancellingRef.current = false;
    projectNameComposingRef.current = false;
    projectNameSubmittingRef.current = false;
  }, [snapshot?.project.id, activeTab]);

  useEffect(() => {
    if (!editingProjectName) return;
    const el = projectNameInputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [editingProjectName]);

  function startEditingProjectName() {
    if (!snapshot || !canRenameProject || savingProjectName) return;
    projectNameCancellingRef.current = false;
    projectNameComposingRef.current = false;
    setProjectNameDraft(snapshot.project.name);
    setEditingProjectName(true);
  }

  function cancelEditingProjectName() {
    projectNameCancellingRef.current = true;
    setEditingProjectName(false);
    setProjectNameDraft(snapshot?.project.name ?? "");
  }

  async function commitProjectName(source: "enter" | "blur", rawValue?: string) {
    if (!snapshot || projectNameSubmittingRef.current) return;
    if (source === "blur" && projectNameCancellingRef.current) {
      projectNameCancellingRef.current = false;
      return;
    }
    const trimmed = (rawValue ?? projectNameDraft).trim();
    if (!trimmed) {
      if (source === "enter") {
        showToast("项目名称不能为空");
        projectNameInputRef.current?.focus();
        return;
      }
      setEditingProjectName(false);
      setProjectNameDraft(snapshot.project.name);
      return;
    }
    if (trimmed === snapshot.project.name) {
      setEditingProjectName(false);
      return;
    }
    projectNameSubmittingRef.current = true;
    setSavingProjectName(true);
    try {
      const { project: updated } = await rossyApi.updateProjectSettings(snapshot.project.id, {
        name: trimmed,
      });
      setSnapshot((prev) =>
        prev && prev.project.id === updated.id ? { ...prev, project: updated } : prev,
      );
      setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      setEditingProjectName(false);
      showToast("项目名称已更新");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
      projectNameInputRef.current?.focus();
    } finally {
      projectNameSubmittingRef.current = false;
      setSavingProjectName(false);
    }
  }

  const hasActiveFilter = Boolean(
    filter.q.trim() ||
      filter.memberId !== "all" ||
      filter.groupId !== "all" ||
      filter.priority !== "all" ||
      filter.timeRange !== "all" ||
      filter.track !== "all",
  );

  const memberIdsKey = snapshot?.members.map((m) => m.id).join("|") ?? "";
  useMemo(() => setIdentityOrder(memberIdsKey ? memberIdsKey.split("|") : []), [memberIdsKey]);

  const filteredNodes = useMemo(() => {
    if (!snapshot) return [];
    return filterSnapshotNodes(snapshot, filter, currentMemberId);
  }, [snapshot, filter, currentMemberId]);

  const filteredNodeIds = useMemo(
    () => new Set(filteredNodes.map((n) => n.id)),
    [filteredNodes],
  );

  const activeProjectGroups = useMemo(
    () => (snapshot?.groups ?? []).filter((g) => !g.archivedAt),
    [snapshot?.groups],
  );
  const myGroups = useMemo(
    () => activeProjectGroups.filter((g) => g.memberIds.includes(currentMemberId)),
    [activeProjectGroups, currentMemberId],
  );
  const otherGroups = useMemo(
    () => activeProjectGroups.filter((g) => !g.memberIds.includes(currentMemberId)),
    [activeProjectGroups, currentMemberId],
  );

  // Unified Inbox & Conflict Summary (single selector across entire app!)
  const inboxSummary = useActionQueue(snapshot, currentMemberId);

  const selectedNode = snapshot?.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const activeReviewChangeSet: GraphChangeSet | null = useMemo(() => {
    if (!reviewingChangeSetId) return null;
    const fromSnap = snapshot?.pendingGraphChangeSets?.find(
      (cs) => cs.id === reviewingChangeSetId,
    );
    if (fromSnap) return fromSnap;
    if (fetchedReviewChangeSet?.id === reviewingChangeSetId) {
      return fetchedReviewChangeSet;
    }
    return null;
  }, [reviewingChangeSetId, snapshot?.pendingGraphChangeSets, fetchedReviewChangeSet]);
  const avatarChar = (currentMember?.displayName ?? activeProfile?.displayName ?? "R").slice(-1);

  // Personal Agent honest status (active within 15m / standby / unconfigured)
  const personalAgentStatus = useMemo(
    () =>
      selectPersonalAgentStatus(
        snapshot?.agents ?? [],
        currentMemberId,
        Math.max(statusClockMs, Date.now()),
        locale,
      ),
    [snapshot?.agents, currentMemberId, statusClockMs, locale],
  );

  const projectProgressPct = useMemo(() => {
    if (!snapshot || snapshot.nodes.length === 0) return 0;
    const sum = snapshot.nodes.reduce(
      (acc, n) => acc + n.derivedState.completionPercent,
      0,
    );
    return Math.round(sum / snapshot.nodes.length);
  }, [snapshot]);

  const activeWorkspaceId = activeProfile?.workspaceId ?? "default";
  const onboardingDismissed = useMemo(() => {
    if (onboardingDismissedMap[activeWorkspaceId] !== undefined) {
      return onboardingDismissedMap[activeWorkspaceId]!;
    }
    try {
      return localStorage.getItem(`rossy.onboarding.dismissed.${activeWorkspaceId}`) === "1";
    } catch {
      return false;
    }
  }, [activeWorkspaceId, onboardingDismissedMap]);

  const handleDismissOnboarding = useCallback(() => {
    setOnboardingDismissedMap((prev) => ({ ...prev, [activeWorkspaceId]: true }));
    try {
      localStorage.setItem(`rossy.onboarding.dismissed.${activeWorkspaceId}`, "1");
    } catch {
      // ignore storage errors
    }
  }, [activeWorkspaceId]);

  const welcomeSeenStorageKey =
    activeProfile && isProfileSessionValid(activeProfile)
      ? `rossy_ai_welcome_seen::${activeProfile.serverUrl}::${activeProfile.memberId}`
      : null;

  const markWelcomeSeen = useCallback(() => {
    if (!welcomeSeenStorageKey) return;
    try {
      localStorage.setItem(welcomeSeenStorageKey, "1");
    } catch {
      // ignore storage errors
    }
  }, [welcomeSeenStorageKey]);

  const hasLivePersonalAgent = Boolean(
    activeProfile &&
      snapshot?.agents.some(
        (a) =>
          a.ownerMemberId === activeProfile.memberId &&
          !a.revokedAt &&
          Boolean(a.lastHeartbeatAt),
      ),
  );
  const hasSimulatedDrill = Boolean(
    snapshot?.nodes.some((n) => n.id.startsWith("node_sim_")),
  );

  // Spotlight first-run welcome modal: automatically invite brand-new users (who have no live AI yet)
  // to connect their personal AI before exploring the rest of the workspace.
  useEffect(() => {
    if (!activeProfile || !isProfileSessionValid(activeProfile) || !snapshot || !welcomeSeenStorageKey) {
      return;
    }
    if (hasLivePersonalAgent) {
      markWelcomeSeen();
      welcomeCheckedProfileKeyRef.current = welcomeSeenStorageKey;
      return;
    }
    if (welcomeCheckedProfileKeyRef.current === welcomeSeenStorageKey || (initialQuery.projectId && initialQuery.nodeId)) return;
    if (settingsSection || showAddAccountModal) return;
    welcomeCheckedProfileKeyRef.current = welcomeSeenStorageKey;
    try {
      if (localStorage.getItem(welcomeSeenStorageKey) === "1") return;
    } catch {
      // ignore storage errors
    }
    setOnboardingWelcomeMode(true);
    setOnboardingModalStage("connect");
  }, [
    activeProfile,
    snapshot,
    hasLivePersonalAgent,
    welcomeSeenStorageKey,
    settingsSection,
    showAddAccountModal,
    markWelcomeSeen,
  ]);

  // If a brand-new founder closed Step 1, installed their AI in terminal, and it connects live
  // for the first time while still on the starter sandbox, celebrate & open Stage 2 spotlight!
  useEffect(() => {
    if (!activeProfile || !isProfileSessionValid(activeProfile) || !snapshot) {
      prevHasLiveAgentRef.current = null;
      return;
    }
    const prev = prevHasLiveAgentRef.current;
    prevHasLiveAgentRef.current = hasLivePersonalAgent;
    if (
      prev === false &&
      hasLivePersonalAgent &&
      isCurrentUserWorkspaceAdmin &&
      !onboardingDismissed &&
      onboardingModalStage === null &&
      !simulationGuideActive &&
      !settingsSection &&
      !showAddAccountModal
    ) {
      const hasOnlyStarter =
        projects.length === 1 && isStarterProjectName(projects[0]?.name);
      const journey = firstCollaboration(snapshot, currentMemberId);
      if (hasOnlyStarter && !initialQuery.projectId && !journey.demoRead && !journey.read && !journey.output) {
        setOnboardingWelcomeMode(false);
        setOnboardingModalStage("simulate");
      }
    }
  }, [
    activeProfile,
    snapshot,
    hasLivePersonalAgent,
    isCurrentUserWorkspaceAdmin,
    onboardingDismissed,
    onboardingModalStage,
    simulationGuideActive,
    settingsSection,
    showAddAccountModal,
    projects,
  ]);

  // Handle GitHub OAuth callback fragment even if the user was already signed in (e.g. Add Account modal)
  useEffect(() => {
    if (typeof window === "undefined" || !activeProfile || !isProfileSessionValid(activeProfile)) {
      return;
    }
    const rawHash = window.location.hash.replace(/^#/, "");
    if (!rawHash) return;
    const hp = new URLSearchParams(rawHash);
    const ghCode = hp.get("github_auth")?.trim();
    const ghErr = hp.get("github_auth_error")?.trim();
    if (!ghCode && !ghErr) return;

    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}`,
    );

    if (ghErr) {
      showToast(trError(ghErr));
      return;
    }
    if (!ghCode) return;

    const cleanUrl = (activeProfile.serverUrl || window.location.origin).trim().replace(/\/$/, "");
    void rossyApi
      .exchangeGithubOAuthCode(cleanUrl, ghCode)
      .then((res) => {
        const profile = upsertSavedProfile(cleanUrl, res.user, res.sessionToken);
        setShowAddAccountModal(false);
        setReauthTarget(null);
        setSavedProfiles(listSavedProfiles());
        setActiveProfile(profile);
        showToast(t(`已通过 GitHub 切换到 ${profile.displayName}`, `Switched via GitHub to ${profile.displayName}`));
      })
      .catch((err) => {
        showToast(trError(err instanceof Error ? err.message : String(err)));
      });
  }, [activeProfile, showToast, t, trError]);

  // Complete OpenRouter OAuth PKCE callback seamlessly on the backend once signed in
  useEffect(() => {
    const pending = initialQuery.openRouterAuth;
    if (
      !pending ||
      openRouterAuthHandledRef.current ||
      !activeProfile ||
      !isProfileSessionValid(activeProfile) ||
      !projectsLoaded
    ) {
      return;
    }
    openRouterAuthHandledRef.current = true;
    clearPendingOpenRouterPkce();

    const targetProjectId = projects.some((p) => p.id === pending.projectId)
      ? pending.projectId
      : activeProjectId;
    if (!targetProjectId) return;

    if (targetProjectId !== activeProjectId) {
      setActiveProjectId(targetProjectId);
    }
    setSettingsSection("steward");
    showToast(t("正在完成 OpenRouter 授权连接…", "Completing OpenRouter connection…"));

    void rossyApi
      .exchangeCoordinatorOpenRouterPkce(targetProjectId, {
        code: pending.code,
        codeVerifier: pending.codeVerifier,
        model: pending.model,
        enabled: true,
        ...(pending.mode ? { mode: pending.mode } : {}),
      })
      .then(() => {
        showToast(
          t(
            "OpenRouter 一键授权成功，AI 深度理解已开启",
            "OpenRouter connected — AI Deep Understanding is now active",
          ),
        );
        window.dispatchEvent(new CustomEvent("rossy:coordinator-settings-updated"));
        void refreshWorkspace();
      })
      .catch((err) => {
        showToast(trError(err instanceof Error ? err.message : String(err)));
      });
  }, [
    initialQuery.openRouterAuth,
    activeProfile,
    projectsLoaded,
    projects,
    activeProjectId,
    refreshWorkspace,
    showToast,
    t,
    trError,
  ]);

  // Auto-advance from Stage 2B live canvas mission card to Stage 3 (Invite) once both
  // doc consumption by personal AI and AI draft node resolution are completed!
  useEffect(() => {
    if (!simulationGuideActive || !snapshot || !hasSimulatedDrill || onboardingModalStage !== null) {
      if (simAutoAdvanceTimerRef.current !== null) {
        window.clearTimeout(simAutoAdvanceTimerRef.current);
        simAutoAdvanceTimerRef.current = null;
      }
      return;
    }
    const simDispatchConsumed = (snapshot.agentDispatches ?? []).some(
      (d) =>
        d.recipientMemberId === currentMemberId &&
        (d.senderMemberId.startsWith("m_sim_") || d.sourceNodeId.startsWith("node_sim_")) &&
        d.status === "consumed_by_agent",
    );
    const hasPendingSimChangeSet = (snapshot.pendingGraphChangeSets ?? []).some(
      (cs) =>
        cs.proposedByMemberId.startsWith("m_sim_") ||
        cs.summary.startsWith("演示提案") ||
        cs.summary.toLowerCase().includes("demo"),
    );
    if (simDispatchConsumed && !hasPendingSimChangeSet && !simAutoAdvancedRef.current) {
      simAutoAdvancedRef.current = true;
      simAutoAdvanceTimerRef.current = window.setTimeout(() => {
        simAutoAdvanceTimerRef.current = null;
        setSimulationGuideActive(false);
        setOnboardingWelcomeMode(false);
        setOnboardingModalStage("invite");
      }, 900);
    }
  }, [
    simulationGuideActive,
    snapshot,
    hasSimulatedDrill,
    onboardingModalStage,
    currentMemberId,
  ]);

  useEffect(() => {
    return () => {
      if (simAutoAdvanceTimerRef.current !== null) {
        window.clearTimeout(simAutoAdvanceTimerRef.current);
        simAutoAdvanceTimerRef.current = null;
      }
    };
  }, []);

  const handleRunSimulation = useCallback(async () => {
    if (!activeProjectId || simBusy) return;
    setSimBusy(true);
    try {
      const res = await rossyApi.simulateTeammateHandoff(activeProjectId);
      simAutoAdvancedRef.current = false;
      setOnboardingModalStage(null);
      setOnboardingWelcomeMode(false);
      setSimulationGuideActive(true);
      setActiveTab("workflow");
      setWorkflowViewMode("map");
      setInspectorCollapsed(false);
      refreshWorkspace();
      setSelectedNodeId(res.downstreamNodeId);
      showToast(
        t(
          "已进入实景演练：左下角任务卡会陪你完成文档直读与画布确认落图",
          "Live drill started: follow the bottom-left mission card to test zero-copy handoff & AI draft confirmation",
        ),
      );
    } catch (err) {
      showToast(trError(err instanceof Error ? err.message : String(err)));
    } finally {
      setSimBusy(false);
    }
  }, [activeProjectId, refreshWorkspace, showToast, simBusy, t, trError]);

  const handleClearSimulation = useCallback(async () => {
    if (!activeProjectId || simBusy) return;
    setSimBusy(true);
    try {
      const res = await rossyApi.clearSimulatedTeammateHandoff(activeProjectId);
      if (selectedNodeId && res.removedNodeIds.includes(selectedNodeId)) {
        setSelectedNodeId(null);
      }
      setSimulationGuideActive(false);
      setReviewingChangeSetId(null);
      refreshWorkspace();
      showToast(t("已清理全部单人演练数据", "Cleared all simulated drill data"));
    } catch (err) {
      showToast(trError(err instanceof Error ? err.message : String(err)));
    } finally {
      setSimBusy(false);
    }
  }, [activeProjectId, refreshWorkspace, selectedNodeId, showToast, simBusy, t, trError]);

  const handleGraduateCreateProject = useCallback(
    async (input: {
      name: string;
      description: string;
      defaultTrack: ProjectTrack;
      starterProjectId?: string;
      starterCleanupAction: "archive" | "delete" | "keep";
    }): Promise<boolean> => {
      try {
        const res = await rossyApi.createProject({
          name: input.name,
          description: input.description,
          defaultTrack: input.defaultTrack,
        });
        let cleanupNote = "";
        if (input.starterProjectId && input.starterProjectId !== res.project.id) {
          if (input.starterCleanupAction === "archive") {
            await rossyApi.archiveProject(input.starterProjectId, true);
            cleanupNote = t("，已隐藏快速上手项目", " (Quickstart Project hidden)");
          } else if (input.starterCleanupAction === "delete") {
            await rossyApi.deleteProject(input.starterProjectId);
            cleanupNote = t("，已彻底删除快速上手项目", " (Quickstart Project deleted)");
          }
        }
        markWelcomeSeen();
        handleDismissOnboarding();
        setOnboardingModalStage(null);
        setOnboardingWelcomeMode(false);
        setSimulationGuideActive(false);
        setSelectedNodeId(null);
        setReviewingChangeSetId(null);
        setFilter(INITIAL_FILTER);
        setActiveTab("workflow");
        try {
          if (!localStorage.getItem(WORKFLOW_VIEW_MODE_KEY)) {
            setWorkflowViewMode("overview");
          }
        } catch {
          setWorkflowViewMode("overview");
        }
        await loadProjectsAndSnapshot(res.project.id, currentMemberId);
        showToast(
          t(
            `已创建正式项目 ${res.project.name}${cleanupNote}`,
            `Created project ${res.project.name}${cleanupNote}`,
          ),
        );
        return true;
      } catch (err) {
        showToast(trError(err instanceof Error ? err.message : String(err)));
        return false;
      }
    },
    [
      currentMemberId,
      handleDismissOnboarding,
      loadProjectsAndSnapshot,
      markWelcomeSeen,
      showToast,
      t,
      trError,
    ],
  );

  if (showAdminMetrics) {
    return (
      <Suspense fallback={<div className="flex h-screen items-center justify-center bg-paper text-body text-ink-2">Loading...</div>}>
        <AdminMetricsView
          onExit={() => {
            setShowAdminMetrics(false);
            try {
              const url = new URL(window.location.href);
              url.searchParams.delete("admin");
              if (url.hash.toLowerCase() === "#admin-metrics") url.hash = "";
              window.history.replaceState({}, "", url.pathname + url.search + url.hash);
            } catch {
              // ignore history errors
            }
          }}
        />
      </Suspense>
    );
  }

  // Require a valid authenticated session whenever no profile exists or the active session has expired
  if (!activeProfile || !isProfileSessionValid(activeProfile)) {
    const otherValidProfiles = savedProfiles.filter((p) => isProfileSessionValid(p));
    return (
      <Suspense fallback={<div className="flex h-screen items-center justify-center bg-paper text-body text-ink-2">Loading...</div>}>
        <AuthScreen
          key={activeProfile?.id ?? "fresh"}
          initialServerUrl={activeProfile?.serverUrl}
          expiredProfile={activeProfile ?? undefined}
          otherValidProfiles={otherValidProfiles}
          onSwitchValidProfile={(profile) => handleSwitchAccountProfile(profile)}
          onDismissExpiredProfile={(profileId) => {
            const next = removeSavedProfile(profileId);
            setSavedProfiles(listSavedProfiles());
            setActiveProfile(next);
          }}
          onAuthenticated={(profile, info) => {
            if (!initialWorkflowPref.returningUserDefault) {
              try {
                if (!localStorage.getItem(WORKFLOW_VIEW_MODE_KEY)) {
                  localStorage.setItem(WORKFLOW_VIEW_MODE_KEY, "overview");
                }
              } catch {
                // storage unavailable
              }
            }
            resetWorkspaceState();
            setSavedProfiles(listSavedProfiles());
            setActiveProfile(profile);
            if (!info?.isNewUser) {
              showToast(t(`欢迎回来，${profile.displayName}`, `Welcome back, ${profile.displayName}`));
            }
          }}
        />
      </Suspense>
    );
  }

  const realtimeLabel =
    realtimeState === "live"
      ? t("实时", "Live")
      : realtimeState === "reconnecting"
        ? t("重连中", "Reconnecting")
        : t("连接中", "Connecting");

  const sideRow = (active: boolean) =>
    isCompactRail
      ? `relative mx-auto flex h-9 w-9 items-center justify-center rounded-card border transition-colors ${
          active
            ? "border-rule bg-surface text-ink shadow-card"
            : "border-transparent text-ink-2 hover:bg-hover hover:text-ink"
        }`
      : `relative flex w-full items-center justify-between gap-2 rounded-btn border px-2.5 py-1.5 text-left text-body transition-colors ${
          active
            ? "border-rule bg-surface font-medium text-ink shadow-card"
            : "border-transparent text-ink-2 hover:bg-hover hover:text-ink"
        }`;

  const sidebarToggleButton = (
    <button
      type="button"
      onClick={handleToggleSidebar}
      title={
        isSidebarVisible
          ? t(`收起边栏（${SHORTCUTS.sidebar}）`, `Collapse sidebar (${SHORTCUTS.sidebar})`)
          : t(`展开边栏（${SHORTCUTS.sidebar}）`, `Expand sidebar (${SHORTCUTS.sidebar})`)
      }
      aria-label={isSidebarVisible ? t("收起边栏", "Collapse sidebar") : t("展开边栏", "Expand sidebar")}
      aria-expanded={isSidebarVisible}
      data-testid="toggle-sidebar-btn"
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-btn text-ink-2 transition-colors hover:bg-hover hover:text-ink"
    >
      <PanelLeft className="h-4 w-4" />
    </button>
  );

  const countBadge = (n: number, tone: "collide" | "wait" | "none", active = false) => (
    <span
      className={`shrink-0 text-caption tabular-nums ${
        tone === "collide"
          ? "rounded-full bg-collide-soft px-1.5 font-semibold text-collide"
          : tone === "wait"
            ? "rounded-full bg-wait-soft px-1.5 font-semibold text-wait"
            : active
              ? "font-medium text-ink-2"
              : "text-ink-3"
      }`}
    >
      {n}
    </span>
  );

  const filterSelectCls =
    "w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-caption text-ink outline-none focus:border-ink";
  const inputCls =
    "w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink";

  const handleSetThemeMode = (nextMode: ThemeMode) => {
    handleUpdateDeviceSettings({ ...deviceSettings, themeMode: nextMode });
  };

  const handleToggleQuickTheme = () => {
    const nextMode: ThemeMode = resolvedTheme === "dark" ? "light" : "dark";
    handleSetThemeMode(nextMode);
  };

  // Should Right Inspector (or GraphChangeSet Review Panel) be visible right now?
  const inOverview = activeTab === "workflow" && workflowViewMode === "overview";
  const showRightInspectorPanel =
    Boolean(snapshot) &&
    !inOverview &&
    !inspectorCollapsed &&
    (activeTab === "workflow" || (Boolean(selectedNode) && workflowViewMode !== "overview") || Boolean(activeReviewChangeSet));

  const estimatedCenterWidth =
    windowWidth -
    (!isNarrowViewport ? (isSidebarVisible ? 220 : 56) : 0) -
    (showRightInspectorPanel && !isDrawerInspector ? (activeReviewChangeSet ? 360 : 408) : 0);
  const maxHeaderGroups =
    estimatedCenterWidth >= 1180 ? 2 : estimatedCenterWidth >= 960 ? 1 : 0;
  const headerInlineGroups = (() => {
    if (maxHeaderGroups <= 0) return [];
    const active = activeGroupId
      ? activeProjectGroups.find((g) => g.id === activeGroupId)
      : undefined;
    const ordered = active
      ? [active, ...activeProjectGroups.filter((g) => g.id !== active.id)]
      : activeProjectGroups;
    return ordered.slice(0, maxHeaderGroups);
  })();

  const popoverFilterCount =
    (filter.memberId !== "all" ? 1 : 0) +
    (filter.priority !== "all" ? 1 : 0) +
    (filter.timeRange !== "all" ? 1 : 0) +
    (filter.track !== "all" ? 1 : 0) +
    (filter.groupId === "__ungrouped__" ? 1 : 0);

  const pendingConsentDispatches = snapshot
    ? selectPendingConsentDispatches(snapshot, currentMemberId).filter(
        (d) => d.targetKind === "artifact" && d.status === "awaiting_consent",
      )
    : [];
  const activeLoreCount = (snapshot?.projectLore ?? []).filter(
    (e) => e.status === "active",
  ).length;
  const onlineAgentCount = personalAgentStatus.teamActiveCount;
  const targetPluginVersion = snapshot?.serverPluginVersion ?? CURRENT_PLUGIN_VERSION;
  const outdatedPersonalAgents = selectOutdatedPersonalAgents(
    snapshot?.agents ?? [],
    currentMemberId,
    targetPluginVersion,
  );
  const collisionLensEffective =
    collisionLensOverride ?? (snapshot?.conflicts.length ?? 0) > 0;

  // Visible active filter chips (zero hidden filter state!)
  const activeFilterChips: Array<{ key: string; label: string; onClear: () => void }> = [];
  if (filter.memberId !== "all") {
    const mName =
      filter.memberId === currentMemberId
        ? t("我", "Me")
        : snapshot?.members.find((m) => m.id === filter.memberId)?.displayName ?? filter.memberId;
    activeFilterChips.push({
      key: "member",
      label: t(`成员：${mName}`, `Member: ${mName}`),
      onClear: () => setFilter((f) => ({ ...f, memberId: "all" })),
    });
  }
  if (filter.groupId !== "all") {
    const gName =
      filter.groupId === "__ungrouped__"
        ? t("未分组", "Ungrouped")
        : snapshot?.groups.find((g) => g.id === filter.groupId)?.name ?? filter.groupId;
    activeFilterChips.push({
      key: "group",
      label: t(`小组：${gName}`, `Group: ${gName}`),
      onClear: () => setFilter((f) => ({ ...f, groupId: "all" })),
    });
  }
  if (filter.priority !== "all") {
    activeFilterChips.push({
      key: "priority",
      label: t(
        `优先级：${filter.priority === "P0_P1" ? "P0 / P1" : filter.priority}`,
        `Priority: ${filter.priority === "P0_P1" ? "P0 / P1" : filter.priority}`,
      ),
      onClear: () => setFilter((f) => ({ ...f, priority: "all" })),
    });
  }
  if (filter.timeRange !== "all") {
    const tLabel =
      filter.timeRange === "today"
        ? t("今天", "Today")
        : filter.timeRange === "7d"
          ? t("近 7 天", "Last 7d")
          : t("超过 48h 未动", "Stale >48h");
    activeFilterChips.push({
      key: "time",
      label: t(`时间：${tLabel}`, `Updated: ${tLabel}`),
      onClear: () => setFilter((f) => ({ ...f, timeRange: "all" })),
    });
  }
  if (filter.track !== "all") {
    activeFilterChips.push({
      key: "track",
      label: filter.track === "engineering" ? t("研发", "Engineering") : t("非研发", "General"),
      onClear: () => setFilter((f) => ({ ...f, track: "all" })),
    });
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-paper text-ink">
      {/* Narrow-viewport backdrop for explicit slide-over sidebar drawer */}
      {isNarrowViewport && narrowSidebarOpen && (
        <div
          aria-hidden="true"
          onClick={closeNarrowSidebar}
          className="fixed inset-0 z-30 bg-backdrop transition-opacity"
        />
      )}

      {/* Left Navigation Sidebar — desktop toggles between 220px expanded and 56px icon rail; mobile uses slide-over drawer */}
      <div
        className={
          isNarrowViewport
            ? "shrink-0"
            : `relative z-30 shrink-0 overflow-visible transition-[width] duration-200 ease-out ${
                isSidebarVisible ? "w-[220px]" : "w-14"
              }`
        }
      >
        <aside
          data-testid="rossy-left-rail"
          data-expanded={isSidebarVisible ? "true" : "false"}
          data-rail-mode={isCompactRail ? "icon-rail" : "expanded"}
          aria-hidden={isNarrowViewport ? !narrowSidebarOpen : false}
          inert={isNarrowViewport ? !narrowSidebarOpen : false}
          className={
            isNarrowViewport
              ? `fixed inset-y-0 left-0 z-40 flex w-[220px] flex-col border-r border-rule bg-sunken pb-3 shadow-rail transition-transform duration-200 ease-out ${
                  narrowSidebarOpen ? "translate-x-0" : "-translate-x-full pointer-events-none"
                }`
              : `flex h-full flex-col border-r border-rule bg-sunken pb-3 transition-[width] duration-200 ease-out ${
                  isCompactRail ? "w-14" : "w-[220px]"
                }`
          }
        >
          {/* Zone 1: Dedicated Brand Header (48px aligned pixel-for-pixel with Unified Top Instrument Bar) */}
          <div
            className={
              isCompactRail
                ? "flex h-12 shrink-0 items-center justify-center border-b border-rule"
                : "flex h-12 shrink-0 items-center justify-between border-b border-rule pl-3 pr-2.5"
            }
          >
            {isCompactRail ? (
              <button
                type="button"
                onClick={handleToggleSidebar}
                title={t(`展开边栏（${SHORTCUTS.sidebar}）`, `Expand sidebar (${SHORTCUTS.sidebar})`)}
                aria-label={t("展开边栏", "Expand sidebar")}
                className="inline-flex h-9 w-9 items-center justify-center rounded-card transition-colors hover:bg-hover"
              >
                <RossyMonogramIcon className="h-7 w-7 shrink-0" />
              </button>
            ) : (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <RossyMonogramIcon className="h-7 w-7 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-section font-semibold leading-tight tracking-tight text-ink">
                      Rossy
                    </div>
                    <div className="truncate text-caption text-ink-3">
                      {snapshot?.workspace?.name ?? activeProfile.workspaceName}
                    </div>
                  </div>
                </div>
                {isNarrowViewport && (
                  <button
                    type="button"
                    onClick={closeNarrowSidebar}
                    title={t("收起边栏", "Close sidebar")}
                    aria-label={t("收起边栏", "Close sidebar")}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-btn text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </>
            )}
          </div>

          <div
            className={
              isCompactRail
                ? "flex min-h-0 flex-1 flex-col items-center px-2 pt-3"
                : "flex min-h-0 flex-1 flex-col px-3 pt-3"
            }
          >
          {!isCompactRail && (
          <div className="mb-3 flex items-center gap-1.5">
            <select
              value={activeProjectId}
              onChange={(e) => {
                setSelectedNodeId(null);
                handleCloseChangeSetReview();
                setFilter(INITIAL_FILTER);
                const freshNav = createNavHistory({
                  tab: activeTab,
                  workflowViewMode,
                  groupId: "all",
                  nodeId: null,
                  settingsSection: null,
                });
                navHistoryRef.current = freshNav;
                setNavHistory(freshNav);
    setOverviewPanel(null);
                void loadProjectsAndSnapshot(e.target.value, currentMemberId);
                closeNarrowSidebar();
              }}
              aria-label={t("切换项目", "Switch project")}
              className="min-w-0 flex-1 rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-body font-medium text-ink outline-none focus:border-ink"
            >
              {!activeProjectId && (
                <option value="" disabled>
                  {projectsLoaded && projects.length === 0
                    ? t("暂无项目", "No projects")
                    : t("正在加载项目…", "Loading project…")}
                </option>
              )}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                setShowNewProject(true);
                closeNarrowSidebar();
              }}
              title={t("新建项目", "New project")}
              aria-label={t("新建项目", "New project")}
              className="shrink-0 rounded-btn border border-rule bg-surface p-1.5 text-ink-2 hover:bg-hover hover:text-ink"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
          )}

          {/* Zone 2: Primary Views */}
          <nav
            className={isCompactRail ? "flex w-full flex-col items-center gap-1.5" : "space-y-1"}
            aria-label={t("主视图", "Primary navigation")}
          >
            <button
              type="button"
              title={t("工作流画布（G W）", "Workflow Canvas (G W)")}
              aria-label={t("工作流画布", "Workflow Canvas")}
              onClick={() => {
                setActiveTab("workflow");
                closeNarrowSidebar();
              }}
              className={sideRow(activeTab === "workflow")}
            >
              {isCompactRail ? (
                <MapIcon
                  className={`h-4 w-4 shrink-0 ${
                    activeTab === "workflow" ? "text-accent" : ""
                  }`}
                />
              ) : (
                <span className="inline-flex items-center gap-2.5">
                  <MapIcon
                    className={`h-4 w-4 shrink-0 ${
                      activeTab === "workflow" ? "text-accent" : ""
                    }`}
                  />
                  <span>{t("工作流画布", "Workflow Canvas")}</span>
                </span>
              )}
            </button>

            <button
              type="button"
              title={
                inboxSummary.inboxCount > 0
                  ? t(`待处理 · ${inboxSummary.inboxCount} 项（G I）`, `Inbox · ${inboxSummary.inboxCount} (G I)`)
                  : t("待处理（G I）", "Inbox (G I)")
              }
              aria-label={t("待处理", "Inbox")}
              onClick={() => {
                setActiveTab("inbox");
                closeNarrowSidebar();
              }}
              className={sideRow(activeTab === "inbox")}
            >
              {isCompactRail ? (
                <>
                  <Inbox
                    className={`h-4 w-4 shrink-0 ${
                      activeTab === "inbox" ? "text-accent" : ""
                    }`}
                  />
                  {inboxSummary.inboxCount > 0 && (
                    <span
                      aria-hidden="true"
                      className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ${
                        inboxSummary.hasBlockingRequest ? "bg-collide" : "bg-wait"
                      }`}
                    />
                  )}
                </>
              ) : (
                <>
                  <span className="inline-flex items-center gap-2.5">
                    <Inbox
                      className={`h-4 w-4 shrink-0 ${
                        activeTab === "inbox" ? "text-accent" : ""
                      }`}
                    />
                    <span>{t("待处理", "Inbox")}</span>
                  </span>
                  {inboxSummary.inboxCount > 0 &&
                    countBadge(
                      inboxSummary.inboxCount,
                      inboxSummary.hasBlockingRequest ? "collide" : "wait",
                      activeTab === "inbox",
                    )}
                </>
              )}
            </button>

            <button
              type="button"
              title={
                inboxSummary.conflictCount > 0
                  ? t(`分支和冲突 · ${inboxSummary.conflictCount} 处（G B）`, `Branches & Conflicts · ${inboxSummary.conflictCount} (G B)`)
                  : t("分支和冲突（G B）", "Branches & Conflicts (G B)")
              }
              aria-label={t("分支和冲突", "Branches & Conflicts")}
              onClick={() => {
                setActiveTab("worktrees");
                closeNarrowSidebar();
              }}
              className={sideRow(activeTab === "worktrees")}
            >
              {isCompactRail ? (
                <>
                  <GitBranch
                    className={`h-4 w-4 shrink-0 ${
                      activeTab === "worktrees" ? "text-accent" : ""
                    }`}
                  />
                  {inboxSummary.conflictCount > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-collide"
                    />
                  )}
                </>
              ) : (
                <>
                  <span className="inline-flex items-center gap-2.5">
                    <GitBranch
                      className={`h-4 w-4 shrink-0 ${
                        activeTab === "worktrees" ? "text-accent" : ""
                      }`}
                    />
                    <span>{t("分支和冲突", "Branches & Conflicts")}</span>
                  </span>
                  {inboxSummary.conflictCount > 0 &&
                    countBadge(inboxSummary.conflictCount, "collide", activeTab === "worktrees")}
                </>
              )}
            </button>

            {/* Hairline divider separating primary views from Atelier memory, metrics & reports */}
            <div
              aria-hidden
              className={
                isCompactRail
                  ? "my-1.5 w-6 border-t border-rule"
                  : "my-2 w-full border-t border-rule"
              }
            />

            <button
              type="button"
              data-testid="rail-team-lore-btn"
              title={t("团队记忆（Team Lore）", "Team Lore & Decision Memory")}
              aria-label={t("团队记忆", "Team Lore")}
              onClick={() => {
                setShowTeamLoreModal(true);
                closeNarrowSidebar();
              }}
              className={sideRow(showTeamLoreModal)}
            >
              {isCompactRail ? (
                <BookOpen className="h-4 w-4 shrink-0" />
              ) : (
                <>
                  <span className="inline-flex items-center gap-2.5">
                    <BookOpen className="h-4 w-4 shrink-0" />
                    <span>{t("团队记忆", "Team Lore")}</span>
                  </span>
                  {activeLoreCount > 0 && countBadge(activeLoreCount, "none")}
                </>
              )}
            </button>

            <button
              type="button"
              data-testid="rail-efficiency-btn"
              title={t("效能指标看板", "Collaboration Metrics")}
              aria-label={t("效能", "Metrics")}
              onClick={() => {
                setShowEfficiencyModal(true);
                closeNarrowSidebar();
              }}
              className={sideRow(showEfficiencyModal)}
            >
              {isCompactRail ? (
                <BarChart3 className="h-4 w-4 shrink-0" />
              ) : (
                <span className="inline-flex items-center gap-2.5">
                  <BarChart3 className="h-4 w-4 shrink-0" />
                  <span>{t("效能", "Metrics")}</span>
                </span>
              )}
            </button>

            <button
              type="button"
              data-testid="rail-weekly-report-btn"
              title={t("结构化周报", "Weekly Report")}
              aria-label={t("周报", "Weekly Report")}
              onClick={() => {
                setShowWeeklyReportModal(true);
                closeNarrowSidebar();
              }}
              className={sideRow(showWeeklyReportModal)}
            >
              {isCompactRail ? (
                <FileText className="h-4 w-4 shrink-0" />
              ) : (
                <span className="inline-flex items-center gap-2.5">
                  <FileText className="h-4 w-4 shrink-0" />
                  <span>{t("周报", "Weekly Report")}</span>
                </span>
              )}
            </button>

            <button
              type="button"
              title={t("成员与权限", "Members & Access")}
              aria-label={t("成员与权限", "Members & Access")}
              onClick={() => {
                setSettingsSection("members_invites");
                closeNarrowSidebar();
              }}
              className={sideRow(false)}
            >
              {isCompactRail ? (
                <Users className="h-4 w-4 shrink-0" />
              ) : (
                <>
                  <span className="inline-flex items-center gap-2.5">
                    <Users className="h-4 w-4 shrink-0" />
                    <span>{t("成员与权限", "Members & Access")}</span>
                  </span>
                  {snapshot && countBadge(snapshot.members.length, "none")}
                </>
              )}
            </button>
          </nav>

          {/* Zone 3: Saved Views — Peer Groups (hidden in compact icon-rail mode to keep rail clean) */}
          {!isCompactRail && snapshot ? (
            <div className="mt-3.5 flex-1 overflow-y-auto border-t border-rule pt-3">
              <div className="mb-1.5 flex items-center justify-between px-2">
                <h3 className="text-caption font-semibold text-ink-3">{t("协作小组", "Groups")}</h3>
                <button
                  type="button"
                  onClick={() => {
                    setNewGroupMemberIds([currentMemberId]);
                    setShowNewGroupModal(true);
                    closeNarrowSidebar();
                  }}
                  title={t("新建小组", "New group")}
                  className="rounded-btn px-1.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-hover hover:text-ink"
                >
                  {t("+ 新建", "+ New")}
                </button>
              </div>

              {activeProjectGroups.length === 0 && (
                <p className="px-2 pb-1 text-caption text-ink-3">{t("暂无小组", "No groups yet")}</p>
              )}

              <div className="space-y-0.5">
                {myGroups.length > 0 && otherGroups.length > 0 && (
                  <div className="px-2 pt-0.5 text-caption text-ink-3">{t("我参与的", "My Groups")}</div>
                )}
                {[...myGroups, ...otherGroups].map((grp, idx) => {
                  const gt = GROUP_COLOR_TOKENS[grp.color] ?? GROUP_COLOR_TOKENS.terracotta;
                  const isSelectedGroup = activeGroupId === grp.id;
                  const grpNodeCount = snapshot.nodes.filter((n) =>
                    (n.groupIds ?? []).includes(grp.id),
                  ).length;
                  const showOtherDivider =
                    idx === myGroups.length && myGroups.length > 0 && otherGroups.length > 0;
                  return (
                    <div key={grp.id}>
                      {showOtherDivider && (
                        <div className="px-2 pt-2 text-caption text-ink-3">{t("其他小组", "Other Groups")}</div>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          handleSelectGroup(isSelectedGroup ? null : grp.id);
                          closeNarrowSidebar();
                        }}
                        aria-pressed={isSelectedGroup}
                        className={sideRow(isSelectedGroup)}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <GroupSwatch color={gt.spine} />
                          <span className="truncate">{grp.name}</span>
                        </span>
                        {countBadge(grpNodeCount, "none", isSelectedGroup)}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex-1" />
          )}

          {/* Zone 4: Live Agents, Theme Switcher, Settings & Account */}
          <div
            className={
              isCompactRail
                ? "relative mt-2 flex w-full flex-col items-center gap-2 border-t border-rule pt-2.5"
                : "relative mt-3 w-full space-y-2 border-t border-rule pt-2.5"
            }
          >
            {outdatedPersonalAgents.length > 0 &&
              (isCompactRail ? (
                <button
                  type="button"
                  data-testid="sidebar-plugin-upgrade-banner"
                  onClick={() => {
                    setSettingsSection("my_agents");
                    closeNarrowSidebar();
                  }}
                  title={t(
                    `插件可升至 v${targetPluginVersion}，点击前往更新`,
                    `Plugin update v${targetPluginVersion} available`,
                  )}
                  aria-label={t(`插件可升至 v${targetPluginVersion}`, `Update v${targetPluginVersion}`)}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-card border border-wait/40 bg-wait-soft text-wait transition-colors hover:border-wait"
                >
                  <ArrowUpCircle className="h-4 w-4 shrink-0" />
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="sidebar-plugin-upgrade-banner"
                  onClick={() => {
                    setSettingsSection("my_agents");
                    closeNarrowSidebar();
                  }}
                  title={t(
                    `检测到旧版本地插件，升级至 v${targetPluginVersion} 可获得请答复/请接手意图区分、改版统一收口与最新协作能力（支持 --upgrade 无损升级）`,
                    `Outdated local plugin detected. Upgrade to v${targetPluginVersion} for request intents, unified drift/impact cards, and --upgrade support.`,
                  )}
                  className="flex w-full items-center justify-between gap-2 rounded-btn border border-wait/40 bg-wait-soft px-2.5 py-1.5 text-left text-caption text-wait transition-colors hover:border-wait"
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
                    <ArrowUpCircle className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      {t(`插件可升至 v${targetPluginVersion}`, `Update v${targetPluginVersion}`)}
                    </span>
                  </span>
                  <span className="shrink-0 font-medium">{t("去更新", "Update")}</span>
                </button>
              ))}

            {/* Personal Agent live status card / icon */}
            {isCompactRail ? (
              <button
                type="button"
                onClick={() => {
                  if (personalAgentStatus.state === "unconfigured") {
                    setOnboardingWelcomeMode(false);
                    setOnboardingModalStage("connect");
                  } else {
                    setSettingsSection("my_agents");
                  }
                  closeNarrowSidebar();
                }}
                title={`${personalAgentStatus.label} · ${serverOnline ? realtimeLabel : t("已断开", "Offline")}`}
                aria-label={personalAgentStatus.label}
                data-testid="sidebar-agent-status"
                className="relative inline-flex h-9 w-9 items-center justify-center rounded-card border border-transparent text-ink-2 transition-colors hover:bg-hover hover:text-ink"
              >
                <Bot className="h-4 w-4 shrink-0" />
                <span
                  aria-hidden="true"
                  className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ${
                    personalAgentStatus.state === "active"
                      ? "bg-done"
                      : personalAgentStatus.state === "standby"
                        ? "bg-ink-3"
                        : "border border-ink-3 bg-sunken"
                  }`}
                />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (personalAgentStatus.state === "unconfigured") {
                    setOnboardingWelcomeMode(false);
                    setOnboardingModalStage("connect");
                  } else {
                    setSettingsSection("my_agents");
                  }
                  closeNarrowSidebar();
                }}
                title={personalAgentStatus.tooltip}
                data-testid="sidebar-agent-status"
                className="flex w-full items-center justify-between gap-2 rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-caption transition-colors hover:border-rule-strong"
              >
                <span className="inline-flex min-w-0 items-center gap-2 font-medium text-ink">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      personalAgentStatus.state === "active"
                        ? "bg-done"
                        : personalAgentStatus.state === "standby"
                          ? "bg-ink-3"
                          : "border border-ink-3 bg-transparent"
                    }`}
                  />
                  <span className="truncate">{personalAgentStatus.label}</span>
                </span>
                <span className="shrink-0 text-ink-3">
                  {serverOnline ? realtimeLabel : t("已断开", "Offline")}
                </span>
              </button>
            )}

            {/* Compact Online Teammate Presence Cluster */}
            {!isCompactRail && livePresence.filter((p) => p.memberId !== currentMemberId).length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {livePresence
                  .filter((p) => p.memberId !== currentMemberId)
                  .slice(0, 3)
                  .map((pm) => {
                    const isFollowing = followingMemberId === pm.memberId;
                    return (
                      <button
                        key={pm.memberId}
                        type="button"
                        onClick={() => {
                          if (isFollowing) {
                            setFollowingMemberId(null);
                            showToast(t("已取消视角跟随", "Stopped following teammate"));
                          } else {
                            setFollowingMemberId(pm.memberId);
                            if (pm.focusedNodeId) handleSelectNode(pm.focusedNodeId);
                            showToast(
                              t(
                                `正在跟随 ${pm.displayName} 的画布视角`,
                                `Following ${pm.displayName}'s view`,
                              ),
                            );
                          }
                          closeNarrowSidebar();
                        }}
                        title={
                          isFollowing
                            ? t(`正在跟随 ${pm.displayName}（点击取消）`, `Following ${pm.displayName} (click to stop)`)
                            : t(`${pm.displayName} 在线 · 点击跟随视角`, `${pm.displayName} online · click to follow`)
                        }
                        className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-caption transition-colors ${
                          isFollowing
                            ? "border-accent/50 bg-accent-soft text-accent"
                            : "border-rule bg-surface text-ink-2 hover:text-ink"
                        }`}
                      >
                        <Avatar memberId={pm.memberId} name={pm.displayName} size={16} />
                        <span className="max-w-[54px] truncate">{pm.displayName}</span>
                        {isFollowing && <Eye className="h-3 w-3 shrink-0" />}
                      </button>
                    );
                  })}
              </div>
            )}

            {showAccountMenu && (
              <div
                className={`absolute z-50 w-[236px] rounded-card border border-rule bg-surface p-1.5 shadow-pop ${
                  isCompactRail ? "bottom-0 left-12" : "bottom-[50px] left-0"
                }`}
              >
                {/* Quick 3-way theme switcher & language toggle inside account popover */}
                <div className="mb-1 border-b border-rule px-1.5 pb-2 pt-1">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-caption text-ink-3">{t("外观主题", "Appearance")}</span>
                    <LanguageToggle compact />
                  </div>
                  <div className="grid grid-cols-3 gap-1 rounded-btn bg-sunken p-0.5 text-caption">
                    {(
                      [
                        { id: "light" as ThemeMode, label: t("浅色", "Light"), icon: Sun },
                        { id: "dark" as ThemeMode, label: t("深色", "Dark"), icon: Moon },
                        { id: "system" as ThemeMode, label: t("自动", "Auto"), icon: Monitor },
                      ] as const
                    ).map((opt) => {
                      const Icon = opt.icon;
                      const active = themeMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleSetThemeMode(opt.id)}
                          aria-pressed={active}
                          className={`inline-flex items-center justify-center gap-1 rounded-tag py-1 font-medium transition-colors ${
                            active
                              ? "bg-surface text-ink shadow-card"
                              : "text-ink-2 hover:text-ink"
                          }`}
                        >
                          <Icon className="h-3 w-3" />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-0.5 border-b border-rule pb-1 text-body">
                  <button
                    type="button"
                    onClick={() => {
                      setShowAccountMenu(false);
                      setSettingsSection("profile");
                      closeNarrowSidebar();
                    }}
                    className="flex w-full items-center gap-2 rounded-btn px-2 py-1.5 text-ink hover:bg-sunken"
                  >
                    <User className="h-4 w-4 text-ink-2" />
                    {t("个人资料", "Profile")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAccountMenu(false);
                      setSettingsSection("my_agents");
                      closeNarrowSidebar();
                    }}
                    className="flex w-full items-center justify-between rounded-btn px-2 py-1.5 text-ink hover:bg-sunken"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Settings className="h-4 w-4 text-ink-2" />
                      {t("设置中心", "Settings")}
                    </span>
                    <span className="font-mono text-caption text-ink-3">{SHORTCUTS.settings}</span>
                  </button>
                </div>

                <div className="mb-1 mt-1.5 px-2 text-caption text-ink-3">
                  {t(`切换账号（${savedProfiles.length}）`, `Switch Account (${savedProfiles.length})`)}
                </div>
                <div className="max-h-40 space-y-0.5 overflow-y-auto">
                  {savedProfiles.map((prof) => {
                    const isAct = prof.id === activeProfile.id;
                    return (
                      <div key={prof.id} className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleSwitchAccountProfile(prof)}
                          aria-current={isAct}
                          className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-btn px-2 py-1.5 text-left ${
                            isAct ? "bg-sunken" : "hover:bg-sunken"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-body">
                              <span
                                className={`truncate ${isAct ? "font-medium text-ink" : "text-ink-2"}`}
                              >
                                {prof.displayName}
                              </span>
                              {prof.expired && (
                                <span className="shrink-0 text-caption text-collide">
                                  {t("已过期", "Expired")}
                                </span>
                              )}
                            </div>
                            <div className="truncate text-caption text-ink-3">
                              {prof.workspaceName}
                            </div>
                          </div>
                          {isAct && <Check className="h-3.5 w-3.5 shrink-0 text-ink" />}
                        </button>
                        {prof.expired && !isAct && (
                          <button
                            type="button"
                            onClick={() => {
                              removeSavedProfile(prof.id);
                              setSavedProfiles(listSavedProfiles());
                            }}
                            title={t("移除失效账号记录", "Remove expired session")}
                            aria-label={t(`移除失效账号 ${prof.displayName}`, `Remove expired account ${prof.displayName}`)}
                            className="shrink-0 rounded p-1 text-ink-3 hover:bg-sunken hover:text-ink"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="mt-1 space-y-0.5 border-t border-rule pt-1 text-body">
                  <button
                    type="button"
                    onClick={() => {
                      setShowAccountMenu(false);
                      setShowAddAccountModal(true);
                      closeNarrowSidebar();
                    }}
                    className="flex w-full items-center gap-2 rounded-btn px-2 py-1.5 text-ink hover:bg-sunken"
                  >
                    <UserPlus className="h-4 w-4 text-ink-2" />
                    {t("添加账号", "Add Account")}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleLogoutCurrentProfile()}
                    className="flex w-full items-center gap-2 rounded-btn px-2 py-1.5 text-collide hover:bg-collide-soft"
                  >
                    <LogOut className="h-4 w-4" />
                    {t("退出登录", "Sign Out")}
                  </button>
                </div>
              </div>
            )}

            {isCompactRail ? (
              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleToggleQuickTheme}
                  title={
                    resolvedTheme === "dark"
                      ? t("切换暖纸浅色", "Switch to Light")
                      : t("切换曜石深色", "Switch to Dark")
                  }
                  aria-label={t("快速切换浅色或深色主题", "Toggle theme")}
                  data-testid="expanded-theme-toggle"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-card text-ink-2 transition-colors hover:bg-hover hover:text-ink"
                >
                  {resolvedTheme === "dark" ? (
                    <Sun className="h-4 w-4" />
                  ) : (
                    <Moon className="h-4 w-4" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setShowAccountMenu((v) => !v)}
                  aria-expanded={showAccountMenu}
                  title={t("个人设置、主题、语言与切换账号", "Profile, theme, language & switch account")}
                  aria-label={t("账号与设置", "Account and settings")}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full transition-colors hover:bg-hover"
                >
                  <Avatar
                    memberId={currentMemberId}
                    name={currentMember?.displayName ?? activeProfile.displayName ?? avatarChar}
                    size={28}
                  />
                </button>
              </div>
            ) : (
              <div className="flex w-full items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowAccountMenu((v) => !v)}
                  aria-expanded={showAccountMenu}
                  title={t("个人设置、主题、语言与切换账号", "Profile, theme, language & switch account")}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-btn px-1.5 py-1 text-left hover:bg-hover"
                >
                  <Avatar
                    memberId={currentMemberId}
                    name={currentMember?.displayName ?? activeProfile.displayName ?? avatarChar}
                    size={28}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1 text-body font-medium text-ink">
                      <span className="truncate">
                        {currentMember?.displayName ?? activeProfile.displayName}
                      </span>
                      <ChevronUp className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                    </div>
                    <div className="truncate text-caption text-ink-3">
                      {snapshot?.workspace?.name ?? activeProfile.workspaceName}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={handleToggleQuickTheme}
                  title={
                    resolvedTheme === "dark"
                      ? t("切换暖纸浅色", "Switch to Light")
                      : t("切换曜石深色", "Switch to Dark")
                  }
                  aria-label={t("快速切换浅色或深色主题", "Toggle theme")}
                  data-testid="expanded-theme-toggle"
                  className="shrink-0 rounded-btn p-1.5 text-ink-2 transition-colors hover:bg-hover hover:text-ink"
                >
                  {resolvedTheme === "dark" ? (
                    <Sun className="h-4 w-4" />
                  ) : (
                    <Moon className="h-4 w-4" />
                  )}
                </button>
              </div>
            )}
          </div>
          </div>
        </aside>
      </div>

      {/* Main content */}
      {!serverOnline ? (
        <div className="flex min-w-0 flex-1 flex-col bg-paper">
          <header className="flex h-12 shrink-0 items-center gap-2 border-b border-rule bg-surface px-4">
            {sidebarToggleButton}
            <span className="text-body font-medium text-ink-2">
              {t("连接状态", "Connection")}
            </span>
          </header>
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
            <div>
              <h2 className="text-title font-semibold text-ink">
                {t("连不上服务器", "Cannot reach server")}
              </h2>
              <p className="mt-1.5 max-w-md text-body text-ink-2">
                {t(
                  `无法连接 ${activeProfile.serverUrl}。可启动本机服务，或在设置中切换服务器地址。`,
                  `Unable to connect to ${activeProfile.serverUrl}. Start your local server or switch server URL in Settings.`,
                )}
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => void handleStartLocalServer()}
                className="rounded-btn bg-ink px-3.5 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover"
              >
                {isTauriRuntime()
                  ? t("启动本机服务器", "Start Local Server")
                  : t("查看启动命令", "View Startup Command")}
              </button>
              <button
                type="button"
                onClick={() => setSettingsSection("workbench")}
                className="rounded-btn border border-rule bg-surface px-3.5 py-1.5 text-body font-medium text-ink hover:bg-sunken"
              >
                {t("检查服务器设置", "Server Settings")}
              </button>
              <button
                type="button"
                onClick={refreshWorkspace}
                className="rounded-btn border border-rule bg-surface px-3.5 py-1.5 text-body font-medium text-ink-2 hover:bg-sunken hover:text-ink"
              >
                {t("重新连接", "Reconnect")}
              </button>
            </div>
          </div>
        </div>
      ) : projectsLoaded && projects.length === 0 ? (
        <div className="flex min-w-0 flex-1 flex-col bg-paper">
          <header className="flex h-12 shrink-0 items-center gap-2 border-b border-rule bg-surface px-4">
            {sidebarToggleButton}
            <span className="text-body font-medium text-ink-2">
              {snapshot?.workspace?.name ?? activeProfile.workspaceName}
            </span>
          </header>
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
            <div>
              <h2 className="text-title font-semibold text-ink">
                {t("还没有项目", "No projects yet")}
              </h2>
              <p className="mt-1.5 max-w-md text-body text-ink-2">
                {t(
                  "创建一个项目，把研发分支和非研发交付节点放在同一张工作流中协同推进。",
                  "Create a project to coordinate engineering branches and non-engineering deliverables on one shared workflow canvas.",
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowNewProject(true)}
              className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-4 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover"
            >
              <Plus className="h-4 w-4" />
              {t("新建第一个项目", "Create First Project")}
            </button>
          </div>
        </div>
      ) : !snapshot ? (
        <div className="flex min-w-0 flex-1 flex-col bg-paper">
          <header className="flex h-12 shrink-0 items-center gap-2 border-b border-rule bg-surface px-4">
            {sidebarToggleButton}
          </header>
          <div className="flex flex-1 items-center justify-center text-body text-ink-3">
            {t("正在加载项目…", "Loading project…")}
          </div>
        </div>
      ) : (
        <div className="relative flex min-w-0 flex-1 overflow-hidden">
          {/* Center column */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <header className="workflow-header shrink-0 border-b border-rule bg-surface px-3.5"
              data-compact={estimatedCenterWidth < 840}>
              <div className="flex h-12 items-center justify-between gap-3">
                {/* 1. Left: Sidebar Toggle + Back/Forward + Editorial Project Title + Compact Group Switcher */}
                <div className="flex min-w-0 items-center gap-1.5">
                  {sidebarToggleButton}
                  <div className="inline-flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      disabled={!canGoBack}
                      onClick={handleNavBack}
                      title={t(`返回上一视图（${SHORTCUTS.navBack}）`, `Back (${SHORTCUTS.navBack})`)}
                      aria-label={t("返回", "Back")}
                      className="rounded-btn p-1 text-ink-2 transition-colors hover:bg-hover hover:text-ink disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      disabled={!canGoForward}
                      onClick={handleNavForward}
                      title={t(`前进到下一视图（${SHORTCUTS.navForward}）`, `Forward (${SHORTCUTS.navForward})`)}
                      aria-label={t("前进", "Forward")}
                      className="rounded-btn p-1 text-ink-2 transition-colors hover:bg-hover hover:text-ink disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>

                  {activeTab === "workflow" && canRenameProject ? (
                    editingProjectName ? (
                      <input
                        ref={projectNameInputRef}
                        type="text"
                        value={projectNameDraft}
                        disabled={savingProjectName}
                        maxLength={80}
                        aria-label={t("项目名称", "Project name")}
                        data-testid="project-name-input"
                        onChange={(e) => setProjectNameDraft(e.target.value)}
                        onCompositionStart={() => {
                          projectNameComposingRef.current = true;
                        }}
                        onCompositionEnd={() => {
                          projectNameComposingRef.current = false;
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            if (e.nativeEvent.isComposing || projectNameComposingRef.current) return;
                            e.preventDefault();
                            void commitProjectName("enter", e.currentTarget.value);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            cancelEditingProjectName();
                          }
                        }}
                        onBlur={(e) => {
                          void commitProjectName("blur", e.currentTarget.value);
                        }}
                        className="-ml-1.5 w-[220px] shrink-0 rounded-btn border border-ink bg-surface px-1.5 py-0.5 text-title font-semibold tracking-tight text-ink outline-none disabled:opacity-60"
                      />
                    ) : (
                      <h1 className="-ml-1.5 flex min-w-0 max-w-[240px] items-center">
                        <button
                          type="button"
                          onClick={startEditingProjectName}
                          title={t("点击重命名项目", "Click to rename project")}
                          aria-label={t(`重命名项目：${snapshot.project.name}`, `Rename project: ${snapshot.project.name}`)}
                          data-testid="project-name-button"
                          className="group inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-btn px-1.5 py-0.5 text-left text-title font-semibold tracking-tight text-ink transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ink"
                        >
                          <span className="truncate">{snapshot.project.name}</span>
                          <Pencil className="h-3.5 w-3.5 shrink-0 text-ink-3 opacity-35 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
                        </button>
                      </h1>
                    )
                  ) : (
                    <h1 className="min-w-0 max-w-[220px] truncate text-title font-semibold tracking-tight text-ink">
                      {activeTab === "workflow"
                        ? snapshot.project.name
                        : activeTab === "inbox"
                          ? t("待处理", "Inbox")
                          : t("分支和冲突", "Branches & Conflicts")}
                    </h1>
                  )}

                  {activeProfile?.authMode === "demo" && <span className="shrink-0 rounded-tag border border-rule bg-surface px-1.5 py-1 text-caption text-ink-2"
                title={t("当前为演示环境，示例操作不会计入真实协作","Demo data is excluded from live collaboration")}>
                {t("演示","Demo")}</span>}
                  {/* Compact Inline Group Switcher (max 2 pills + add) */}
                  {activeTab === "workflow" && maxHeaderGroups > 0 && (
                    <div
                      className="flex min-w-0 items-center gap-1 border-l border-rule pl-2"
                      role="tablist"
                      aria-label={t("小组快速切换", "Quick group switch")}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={filter.groupId === "all"}
                        onClick={() => handleSelectGroup(null)}
                        className={`shrink-0 rounded-tag px-2 py-0.5 text-caption font-medium transition-colors ${
                          filter.groupId === "all"
                            ? "bg-sunken font-semibold text-ink"
                            : "text-ink-2 hover:bg-sunken/70 hover:text-ink"
                        }`}
                      >
                        {t("全部", "All")}{" "}
                        <span className="font-mono text-ink-3 tabular-nums">{snapshot.nodes.length}</span>
                      </button>

                      {headerInlineGroups.map((grp) => {
                        const gt = GROUP_COLOR_TOKENS[grp.color] ?? GROUP_COLOR_TOKENS.terracotta;
                        const active = activeGroupId === grp.id;
                        return (
                          <button
                            key={grp.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => handleSelectGroup(active ? null : grp.id)}
                            className={`inline-flex max-w-[120px] shrink-0 items-center gap-1.5 rounded-tag px-2 py-0.5 text-caption font-medium transition-colors ${
                              active
                                ? "bg-sunken font-semibold text-ink"
                                : "text-ink-2 hover:bg-sunken/70 hover:text-ink"
                            }`}
                          >
                            <GroupSwatch color={gt.spine} />
                            <span className="truncate">{grp.name}</span>
                          </button>
                        );
                      })}

                      <button
                        type="button"
                        onClick={() => {
                          setNewGroupMemberIds([currentMemberId]);
                          setShowNewGroupModal(true);
                        }}
                        title={t("新建协作小组", "New group")}
                        aria-label={t("新建协作小组", "New group")}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-sunken hover:text-ink"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {/* 2-6. Center-Right Live Relay Pill + ⌘K + Filter + Canvas/List + New */}
                <div className="workflow-controls flex shrink-0 items-center gap-2">
                  {/* 2. Compact Live Relay Pill (single highest-priority human/agent signal) */}
                  {(() => {
                    if (!inOverview && pendingConsentDispatches.length > 0) {
                      const top = pendingConsentDispatches[0]!;
                      return (
                        <button
                          type="button"
                          data-testid="live-relay-pill"
                          onClick={() => {
                            setActiveTab("workflow");
                            handleSelectNode(top.nodeId);
                            setInspectorCollapsed(false);
                          }}
                          title={t(
                            `点击查看并批准：${top.title}`,
                            `Review & approve handoff: ${top.title}`,
                          )}
                          className="inline-flex h-7 items-center gap-2 rounded-btn border border-accent/45 bg-accent-soft/60 px-2.5 text-caption font-medium text-ink transition-colors hover:border-accent"
                        >
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                          <span className="text-accent">
                            {t(
                              `${pendingConsentDispatches.length} 份交接待批准`,
                              `${pendingConsentDispatches.length} handoff pending`,
                            )}
                          </span>
                          <span className="hardware-keycap text-accent">↵</span>
                        </button>
                      );
                    }
                    if (snapshot.conflicts.length > 0) {
                      const firstNodeId = snapshot.conflicts[0]?.participants[0]?.nodeId;
                      return (
                        <button
                          type="button"
                          data-testid="live-relay-pill"
                          onClick={() => {
                            setActiveTab("workflow");
                            setWorkflowViewMode("map");
                            setCollisionLensOverride(true);
                            if (firstNodeId) handleSelectNode(firstNodeId);
                          }}
                          title={t(
                            "点击在画布开启冲突透视镜并定位冲突节点",
                            "Activate Collision Lens and locate conflicting nodes",
                          )}
                          className="inline-flex h-7 items-center gap-1.5 rounded-btn border border-collide/45 bg-collide-soft/65 px-2.5 text-caption font-medium text-collide transition-colors hover:border-collide"
                        >
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-collide" />
                          <span>
                            {t(
                              `${snapshot.conflicts.length} 处文件冲突`,
                              `${snapshot.conflicts.length} file conflict(s)`,
                            )}
                          </span>
                        </button>
                      );
                    }
                    if (inboxSummary.inboxCount > 0) {
                      return (
                        <button
                          type="button"
                          data-testid="live-relay-pill"
                          onClick={() => setActiveTab("inbox")}
                          className="inline-flex h-7 items-center gap-1.5 rounded-btn border border-rule bg-paper px-2.5 text-caption font-medium text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
                        >
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-wait" />
                          <span>
                            {t(`${inboxSummary.inboxCount} 项待处理`, `${inboxSummary.inboxCount} pending`)}
                          </span>
                        </button>
                      );
                    }
                    return (
                      <button
                        type="button"
                        data-testid="live-relay-pill"
                        onClick={() => setSettingsSection("my_agents")}
                        title={personalAgentStatus.tooltip}
                        className="hidden h-7 items-center gap-1.5 rounded-btn border border-rule bg-paper px-2.5 text-caption text-ink-2 transition-colors hover:border-rule-strong hover:text-ink xl:inline-flex"
                      >
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            onlineAgentCount > 0 ? "bg-done" : "bg-rule-strong"
                          }`}
                        />
                        <span className="font-mono tabular-nums">
                          {onlineAgentCount > 0
                            ? t(`${onlineAgentCount} Agent 在线`, `${onlineAgentCount} online`)
                            : t("0 冲突", "0 conflicts")}
                        </span>
                      </button>
                    );
                  })()}

                  {/* 3. Universal Command Palette (replaces redundant inline search box) */}
                  <button
                    type="button"
                    data-testid="header-command-palette-btn"
                    aria-label={t("全局搜索与命令", "Command Palette")}
                    onClick={() => setShowCommandPalette(true)}
                    title={t(`全局搜索与命令（${SHORTCUTS.search} 或 /）`, `Command Palette (${SHORTCUTS.search} or /)`)}
                    className="inline-flex h-7 items-center gap-1.5 rounded-btn border border-rule bg-paper px-2 text-caption font-medium text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
                  >
                    <Command className="h-3.5 w-3.5" />
                    <span className="hardware-keycap">{SHORTCUTS.search}</span>
                  </button>

                  {activeTab === "workflow" && (
                    <>
                      {/* 4. Multi-Facet Filter Popover (includes quick "Only Mine" toggle) */}
                      <div className="relative" ref={filterPopoverRef}>
                        <button
                          type="button"
                          onClick={() => setShowFilterPopover((v) => !v)}
                          aria-expanded={showFilterPopover}
                          data-testid="header-filter-btn"
                          aria-label={t("筛选", "Filter")}
                          className={`inline-flex h-7 items-center gap-1.5 rounded-btn border px-2.5 text-caption font-medium transition-colors ${
                            showFilterPopover || popoverFilterCount > 0
                              ? "border-ink bg-surface text-ink"
                              : "border-rule bg-paper text-ink-2 hover:border-rule-strong hover:text-ink"
                          }`}
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" />
                          <span>{t("筛选", "Filter")}</span>
                          {popoverFilterCount > 0 && (
                            <span className="rounded-tag bg-accent-soft px-1 font-mono text-caption font-semibold text-accent tabular-nums">
                              {popoverFilterCount}
                            </span>
                          )}
                        </button>

                        {showFilterPopover && (
                          <div className="workflow-filter-menu absolute right-0 top-9 z-40 w-[308px] space-y-3 rounded-card border border-rule bg-elevated p-3.5 shadow-pop">
                            <div className="flex items-center justify-between">
                              <span className="text-body font-semibold text-ink">
                                {t("多维度筛选", "Filter Nodes")}
                              </span>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  aria-pressed={filter.memberId === currentMemberId}
                                  onClick={() =>
                                    setFilter((f) => ({
                                      ...f,
                                      memberId:
                                        f.memberId === currentMemberId ? "all" : currentMemberId,
                                    }))
                                  }
                                  className={`rounded-tag border px-2 py-0.5 text-caption font-medium transition-colors ${
                                    filter.memberId === currentMemberId
                                      ? "border-ink bg-ink text-ink-fg"
                                      : "border-rule bg-paper text-ink-2 hover:border-rule-strong hover:text-ink"
                                  }`}
                                >
                                  {t("只看我的", "Only Mine")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setFilter(INITIAL_FILTER)}
                                  className="text-caption text-ink-3 hover:text-ink"
                                >
                                  {t("重置", "Reset")}
                                </button>
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2.5">
                              <div>
                                <label className="mb-1 block text-caption text-ink-3">
                                  {t("成员", "Member")}
                                </label>
                                <select
                                  value={filter.memberId}
                                  onChange={(e) =>
                                    setFilter((f) => ({ ...f, memberId: e.target.value }))
                                  }
                                  aria-label={t("按成员筛选", "Filter by member")}
                                  className={filterSelectCls}
                                >
                                  <option value="all">{t("全部成员", "All members")}</option>
                                  {snapshot.members.map((m) => (
                                    <option key={m.id} value={m.id}>
                                      {m.id === currentMemberId
                                        ? `${m.displayName}${t("（我）", " (Me)")}`
                                        : m.displayName}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div>
                                <label className="mb-1 block text-caption text-ink-3">
                                  {t("小组", "Group")}
                                </label>
                                <select
                                  value={filter.groupId}
                                  onChange={(e) =>
                                    setFilter((f) => ({ ...f, groupId: e.target.value }))
                                  }
                                  aria-label={t("按小组筛选", "Filter by group")}
                                  className={filterSelectCls}
                                >
                                  <option value="all">{t("全部小组", "All groups")}</option>
                                  {activeProjectGroups.map((g) => (
                                    <option key={g.id} value={g.id}>
                                      {g.name}
                                    </option>
                                  ))}
                                  <option value="__ungrouped__">{t("未分组", "Ungrouped")}</option>
                                </select>
                              </div>

                              <div>
                                <label className="mb-1 block text-caption text-ink-3">
                                  {t("优先级", "Priority")}
                                </label>
                                <select
                                  value={filter.priority}
                                  onChange={(e) =>
                                    setFilter((f) => ({
                                      ...f,
                                      priority: e.target.value as PriorityLevel | "P0_P1" | "all",
                                    }))
                                  }
                                  aria-label={t("按优先级筛选", "Filter by priority")}
                                  className={filterSelectCls}
                                >
                                  <option value="all">{t("全部优先级", "All priorities")}</option>
                                  <option value="P0_P1">{t("P0 和 P1", "P0 & P1")}</option>
                                  <option value="P0">{t("只看 P0", "P0 only")}</option>
                                  <option value="P1">{t("只看 P1", "P1 only")}</option>
                                  <option value="P2">{t("只看 P2", "P2 only")}</option>
                                  <option value="P3">{t("只看 P3", "P3 only")}</option>
                                </select>
                              </div>

                              <div>
                                <label className="mb-1 block text-caption text-ink-3">
                                  {t("更新时间", "Updated")}
                                </label>
                                <select
                                  value={filter.timeRange}
                                  onChange={(e) =>
                                    setFilter((f) => ({
                                      ...f,
                                      timeRange: e.target.value as WorkflowFilterState["timeRange"],
                                    }))
                                  }
                                  aria-label={t("按时间筛选", "Filter by time")}
                                  className={filterSelectCls}
                                >
                                  <option value="all">{t("不限时间", "Any time")}</option>
                                  <option value="today">{t("今天更新", "Today")}</option>
                                  <option value="7d">{t("近 7 天", "Last 7 days")}</option>
                                  <option value="stale_48h">{t("超过 48h 未动", "Stale >48h")}</option>
                                </select>
                              </div>
                            </div>

                            <div>
                              <label className="mb-1 block text-caption text-ink-3">
                                {t("协同轨道", "Track")}
                              </label>
                              <div className="grid grid-cols-3 gap-1 rounded-btn bg-sunken p-0.5 text-caption">
                                {(
                                  [
                                    { id: "all", label: t("全部", "All") },
                                    { id: "engineering", label: t("研发", "Eng") },
                                    { id: "general", label: t("非研发", "General") },
                                  ] as const
                                ).map((opt) => (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() =>
                                      setFilter((f) => ({
                                        ...f,
                                        track: opt.id as ProjectTrack | "all",
                                      }))
                                    }
                                    className={`rounded-tag py-1 font-medium transition-colors ${
                                      filter.track === opt.id
                                        ? "bg-surface text-ink ring-1 ring-rule"
                                        : "text-ink-2 hover:text-ink"
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* 5. Workflow view */}
                      <div
                        role="tablist"
                        aria-label={t("工作流视图", "Workflow view")}
                        className="inline-flex h-7 items-center rounded-btn border border-rule bg-sunken p-0.5 text-caption font-medium"
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={workflowViewMode === "overview"}
                          onClick={() => setAndPersistWorkflowViewMode("overview")}
                          className={`inline-flex h-6 items-center gap-1 rounded-tag px-2 transition-colors ${
                            workflowViewMode === "overview"
                              ? "bg-surface text-ink ring-1 ring-rule"
                              : "text-ink-2 hover:text-ink"
                          }`}
                        >
                          <Network className="h-3.5 w-3.5" />
                          {t("总览", "Overview")}
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={workflowViewMode === "map"}
                          onClick={() => { if (isDrawerInspector) setInspectorCollapsed(true); setAndPersistWorkflowViewMode("map"); }}
                          className={`inline-flex h-6 items-center gap-1 rounded-tag px-2 transition-colors ${
                            workflowViewMode === "map"
                              ? "bg-surface text-ink ring-1 ring-rule"
                              : "text-ink-2 hover:text-ink"
                          }`}
                        >
                          <MapIcon className="h-3.5 w-3.5" />
                          {t("画布", "Canvas")}
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={workflowViewMode === "list"}
                          onClick={() => { if (isDrawerInspector) setInspectorCollapsed(true); setAndPersistWorkflowViewMode("list"); }}
                          className={`inline-flex h-6 items-center gap-1 rounded-tag px-2 transition-colors ${
                            workflowViewMode === "list"
                              ? "bg-surface text-ink ring-1 ring-rule"
                              : "text-ink-2 hover:text-ink"
                          }`}
                        >
                          <ListFilter className="h-3.5 w-3.5" />
                          {t("列表", "List")}
                        </button>
                      </div>
                    </>
                  )}

                  {/* 6. Carbon-Ink Hardware Primary CTA (+ 新建) */}
                  <button
                    type="button"
                    onClick={() => {
                      setNewNodePreset(activeGroupId ? { groupIds: [activeGroupId] } : null);
                      setShowNewNodeModal(true);
                    }}
                    title={t("新建节点（快捷键 N）", "New node (Shortcut N)")}
                    aria-label={t("新建", "New")}
                    className="inline-flex h-7 items-center gap-1.5 rounded-btn bg-ink pl-1.5 pr-2.5 text-caption font-medium text-ink-fg transition-colors hover:bg-ink-hover"
                  >
                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-tag bg-paper text-ink">
                      <Plus className="h-3 w-3" />
                    </span>
                    <span>{t("新建", "New")}</span>
                  </button>

                  {inspectorCollapsed && !inOverview && (
                    <button
                      type="button"
                      onClick={() => setInspectorCollapsed(false)}
                      title={t(`展开右侧栏（${SHORTCUTS.inspector}）`, `Open Inspector (${SHORTCUTS.inspector})`)}
                      aria-label={t("展开右侧栏", "Open right inspector")}
                      className="flex h-7 w-7 items-center justify-center rounded-btn border border-rule bg-paper text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
                    >
                      <PanelRightOpen className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* Active filter chips (only shown when filters are active, keeping header ultra-slim by default!) */}
              {activeTab === "workflow" && activeFilterChips.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 border-t border-rule py-2 text-caption">
                  {activeFilterChips.map((chip) => (
                    <button
                      key={chip.key}
                      type="button"
                      onClick={chip.onClear}
                      className="inline-flex items-center gap-1 rounded-tag border border-ink/35 bg-surface px-2 py-0.5 font-medium text-ink hover:bg-sunken"
                    >
                      <span>{chip.label}</span>
                      <X className="h-3 w-3 text-ink-3" />
                    </button>
                  ))}
                  <span className="text-ink-3">
                    {t("整体进度", "Progress")} <span className="font-mono">{projectProgressPct}%</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setFilter(INITIAL_FILTER)}
                    className="ml-auto rounded-tag px-2 py-0.5 text-ink-2 hover:bg-hover hover:text-ink"
                  >
                    {t(
                      `清除全部（${filteredNodes.length}/${snapshot.nodes.length}）`,
                      `Clear all (${filteredNodes.length}/${snapshot.nodes.length})`,
                    )}
                  </button>
                </div>
              )}
            </header>

            {activeTab === "workflow" && (
              <OnboardingBar
                snapshot={snapshot}
                projects={projects}
                currentMemberId={currentMemberId}
                showFullJourney={isCurrentUserWorkspaceAdmin}
                dismissed={onboardingDismissed}
                simBusy={simBusy}
                onDismiss={handleDismissOnboarding}
                onOpenStage={(stage) => {
                  setOnboardingWelcomeMode(false);
                  setOnboardingModalStage(stage);
                }}
                onClearSimulation={() => void handleClearSimulation()}
              />
            )}

            {activeTab === "workflow" && workflowViewMode === "map" && showTryOverviewPill && (
              <div
                data-testid="try-overview-pill"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-surface px-4 py-2 text-caption"
              >
                <div className="flex min-w-0 items-center gap-2 text-ink-2">
                  <Network className="h-3.5 w-3.5 shrink-0 text-accent" />
                  <span className="truncate">
                    {t(
                      "已保留你熟悉的画布视图，可随时切到新版“项目概览”集中查看交接、版本与验收。",
                      "Kept your familiar Canvas view. Try the new Project Overview anytime for handoffs, versions, and acceptance.",
                    )}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    data-testid="try-overview-switch-btn"
                    onClick={() => setAndPersistWorkflowViewMode("overview")}
                    className="inline-flex h-6 items-center gap-1 rounded-btn border border-accent/35 bg-accent-soft px-2 font-medium text-accent transition-colors hover:bg-accent hover:text-accent-fg"
                  >
                    <span>{t("试试项目概览", "Try Project Overview")}</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={t("关闭提示", "Dismiss")}
                    onClick={handleDismissTryOverviewPill}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Keep-Alive main viewport */}
            <div className="relative flex-1 overflow-hidden">
              <Suspense fallback={<div className="flex h-full items-center justify-center bg-paper text-body text-ink-3">Loading...</div>}>
                <div className={activeTab === "workflow" ? "h-full" : "hidden"}>
                  {workflowViewMode === "overview" ? (
                    <ProjectOverview
                      actionQueue={inboxSummary}
                      openInbox={() => setActiveTab("inbox")}
                      active={activeTab === "workflow"}
                      selectedNodeId={selectedNodeId}
                      panel={overviewPanel}
                      onPanelChange={(p) => { setOverviewPanel(p); setSelectedNodeId(p.node); }}
                      key={`${snapshot.project.id}:${currentMemberId}`}
                      snapshot={snapshot}
                      currentMemberId={currentMemberId}
                      filteredNodeIds={hasActiveFilter ? filteredNodeIds : undefined}
                      hideUnmatched={filter.unmatchedDisplay === "hide"}
                      onClearFilter={() => setFilter(INITIAL_FILTER)}
                      onInspectNode={handleSelectNode}
                      onRefresh={refreshWorkspace}
                      onToast={showToast}
                      pendingGraphChangeSets={snapshot.pendingGraphChangeSets ?? []}
                      onOpenChangeSetReview={handleOpenChangeSetReview}
                      onCreateNode={() => {
                        setNewNodePreset(activeGroupId ? { groupIds: [activeGroupId] } : null);
                        setShowNewNodeModal(true);
                      }}
                    />
                  ) : workflowViewMode === "map" ? (
                    <WorkflowGraph
                      key={`${snapshot.project.id}:${currentMemberId}`}
                      snapshot={snapshot}
                      currentMemberId={currentMemberId}
                      selectedNodeId={selectedNodeId}
                      activeGroupId={activeGroupId}
                      filteredNodeIds={filteredNodeIds}
                      hasActiveFilter={hasActiveFilter}
                      unmatchedDisplay={filter.unmatchedDisplay ?? "dim"}
                      onToggleUnmatchedDisplay={() =>
                        setFilter((f) => ({
                          ...f,
                          unmatchedDisplay: f.unmatchedDisplay === "hide" ? "dim" : "hide",
                        }))
                      }
                      expandAllSubNodes={expandAllSubNodes}
                      onToggleExpandAllSubNodes={handleToggleExpandAllSubNodes}
                      onSelectNode={handleSelectNode}
                      onSelectGroup={handleSelectGroup}
                      onRefresh={refreshWorkspace}
                      onToast={showToast}
                      canvasInputMode={deviceSettings.canvasInputMode ?? "auto"}
                      onOpenFollowUpModal={handleOpenFollowUpModal}
                      onRequestDeleteNode={setPendingDeleteNode}
                      onFocusNodeComposer={handleFocusNodeComposer}
                      isVisible={activeTab === "workflow" && workflowViewMode === "map"}
                      hasOpenModal={hasOpenModal}
                      reviewingChangeSet={activeReviewChangeSet}
                      reviewOverrides={reviewOverrides}
                      onOpenChangeSetReview={handleOpenChangeSetReview}
                      onFlagWrongEdge={handleFlagWrongEdge}
                      livePresence={livePresence}
                      onCursorMove={handleCanvasCursorMove}
                      defaultLayoutMode={deviceSettings.defaultCanvasLayout ?? "free"}
                      collisionLensActive={collisionLensEffective}
                      onToggleCollisionLens={() =>
                        setCollisionLensOverride((prev) => !(prev ?? (snapshot.conflicts.length > 0)))
                      }
                      onOpenWorktrees={() => setActiveTab("worktrees")}
                      onCreateFirstNode={() => {
                        setNewNodePreset(activeGroupId ? { groupIds: [activeGroupId] } : null);
                        setShowNewNodeModal(true);
                      }}
                      {...(deviceSettings.canvasOverlays
                        ? { canvasOverlays: deviceSettings.canvasOverlays }
                        : {})}
                    />
                  ) : (
                    <MultiFacetSearchView
                      selectedNodeId={selectedNodeId}
                      onShowInOverview={locateInOverview}
                      snapshot={snapshot}
                      filteredNodes={filteredNodes}
                      currentMemberId={currentMemberId}
                      filter={filter}
                      requestedViewId={requestedListView}
                      onApplyFilter={(patch) => setFilter((prev) => ({ ...prev, ...patch }))}
                      onLocateOnMap={(nid) => handleSelectNode(nid)}
                      onSwitchToCanvas={(nid) => {
                        setWorkflowViewMode("map");
                        handleSelectNode(nid);
                        setInspectorCollapsed(false);
                      }}
                      onRequestDeleteNode={setPendingDeleteNode}
                      onRefresh={refreshWorkspace}
                      onToast={showToast}
                    />
                  )}

                  {simulationGuideActive &&
                    hasSimulatedDrill &&
                    onboardingModalStage === null &&
                    workflowViewMode === "map" && (
                      <SimulationMissionCard
                        snapshot={snapshot}
                        currentMemberId={currentMemberId}
                        approvingDispatchId={approvingBannerId}
                        onFocusNode={(nid) => {
                          handleSelectNode(nid);
                          setInspectorCollapsed(false);
                        }}
                        onApproveDispatch={async (dispatchId) => {
                          setApprovingBannerId(dispatchId);
                          try {
                            await rossyApi.approveAgentDispatch(dispatchId);
                            showToast(
                              "已授权演示交接，可在所选 Agent 中发起对话并等待回执",
                            );
                            await loadProjectsAndSnapshot(activeProjectId, currentMemberId);
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : String(err));
                          } finally {
                            setApprovingBannerId(null);
                          }
                        }}
                        onContinueToInvite={() => {
                          setSimulationGuideActive(false);
                          setOnboardingWelcomeMode(false);
                          setOnboardingModalStage("invite");
                        }}
                        onDismiss={() => setSimulationGuideActive(false)}
                      />
                    )}
                </div>

                {activeTab === "inbox" && (
                  <div className="h-full">
                    <InboxView
                      actionQueue={inboxSummary}
                      snapshot={snapshot}
                      currentMemberId={currentMemberId}
                      selectedNodeId={selectedNodeId}
                      isVisible={activeTab === "inbox"}
                      hasOpenModal={hasOpenModal}
                      isItemRead={isItemRead}
                      onMarkItemRead={handleMarkItemRead}
                      onToggleItemRead={handleToggleItemRead}
                      onSelectNode={locateInOverview}
                      onOpenChangeSetReview={handleOpenChangeSetReview}
                      onRefresh={refreshWorkspace}
                      onToast={showToast}
                    />
                  </div>
                )}

                {activeTab === "worktrees" && (
                  <div className="h-full">
                    <WorktreeRadarView
                      snapshot={snapshot}
                      currentMemberId={currentMemberId}
                      repoPath={activeProjectRepoPath}
                      autoWatchEnabled={deviceSettings.autoWatchEnabled}
                      onConfigureAutoWatch={(cfg) =>
                        handleUpdateDeviceSettings({
                          ...deviceSettings,
                          autoWatchEnabled: cfg.enabled,
                          repoPath: cfg.repoPath,
                          repoPathsByProject: {
                            ...(deviceSettings.repoPathsByProject ?? {}),
                            ...(activeProjectId ? { [activeProjectId]: cfg.repoPath } : {}),
                          },
                          autoWatchTargetNodeId: cfg.targetNodeId,
                        })
                      }
                      onOpenSettingsDevice={() => setSettingsSection("workbench")}
                      onOpenNode={(nodeId) => handleSelectNode(nodeId)}
                      onRefresh={refreshWorkspace}
                      onToast={showToast}
                    />
                  </div>
                )}
              </Suspense>
            </div>
          </div>

          {/* Cross-View Right Inspector (docked on wide screens, overlay drawer on <1260px) */}
          {showRightInspectorPanel && (
            <>
              {isDrawerInspector && (
                <div
                  className="fixed inset-0 z-30 bg-backdrop"
                  onMouseDown={() => setInspectorCollapsed(true)}
                />
              )}
              <div
                className={
                  isDrawerInspector
                    ? "fixed bottom-0 right-0 top-0 z-40 w-[408px] max-w-[92vw] overflow-hidden shadow-modal"
                    : activeReviewChangeSet
                      ? "w-[360px] shrink-0 overflow-hidden"
                      : "w-[408px] shrink-0 overflow-hidden"
                }
              >
                <Suspense fallback={<div className="flex h-full items-center justify-center bg-surface text-body text-ink-3">Loading...</div>}>
                {activeReviewChangeSet ? (
                  <GraphChangeSetReviewPanel
                    changeSet={activeReviewChangeSet}
                    snapshot={snapshot}
                    currentMemberId={currentMemberId}
                    overrides={reviewOverrides}
                    onOverridesChange={setReviewOverrides}
                    onClose={handleCloseChangeSetReview}
                    onApplied={(result) => {
                      handleCloseChangeSetReview();
                      refreshWorkspace();
                      const summaryMsg =
                        result.awaitingCount > 0
                          ? `已落图 ${result.createdCount} 项，另有 ${result.awaitingCount} 项等待其他负责人确认`
                          : result.createdCount > 0
                            ? `已落图（新增 ${result.createdCount} 个节点）`
                            : "已应用建图变更";
                      if (result.batchId) {
                        const batchId = result.batchId;
                        showToast(summaryMsg, {
                          label: "撤销",
                          onUndo: async () => {
                            try {
                              await rossyApi.revertGraphChangeSet(result.changeSetId, {
                                batchId,
                                mode: "full",
                              });
                              showToast("已撤回本次建图落图");
                              refreshWorkspace();
                            } catch (err) {
                              showToast(err instanceof Error ? err.message : "撤回失败");
                            }
                          },
                        });
                      } else {
                        showToast(summaryMsg);
                      }
                    }}
                    onRejected={() => {
                      handleCloseChangeSetReview();
                      refreshWorkspace();
                    }}
                    onToast={showToast}
                  />
                ) : (
                  <RightInspector
                    key={`${snapshot.project.id}:${selectedNodeId ?? (activeGroupId ? `group:${activeGroupId}` : "overview")}`}
                    snapshot={snapshot}
                    node={selectedNode}
                    activeGroupId={activeTab === "workflow" ? activeGroupId : null}
                    currentMemberId={currentMemberId}
                    isExplicitDemoTools={initialQuery.demoTools}
                    expandAllSubNodes={expandAllSubNodes}
                    deviceSettings={deviceSettings}
                    onUpdateDeviceSettings={handleUpdateDeviceSettings}
                    onSelectNode={handleSelectNode}
                    onSelectGroup={handleSelectGroup}
                    onLocateOnCanvas={
                      activeTab !== "workflow" || workflowViewMode !== "map"
                        ? (nid) => {
                            setActiveTab("workflow");
                            setWorkflowViewMode("map");
                            handleSelectNode(nid);
                          }
                        : undefined
                    }
                    onOpenSettingsGroups={() => setSettingsSection("groups")}
                    onCollapse={() => setInspectorCollapsed(true)}
                    onRefresh={refreshWorkspace}
                    onOpenFollowUpModal={handleOpenFollowUpModal}
                    onRequestDeleteNode={setPendingDeleteNode}
                    focusComposerNonce={focusComposerNonce}
                    onToast={showToast}
                  />
                )}
                </Suspense>
              </div>
            </>
          )}
        </div>
      )}

      {/* Unified Node Soft-Delete Confirmation Dialog */}
      {snapshot && pendingDeleteNode && (
        <ConfirmDialog
          open
          title={t(`删除节点 ${pendingDeleteNode.title}`, `Delete node "${pendingDeleteNode.title}"`)}
          description={describeNodeDeleteImpact(snapshot, pendingDeleteNode)}
          confirmLabel={t("确认删除", "Delete")}
          danger
          busy={deletingNode}
          onCancel={() => {
            if (!deletingNode) setPendingDeleteNode(null);
          }}
          onConfirm={() => void handleConfirmDeleteNode()}
        />
      )}

      {/* macOS Trackpad Horizontal Swipe Back / Forward Edge Indicator */}
      {swipeIndicator && (
        <div
          aria-hidden
          className={`pointer-events-none fixed top-1/2 z-[60] -translate-y-1/2 ${
            swipeIndicator.direction === "back" ? "left-3" : "right-3"
          }`}
          style={{
            opacity: Math.min(1, 0.25 + swipeIndicator.progress * 0.75),
            transform: `translateY(-50%) scale(${0.86 + swipeIndicator.progress * 0.14})`,
          }}
        >
          <div className="flex h-10 w-10 items-center justify-center rounded-full border border-rule-strong bg-surface text-ink shadow-pop">
            {swipeIndicator.direction === "back" ? (
              <ChevronLeft className="h-5 w-5" />
            ) : (
              <ChevronRight className="h-5 w-5" />
            )}
          </div>
        </div>
      )}

      {/* 1-Click Team & AI Progress Weekly Report Modal */}
      {snapshot && showWeeklyReportModal && (
        <Suspense fallback={null}>
          <WeeklyReportModal
            open={showWeeklyReportModal}
            onClose={() => setShowWeeklyReportModal(false)}
            snapshot={snapshot}
            filteredNodeIds={filteredNodeIds}
            hasActiveFilter={hasActiveFilter}
            onToast={(msg) => showToast(msg)}
          />
        </Suspense>
      )}

      {/* Project Team Lore / Decision Memory Modal */}
      {snapshot && showTeamLoreModal && (
        <Suspense fallback={null}>
          <TeamLoreModal
            open={showTeamLoreModal}
            snapshot={snapshot}
            currentMemberId={currentMemberId}
            onClose={() => setShowTeamLoreModal(false)}
            onRefresh={refreshWorkspace}
            onToast={(msg) => showToast(msg)}
          />
        </Suspense>
      )}

      {/* Agent Collaboration Efficiency & Rework Metrics Modal */}
      {snapshot && showEfficiencyModal && (
        <Suspense fallback={null}>
          <EfficiencyMetricsView
            open={showEfficiencyModal}
            projectId={snapshot.project.id}
            projectName={snapshot.project.name}
            onClose={() => setShowEfficiencyModal(false)}
            onJumpToNode={(nid) => {
              setActiveTab("workflow");
              setWorkflowViewMode("map");
              handleSelectNode(nid);
            }}
          />
        </Suspense>
      )}

      {/* Unified Hoisted Node Create Dialog (works from Canvas, List, Inbox, and shortcut N) */}
      {snapshot && showNewNodeModal && (
        <Suspense fallback={null}>
          <NodeCreateDialog
            open={showNewNodeModal}
            preset={newNodePreset}
            snapshot={snapshot}
            currentMemberId={currentMemberId}
            activeGroupId={activeGroupId}
            deviceSettings={deviceSettings}
            onClose={handleCloseNewNodeModal}
            onCreated={(nid) => {
              refreshWorkspace();
              if (nid) handleSelectNode(nid);
            }}
            onGraphChangeSetProposed={(csId) => {
              refreshWorkspace();
              handleOpenChangeSetReview(csId);
            }}
            onToast={showToast}
          />
        </Suspense>
      )}

      {/* Unified 4-Stage Frosted Spotlight Onboarding Modal */}
      {onboardingModalStage !== null && (
        <Suspense fallback={null}>
          <OnboardingSpotlightModal
            open={onboardingModalStage !== null}
            stage={onboardingModalStage ?? "connect"}
            welcomeMode={onboardingWelcomeMode}
            showFullJourney={isCurrentUserWorkspaceAdmin}
            snapshot={snapshot}
            projects={projects}
            activeProfile={activeProfile}
            simBusy={simBusy}
            onChangeStage={(nextStage) => {
              if (onboardingWelcomeMode) markWelcomeSeen();
              setOnboardingModalStage(nextStage);
            }}
            onClose={() => {
              if (onboardingWelcomeMode) markWelcomeSeen();
              setOnboardingModalStage(null);
              setOnboardingWelcomeMode(false);
            }}
            onFinishOnboarding={() => {
              markWelcomeSeen();
              handleDismissOnboarding();
              setOnboardingModalStage(null);
              setOnboardingWelcomeMode(false);
              setSimulationGuideActive(false);
            }}
            onDisplayNameUpdated={(nextName) => {
              const oldName = activeProfile.displayName.trim();
              const nextWsName =
                activeProfile.workspaceName === `${oldName} 的空间`
                  ? `${nextName} 的空间`
                  : activeProfile.workspaceName === `${oldName}'s Workspace`
                    ? `${nextName}'s Workspace`
                    : activeProfile.workspaceName;
              updateProfileMemberMetadata(activeProfile.id, {
                displayName: nextName,
                workspaceName: nextWsName,
              });
              setSavedProfiles(listSavedProfiles());
              setActiveProfile((prev) =>
                prev ? { ...prev, displayName: nextName, workspaceName: nextWsName } : prev,
              );
              refreshWorkspace();
            }}
            onRefresh={refreshWorkspace}
            onToast={showToast}
            onStartSimulation={handleRunSimulation}
            onOpenFullSettings={() => setSettingsSection("my_agents")}
            onGraduateCreateProject={handleGraduateCreateProject}
          />
        </Suspense>
      )}

      {/* Full-Screen Settings Center (works even when offline so Server URL is always reachable!) */}
      {settingsSection !== null && (
        <Suspense fallback={null}>
          <SettingsCenter
            open={settingsSection !== null}
            section={settingsSection}
            onSectionChange={setSettingsSection}
            snapshot={snapshot}
            projects={projects}
            onSelectProject={(pid) => {
              setSelectedNodeId(null);
              setReviewingChangeSetId(null);
              void loadProjectsAndSnapshot(pid, currentMemberId);
            }}
            activeProfile={activeProfile}
            serverOnline={serverOnline}
            deviceSettings={deviceSettings}
            onUpdateDeviceSettings={handleUpdateDeviceSettings}
            onSwitchServerLogin={() => setShowAddAccountModal(true)}
            onClose={() => setSettingsSection(null)}
            onRefresh={refreshWorkspace}
            onToast={showToast}
            onRunSimulation={() => void handleRunSimulation()}
            onClearSimulation={() => void handleClearSimulation()}
            onProjectsChanged={(removedProjectId) => {
              const nextTarget =
                removedProjectId && removedProjectId === activeProjectId
                  ? undefined
                  : activeProjectId;
              if (removedProjectId && removedProjectId === activeProjectId) {
                setSelectedNodeId(null);
                setReviewingChangeSetId(null);
              }
              void loadProjectsAndSnapshot(nextTarget, currentMemberId);
            }}
            simBusy={simBusy}
          />
        </Suspense>
      )}

      {/* New Project Dialog */}
      <Dialog
        open={showNewProject}
        onClose={() => setShowNewProject(false)}
        title={t("新建项目", "New Project")}
        subtitle={t(
          "研发与非研发节点可在同一项目中并行协同",
          "Coordinate engineering branches and general deliverables in one workflow",
        )}
        maxWidth="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowNewProject(false)}
              className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken"
            >
              {t("取消", "Cancel")}
            </button>
            <button
              type="button"
              disabled={!newProjectName.trim()}
              onClick={() => void handleCreateProject()}
              className="rounded-btn bg-ink px-3.5 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {t("创建项目", "Create Project")}
            </button>
          </>
        }
      >
        <div className="space-y-3">
          <input
            autoFocus
            value={newProjectName}
            onChange={(e) => setNewProjectName(e.target.value)}
            placeholder={t("项目名称，例如：夏季活动增长计划", "Project name, e.g. Checkout v2 Launch")}
            aria-label={t("项目名称", "Project name")}
            className={inputCls}
          />
          <textarea
            value={newProjectDesc}
            onChange={(e) => setNewProjectDesc(e.target.value)}
            rows={2}
            placeholder={t("项目说明（可选）", "Description (optional)")}
            aria-label={t("项目说明", "Project description")}
            className={inputCls}
          />
        </div>
      </Dialog>

      {/* New Group Dialog */}
      <Dialog
        open={showNewGroupModal && Boolean(snapshot)}
        onClose={() => setShowNewGroupModal(false)}
        title={t("新建小组", "New Group")}
        subtitle={t(
          "平等协作小组，点小组可在画布筛选并保留跨组上下游",
          "Filter canvas by group while keeping cross-group upstream & downstream links visible",
        )}
        maxWidth="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowNewGroupModal(false)}
              className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken"
            >
              {t("取消", "Cancel")}
            </button>
            <button
              type="button"
              disabled={!newGroupName.trim()}
              onClick={() => void handleCreatePeerGroup()}
              className="rounded-btn bg-ink px-3.5 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {t("创建小组", "Create Group")}
            </button>
          </>
        }
      >
        {snapshot && (
          <div className="space-y-3 text-caption">
            <div>
              <label className="mb-1 block font-medium text-ink-2">
                {t("小组名称", "Group Name")}
              </label>
              <input
                autoFocus
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder={t("例如：支付回调联调", "e.g. Payments & Webhooks")}
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1 block font-medium text-ink-2">
                {t("目标（可选）", "Goal (optional)")}
              </label>
              <textarea
                value={newGroupDesc}
                onChange={(e) => setNewGroupDesc(e.target.value)}
                rows={2}
                placeholder={t("一句话说明这个小组负责什么", "One sentence on what this group owns")}
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">
                {t("标识色", "Color")}
              </label>
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(GROUP_COLOR_TOKENS) as GroupColor[]).map((c) => {
                  const gt = GROUP_COLOR_TOKENS[c];
                  const selected = newGroupColor === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setNewGroupColor(c)}
                      className={`inline-flex items-center gap-1.5 rounded-tag border px-2 py-0.5 font-medium ${
                        selected
                          ? "border-ink text-ink"
                          : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                      }`}
                    >
                      <GroupSwatch color={gt.spine} />
                      {gt.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">
                {t("成员", "Members")}
              </label>
              <div className="flex flex-wrap gap-1.5">
                {snapshot.members.map((m) => {
                  const checked = newGroupMemberIds.includes(m.id);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={checked}
                      onClick={() =>
                        setNewGroupMemberIds((prev) =>
                          prev.includes(m.id)
                            ? prev.filter((id) => id !== m.id)
                            : [...prev, m.id],
                        )
                      }
                      className={`inline-flex items-center gap-1 rounded-tag border px-2 py-0.5 font-medium ${
                        checked
                          ? "border-ink text-ink"
                          : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                      }`}
                    >
                      {checked && <Check className="h-3.5 w-3.5" />}
                      {m.displayName}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </Dialog>

      {/* Add Account / Re-authenticate Expired Account Modal */}
      {showAddAccountModal && (
        <Suspense fallback={null}>
          <AuthScreen
            mode="modal"
            initialServerUrl={reauthTarget?.serverUrl ?? activeProfile.serverUrl}
            initialEmail={reauthTarget?.email}
            onClose={() => {
              setShowAddAccountModal(false);
              setReauthTarget(null);
            }}
            onAuthenticated={(profile) => {
              setShowAddAccountModal(false);
              setReauthTarget(null);
              handleSwitchAccountProfile(profile);
            }}
          />
        </Suspense>
      )}

      {/* Global Command Palette (Cmd/Ctrl+K) */}
      {showCommandPalette && (
        <Suspense fallback={null}>
          <CommandPaletteModal
            open={showCommandPalette}
            snapshot={snapshot}
            projects={projects}
            activeProjectId={activeProjectId}
            currentMemberId={currentMemberId}
            workflowViewMode={workflowViewMode}
            hasActiveFilter={hasActiveFilter}
            onClose={() => setShowCommandPalette(false)}
            onToast={showToast}
            onExecute={async (action: CommandPaletteAction) => {
              switch (action.type) {
                case "approve_dispatch":
                  try {
                    await rossyApi.approveAgentDispatch(action.dispatchId);
                    showToast(`已授权，等待所选 Agent 领取 · ${action.title}`);
                    await loadProjectsAndSnapshot(activeProjectId, currentMemberId);
                  } catch (err) {
                    showToast(trError(err instanceof Error ? err.message : String(err)));
                  }
                  break;
                case "select_node":
                  setSettingsSection(null);
                  setActiveTab("workflow");
                  if (action.switchToMap) setWorkflowViewMode("map");
                  handleSelectNode(action.nodeId);
                  setInspectorCollapsed(false);
                  break;
                case "switch_tab":
                  setSettingsSection(null);
                  setActiveTab(action.tab);
                  break;
                case "switch_workflow_mode":
                  setSettingsSection(null);
                  setActiveTab("workflow");
                  setAndPersistWorkflowViewMode(action.mode);
                  break;
                case "new_node":
                  setSettingsSection(null);
                  setNewNodePreset(activeGroupId ? { groupIds: [activeGroupId] } : null);
                  setShowNewNodeModal(true);
                  break;
                case "filter_mine":
                  setSettingsSection(null);
                  setActiveTab("workflow");
                  setFilter((f) => ({ ...f, memberId: currentMemberId }));
                  break;
                case "filter_blocked":
                  setSettingsSection(null);
                  setActiveTab("workflow");
                  setFilter(INITIAL_FILTER);
                  setWorkflowViewMode("list");
                  setRequestedListView({ id: "builtin_attention", nonce: Date.now() });
                  break;
                case "clear_filters":
                  setFilter(INITIAL_FILTER);
                  showToast("已清除全部筛选");
                  break;
                case "open_team_lore":
                  setSettingsSection(null);
                  setShowTeamLoreModal(true);
                  break;
                case "open_efficiency":
                  setSettingsSection(null);
                  setShowEfficiencyModal(true);
                  break;
                case "open_weekly_report":
                  setSettingsSection(null);
                  setShowWeeklyReportModal(true);
                  break;
                case "switch_project":
                  setSettingsSection(null);
                  setSelectedNodeId(null);
                  handleCloseChangeSetReview();
                  setFilter(INITIAL_FILTER);
                  await loadProjectsAndSnapshot(action.projectId, currentMemberId);
                  break;
                case "open_settings":
                  setSettingsSection(action.sectionId);
                  break;
              }
            }}
          />
        </Suspense>
      )}

      {/* Bottom-right Toast Stack with Undo support */}
      {snapshot && (
        <DispatchConsent
          key={snapshot.project.id + currentMemberId}
          snapshot={snapshot}
          memberId={currentMemberId}
          onOpenAgentSettings={() => setSettingsSection("my_agents")}
        />
      )}
      <ToastStack
        items={toasts}
        onDismiss={dismissToast}
        liftForFooter={Boolean(activeReviewChangeSet)}
      />
    </div>
  );
}

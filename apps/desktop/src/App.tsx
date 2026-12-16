import {
  Check,
  ChevronUp,
  ListFilter,
  LogOut,
  Map as MapIcon,
  PanelRightOpen,
  Plus,
  RefreshCw,
  Search,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { setIdentityOrder } from "./tokens";
import {
  isTauriRuntime,
  nativeBridge,
  rossyApi,
  subscribeRossyEvents,
} from "./api";
import {
  getActiveProfile,
  listSavedProfiles,
  removeSavedProfile,
  setActiveProfileId,
} from "./authStorage";
import { AgentBridgeModal } from "./components/AgentBridgeModal";
import { AuthScreen } from "./components/AuthScreen";
import { Avatar, GroupSwatch } from "./components/Identity";
import { MultiFacetSearchView } from "./components/MultiFacetSearchView";
import { OwnerPreFlightPanel } from "./components/OwnerPreFlightPanel";
import { RightInspector } from "./components/RightInspector";
import { WorkflowGraph } from "./components/WorkflowGraph";
import { WorkspaceAdminModal } from "./components/WorkspaceAdminModal";
import { WorktreeRadarView } from "./components/WorktreeRadarView";
import type {
  EnrichedWorkNode,
  GroupColor,
  PriorityLevel,
  Project,
  ProjectSnapshot,
  ProjectTrack,
  SavedAccountProfile,
  WorkflowFilterState,
} from "./types";
import {
  GROUP_COLOR_TOKENS,
  filterSnapshotNodes,
  recommendMembersForNodeLocal,
} from "./utils/workflow";

const AGENT_KIND_SHORT: Record<string, string> = {
  codex: "Codex",
  antigravity: "Antigravity",
  workbuddy: "WorkBuddy",
  openclaw: "OpenClaw",
  langgraph: "LangGraph",
  custom: "Agent",
};

const INITIAL_FILTER: WorkflowFilterState = {
  q: "",
  memberId: "all",
  groupId: "all",
  priority: "all",
  timeRange: "all",
  track: "all",
  onlyMine: false,
};

export function App() {
  const [savedProfiles, setSavedProfiles] = useState<SavedAccountProfile[]>(() =>
    listSavedProfiles(),
  );
  const [activeProfile, setActiveProfile] = useState<SavedAccountProfile | null>(() =>
    getActiveProfile(),
  );
  const [showAddAccountModal, setShowAddAccountModal] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showWorkspaceAdmin, setShowWorkspaceAdmin] = useState(false);

  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>("");
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"workflow" | "worktrees">("workflow");
  const [workflowViewMode, setWorkflowViewMode] = useState<"map" | "list">("map");
  const [filter, setFilter] = useState<WorkflowFilterState>(INITIAL_FILTER);
  const [expandAllSubNodes, setExpandAllSubNodes] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);

  // Smart Drag-to-Assign state (supports dragging onto Members OR Peer Groups OR Silent Triage!)
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [dragHoverMemberId, setDragHoverMemberId] = useState<string | null>(null);
  const [dragHoverGroupId, setDragHoverGroupId] = useState<string | null>(null);
  const [dragHoverTriage, setDragHoverTriage] = useState(false);

  // New Peer Group Modal
  const [showNewGroupModal, setShowNewGroupModal] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupDesc, setNewGroupDesc] = useState("");
  const [newGroupColor, setNewGroupColor] = useState<GroupColor>("terracotta");
  const [newGroupMemberIds, setNewGroupMemberIds] = useState<string[]>([]);

  // Modals & status
  const [showPreFlight, setShowPreFlight] = useState(false);
  const [showAgentBridge, setShowAgentBridge] = useState(false);
  const [showNewNodeModal, setShowNewNodeModal] = useState(false);
  const [newNodePreset, setNewNodePreset] = useState<{
    dependsOnIds?: string[];
    groupIds?: string[];
    track?: ProjectTrack;
  } | null>(null);
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectDesc, setNewProjectDesc] = useState("");
  const [serverOnline, setServerOnline] = useState<boolean>(true);
  // F5: consecutive offline failures drive the exponential-backoff auto-retry.
  const [offlineFailures, setOfflineFailures] = useState(0);
  // F20: realtime stream state (exposed in the refresh button tooltip).
  const [realtimeState, setRealtimeState] = useState<"connecting" | "live" | "reconnecting">(
    "connecting",
  );
  const [toast, setToast] = useState<string | null>(null);
  // P1: Zero-touch background Git Worktree auto-watcher config (persisted per machine).
  const [autoWatch, setAutoWatch] = useState<{
    enabled: boolean;
    repoPath: string;
    targetNodeId: string;
  }>(() => {
    try {
      const raw = localStorage.getItem("rossy_auto_watch_v1");
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<{
          enabled: boolean;
          repoPath: string;
          targetNodeId: string;
        }>;
        return {
          enabled: Boolean(parsed.enabled),
          repoPath: String(parsed.repoPath ?? ""),
          targetNodeId: String(parsed.targetNodeId ?? ""),
        };
      }
    } catch {
      // ignore corrupted storage
    }
    return { enabled: false, repoPath: "", targetNodeId: "" };
  });

  const currentMemberId = activeProfile?.memberId ?? "";

  // P1: Per-member read/unread state for individual cards inside "今天 -> 需要你处理".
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
          // ignore quota error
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
        if (next[itemKey] === fingerprint) {
          delete next[itemKey];
        } else {
          next[itemKey] = fingerprint;
        }
        try {
          localStorage.setItem(`rossy_read_items_v1:${currentMemberId}`, JSON.stringify(next));
        } catch {
          // ignore quota error
        }
        return next;
      });
    },
    [currentMemberId],
  );

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const snapshotRef = useRef<ProjectSnapshot | null>(null);
  snapshotRef.current = snapshot;
  // F1: the project the user is currently looking at, readable synchronously from any callback.
  const activeProjectIdRef = useRef<string>("");
  // F2: monotonically increasing request sequence; only the latest load may apply its result.
  const reqSeqRef = useRef(0);
  // F20: recently notified conflict keys (repo::file -> timestamp) to dedupe desktop notifications.
  const notifiedConflictsRef = useRef<Map<string, number>>(new Map());

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 4500);
  }, []);

  const syncProfilesFromStorage = useCallback(() => {
    setSavedProfiles(listSavedProfiles());
    setActiveProfile(getActiveProfile());
  }, []);

  // F6: one place that wipes everything tied to the previous account / session.
  const resetWorkspaceState = useCallback(() => {
    reqSeqRef.current += 1; // drop any in-flight load for the previous account
    activeProjectIdRef.current = "";
    setProjects([]);
    setActiveProjectId("");
    setSnapshot(null);
    setSelectedNodeId(null);
    setActiveGroupId(null);
    setFilter(INITIAL_FILTER);
    setDraggingNodeId(null);
    setDragHoverMemberId(null);
    setDragHoverGroupId(null);
    setDragHoverTriage(false);
    setShowPreFlight(false);
    setShowAgentBridge(false);
    setShowWorkspaceAdmin(false);
    setShowNewNodeModal(false);
    setShowNewGroupModal(false);
    setServerOnline(true);
    setOfflineFailures(0);
    setRealtimeState("connecting");
    notifiedConflictsRef.current.clear();
  }, []);

  const loadProjectsAndSnapshot = useCallback(
    async (targetProjectId?: string, memberId?: string): Promise<ProjectSnapshot | null> => {
      const profile = getActiveProfile();
      if (!profile) return null;
      // F2: every load gets a sequence number; anything that is no longer the latest load,
      // or that belongs to a profile/token that is no longer active, is silently dropped.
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

        // F1: no explicit target -> stay on the project the user is currently viewing.
        const preferred = targetProjectId || activeProjectIdRef.current;
        const preferredValid =
          Boolean(preferred) && list.projects.some((p) => p.id === preferred);
        const firstChoice = preferredValid ? preferred : (list.projects[0]?.id ?? "");
        if (!firstChoice) {
          activeProjectIdRef.current = "";
          setActiveProjectId("");
          setSnapshot(null);
          return null;
        }

        // F5: a 4xx on the snapshot (deleted project / access revoked) falls back to another
        // accessible project instead of being treated as "server offline".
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
        activeProjectIdRef.current = chosenId;
        setActiveProjectId(chosenId);
        if (preferred && chosenId !== preferred) {
          showToast(`原项目已不可访问，已切换到「${loaded.project.name}」`);
        }
        setSnapshot(loaded);
        setSelectedNodeId((prev) =>
          prev && loaded.nodes.some((n) => n.id === prev) ? prev : null,
        );
        setActiveGroupId((prev) =>
          prev && loaded.groups.some((g) => g.id === prev && !g.archivedAt) ? prev : null,
        );
        return loaded;
      } catch (err) {
        if (isStale()) return null;
        const status = statusOf(err);
        if (status === 401) {
          const next = removeSavedProfile(profile.id);
          resetWorkspaceState();
          setSavedProfiles(listSavedProfiles());
          setActiveProfile(next);
          showToast("登录已失效，请重新登录");
          return null;
        }
        // F5: only network failures (fetch TypeError) or 5xx mean "offline".
        if (err instanceof TypeError || (typeof status === "number" && status >= 500)) {
          setServerOnline(false);
          setOfflineFailures((n) => n + 1);
          return null;
        }
        // Other client errors: keep the current view consistent and tell the user.
        const shownId = snapshotRef.current?.project.id ?? "";
        activeProjectIdRef.current = shownId;
        setActiveProjectId(shownId);
        showToast(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [showToast, resetWorkspaceState],
  );

  // F9: stable callbacks handed to children so memoized graph rebuilds don't fire every render.
  const refreshWorkspace = useCallback(() => {
    void loadProjectsAndSnapshot();
  }, [loadProjectsAndSnapshot]);
  const handleToggleExpandAllSubNodes = useCallback(() => {
    setExpandAllSubNodes((v) => !v);
  }, []);
  const handleEndAssignDrag = useCallback(() => {
    setDraggingNodeId(null);
    setDragHoverMemberId(null);
    setDragHoverGroupId(null);
    setDragHoverTriage(false);
  }, []);
  const handleCloseNewNodeModal = useCallback(() => {
    setShowNewNodeModal(false);
    setNewNodePreset(null);
  }, []);
  const handleOpenFollowUpModal = useCallback((upstreamNode: EnrichedWorkNode) => {
    setNewNodePreset({
      dependsOnIds: [upstreamNode.id],
      groupIds: upstreamNode.groupIds ?? [],
      track: upstreamNode.track,
    });
    setActiveTab("workflow");
    setShowNewNodeModal(true);
  }, []);

  // Initial load + reload whenever the active account changes. Project switches call
  // loadProjectsAndSnapshot explicitly, so activeProjectId is intentionally not a dependency.
  useEffect(() => {
    if (!activeProfile) return;
    void loadProjectsAndSnapshot(undefined, activeProfile.memberId);
  }, [activeProfile, loadProjectsAndSnapshot]);

  // F5: while offline, retry with exponential backoff (2s, 4s, ... capped at 30s).
  useEffect(() => {
    if (serverOnline || !activeProfile) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(Math.max(offlineFailures, 1), 5));
    const timer = setTimeout(() => {
      void loadProjectsAndSnapshot();
    }, delay);
    return () => clearTimeout(timer);
  }, [serverOnline, offlineFailures, activeProfile, loadProjectsAndSnapshot]);

  // Global keyboard shortcuts: Cmd+K -> Search, Cmd+\ -> Toggle Right Inspector
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setActiveTab("workflow");
        searchInputRef.current?.focus();
      } else if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        setInspectorCollapsed((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Realtime SSE + Zero-Touch Silent Tier-1 Triage Daemon
  const [sseEpoch, setSseEpoch] = useState(0);
  const sseRetryRef = useRef(0);
  useEffect(() => {
    if (!activeProfile || !activeProjectId || !serverOnline) return;
    const memberId = activeProfile.memberId;
    const projectId = activeProjectId;
    let disposed = false;
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    let resubscribeTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingConflictNotify = false;
    let pendingConflictBranch = "";

    const notify = (title: string, body: string) => {
      nativeBridge.sendDesktopNotification(title, body).catch((err: unknown) => {
        console.warn("[rossy] desktop notification failed", err);
      });
    };

    // F20: dedupe conflict notifications by repo + file (10 min window).
    const notifyNewConflicts = (snap: ProjectSnapshot, branch: string) => {
      const now = Date.now();
      const seen = notifiedConflictsRef.current;
      for (const [key, at] of seen) {
        if (now - at > 10 * 60_000) seen.delete(key);
      }
      const fresh = snap.conflicts.filter((c) => !seen.has(`${c.repoName}::${c.filePath}`));
      if (fresh.length === 0) return;
      for (const c of fresh) seen.set(`${c.repoName}::${c.filePath}`, now);
      const first = fresh[0];
      notify(
        "Rossy：有文件冲突",
        fresh.length === 1
          ? `${first.repoName}/${first.filePath} 和队友的修改重叠${branch ? `（分支 ${branch}）` : ""}`
          : `${first.filePath} 等 ${fresh.length} 个文件和队友的修改重叠${branch ? `（分支 ${branch}）` : ""}`,
      );
    };

    // F2: debounce bursts of SSE events into one reload (~250ms).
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
        scheduleReload();

        if (eventType === "request.created") {
          // F8: respect the Tier-1 toggle saved in the Agent Bridge settings.
          const tier1Enabled = localStorage.getItem("rossy_tier1_enabled") !== "false";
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
            const isConflictReq = bodyText.startsWith("【文件冲突】");
            const preview = bodyText.length > 72 ? `${bodyText.slice(0, 72)}…` : bodyText;
            notify(
              isConflictReq
                ? "Rossy：收到文件冲突对齐请求"
                : isBlocking
                  ? "Rossy：收到阻塞请求"
                  : "Rossy：收到新的请求",
              `${sender}：${preview || "请在「发给我的请求」中查看并回复"}`,
            );
            showToast(
              isConflictReq
                ? `${sender} 发起了文件冲突对齐请求，可在左侧「发给我的请求」查看`
                : `收到 ${sender} 发来的新请求`,
            );
          }

          if (tier1Enabled && targets.length === 0 && requestId && bodyText && snap) {
            const me = snap.members.find((m) => m.id === memberId);
            const myAgent = snap.agents.find((a) => a.ownerMemberId === memberId && !a.revokedAt);
            if (me && myAgent) {
              const apiBaseUrl = (localStorage.getItem("rossy_tier1_api_base") ?? "").trim();
              const model = (localStorage.getItem("rossy_tier1_model") ?? "").trim();
              const apiKey = (localStorage.getItem("rossy_tier1_api_key") ?? "").trim();
              void (async () => {
                const res = await nativeBridge.runTier1Triage({
                  requestText: bodyText,
                  memberSummary: me.manifest.summary,
                  keywords: me.manifest.keywords,
                  ...(apiBaseUrl ? { apiBaseUrl } : {}),
                  ...(model ? { model } : {}),
                  ...(apiKey ? { apiKey } : {}),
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
          notify(
            "Rossy：有问题等你回答",
            String(data.question ?? "几个人都可能接这件事，请确认谁来做"),
          );
        } else if (eventType === "draft.created") {
          notify(
            "Rossy：有草稿等你确认",
            `${String(data.agentName ?? "你的 Agent")} 起草了一条回复，确认后才会发出`,
          );
        } else if (eventType === "worktree.conflict_detected") {
          const branch = typeof data.branch === "string" ? data.branch : "";
          const eventConflicts = Array.isArray(data.conflicts)
            ? (data.conflicts as Array<{ repoName?: string; filePath?: string }>)
            : [];
          if (eventConflicts.length > 0) {
            // F20: notify directly from the structured SSE conflict payload (no snapshot race).
            const now = Date.now();
            const seen = notifiedConflictsRef.current;
            for (const [key, at] of seen) {
              if (now - at > 10 * 60_000) seen.delete(key);
            }
            const fresh = eventConflicts.filter(
              (c) => c.filePath && !seen.has(`${c.repoName ?? ""}::${c.filePath}`),
            );
            if (fresh.length > 0) {
              for (const c of fresh) {
                seen.set(`${c.repoName ?? ""}::${c.filePath}`, now);
              }
              const first = fresh[0]!;
              notify(
                "Rossy：有文件冲突",
                fresh.length === 1
                  ? `${first.repoName ? `${first.repoName}/` : ""}${first.filePath} 和队友的修改重叠${branch ? `（分支 ${branch}）` : ""}`
                  : `${first.filePath} 等 ${fresh.length} 个文件和队友的修改重叠${branch ? `（分支 ${branch}）` : ""}`,
              );
            }
          } else {
            pendingConflictNotify = true;
            if (!pendingConflictBranch && branch) {
              pendingConflictBranch = branch;
            }
          }
        }
      },
      {
        onOpen: (isReconnect) => {
          sseRetryRef.current = 0;
          setRealtimeState("live");
          // F20: events may have been missed while disconnected -> full refresh.
          if (isReconnect) scheduleReload();
        },
        onError: (closed) => {
          setRealtimeState("reconnecting");
          if (closed && !disposed) {
            // EventSource gave up (e.g. HTTP error on the stream). Reload (which detects
            // 401 / offline) and re-subscribe with backoff.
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

  const handleConfigureAutoWatch = useCallback(
    (next: { enabled: boolean; repoPath: string; targetNodeId: string }) => {
      setAutoWatch(next);
      try {
        localStorage.setItem("rossy_auto_watch_v1", JSON.stringify(next));
      } catch {
        // ignore
      }
      if (!next.enabled) {
        void nativeBridge.stopWorktreeWatcher();
        showToast("已关闭本机分支自动监听");
      } else {
        showToast("已开启本机分支自动静默监听，后续改动会自动上报");
      }
    },
    [showToast],
  );

  // P1: Zero-touch background local Git Worktree watcher (auto-reports changes on save/branch switch).
  useEffect(() => {
    if (!isTauriRuntime() || !activeProfile || !autoWatch.enabled || !autoWatch.repoPath) {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void (async () => {
      unlisten = await nativeBridge.listenWorktreeChanges((entries) => {
        if (disposed) return;
        const snap = snapshotRef.current;
        if (!snap || entries.length === 0) return;
        const targetNodeId =
          (autoWatch.targetNodeId && snap.nodes.some((n) => n.id === autoWatch.targetNodeId)
            ? autoWatch.targetNodeId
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

      const msg = await nativeBridge.startWorktreeWatcher(autoWatch.repoPath, 12);
      if (!disposed && !msg) {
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
  }, [activeProfile, autoWatch.enabled, autoWatch.repoPath, autoWatch.targetNodeId, loadProjectsAndSnapshot, showToast]);

  const handleSelectNode = useCallback((nodeId: string | null) => {
    setSelectedNodeId(nodeId);
    if (nodeId !== null) {
      setInspectorCollapsed(false);
    }
  }, []);

  // F15: selecting a group is idempotent (clicking a #group tag on a node keeps the lens on).
  // Callers that want toggle semantics (the sidebar) pass null explicitly.
  const handleSelectGroup = useCallback((groupId: string | null) => {
    setActiveGroupId(groupId);
    setSelectedNodeId(null);
    if (groupId !== null) {
      setActiveTab("workflow");
      setInspectorCollapsed(false);
    }
  }, []);

  function handleSwitchAccountProfile(profile: SavedAccountProfile) {
    setActiveProfileId(profile.id);
    resetWorkspaceState();
    setActiveProfile(profile);
    setSavedProfiles(listSavedProfiles());
    setShowAccountMenu(false);
    showToast(`已切换到 ${profile.displayName}（${profile.workspaceName}）`);
  }

  async function handleLogoutCurrentProfile() {
    if (!activeProfile) return;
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
      setActiveGroupId(res.group.id);
      setSelectedNodeId(null);
      setInspectorCollapsed(false);
      showToast(`已创建小组「${res.group.name}」`);
      void loadProjectsAndSnapshot();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDropAttachToGroup(groupId: string, droppedNodeId?: string) {
    const targetNodeId = droppedNodeId || draggingNodeId;
    setDraggingNodeId(null);
    setDragHoverGroupId(null);
    if (!targetNodeId || !snapshot) return;
    const targetNode = snapshot.nodes.find((n) => n.id === targetNodeId);
    const group = snapshot.groups.find((g) => g.id === groupId);
    try {
      await rossyApi.attachNodeToGroup({
        nodeId: targetNodeId,
        groupId,
        triggerTriage: Boolean(targetNode && targetNode.ownerMemberIds.length === 0),
      });
      showToast(
        `已把「${targetNode?.title ?? targetNodeId}」加入小组「${group?.name ?? groupId}」`,
      );
      void loadProjectsAndSnapshot();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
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
      // F13: packaged builds have no repo checkout, so the native command can fail.
      showToast(
        `没能自动启动本机服务器：${err instanceof Error ? err.message : String(err)}。请在终端运行 npm run server:start`,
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
      setActiveGroupId(null);
      await loadProjectsAndSnapshot(res.project.id, currentMemberId);
      showToast(`已创建项目「${res.project.name}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDropAssignToMember(memberId: string, droppedNodeId?: string) {
    const targetNodeId = droppedNodeId || draggingNodeId;
    setDraggingNodeId(null);
    setDragHoverMemberId(null);
    if (!targetNodeId || !snapshot) return;
    const targetNode = snapshot.nodes.find((n) => n.id === targetNodeId);
    const member = snapshot.members.find((m) => m.id === memberId);
    try {
      await rossyApi.assignNode({
        nodeId: targetNodeId,
        memberIds: [memberId],
        actorMemberId: currentMemberId,
        mode: "assign",
      });
      showToast(
        `已把「${targetNode?.title ?? targetNodeId}」分给 ${member?.displayName ?? memberId}`,
      );
      void loadProjectsAndSnapshot();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDropSilentTriage(droppedNodeId?: string) {
    const targetNodeId = droppedNodeId || draggingNodeId;
    setDraggingNodeId(null);
    setDragHoverTriage(false);
    if (!targetNodeId || !snapshot) return;
    const targetNode = snapshot.nodes.find((n) => n.id === targetNodeId);
    try {
      const res = await rossyApi.assignNode({
        nodeId: targetNodeId,
        memberIds: [],
        actorMemberId: currentMemberId,
        mode: "triage",
      });
      showToast(
        res.triageOutcome?.decision === "auto_assigned"
          ? `已分配：${res.triageOutcome.reason}`
          : `已让各成员的 Agent 判断「${targetNode?.title ?? ""}」该谁接。几个人都可能接，已合并成一个问题等你回答`,
      );
      setSelectedNodeId(targetNodeId);
      setInspectorCollapsed(false);
      void loadProjectsAndSnapshot();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  const hasActiveFilter = Boolean(
    filter.q.trim() ||
      filter.memberId !== "all" ||
      filter.groupId !== "all" ||
      filter.priority !== "all" ||
      filter.timeRange !== "all" ||
      filter.track !== "all" ||
      filter.onlyMine,
  );

  // Identity hues follow member order so the first six members never share a colour.
  // Runs during render (useMemo) so children see the order on the same pass.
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

  // Active peer groups separated into "My Groups" (pinned!) and "Other Groups"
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

  // Person × Group Orthogonal Slice Strip (shows one person's breakdown across their multiple groups!)
  const focusedPersonId = filter.onlyMine
    ? currentMemberId
    : filter.memberId !== "all"
      ? filter.memberId
      : null;
  const focusedPerson = focusedPersonId
    ? snapshot?.members.find((m) => m.id === focusedPersonId) ?? null
    : null;
  const focusedPersonGroupSlices = useMemo(() => {
    if (!snapshot || !focusedPersonId) return null;
    const personNodes = snapshot.nodes.filter((n) =>
      n.ownerMemberIds.includes(focusedPersonId),
    );
    const slices = activeProjectGroups
      .filter(
        (g) =>
          g.memberIds.includes(focusedPersonId) ||
          personNodes.some((n) => (n.groupIds ?? []).includes(g.id)),
      )
      .map((g) => ({
        group: g,
        count: personNodes.filter((n) => (n.groupIds ?? []).includes(g.id)).length,
      }));
    const ungroupedCount = personNodes.filter((n) => (n.groupIds ?? []).length === 0).length;
    return {
      total: personNodes.length,
      slices,
      ungroupedCount,
    };
  }, [snapshot, focusedPersonId, activeProjectGroups]);

  // Live smart recommendations while dragging a node!
  const draggingNode = snapshot?.nodes.find((n) => n.id === draggingNodeId) ?? null;
  const sidebarMembersWithRecs = useMemo(() => {
    if (!snapshot) return [];
    if (!draggingNode) {
      return snapshot.members.map((member) => ({
        member,
        rec: null as ReturnType<typeof recommendMembersForNodeLocal>[number] | null,
      }));
    }
    const recs = recommendMembersForNodeLocal(snapshot, draggingNode);
    return recs
      .map((rec) => {
        const member = snapshot.members.find((m) => m.id === rec.memberId);
        return member ? { member, rec } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [snapshot, draggingNode]);

  const pendingDraftCount =
    snapshot?.ownerDrafts.filter((d) => d.status === "pending_owner").length ?? 0;
  const openElicitationCount =
    snapshot?.elicitations.filter((e) => e.status === "open").length ?? 0;
  const myIncomingRequests =
    snapshot?.threadItems.filter(
      (ti) =>
        ti.kind === "request" &&
        ti.request?.status !== "resolved" &&
        (ti.request?.targetMemberIds ?? []).includes(currentMemberId),
    ) ?? [];
  const incomingRequestCount = myIncomingRequests.length;
  const hasBlockingIncomingRequest = myIncomingRequests.some((ti) => ti.request?.blocking);
  const conflictCount = snapshot?.conflicts.length ?? 0;
  const actionNeededTotal =
    pendingDraftCount + openElicitationCount + incomingRequestCount + conflictCount;

  const selectedNode =
    snapshot?.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const currentMember = snapshot?.members.find((m) => m.id === currentMemberId);
  const avatarChar = (currentMember?.displayName ?? activeProfile?.displayName ?? "R").slice(-1);

  const projectProgressPct = useMemo(() => {
    if (!snapshot || snapshot.nodes.length === 0) return 0;
    const sum = snapshot.nodes.reduce(
      (acc, n) => acc + n.derivedState.completionPercent,
      0,
    );
    return Math.round(sum / snapshot.nodes.length);
  }, [snapshot]);

  // Require real authentication when no saved profile exists
  if (!activeProfile) {
    return (
      <AuthScreen
        mode="fullscreen"
        onAuthenticated={(profile) => {
          resetWorkspaceState();
          setSavedProfiles(listSavedProfiles());
          setActiveProfile(profile);
          showToast(`欢迎回来，${profile.displayName}`);
        }}
      />
    );
  }

  const realtimeLabel =
    realtimeState === "live" ? "实时" : realtimeState === "reconnecting" ? "已断开，正在重连" : "正在连接";
  const sideRow = (active: boolean) =>
    `flex w-full items-center justify-between gap-2 rounded-btn px-2 py-1 text-left text-body ${
      active ? "bg-surface font-medium text-ink" : "text-ink-2 hover:bg-hover hover:text-ink"
    }`;
  const count = (n: number, tone: "collide" | "wait" | "none") => (
    <span
      className={`shrink-0 tabular-nums text-caption ${
        n > 0 && tone === "collide"
          ? "font-semibold text-collide"
          : n > 0 && tone === "wait"
            ? "font-semibold text-wait"
            : "text-ink-3"
      }`}
    >
      {n}
    </span>
  );
  const inputCls =
    "w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink";
  const filterSelectCls =
    "rounded-tag border border-rule bg-surface px-2 py-1 text-caption text-ink-2 outline-none focus:border-ink";

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-paper text-ink">
      {/* Left sidebar */}
      <aside className="flex w-[248px] shrink-0 flex-col border-r border-rule bg-sunken px-3 py-4">
        {/* Brand + workspace */}
        <div className="mb-3 flex items-start justify-between px-1">
          <div className="min-w-0">
            <div className="text-section font-semibold text-ink">Rossy</div>
            <div className="truncate text-caption text-ink-3">
              {snapshot?.workspace?.name ?? activeProfile.workspaceName}
              {activeProfile.authMode !== "strict" && <span className="ml-2 text-wait">演示模式</span>}
            </div>
          </div>
          <div className="flex items-center">
            <button
              type="button"
              onClick={() => setShowWorkspaceAdmin(true)}
              title="成员、邀请和设置"
              aria-label="成员、邀请和设置"
              className="rounded-btn p-1.5 text-ink-2 hover:bg-hover hover:text-ink"
            >
              <Users className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowNewProject(true)}
              title="新建项目"
              aria-label="新建项目"
              className="rounded-btn p-1.5 text-ink-2 hover:bg-hover hover:text-ink"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>

        <select
          value={activeProjectId}
          onChange={(e) => {
            activeProjectIdRef.current = e.target.value;
            setActiveProjectId(e.target.value);
            setSelectedNodeId(null);
            setActiveGroupId(null);
            void loadProjectsAndSnapshot(e.target.value, currentMemberId);
          }}
          aria-label="当前项目"
          className="mb-4 w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body font-medium text-ink outline-none focus:border-ink"
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        {/* Views */}
        <nav className="space-y-0.5">
          <button type="button" onClick={() => setActiveTab("workflow")} className={sideRow(activeTab === "workflow")}>
            <span>工作流</span>
          </button>
          <button type="button" onClick={() => setActiveTab("worktrees")} className={sideRow(activeTab === "worktrees")}>
            <span>分支和冲突</span>
            {conflictCount > 0 && count(conflictCount, "collide")}
          </button>
        </nav>

        <hr className="mx-2 my-3 border-rule" />

        {/* Needs you */}
        <h3 className="mb-1 px-2 text-body font-semibold text-ink-2">需要你处理</h3>
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              setActiveTab("workflow");
              setSelectedNodeId(null);
              setActiveGroupId(null);
              setInspectorCollapsed(false);
            }}
            className={sideRow(false)}
          >
            <span>发给我的请求</span>
            {count(incomingRequestCount, hasBlockingIncomingRequest ? "collide" : "wait")}
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab("workflow");
              setSelectedNodeId(null);
              setActiveGroupId(null);
              setInspectorCollapsed(false);
            }}
            className={sideRow(false)}
          >
            <span>等你回答</span>
            {count(openElicitationCount, "wait")}
          </button>
          <button type="button" onClick={() => setActiveTab("worktrees")} className={sideRow(false)}>
            <span>文件冲突</span>
            {count(conflictCount, "collide")}
          </button>
          <button type="button" onClick={() => setShowPreFlight(true)} className={sideRow(false)}>
            <span>等你确认的草稿</span>
            {count(pendingDraftCount, "wait")}
          </button>
          <button type="button" onClick={() => setShowAgentBridge(true)} className={sideRow(false)}>
            <span>Agent 接入和权限</span>
            {snapshot && (
              <span className="shrink-0 text-caption tabular-nums text-ink-3" title="在线 / 全部">
                {snapshot.agents.filter((a) => a.presence === "online").length}/{snapshot.agents.length}
              </span>
            )}
          </button>
        </div>

        {/* Scrollable middle: groups + members */}
        {snapshot && (
          <div className="mt-3 flex-1 overflow-y-auto border-t border-rule pt-3">
            {/* Groups */}
            <div className="mb-1 flex items-center justify-between px-2">
              <h3 className="text-body font-semibold text-ink-2">小组</h3>
              <button
                type="button"
                onClick={() => {
                  setNewGroupMemberIds([currentMemberId]);
                  setShowNewGroupModal(true);
                }}
                title="新建小组，任何成员都可以建"
                className="rounded-btn px-1.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-hover hover:text-ink"
              >
                新建
              </button>
            </div>

            {activeProjectGroups.length === 0 && (
              <p className="px-2 pb-1 text-caption text-ink-3">还没有小组。</p>
            )}
            <div className="space-y-0.5">
              {myGroups.length > 0 && otherGroups.length > 0 && (
                <div className="px-2 pt-0.5 text-caption text-ink-3">我参与的</div>
              )}
              {[...myGroups, ...otherGroups].map((grp, idx) => {
                const gt = GROUP_COLOR_TOKENS[grp.color] ?? GROUP_COLOR_TOKENS.terracotta;
                const isSelectedGroup = activeGroupId === grp.id;
                const isDragOver = dragHoverGroupId === grp.id;
                const grpNodeCount = snapshot.nodes.filter((n) =>
                  (n.groupIds ?? []).includes(grp.id),
                ).length;
                const isMineGroup = grp.memberIds.includes(currentMemberId);
                const showOtherDivider = idx === myGroups.length && myGroups.length > 0 && otherGroups.length > 0;
                return (
                  <div key={grp.id}>
                    {showOtherDivider && (
                      <div className="px-2 pt-2 text-caption text-ink-3">其他小组</div>
                    )}
                    <button
                      type="button"
                      onClick={() => handleSelectGroup(isSelectedGroup ? null : grp.id)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragHoverGroupId(grp.id);
                      }}
                      onDragLeave={() => setDragHoverGroupId(null)}
                      onDrop={(e) => {
                        e.preventDefault();
                        const dataId = e.dataTransfer.getData("text/rossy-node-id");
                        void handleDropAttachToGroup(grp.id, dataId || undefined);
                      }}
                      title="点一下只看这个小组；把节点拖到这里可以加入小组"
                      aria-pressed={isSelectedGroup}
                      className={`${sideRow(isSelectedGroup)} ${
                        isDragOver ? "outline-2 -outline-offset-2 outline-dashed outline-ink-2" : ""
                      } ${!isSelectedGroup && isMineGroup ? "text-ink" : ""}`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <GroupSwatch color={gt.spine} />
                        <span className="truncate">{grp.name}</span>
                      </span>
                      {count(grpNodeCount, "none")}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Members: click to filter, drop to assign */}
            <div className="mb-1 mt-4 px-2">
              <h3 className="text-body font-semibold text-ink-2">
                {draggingNode ? "拖给谁？" : "成员"}
              </h3>
            </div>

            {draggingNode && (
              <p className="mb-2 px-2 text-caption text-ink-2">
                正在分配「<span className="font-medium text-ink">{draggingNode.title}</span>」。拖到成员或上方的小组上。
              </p>
            )}

            <div className="space-y-0.5">
              {sidebarMembersWithRecs.map(({ member, rec }, idx) => {
                const ag = snapshot.agents.find((a) => a.ownerMemberId === member.id);
                const isOnline = ag?.presence === "online";
                const isFilteredMember = filter.memberId === member.id;
                const isCurrent = member.id === currentMemberId;
                const isTopRec = Boolean(rec && idx === 0 && rec.score >= 65);
                const isDragOver = dragHoverMemberId === member.id;
                const memberGroupCount = activeProjectGroups.filter((g) =>
                  g.memberIds.includes(member.id),
                ).length;

                return (
                  <div
                    key={member.id}
                    onClick={() => {
                      if (draggingNode) return;
                      setFilter((f) => ({
                        ...f,
                        onlyMine: false,
                        memberId: f.memberId === member.id ? "all" : member.id,
                        groupId: "all",
                      }));
                      setActiveGroupId(null);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragHoverMemberId(member.id);
                    }}
                    onDragLeave={() => setDragHoverMemberId(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      const dataId = e.dataTransfer.getData("text/rossy-node-id");
                      void handleDropAssignToMember(member.id, dataId || undefined);
                    }}
                    title={`点一下在画布上只看这个人的节点；把节点拖到这里可以分给他${
                      memberGroupCount > 1 ? `。参与 ${memberGroupCount} 个小组` : ""
                    }`}
                    className={`cursor-pointer rounded-btn px-2 py-1.5 ${
                      isDragOver
                        ? "bg-surface outline-2 -outline-offset-2 outline-dashed outline-ink-2"
                        : isTopRec
                          ? "bg-surface outline-1 -outline-offset-1 outline-ink"
                          : isFilteredMember
                            ? "bg-surface"
                            : "hover:bg-hover"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-body">
                      <span className="flex min-w-0 items-center gap-2">
                        <Avatar memberId={member.id} name={member.displayName} isMe={isCurrent} size={18} />
                        <span
                          className={`truncate ${
                            isCurrent || isTopRec || isFilteredMember ? "font-medium text-ink" : "text-ink-2"
                          }`}
                        >
                          {member.displayName}
                        </span>
                        {member.workspaceRole === "admin" && (
                          <span title="空间管理员" className="shrink-0 text-caption text-ink-3">
                            管理员
                          </span>
                        )}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-caption text-ink-3">
                        {ag && (
                          <span className="inline-flex items-center gap-1" title={isOnline ? "Agent 在线" : "Agent 离线"}>
                            {isOnline && <span className="h-1.5 w-1.5 rounded-full bg-done" />}
                            {AGENT_KIND_SHORT[ag.kind] ?? ag.kind}
                          </span>
                        )}
                      </span>
                    </div>

                    {rec && (
                      <div className="mt-1 pl-[26px] text-caption text-ink-2">
                        <span className={`mr-1.5 font-mono ${rec.score >= 70 ? "text-ink" : "text-ink-3"}`}>
                          {rec.score}%
                        </span>
                        {isTopRec && <span className="mr-1.5 font-medium text-ink">最合适</span>}
                        <span>{rec.reasons[0]}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Fallback dropzone: let agents triage when ownership is unclear */}
            {draggingNode && (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragHoverTriage(true);
                }}
                onDragLeave={() => setDragHoverTriage(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  const dataId = e.dataTransfer.getData("text/rossy-node-id");
                  void handleDropSilentTriage(dataId || undefined);
                }}
                className={`mt-2.5 rounded-card border-2 border-dashed px-2.5 py-2.5 text-center text-caption ${
                  dragHoverTriage ? "border-ink-2 bg-surface text-ink" : "border-rule-strong text-ink-2"
                }`}
              >
                不确定给谁？拖到这里，
                <br />
                让各成员的 Agent 判断
              </div>
            )}
          </div>
        )}

        {/* Footer: account + refresh */}
        <div className="relative mt-3 border-t border-rule pt-3">
          {showAccountMenu && (
            <div className="absolute bottom-[58px] left-0 right-0 z-40 rounded-card border border-rule bg-surface p-1.5 shadow-pop">
              <div className="mb-1 px-2 pt-1 text-caption text-ink-3">
                已保存的账号（{savedProfiles.length}）
              </div>
              <div className="max-h-48 space-y-0.5 overflow-y-auto">
                {savedProfiles.map((prof) => {
                  const isAct = prof.id === activeProfile.id;
                  return (
                    <button
                      key={prof.id}
                      type="button"
                      onClick={() => handleSwitchAccountProfile(prof)}
                      aria-current={isAct}
                      className={`flex w-full items-center justify-between gap-2 rounded-btn px-2 py-1.5 text-left ${
                        isAct ? "bg-sunken" : "hover:bg-sunken"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-body">
                          <span className={`truncate ${isAct ? "font-medium text-ink" : "text-ink-2"}`}>
                            {prof.displayName}
                          </span>
                          <span className="shrink-0 text-caption text-ink-3">
                            {prof.workspaceRole === "admin" ? "管理员" : "成员"}
                          </span>
                        </div>
                        <div className="truncate text-caption text-ink-3">
                          {prof.workspaceName}
                          <span className="ml-2">{prof.email}</span>
                        </div>
                      </div>
                      {isAct && <Check className="h-3.5 w-3.5 shrink-0 text-ink" />}
                    </button>
                  );
                })}
              </div>

              <div className="mt-1 space-y-0.5 border-t border-rule pt-1 text-body">
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountMenu(false);
                    setShowAddAccountModal(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-btn px-2 py-1.5 text-ink hover:bg-sunken"
                >
                  <UserPlus className="h-4 w-4 text-ink-2" />
                  添加账号
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountMenu(false);
                    setShowWorkspaceAdmin(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-btn px-2 py-1.5 text-ink hover:bg-sunken"
                >
                  <Users className="h-4 w-4 text-ink-2" />
                  成员、邀请和我的资料
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogoutCurrentProfile()}
                  className="flex w-full items-center gap-2 rounded-btn px-2 py-1.5 text-collide hover:bg-collide-soft"
                >
                  <LogOut className="h-4 w-4" />
                  退出登录
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-1.5">
            <button
              type="button"
              onClick={() => setShowAccountMenu((v) => !v)}
              aria-expanded={showAccountMenu}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-btn px-1.5 py-1 text-left hover:bg-hover"
              title="切换账号、管理邀请或退出登录"
            >
              <Avatar
                memberId={currentMemberId}
                name={currentMember?.displayName ?? activeProfile.displayName ?? avatarChar}
                size={26}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1 text-body font-medium text-ink">
                  <span className="truncate">
                    {currentMember?.displayName ?? activeProfile.displayName}
                  </span>
                  <ChevronUp className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                </div>
                <div className="flex items-center gap-2 truncate text-caption text-ink-3">
                  <span>{currentMember?.workspaceRole === "admin" ? "管理员" : "成员"}</span>
                  {(currentMember?.githubLogin || activeProfile.githubLogin) && (
                    <span className="truncate font-mono">
                      @{currentMember?.githubLogin || activeProfile.githubLogin}
                    </span>
                  )}
                </div>
              </div>
            </button>
            <button
              type="button"
              onClick={refreshWorkspace}
              title={`刷新。实时连接：${realtimeLabel}`}
              aria-label="刷新"
              className="shrink-0 rounded-btn p-1.5 text-ink-2 hover:bg-hover hover:text-ink"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main content */}
      {!serverOnline ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-paper p-8 text-center">
          <div>
            <h2 className="text-title font-semibold text-ink">连不上服务器</h2>
            <p className="mt-1.5 max-w-md text-body text-ink-2">
              Rossy 要连上同步服务器才能看到团队的实时状态。可以在本机启动一个，或者在「Agent 接入和权限」里填写团队服务器的地址。会自动重试。
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void handleStartLocalServer()}
              className="rounded-btn bg-ink px-3 py-1.5 text-body font-medium text-white hover:bg-ink-hover"
            >
              {isTauriRuntime() ? "启动本机服务器" : "查看启动命令"}
            </button>
            <button
              type="button"
              onClick={refreshWorkspace}
              className="rounded-btn border border-rule bg-surface px-3 py-1.5 text-body font-medium text-ink hover:bg-sunken"
            >
              重新连接
            </button>
          </div>
        </div>
      ) : !snapshot ? (
        <div className="flex flex-1 items-center justify-center bg-paper text-body text-ink-3">
          正在加载项目…
        </div>
      ) : (
        <div className="flex flex-1 overflow-hidden">
          {/* Center column */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <header className="shrink-0 border-b border-rule bg-paper px-4 pb-2.5 pt-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-baseline gap-4">
                  <h1 className="truncate text-display font-semibold text-ink">
                    {activeTab === "workflow" ? snapshot.project.name : "分支和冲突"}
                  </h1>
                  {activeTab === "workflow" && (
                    <div className="hidden shrink-0 items-center gap-2 sm:flex" title="所有节点完成度的平均值">
                      <div className="h-1 w-20 overflow-hidden rounded-full bg-rule">
                        <div
                          className="h-full rounded-full bg-ink-2"
                          style={{ width: `${projectProgressPct}%` }}
                        />
                      </div>
                      <span className="text-caption text-ink-2">
                        平均完成 <span className="font-mono">{projectProgressPct}%</span>
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  <span className="inline-flex items-center gap-1.5 text-caption text-ink-2" role="status">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        realtimeState === "live"
                          ? "bg-done"
                          : realtimeState === "reconnecting"
                            ? "bg-wait"
                            : "bg-ink-3"
                      }`}
                    />
                    {realtimeLabel}
                  </span>

                  {activeTab === "workflow" && (
                    <div role="tablist" className="inline-flex rounded-btn border border-rule bg-surface p-0.5 text-caption font-medium">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={workflowViewMode === "map"}
                        onClick={() => setWorkflowViewMode("map")}
                        className={`inline-flex items-center gap-1 rounded-tag px-2 py-0.5 ${
                          workflowViewMode === "map" ? "bg-sunken text-ink" : "text-ink-2 hover:text-ink"
                        }`}
                      >
                        <MapIcon className="h-3.5 w-3.5" />
                        画布
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={workflowViewMode === "list"}
                        onClick={() => setWorkflowViewMode("list")}
                        className={`inline-flex items-center gap-1 rounded-tag px-2 py-0.5 ${
                          workflowViewMode === "list" ? "bg-sunken text-ink" : "text-ink-2 hover:text-ink"
                        }`}
                      >
                        <ListFilter className="h-3.5 w-3.5" />
                        列表
                      </button>
                    </div>
                  )}

                  {activeTab === "workflow" && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewNodePreset(null);
                        setShowNewNodeModal(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover"
                    >
                      <Plus className="h-4 w-4" />
                      新建节点
                    </button>
                  )}
                </div>
              </div>

              {/* Filters */}
              {activeTab === "workflow" && (
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-caption">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-3" />
                    <input
                      ref={searchInputRef}
                      value={filter.q}
                      onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))}
                      placeholder="搜索节点、请求、成员（⌘K）"
                      aria-label="搜索"
                      className="w-[220px] rounded-tag border border-rule bg-surface py-1 pl-8 pr-2.5 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                    />
                  </div>

                  <select
                    value={filter.priority}
                    onChange={(e) =>
                      setFilter((f) => ({
                        ...f,
                        priority: e.target.value as PriorityLevel | "P0_P1" | "all",
                      }))
                    }
                    aria-label="按优先级筛选"
                    className={filterSelectCls}
                  >
                    <option value="all">优先级：全部</option>
                    <option value="P0_P1">P0 和 P1</option>
                    <option value="P0">只看 P0</option>
                    <option value="P1">只看 P1</option>
                    <option value="P2">只看 P2</option>
                    <option value="P3">只看 P3</option>
                  </select>

                  <select
                    value={filter.memberId}
                    onChange={(e) => setFilter((f) => ({ ...f, memberId: e.target.value }))}
                    aria-label="按成员筛选"
                    className={filterSelectCls}
                  >
                    <option value="all">成员：全部</option>
                    {snapshot.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.displayName}
                      </option>
                    ))}
                  </select>

                  <select
                    value={filter.timeRange}
                    onChange={(e) =>
                      setFilter((f) => ({
                        ...f,
                        timeRange: e.target.value as WorkflowFilterState["timeRange"],
                      }))
                    }
                    aria-label="按时间筛选"
                    className={filterSelectCls}
                  >
                    <option value="all">时间：不限</option>
                    <option value="today">今天有更新</option>
                    <option value="7d">最近 7 天</option>
                    <option value="stale_48h">超过 48 小时没动</option>
                  </select>

                  <select
                    value={filter.track}
                    onChange={(e) =>
                      setFilter((f) => ({
                        ...f,
                        track: e.target.value as ProjectTrack | "all",
                      }))
                    }
                    aria-label="按类型筛选"
                    className={filterSelectCls}
                  >
                    <option value="all">类型：全部</option>
                    <option value="engineering">只看研发</option>
                    <option value="general">只看非研发</option>
                  </select>

                  <button
                    type="button"
                    aria-pressed={filter.onlyMine}
                    onClick={() =>
                      setFilter((f) => ({
                        ...f,
                        onlyMine: !f.onlyMine,
                        memberId: "all",
                        groupId: "all",
                      }))
                    }
                    className={`rounded-tag border px-2 py-1 text-caption font-medium ${
                      filter.onlyMine
                        ? "border-ink bg-surface text-ink"
                        : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                    }`}
                  >
                    只看我的
                  </button>

                  {hasActiveFilter && (
                    <button
                      type="button"
                      onClick={() => setFilter(INITIAL_FILTER)}
                      className="inline-flex items-center gap-1 rounded-btn px-2 py-1 text-caption text-ink-2 hover:bg-hover hover:text-ink"
                    >
                      <X className="h-3.5 w-3.5" />
                      清除筛选
                      <span className="tabular-nums text-ink-3">
                        {filteredNodes.length}/{snapshot.nodes.length}
                      </span>
                    </button>
                  )}
                </div>
              )}

              {/* One person across groups */}
              {activeTab === "workflow" && focusedPerson && focusedPersonGroupSlices && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-rule pt-2 text-caption">
                  <span className="mr-1 text-ink-2">{focusedPerson.displayName} 在各小组的节点</span>
                  <button
                    type="button"
                    aria-pressed={filter.groupId === "all"}
                    onClick={() => setFilter((f) => ({ ...f, groupId: "all" }))}
                    className={`rounded-tag border px-2 py-0.5 font-medium ${
                      filter.groupId === "all"
                        ? "border-ink text-ink"
                        : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                    }`}
                  >
                    全部 <span className="tabular-nums">{focusedPersonGroupSlices.total}</span>
                  </button>
                  {focusedPersonGroupSlices.slices.map(({ group, count: n }) => {
                    const gt = GROUP_COLOR_TOKENS[group.color] ?? GROUP_COLOR_TOKENS.terracotta;
                    const active = filter.groupId === group.id;
                    return (
                      <button
                        key={group.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setFilter((f) => ({
                            ...f,
                            groupId: f.groupId === group.id ? "all" : group.id,
                          }))
                        }
                        className={`inline-flex items-center gap-1.5 rounded-tag border px-2 py-0.5 font-medium ${
                          active ? "border-ink text-ink" : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                        }`}
                      >
                        <GroupSwatch color={gt.spine} />
                        {group.name} <span className="tabular-nums">{n}</span>
                      </button>
                    );
                  })}
                  {focusedPersonGroupSlices.ungroupedCount > 0 && (
                    <button
                      type="button"
                      aria-pressed={filter.groupId === "__ungrouped__"}
                      onClick={() =>
                        setFilter((f) => ({
                          ...f,
                          groupId: f.groupId === "__ungrouped__" ? "all" : "__ungrouped__",
                        }))
                      }
                      className={`rounded-tag border px-2 py-0.5 font-medium ${
                        filter.groupId === "__ungrouped__"
                          ? "border-ink text-ink"
                          : "border-rule bg-surface text-ink-3 hover:border-rule-strong"
                      }`}
                    >
                      没有小组 <span className="tabular-nums">{focusedPersonGroupSlices.ungroupedCount}</span>
                    </button>
                  )}
                </div>
              )}
            </header>

            {/* P0 Keep-Alive: CSS hide instead of unmounting React Flow / WorktreeRadarView */}
            <div className="relative flex-1 overflow-hidden">
              <div className={activeTab === "workflow" ? "h-full" : "hidden"}>
                {workflowViewMode === "map" ? (
                  <WorkflowGraph
                    snapshot={snapshot}
                    currentMemberId={currentMemberId}
                    selectedNodeId={selectedNodeId}
                    activeGroupId={activeGroupId}
                    filteredNodeIds={filteredNodeIds}
                    hasActiveFilter={hasActiveFilter}
                    expandAllSubNodes={expandAllSubNodes}
                    onToggleExpandAllSubNodes={handleToggleExpandAllSubNodes}
                    onSelectNode={handleSelectNode}
                    onSelectGroup={handleSelectGroup}
                    onRefresh={refreshWorkspace}
                    onToast={showToast}
                    draggingNodeId={draggingNodeId}
                    onStartAssignDrag={setDraggingNodeId}
                    onEndAssignDrag={handleEndAssignDrag}
                    showNewNodeModal={showNewNodeModal}
                    newNodePreset={newNodePreset}
                    onCloseNewNodeModal={handleCloseNewNodeModal}
                  />
                ) : (
                  <MultiFacetSearchView
                    snapshot={snapshot}
                    filteredNodes={filteredNodes}
                    currentMemberId={currentMemberId}
                    onLocateOnMap={(nid) => {
                      setWorkflowViewMode("map");
                      handleSelectNode(nid);
                    }}
                    onRefresh={refreshWorkspace}
                    onToast={showToast}
                  />
                )}
              </div>
              <div className={activeTab === "worktrees" ? "h-full" : "hidden"}>
                <WorktreeRadarView
                  snapshot={snapshot}
                  currentMemberId={currentMemberId}
                  autoWatchEnabled={autoWatch.enabled}
                  onConfigureAutoWatch={handleConfigureAutoWatch}
                  onOpenNode={(nodeId) => {
                    setActiveTab("workflow");
                    setActiveGroupId(null);
                    handleSelectNode(nodeId);
                  }}
                  onRefresh={refreshWorkspace}
                  onToast={showToast}
                />
              </div>
            </div>
          </div>

          {/* Right inspector (collapsible) */}
          {activeTab === "workflow" &&
            (inspectorCollapsed ? (
              <div className="flex w-[40px] shrink-0 flex-col items-center gap-3 border-l border-rule bg-paper py-3">
                <button
                  type="button"
                  onClick={() => setInspectorCollapsed(false)}
                  title="展开右侧栏（⌘\）"
                  aria-label="展开右侧栏"
                  className="rounded-btn p-1.5 text-ink-2 hover:bg-sunken hover:text-ink"
                >
                  <PanelRightOpen className="h-4 w-4" />
                </button>
                {actionNeededTotal > 0 && (
                  <span
                    title={`${actionNeededTotal} 件事需要你处理`}
                    className="text-caption font-semibold tabular-nums text-wait"
                  >
                    {actionNeededTotal}
                  </span>
                )}
              </div>
            ) : (
              <div className="w-[396px] shrink-0 overflow-hidden">
                <RightInspector
                  // F4: remount (reset composer / menus / grounding) whenever the focus changes.
                  key={`${snapshot.project.id}:${selectedNodeId ?? (activeGroupId ? `group:${activeGroupId}` : "overview")}`}
                  snapshot={snapshot}
                  node={selectedNode}
                  activeGroupId={activeGroupId}
                  currentMemberId={currentMemberId}
                  expandAllSubNodes={expandAllSubNodes}
                  isItemRead={isItemRead}
                  onMarkItemRead={handleMarkItemRead}
                  onToggleItemRead={handleToggleItemRead}
                  onSelectNode={handleSelectNode}
                  onSelectGroup={handleSelectGroup}
                  onCollapse={() => setInspectorCollapsed(true)}
                  onRefresh={refreshWorkspace}
                  onOpenPreFlight={() => setShowPreFlight(true)}
                  onOpenFollowUpModal={handleOpenFollowUpModal}
                  onToast={showToast}
                />
              </div>
            ))}
        </div>
      )}

      {/* Owner private drafts drawer */}
      {showPreFlight && snapshot && (
        <OwnerPreFlightPanel
          snapshot={snapshot}
          currentMemberId={currentMemberId}
          onClose={() => setShowPreFlight(false)}
          onRefresh={refreshWorkspace}
          onToast={showToast}
        />
      )}

      {/* Agent bridge modal */}
      {showAgentBridge && snapshot && (
        <AgentBridgeModal
          snapshot={snapshot}
          currentMemberId={currentMemberId}
          onClose={() => setShowAgentBridge(false)}
          onRefresh={refreshWorkspace}
          onToast={showToast}
        />
      )}

      {/* New project modal */}
      {showNewProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/35 p-4">
          <div className="w-full max-w-md rounded-modal border border-rule bg-surface p-6 shadow-modal">
            <h3 className="mb-4 text-title font-semibold text-ink">新建项目</h3>
            <div className="space-y-3">
              <input
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder="项目名称，例如：夏季活动增长计划"
                aria-label="项目名称"
                className={inputCls}
              />
              <textarea
                value={newProjectDesc}
                onChange={(e) => setNewProjectDesc(e.target.value)}
                rows={2}
                placeholder="项目说明（可选）。研发和非研发的节点可以放在同一个项目里"
                aria-label="项目说明"
                className={inputCls}
              />
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewProject(false)}
                className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!newProjectName.trim()}
                onClick={() => void handleCreateProject()}
                className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
              >
                创建项目
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add another account */}
      {showAddAccountModal && (
        <AuthScreen
          mode="modal"
          initialServerUrl={activeProfile.serverUrl}
          onClose={() => setShowAddAccountModal(false)}
          onAuthenticated={(profile) => {
            setShowAddAccountModal(false);
            handleSwitchAccountProfile(profile);
          }}
        />
      )}

      {/* Workspace members, invites & profile */}
      {showWorkspaceAdmin && snapshot && (
        <WorkspaceAdminModal
          snapshot={snapshot}
          activeProfile={activeProfile}
          onClose={() => setShowWorkspaceAdmin(false)}
          onRefresh={refreshWorkspace}
          onProfileUpdated={syncProfilesFromStorage}
          onToast={showToast}
        />
      )}

      {/* New group modal (any member can create; members are peers) */}
      {showNewGroupModal && snapshot && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/35 p-4">
          <div className="w-full max-w-md rounded-modal border border-rule bg-surface p-6 shadow-modal">
            <h3 className="text-title font-semibold text-ink">新建小组</h3>
            <p className="mt-1 text-body text-ink-2">
              成员地位平等，没有组长。点小组可以只看这个组的节点，跨组的上下游会以淡色保留。
            </p>
            <div className="mt-4 space-y-3 text-caption">
              <div>
                <label className="mb-1 block font-medium text-ink-2">小组名称</label>
                <input
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder="例如：支付回调联调"
                  className={inputCls}
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-ink-2">目标（可选）</label>
                <textarea
                  value={newGroupDesc}
                  onChange={(e) => setNewGroupDesc(e.target.value)}
                  rows={2}
                  placeholder="一句话说明这个小组负责什么"
                  className={inputCls}
                />
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-ink-2">颜色</label>
                <div className="flex flex-wrap gap-1.5">
                  {(Object.keys(GROUP_COLOR_TOKENS) as GroupColor[]).map((c) => {
                    const t = GROUP_COLOR_TOKENS[c];
                    const selected = newGroupColor === c;
                    return (
                      <button
                        key={c}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setNewGroupColor(c)}
                        className={`inline-flex items-center gap-1.5 rounded-tag border px-2 py-0.5 text-caption font-medium ${
                          selected ? "border-ink text-ink" : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                        }`}
                      >
                        <GroupSwatch color={t.spine} />
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-ink-2">成员（之后可以随时加入或退出）</label>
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
                        className={`inline-flex items-center gap-1 rounded-tag border px-2 py-0.5 text-caption font-medium ${
                          checked ? "border-ink text-ink" : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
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
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewGroupModal(false)}
                className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!newGroupName.trim()}
                onClick={() => void handleCreatePeerGroup()}
                className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
              >
                创建小组
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-14 left-1/2 z-50 max-w-[560px] -translate-x-1/2 rounded-btn bg-ink px-4 py-2 text-body text-white shadow-pop"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

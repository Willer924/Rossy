import {
  ChevronUp,
  GitBranch,
  ListFilter,
  Lock,
  LogOut,
  Map as MapIcon,
  PanelRightOpen,
  Plus,
  RefreshCw,
  Search,
  Server,
  Shield,
  Sparkles,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { MultiFacetSearchView } from "./components/MultiFacetSearchView";
import { OwnerPreFlightPanel } from "./components/OwnerPreFlightPanel";
import { RightInspector } from "./components/RightInspector";
import { WorkflowGraph } from "./components/WorkflowGraph";
import { WorkspaceAdminModal } from "./components/WorkspaceAdminModal";
import { WorktreeRadarView } from "./components/WorktreeRadarView";
import type {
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
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectDesc, setNewProjectDesc] = useState("");
  const [serverOnline, setServerOnline] = useState<boolean>(true);
  const [toast, setToast] = useState<string | null>(null);

  const currentMemberId = activeProfile?.memberId ?? "";

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const snapshotRef = useRef<ProjectSnapshot | null>(null);
  snapshotRef.current = snapshot;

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

  const loadProjectsAndSnapshot = useCallback(
    async (targetProjectId?: string, memberId?: string) => {
      const profile = getActiveProfile();
      if (!profile) return;
      try {
        const list = await rossyApi.listProjects();
        setServerOnline(true);
        setProjects(list.projects);
        const chosenId = targetProjectId || list.projects[0]?.id || "";
        if (!chosenId) {
          setSnapshot(null);
          return;
        }
        setActiveProjectId((prev) => (prev === chosenId ? prev : chosenId));
        const effectiveMember = memberId || profile.memberId;
        const snap = await rossyApi.getSnapshot(chosenId, effectiveMember);
        setSnapshot(snap);
        setSelectedNodeId((prev) =>
          prev && snap.nodes.some((n) => n.id === prev) ? prev : null,
        );
        setActiveGroupId((prev) =>
          prev && snap.groups.some((g) => g.id === prev && !g.archivedAt) ? prev : null,
        );
      } catch (err) {
        const status = (err as { status?: number }).status;
        if (status === 401) {
          const next = removeSavedProfile(profile.id);
          setSavedProfiles(listSavedProfiles());
          setActiveProfile(next);
          setSnapshot(null);
          showToast("当前账号会话已失效或已登出，请重新登录");
          return;
        }
        setServerOnline(false);
      }
    },
    [showToast],
  );

  useEffect(() => {
    if (!activeProfile) return;
    void loadProjectsAndSnapshot(activeProjectId || undefined, activeProfile.memberId);
  }, [activeProfile, activeProjectId, loadProjectsAndSnapshot]);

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
  useEffect(() => {
    if (!activeProfile || !activeProjectId || !serverOnline) return;
    const unsubscribe = subscribeRossyEvents(
      activeProjectId,
      activeProfile.memberId,
      (eventType, data) => {
        void loadProjectsAndSnapshot(activeProjectId, activeProfile.memberId);

        if (eventType === "request.created") {
          const targets = Array.isArray(data.targetMemberIds)
            ? (data.targetMemberIds as string[])
            : [];
          const requestId = typeof data.requestId === "string" ? data.requestId : "";
          const bodyText = typeof data.body === "string" ? data.body : "";
          const snap = snapshotRef.current;
          if (targets.length === 0 && requestId && bodyText && snap) {
            const me = snap.members.find((m) => m.id === activeProfile.memberId);
            const myAgent = snap.agents.find((a) => a.ownerMemberId === activeProfile.memberId);
            if (me && myAgent) {
              void (async () => {
                const res = await nativeBridge.runTier1Triage({
                  requestText: bodyText,
                  memberSummary: me.manifest.summary,
                  keywords: me.manifest.keywords,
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
              })();
            }
          }
        } else if (eventType === "elicitation.opened") {
          void nativeBridge.sendDesktopNotification(
            "Rossy · 需要统一澄清归属",
            String(data.question ?? "多 Agent 研判存在分工交叉，请统一确认"),
          );
        } else if (eventType === "draft.created") {
          void nativeBridge.sendDesktopNotification(
            "Rossy · Agent 完工草稿待你私密确认",
            `${String(data.agentName ?? "你的 Agent")} 提交了预检草稿，请确认发送`,
          );
        } else if (eventType === "worktree.conflict_detected") {
          void nativeBridge.sendDesktopNotification(
            "Rossy · Worktree 热点文件冲突预警",
            `分支 ${String(data.branch ?? "")} 与队友修改了重叠文件`,
          );
        }
      },
    );
    return unsubscribe;
  }, [activeProfile, activeProjectId, serverOnline, loadProjectsAndSnapshot]);

  const handleSelectNode = useCallback((nodeId: string | null) => {
    setSelectedNodeId(nodeId);
    if (nodeId !== null) {
      setInspectorCollapsed(false);
    }
  }, []);

  const handleSelectGroup = useCallback((groupId: string | null) => {
    setActiveGroupId((prev) => (prev === groupId ? null : groupId));
    setSelectedNodeId(null);
    if (groupId !== null) {
      setActiveTab("workflow");
      setInspectorCollapsed(false);
    }
  }, []);

  function handleSwitchAccountProfile(profile: SavedAccountProfile) {
    setActiveProfileId(profile.id);
    setActiveProfile(profile);
    setSavedProfiles(listSavedProfiles());
    setShowAccountMenu(false);
    setActiveProjectId("");
    setSelectedNodeId(null);
    setActiveGroupId(null);
    setFilter(INITIAL_FILTER);
    setSnapshot(null);
    showToast(`已切换真实会话：${profile.displayName}（${profile.workspaceName}）`);
  }

  async function handleLogoutCurrentProfile() {
    if (!activeProfile) return;
    try {
      await rossyApi.logout();
    } catch {
      // ignore if already expired
    }
    const next = removeSavedProfile(activeProfile.id);
    setSavedProfiles(listSavedProfiles());
    setActiveProfile(next);
    setShowAccountMenu(false);
    setActiveProjectId("");
    setSelectedNodeId(null);
    setActiveGroupId(null);
    setSnapshot(null);
    showToast(next ? `已登出并切换至 ${next.displayName}` : "已安全退出当前账号");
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
      showToast(`已发起平等协作小组「#${res.group.name}」并开启小组透镜`);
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
        `已将「${targetNode?.title ?? targetNodeId}」关联至小组「#${group?.name ?? groupId}」`,
      );
      void loadProjectsAndSnapshot();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleStartLocalServer() {
    const res = await nativeBridge.startLocalSyncServer();
    if (res) {
      showToast(res);
      setTimeout(() => void loadProjectsAndSnapshot(), 1000);
    } else {
      showToast("请在终端运行 `npm run server:start` 启动本地 Sync Server");
    }
  }

  async function handleCreateProject() {
    if (!newProjectName.trim()) return;
    const res = await rossyApi.createProject({
      name: newProjectName.trim(),
      description: newProjectDesc.trim(),
      defaultTrack: "engineering",
    });
    setNewProjectName("");
    setNewProjectDesc("");
    setShowNewProject(false);
    await loadProjectsAndSnapshot(res.project.id, currentMemberId);
    showToast(`已创建项目：${res.project.name}`);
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
        `已将「${targetNode?.title ?? targetNodeId}」指派给 ${member?.displayName ?? memberId}`,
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
          ? `多 Agent 静默认领收敛：${res.triageOutcome.reason}`
          : `已将「${targetNode?.title ?? ""}」交由全队 Agent 静默研判，生成唯一澄清卡`,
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
  const conflictCount = snapshot?.conflicts.length ?? 0;
  const actionNeededTotal = pendingDraftCount + openElicitationCount + conflictCount;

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
          setSavedProfiles(listSavedProfiles());
          setActiveProfile(profile);
          setActiveProjectId("");
          setSelectedNodeId(null);
          setActiveGroupId(null);
          showToast(`欢迎回来，${profile.displayName}！已建立安全会话。`);
        }}
      />
    );
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#FAF9F5] text-[#1B1A18]">
      {/* Left Parchment Sidebar (248px) */}
      <aside className="flex w-[248px] shrink-0 flex-col border-r border-[#E5DFD3] bg-[#F3F0E8] px-3.5 py-4">
        {/* Brand + Workspace Governance + New Project */}
        <div className="mb-2 flex items-center justify-between px-1">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-editorial text-[19px] font-semibold tracking-tight text-[#1B1A18]">
                Rossy
              </span>
              <span className="font-tech rounded bg-[#EAE5DA] px-1.5 py-[1px] text-[9px] font-medium text-[#625E55]">
                {activeProfile.authMode === "strict" ? "STRICT" : "DEMO"}
              </span>
            </div>
            <div className="truncate text-[10.5px] text-[#938E82]">
              {snapshot?.workspace?.name ?? activeProfile.workspaceName}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setShowWorkspaceAdmin(true)}
              title="成员、邀请码与治理设置"
              className="rounded-lg border border-[#E5DFD3] bg-white p-1 text-[#625E55] hover:bg-[#FAF9F5] hover:text-[#1B1A18]"
            >
              <Users className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setShowNewProject(true)}
              title="新建项目"
              className="rounded-lg border border-[#E5DFD3] bg-white p-1 text-[#625E55] hover:bg-[#FAF9F5] hover:text-[#1B1A18]"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="mb-3.5">
          <select
            value={activeProjectId}
            onChange={(e) => {
              setActiveProjectId(e.target.value);
              setSelectedNodeId(null);
              setActiveGroupId(null);
              void loadProjectsAndSnapshot(e.target.value, currentMemberId);
            }}
            className="w-full rounded-[9px] border border-[#E5DFD3] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1B1A18] outline-none focus:border-[#C96442]"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {/* Workspace Navigation */}
        <div className="mb-4">
          <div className="mb-1.5 px-2 text-[10.5px] font-semibold tracking-[0.05em] text-[#938E82] uppercase">
            工作空间
          </div>
          <nav className="space-y-1 text-[12.5px] font-medium">
            <button
              type="button"
              onClick={() => setActiveTab("workflow")}
              className={`flex w-full items-center justify-between rounded-[9px] px-2.5 py-1.5 transition ${
                activeTab === "workflow"
                  ? "border border-[#E5DFD3] bg-white text-[#1B1A18] shadow-[0_1px_2px_rgba(27,26,24,0.04)]"
                  : "text-[#625E55] hover:bg-[#EAE5DA]"
              }`}
            >
              <span>双轨 Workflow</span>
              {openElicitationCount > 0 && (
                <span className="font-tech rounded-full bg-[#FBF1DF] px-1.5 py-0.5 text-[10px] font-semibold text-[#A86411]">
                  {openElicitationCount} 澄清
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("worktrees")}
              className={`flex w-full items-center justify-between rounded-[9px] px-2.5 py-1.5 transition ${
                activeTab === "worktrees"
                  ? "border border-[#E5DFD3] bg-white text-[#1B1A18] shadow-[0_1px_2px_rgba(27,26,24,0.04)]"
                  : "text-[#625E55] hover:bg-[#EAE5DA]"
              }`}
            >
              <span>Worktree 冲突雷达</span>
              {conflictCount > 0 && (
                <span className="font-tech rounded-full bg-[#FCECEC] px-1.5 py-0.5 text-[10px] font-semibold text-[#B83B3B]">
                  {conflictCount} 冲突
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowPreFlight(true)}
              className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-1.5 text-[#625E55] transition hover:bg-[#EAE5DA] hover:text-[#1B1A18]"
            >
              <span className="inline-flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-[#C96442]" />
                待确认草稿
              </span>
              {pendingDraftCount > 0 && (
                <span className="font-tech rounded-full bg-[#F9EAE3] px-2 py-0.5 text-[10px] font-semibold text-[#C96442]">
                  {pendingDraftCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowAgentBridge(true)}
              className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-1.5 text-[#625E55] transition hover:bg-[#EAE5DA] hover:text-[#1B1A18]"
            >
              <span>Agent 桥接中心</span>
              {snapshot && (
                <span className="font-tech text-[10.5px] text-[#938E82]">
                  {snapshot.agents.filter((a) => a.presence === "online").length}/
                  {snapshot.agents.length}
                </span>
              )}
            </button>
          </nav>
        </div>

        {/* Scrollable Middle: Peer Groups (My Groups pinned!) + Live Collaborators */}
        {snapshot && (
          <div className="flex-1 space-y-4 overflow-y-auto pr-0.5">
            {/* Peer Collaboration Groups (Flat peers, click for Group Lens, drag card onto group!) */}
            <div>
              <div className="mb-1.5 flex items-center justify-between px-2">
                <span className="text-[10.5px] font-semibold tracking-[0.05em] text-[#938E82] uppercase">
                  协作小组 ({activeProjectGroups.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setNewGroupMemberIds([currentMemberId]);
                    setShowNewGroupModal(true);
                  }}
                  title="成员平等自建协作小组"
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-[#C96442] hover:bg-[#F9EAE3]"
                >
                  <Plus className="h-2.5 w-2.5" />
                  新建
                </button>
              </div>

              <div className="space-y-1 px-1">
                {myGroups.length > 0 && (
                  <div className="px-1.5 pb-0.5 text-[9.5px] font-medium text-[#938E82]">
                    我参与的小组 ({myGroups.length})
                  </div>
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
                        <div className="mt-2 px-1.5 pb-0.5 text-[9.5px] font-medium text-[#938E82]">
                          项目其他小组 ({otherGroups.length})
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => handleSelectGroup(grp.id)}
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
                        title="点击开启小组透镜（高亮同组并保留 65% 跨组依赖）；拖卡片到此处可关联小组"
                        className={`flex w-full items-center justify-between gap-1.5 rounded-[9px] border px-2.5 py-1.5 text-left text-[12px] transition ${
                          isDragOver
                            ? "scale-[1.02] border-[#C96442] bg-[#F9EAE3]"
                            : isSelectedGroup
                              ? "border-[#D5CCB9] bg-white font-semibold text-[#1B1A18] shadow-[0_1px_3px_rgba(27,26,24,0.06)]"
                              : isMineGroup
                                ? "border-transparent text-[#1B1A18] hover:bg-[#EAE5DA]/75"
                                : "border-transparent text-[#625E55] hover:bg-[#EAE5DA]/55"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: gt.spine }}
                          />
                          <span className="truncate">#{grp.name}</span>
                        </span>
                        <span className="font-tech shrink-0 text-[10px] text-[#938E82]">
                          {grpNodeCount}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Live Collaborators & Smart Drag-to-Assign Drop Targets */}
            <div>
              <div className="mb-1.5 flex items-center justify-between px-2">
                <span className="text-[10.5px] font-semibold tracking-[0.05em] text-[#938E82] uppercase">
                  {draggingNode ? "拖拽智能指派建议" : "协作者 · 点击筛选 / 拖拽指派"}
                </span>
                {draggingNode && <Sparkles className="h-3 w-3 text-[#C96442]" />}
              </div>

              {draggingNode && (
                <div className="mx-1 mb-2 rounded-lg border border-[#ECD0C3] bg-[#F9EAE3]/70 px-2.5 py-1.5 text-[10.5px] leading-snug text-[#8F3E23]">
                  正在指派「<strong>{draggingNode.title}</strong>」· 可拖给成员或上方小组
                </div>
              )}

              <div className="space-y-1 px-1">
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
                      title="点击在画布筛选该成员并查看其多小组分布；将卡片拖到此处可直接指派"
                      className={`cursor-pointer rounded-[10px] border px-2.5 py-2 transition ${
                        isDragOver
                          ? "scale-[1.02] border-[#C96442] bg-[#F9EAE3] shadow-sm"
                          : isTopRec
                            ? "border-[#C96442]/70 bg-white shadow-[0_2px_8px_rgba(201,100,66,0.10)]"
                            : isFilteredMember
                              ? "border-[#C96442]/60 bg-white shadow-xs"
                              : isCurrent
                                ? "border-[#DDD6C8] bg-[#EAE5DA]/80"
                                : "border-transparent hover:bg-[#EAE5DA]/55"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 text-[12px]">
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              isOnline ? "bg-[#2D6A4F]" : "bg-[#C4BEB2]"
                            }`}
                          />
                          <span
                            className={`truncate ${
                              isCurrent || isTopRec || isFilteredMember
                                ? "font-semibold text-[#1B1A18]"
                                : "text-[#625E55]"
                            }`}
                          >
                            {member.displayName}
                          </span>
                          {member.workspaceRole === "admin" && (
                            <span
                              title="管理员"
                              className="shrink-0 rounded bg-[#E9F3EE] px-1 py-[0.5px] text-[8.5px] font-semibold text-[#2D6A4F]"
                            >
                              管
                            </span>
                          )}
                        </span>
                        <span className="font-tech shrink-0 text-[10px] text-[#938E82]">
                          {memberGroupCount > 1 ? `${memberGroupCount}组 · ` : ""}
                          {ag ? AGENT_KIND_SHORT[ag.kind] ?? ag.kind : "—"}
                        </span>
                      </div>

                      {rec && (
                        <div className="mt-1.5 border-t border-[#ECE7DC] pt-1 text-[10.5px] leading-snug text-[#625E55]">
                          <span
                            className={`font-tech mr-1 font-semibold ${
                              rec.score >= 70
                                ? "text-[#C96442]"
                                : rec.score >= 50
                                  ? "text-[#A86411]"
                                  : "text-[#938E82]"
                            }`}
                          >
                            {isTopRec ? `★ 推荐 ${rec.score}%` : `${rec.score}%`}
                          </span>
                          <span>{rec.reasons[0]}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Fallback Dropzone: Multi-Agent Silent Triage when ownership is unclear */}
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
                  className={`mx-1 mt-2.5 rounded-[10px] border-[1.5px] border-dashed px-2.5 py-2.5 text-center text-[11px] font-medium transition ${
                    dragHoverTriage
                      ? "scale-[1.02] border-[#A86411] bg-[#F7E4C0] text-[#7D4908]"
                      : "border-[#A86411]/70 bg-[#FBF1DF] text-[#A86411]"
                  }`}
                >
                  分工不明确？
                  <br />
                  拖到这里交由全队 Agent 静默研判
                </div>
              )}
            </div>
          </div>
        )}

        {/* Sidebar Footer: Authenticated Identity + Real Multi-Account Switcher */}
        <div className="relative mt-3 border-t border-[#E5DFD3] pt-3">
          {showAccountMenu && (
            <div className="absolute bottom-[58px] left-0 right-0 z-40 rounded-xl border border-[#E5DFD3] bg-white p-2 shadow-[0_14px_38px_rgba(27,26,24,0.16)]">
              <div className="mb-1.5 flex items-center justify-between px-2 text-[10px] font-semibold tracking-[0.04em] text-[#938E82] uppercase">
                <span>已保存真实账号 ({savedProfiles.length})</span>
                <span>真令牌切换</span>
              </div>
              <div className="max-h-48 space-y-1 overflow-y-auto">
                {savedProfiles.map((prof) => {
                  const isAct = prof.id === activeProfile.id;
                  return (
                    <button
                      key={prof.id}
                      type="button"
                      onClick={() => handleSwitchAccountProfile(prof)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] transition ${
                        isAct
                          ? "bg-[#F9EAE3] font-semibold text-[#1B1A18]"
                          : "text-[#625E55] hover:bg-[#FAF9F5] hover:text-[#1B1A18]"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 truncate">
                          <span className="truncate">{prof.displayName}</span>
                          <span className="rounded bg-white/80 px-1 text-[9px] text-[#625E55]">
                            {prof.workspaceRole === "admin" ? "管理员" : "成员"}
                          </span>
                        </div>
                        <div className="font-tech truncate text-[9.5px] text-[#938E82]">
                          {prof.workspaceName} · {prof.email}
                        </div>
                      </div>
                      {isAct && <span className="shrink-0 text-[10px] text-[#C96442]">●</span>}
                    </button>
                  );
                })}
              </div>

              <div className="mt-2 space-y-1 border-t border-[#ECE7DC] pt-2 text-[11.5px]">
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountMenu(false);
                    setShowAddAccountModal(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[#1B1A18] hover:bg-[#FAF9F5]"
                >
                  <UserPlus className="h-3.5 w-3.5 text-[#C96442]" />
                  登录 / 添加其他测试账号
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountMenu(false);
                    setShowWorkspaceAdmin(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[#1B1A18] hover:bg-[#FAF9F5]"
                >
                  <Shield className="h-3.5 w-3.5 text-[#2D6A4F]" />
                  成员、邀请码与个人资料
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogoutCurrentProfile()}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[#B83B3B] hover:bg-[#FCECEC]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  退出当前账号
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-1.5">
            <button
              type="button"
              onClick={() => setShowAccountMenu((v) => !v)}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-1.5 py-1 text-left transition hover:bg-[#EAE5DA]"
              title="切换已登录的真实账号、管理邀请或退出登录"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#C96442] text-xs font-semibold text-white">
                {avatarChar}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1 text-xs font-semibold text-[#1B1A18]">
                  <span className="truncate">
                    {currentMember?.displayName ?? activeProfile.displayName}
                  </span>
                  <ChevronUp className="h-3 w-3 shrink-0 text-[#938E82]" />
                </div>
                <div className="flex items-center gap-1 truncate text-[10px] text-[#938E82]">
                  <span>{currentMember?.workspaceRole === "admin" ? "管理员" : "成员"}</span>
                  {(currentMember?.githubLogin || activeProfile.githubLogin) && (
                    <span className="font-tech inline-flex items-center gap-0.5 truncate">
                      · <GitBranch className="h-2.5 w-2.5" />@
                      {currentMember?.githubLogin || activeProfile.githubLogin}
                    </span>
                  )}
                </div>
              </div>
            </button>
            <button
              type="button"
              onClick={() => void loadProjectsAndSnapshot()}
              title="刷新实时快照"
              className="shrink-0 rounded-md border border-[#E5DFD3] bg-white p-1.5 text-[#625E55] hover:bg-[#FAF9F5]"
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      {!serverOnline ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-[#FAF9F5] p-8 text-center">
          <Server className="h-10 w-10 text-[#938E82]" />
          <div>
            <h2 className="font-editorial text-lg font-semibold text-[#1B1A18]">
              尚未连接到 Rossy Sync Server
            </h2>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#625E55]">
              Rossy 桌面端通过轻量同步中枢实现多人实时状态、MCP 互通与私有通道隔离。你可以一键拉起本地同步服务，或在「Agent 桥接中心」配置团队远程地址。
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void handleStartLocalServer()}
              className="rounded-lg bg-[#C96442] px-4 py-2 text-xs font-medium text-white hover:bg-[#B55535]"
            >
              {isTauriRuntime() ? "一键启动本地 Sync Server" : "查看启动命令"}
            </button>
            <button
              type="button"
              onClick={() => void loadProjectsAndSnapshot()}
              className="rounded-lg border border-[#E5DFD3] bg-white px-4 py-2 text-xs font-medium text-[#625E55] hover:bg-[#F3F0E8]"
            >
              重试连接
            </button>
          </div>
        </div>
      ) : !snapshot ? (
        <div className="flex flex-1 items-center justify-center bg-[#FAF9F5] text-xs text-[#938E82]">
          正在加载双轨项目状态…
        </div>
      ) : (
        <div className="flex flex-1 overflow-hidden">
          {/* Center Column */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* Editorial Chrome Topbar + Multi-Facet Search Filter Bar */}
            <header className="shrink-0 border-b border-[#E5DFD3] bg-[#F6F4EE] px-4 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <h1 className="font-editorial truncate text-[17px] font-semibold text-[#1B1A18]">
                    {activeTab === "workflow" ? snapshot.project.name : "Worktree 实时冲突雷达"}
                  </h1>
                  {activeTab === "workflow" && (
                    <div className="hidden items-center gap-2 sm:flex">
                      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-[#E5DFD3]">
                        <div
                          className="h-full rounded-full bg-[#2D6A4F] transition-all"
                          style={{ width: `${projectProgressPct}%` }}
                        />
                      </div>
                      <span className="font-tech text-[11px] text-[#625E55]">
                        {projectProgressPct}% 自动推导
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {activeTab === "workflow" && (
                    <div className="inline-flex rounded-[9px] bg-[#EAE5DA] p-0.5 text-[11.5px] font-medium">
                      <button
                        type="button"
                        onClick={() => setWorkflowViewMode("map")}
                        className={`inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 transition ${
                          workflowViewMode === "map"
                            ? "bg-white text-[#1B1A18] shadow-xs"
                            : "text-[#625E55] hover:text-[#1B1A18]"
                        }`}
                      >
                        <MapIcon className="h-3.5 w-3.5" />
                        空间地图
                      </button>
                      <button
                        type="button"
                        onClick={() => setWorkflowViewMode("list")}
                        className={`inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 transition ${
                          workflowViewMode === "list"
                            ? "bg-white text-[#1B1A18] shadow-xs"
                            : "text-[#625E55] hover:text-[#1B1A18]"
                        }`}
                      >
                        <ListFilter className="h-3.5 w-3.5" />
                        多维列表
                      </button>
                    </div>
                  )}

                  {activeTab === "workflow" && (
                    <button
                      type="button"
                      onClick={() => setShowNewNodeModal(true)}
                      className="inline-flex items-center gap-1 rounded-[9px] bg-[#C96442] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#B55535]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      新建节点
                    </button>
                  )}
                </div>
              </div>

              {/* Compact Multi-Facet Search Row (Keyword + P0-P3 + Member + Time + Track + Only Mine) */}
              {activeTab === "workflow" && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[#938E82]" />
                    <input
                      ref={searchInputRef}
                      value={filter.q}
                      onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))}
                      placeholder="搜索节点 / Request / 人员 (⌘K)…"
                      className="w-[205px] rounded-lg border border-[#E5DFD3] bg-white py-1 pl-7 pr-2.5 text-[11px] text-[#1B1A18] placeholder-[#938E82] outline-none focus:border-[#C96442]"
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
                    className="rounded-lg border border-[#E5DFD3] bg-white px-2 py-1 text-[11px] text-[#625E55] outline-none focus:border-[#C96442]"
                  >
                    <option value="all">重要程度：全部</option>
                    <option value="P0_P1">重要：P0 + P1</option>
                    <option value="P0">仅 P0</option>
                    <option value="P1">仅 P1</option>
                    <option value="P2">仅 P2</option>
                    <option value="P3">仅 P3</option>
                  </select>

                  <select
                    value={filter.memberId}
                    onChange={(e) => setFilter((f) => ({ ...f, memberId: e.target.value }))}
                    className="rounded-lg border border-[#E5DFD3] bg-white px-2 py-1 text-[11px] text-[#625E55] outline-none focus:border-[#C96442]"
                  >
                    <option value="all">人员：全部成员</option>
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
                    className="rounded-lg border border-[#E5DFD3] bg-white px-2 py-1 text-[11px] text-[#625E55] outline-none focus:border-[#C96442]"
                  >
                    <option value="all">时间：不限</option>
                    <option value="today">今天活跃</option>
                    <option value="7d">近 7 天</option>
                    <option value="stale_48h">⚠ 卡滞 &gt;48h</option>
                  </select>

                  <select
                    value={filter.track}
                    onChange={(e) =>
                      setFilter((f) => ({
                        ...f,
                        track: e.target.value as ProjectTrack | "all",
                      }))
                    }
                    className="rounded-lg border border-[#E5DFD3] bg-white px-2 py-1 text-[11px] text-[#625E55] outline-none focus:border-[#C96442]"
                  >
                    <option value="all">轨道：双轨</option>
                    <option value="engineering">仅研发轨</option>
                    <option value="general">仅非研发轨</option>
                  </select>

                  <button
                    type="button"
                    onClick={() =>
                      setFilter((f) => ({
                        ...f,
                        onlyMine: !f.onlyMine,
                        memberId: "all",
                        groupId: "all",
                      }))
                    }
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                      filter.onlyMine
                        ? "border-[#C96442] bg-[#F9EAE3] text-[#C96442]"
                        : "border-[#E5DFD3] bg-white text-[#625E55] hover:border-[#D1C9BA]"
                    }`}
                  >
                    只看指派给我
                  </button>

                  {hasActiveFilter && (
                    <button
                      type="button"
                      onClick={() => setFilter(INITIAL_FILTER)}
                      className="inline-flex items-center gap-0.5 rounded-lg px-2 py-1 text-[11px] text-[#938E82] hover:bg-[#EAE5DA] hover:text-[#1B1A18]"
                    >
                      <X className="h-3 w-3" />
                      清空 ({filteredNodes.length}/{snapshot.nodes.length})
                    </button>
                  )}
                </div>
              )}

              {/* Person × Group Multi-Group Slice Bar (appears when viewing "Only Mine" or any specific Member!) */}
              {activeTab === "workflow" && focusedPerson && focusedPersonGroupSlices && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[#E8E2D6] pt-2 text-[11px]">
                  <span className="text-[10.5px] font-medium text-[#938E82]">
                    {focusedPerson.displayName} 的多小组切片：
                  </span>
                  <button
                    type="button"
                    onClick={() => setFilter((f) => ({ ...f, groupId: "all" }))}
                    className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium transition ${
                      filter.groupId === "all"
                        ? "border-[#1B1A18] bg-[#1B1A18] text-white"
                        : "border-[#E5DFD3] bg-white text-[#625E55] hover:border-[#D1C9BA]"
                    }`}
                  >
                    全部 ({focusedPersonGroupSlices.total})
                  </button>
                  {focusedPersonGroupSlices.slices.map(({ group, count }) => {
                    const gt = GROUP_COLOR_TOKENS[group.color] ?? GROUP_COLOR_TOKENS.terracotta;
                    const active = filter.groupId === group.id;
                    return (
                      <button
                        key={group.id}
                        type="button"
                        onClick={() =>
                          setFilter((f) => ({
                            ...f,
                            groupId: f.groupId === group.id ? "all" : group.id,
                          }))
                        }
                        style={
                          active
                            ? {
                                backgroundColor: gt.bg,
                                borderColor: gt.spine,
                                color: gt.text,
                              }
                            : undefined
                        }
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium transition ${
                          active
                            ? "font-semibold"
                            : "border-[#E5DFD3] bg-white text-[#625E55] hover:border-[#D1C9BA]"
                        }`}
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: gt.spine }}
                        />
                        #{group.name} ({count})
                      </button>
                    );
                  })}
                  {focusedPersonGroupSlices.ungroupedCount > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setFilter((f) => ({
                          ...f,
                          groupId: f.groupId === "__ungrouped__" ? "all" : "__ungrouped__",
                        }))
                      }
                      className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium transition ${
                        filter.groupId === "__ungrouped__"
                          ? "border-[#6B655B] bg-[#EFECE4] text-[#1B1A18]"
                          : "border-[#E5DFD3] bg-white text-[#938E82] hover:border-[#D1C9BA]"
                      }`}
                    >
                      未分组 ({focusedPersonGroupSlices.ungroupedCount})
                    </button>
                  )}
                </div>
              )}
            </header>

            <div className="flex-1 overflow-hidden">
              {activeTab === "workflow" ? (
                workflowViewMode === "map" ? (
                  <WorkflowGraph
                    snapshot={snapshot}
                    currentMemberId={currentMemberId}
                    selectedNodeId={selectedNodeId}
                    activeGroupId={activeGroupId}
                    filteredNodeIds={filteredNodeIds}
                    hasActiveFilter={hasActiveFilter}
                    expandAllSubNodes={expandAllSubNodes}
                    onToggleExpandAllSubNodes={() => setExpandAllSubNodes((v) => !v)}
                    onSelectNode={handleSelectNode}
                    onSelectGroup={handleSelectGroup}
                    onRefresh={() => void loadProjectsAndSnapshot()}
                    onToast={showToast}
                    draggingNodeId={draggingNodeId}
                    onStartAssignDrag={setDraggingNodeId}
                    onEndAssignDrag={() => {
                      setDraggingNodeId(null);
                      setDragHoverMemberId(null);
                      setDragHoverGroupId(null);
                      setDragHoverTriage(false);
                    }}
                    showNewNodeModal={showNewNodeModal}
                    onCloseNewNodeModal={() => setShowNewNodeModal(false)}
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
                    onRefresh={() => void loadProjectsAndSnapshot()}
                    onToast={showToast}
                  />
                )
              ) : (
                <WorktreeRadarView
                  snapshot={snapshot}
                  currentMemberId={currentMemberId}
                  onRefresh={() => void loadProjectsAndSnapshot()}
                  onToast={showToast}
                />
              )}
            </div>
          </div>

          {/* Right Dual-State Adaptive Inspector (Collapsible!) */}
          {activeTab === "workflow" &&
            (inspectorCollapsed ? (
              <div className="flex w-[40px] shrink-0 flex-col items-center gap-3 border-l border-[#E5DFD3] bg-[#F6F4EE] py-3">
                <button
                  type="button"
                  onClick={() => setInspectorCollapsed(false)}
                  title="展开右侧协作栏 (⌘\)"
                  className="rounded-lg border border-[#E5DFD3] bg-white p-1.5 text-[#625E55] hover:border-[#C96442] hover:text-[#C96442]"
                >
                  <PanelRightOpen className="h-3.5 w-3.5" />
                </button>
                {actionNeededTotal > 0 && (
                  <span
                    title={`${actionNeededTotal} 项待你拍板`}
                    className="font-tech flex h-5 w-5 items-center justify-center rounded-full bg-[#C96442] text-[10px] font-semibold text-white"
                  >
                    {actionNeededTotal}
                  </span>
                )}
              </div>
            ) : (
              <div className="w-[396px] shrink-0 overflow-hidden">
                <RightInspector
                  snapshot={snapshot}
                  node={selectedNode}
                  activeGroupId={activeGroupId}
                  currentMemberId={currentMemberId}
                  expandAllSubNodes={expandAllSubNodes}
                  onSelectNode={handleSelectNode}
                  onSelectGroup={handleSelectGroup}
                  onCollapse={() => setInspectorCollapsed(true)}
                  onRefresh={() => void loadProjectsAndSnapshot()}
                  onOpenPreFlight={() => setShowPreFlight(true)}
                  onToast={showToast}
                />
              </div>
            ))}
        </div>
      )}

      {/* Owner Private Pre-Flight Drawer */}
      {showPreFlight && snapshot && (
        <OwnerPreFlightPanel
          snapshot={snapshot}
          currentMemberId={currentMemberId}
          onClose={() => setShowPreFlight(false)}
          onRefresh={() => void loadProjectsAndSnapshot()}
          onToast={showToast}
        />
      )}

      {/* Agent Bridge Modal */}
      {showAgentBridge && snapshot && (
        <AgentBridgeModal
          snapshot={snapshot}
          currentMemberId={currentMemberId}
          onClose={() => setShowAgentBridge(false)}
          onRefresh={() => void loadProjectsAndSnapshot()}
          onToast={showToast}
        />
      )}

      {/* New Project Modal */}
      {showNewProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1B1A18]/35 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-2xl border border-[#E5DFD3] bg-white p-6 shadow-2xl">
            <h3 className="font-editorial mb-3 text-lg font-semibold text-[#1B1A18]">
              新建双轨协作项目
            </h3>
            <div className="space-y-3 text-xs">
              <input
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder="项目名称，例如：夏季活动增长计划"
                className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
              />
              <textarea
                value={newProjectDesc}
                onChange={(e) => setNewProjectDesc(e.target.value)}
                rows={2}
                placeholder="项目说明（支持研发 Worktree 与非研发 L3 高自主节点混排）"
                className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
              />
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewProject(false)}
                className="rounded-lg border border-[#E5DFD3] bg-white px-3.5 py-1.5 text-xs text-[#625E55]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!newProjectName.trim()}
                onClick={() => void handleCreateProject()}
                className="rounded-lg bg-[#C96442] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#B55535] disabled:opacity-50"
              >
                创建项目
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Another Real Account Modal (for instant multi-account testing) */}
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

      {/* Workspace Governance, Invites & Profile Modal */}
      {showWorkspaceAdmin && snapshot && (
        <WorkspaceAdminModal
          snapshot={snapshot}
          activeProfile={activeProfile}
          onClose={() => setShowWorkspaceAdmin(false)}
          onRefresh={() => void loadProjectsAndSnapshot()}
          onProfileUpdated={syncProfilesFromStorage}
          onToast={showToast}
        />
      )}

      {/* New Peer Collaboration Group Modal (Any member can create, flat peers!) */}
      {showNewGroupModal && snapshot && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1B1A18]/35 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-2xl border border-[#E5DFD3] bg-white p-6 shadow-2xl">
            <h3 className="font-editorial text-lg font-semibold text-[#1B1A18]">
              发起协作小组（平等协作 · 无组长）
            </h3>
            <p className="mt-1 text-[11.5px] text-[#625E55]">
              小组共享当前项目的主工作流 DAG，点击小组即可进入专属透镜并保留跨组上下游依赖。
            </p>
            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-medium text-[#625E55]">小组名称</label>
                <input
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder="例如：支付回调联调 / 官网上线物料"
                  className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#625E55]">协作目标（可选）</label>
                <textarea
                  value={newGroupDesc}
                  onChange={(e) => setNewGroupDesc(e.target.value)}
                  rows={2}
                  placeholder="一句话说明本小组聚焦的工作范围…"
                  className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-[#625E55]">编辑室标识色</label>
                <div className="flex flex-wrap gap-2">
                  {(Object.keys(GROUP_COLOR_TOKENS) as GroupColor[]).map((c) => {
                    const t = GROUP_COLOR_TOKENS[c];
                    const selected = newGroupColor === c;
                    return (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setNewGroupColor(c)}
                        style={{
                          backgroundColor: selected ? t.bg : "#FAF9F5",
                          borderColor: selected ? t.spine : "#E5DFD3",
                          color: selected ? t.text : "#625E55",
                        }}
                        className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium"
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: t.spine }}
                        />
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-[#625E55]">小组成员（可随时自由加入/退出）</label>
                <div className="flex flex-wrap gap-1.5">
                  {snapshot.members.map((m) => {
                    const checked = newGroupMemberIds.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() =>
                          setNewGroupMemberIds((prev) =>
                            prev.includes(m.id)
                              ? prev.filter((id) => id !== m.id)
                              : [...prev, m.id],
                          )
                        }
                        className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                          checked
                            ? "border-[#C96442] bg-[#F9EAE3] text-[#9C4629]"
                            : "border-[#E5DFD3] bg-[#FAF9F5] text-[#625E55] hover:bg-white"
                        }`}
                      >
                        {checked ? "✓ " : "+ "}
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
                className="rounded-lg border border-[#E5DFD3] bg-white px-3.5 py-1.5 text-xs text-[#625E55]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!newGroupName.trim()}
                onClick={() => void handleCreatePeerGroup()}
                className="rounded-lg bg-[#C96442] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#B55535] disabled:opacity-50"
              >
                创建协作小组
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Warm Editorial Floating Toast */}
      {toast && (
        <div className="fixed bottom-14 left-1/2 z-50 -translate-x-1/2 rounded-xl border border-[#E5DFD3] bg-[#1B1A18] px-4 py-2 text-xs font-medium text-[#FAF9F5] shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
}

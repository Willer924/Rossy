import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  GitPullRequest,
  RefreshCw,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { getServerUrl, isTauriRuntime, nativeBridge, rossyApi } from "../api";
import type { FileConflictAdvisory, GitHubCliStatus, ProjectSnapshot, ThreadItem } from "../types";
import { IdentityDot } from "./Identity";
import { AgentPill } from "./StatusBadge";

const REPO_PATH_STORAGE_KEY = "rossy_last_repo_path";

export function WorktreeRadarView({
  snapshot,
  currentMemberId,
  repoPath = "",
  autoWatchEnabled = false,
  onConfigureAutoWatch,
  onOpenSettingsDevice,
  onOpenNode,
  onRefresh,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  repoPath?: string;
  autoWatchEnabled?: boolean;
  onConfigureAutoWatch?: (config: { enabled: boolean; repoPath: string; targetNodeId: string }) => void;
  onOpenSettingsDevice?: () => void;
  onOpenNode: (nodeId: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const { t } = useI18n();
  // Single unified source of truth from DeviceSettingsV2 (no split localStorage keys).
  const [localRepoPath, setLocalRepoPath] = useState(repoPath);
  useEffect(() => {
    setLocalRepoPath(repoPath);
  }, [repoPath]);
  const defaultTargetNodeId =
    snapshot.nodes.find((n) => n.track === "engineering")?.id ?? snapshot.nodes[0]?.id ?? "";
  const [targetNodeId, setTargetNodeId] = useState(defaultTargetNodeId);
  // F10: when the project/snapshot changes and the chosen node no longer exists, reset it.
  useEffect(() => {
    if (!targetNodeId || !snapshot.nodes.some((n) => n.id === targetNodeId)) {
      setTargetNodeId(defaultTargetNodeId);
    }
  }, [snapshot.nodes, targetNodeId, defaultTargetNodeId]);
  const [scanning, setScanning] = useState(false);
  const [syncingGithub, setSyncingGithub] = useState(false);
  const [raisingKey, setRaisingKey] = useState<string | null>(null);
  const [ghStatus, setGhStatus] = useState<GitHubCliStatus | null>(null);

  useEffect(() => {
    let active = true;
    const check = (force = false) => {
      void (async () => {
        const res = await nativeBridge.detectGitHubCli(force);
        if (active && res) setGhStatus(res);
      })().catch((err: unknown) => {
        console.warn("[rossy] gh CLI detection failed", err);
      });
    };
    // Instant hit from Rust startup pre-warm cache (0ms, never blocks UI thread).
    check(false);
    // Zero manual refresh: if gh wasn't authenticated yet, silently re-check once on window focus.
    const onFocus = () => {
      if (isTauriRuntime() && !ghStatus?.authenticated) {
        check(true);
      }
    };
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [ghStatus?.authenticated]);

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const nodeTitle = (id: string) =>
    snapshot.nodes.find((n) => n.id === id)?.title ?? id;
  const agentOf = (id: string) => snapshot.agents.find((a) => a.id === id);

  async function handleScanLocalWorktrees() {
    if (!isTauriRuntime()) {
      onToast("浏览器预览无法扫描本机仓库，请在 Rossy 桌面端操作。");
      return;
    }
    if (!localRepoPath.trim()) {
      onToast("请先填写本机 Git 仓库的绝对路径。");
      return;
    }
    if (!targetNodeId) {
      onToast("请先选择一个要上报的目标节点。");
      return;
    }
    setScanning(true);
    try {
      onConfigureAutoWatch?.({
        enabled: autoWatchEnabled,
        repoPath: localRepoPath.trim(),
        targetNodeId,
      });
      const entries = await nativeBridge.scanLocalWorktrees(localRepoPath.trim());
      if (!entries) {
        onToast("浏览器预览无法扫描本机仓库，请在 Rossy 桌面端操作。");
        return;
      }
      // F17: only ever report through the current member's own agent.
      const myAgent = snapshot.agents.find((a) => a.ownerMemberId === currentMemberId && !a.revokedAt);
      for (const entry of entries) {
        await rossyApi.reportWorktree({
          ownerMemberId: currentMemberId,
          agentId: myAgent?.id ?? `local_${currentMemberId}`,
          nodeId: targetNodeId,
          repoName: entry.repoName,
          branch: entry.branch,
          worktreePath: entry.worktreePath,
          changedFiles: entry.changedFiles,
          latestCommit: entry.latestCommit,
          testStatus: "unknown",
        });
      }
      onToast(`已上报 ${entries.length} 个分支`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  }

  async function handleSyncLocalGitHubPrs() {
    if (!isTauriRuntime()) {
      onToast("浏览器预览无法调用本机 gh CLI，请在 Rossy 桌面端同步 PR。");
      return;
    }
    if (!localRepoPath.trim()) {
      onToast("请先填写本机 Git 仓库的绝对路径。");
      return;
    }
    setSyncingGithub(true);
    try {
      onConfigureAutoWatch?.({
        enabled: autoWatchEnabled,
        repoPath: localRepoPath.trim(),
        targetNodeId,
      });
      const prs = await nativeBridge.scanLocalGitHubPrs(localRepoPath.trim());
      if (!prs) {
        onToast("浏览器预览无法调用本机 gh CLI，请在 Rossy 桌面端同步 PR。");
        return;
      }
      if (prs.length === 0) {
        onToast("这些分支还没有关联的 GitHub PR。");
        return;
      }
      // F17: only ever report through the current member's own agent.
      const myAgent = snapshot.agents.find((a) => a.ownerMemberId === currentMemberId && !a.revokedAt);
      let syncedCount = 0;
      for (const pr of prs) {
        const res = await rossyApi.syncGitHubPr({
          nodeId: targetNodeId || undefined,
          branch: pr.branch,
          worktreePath: pr.worktreePath,
          ownerMemberId: currentMemberId,
          agentId: myAgent?.id ?? `local_${currentMemberId}`,
          changedFiles: pr.changedFiles,
          latestCommit: pr.latestCommit,
          githubPr: {
            repo: pr.repo,
            number: pr.number,
            title: pr.title,
            url: pr.url,
            state: pr.state,
            reviewDecision: pr.reviewDecision,
            ciStatus: pr.ciStatus,
            mergeable: pr.mergeable,
            failingChecks: pr.failingChecks,
          },
        });
        if (res.matched) syncedCount++;
      }
      onToast(`已同步 ${syncedCount} 个 PR 的 CI 和 Review 状态`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingGithub(false);
    }
  }

  function findActiveConflictRequest(conflict: FileConflictAdvisory): ThreadItem | undefined {
    const participantNodeIds = new Set(conflict.participants.map((p) => p.nodeId));
    const matches = snapshot.threadItems.filter(
      (ti) =>
        ti.kind === "request" &&
        ti.request?.status !== "resolved" &&
        participantNodeIds.has(ti.nodeId) &&
        ti.body.includes(conflict.filePath),
    );
    return matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  }

  async function handleRaiseConflictRequest(conflict: FileConflictAdvisory) {
    const conflictKey = `${conflict.repoName}:${conflict.filePath}`;
    const existing = findActiveConflictRequest(conflict);
    if (existing) {
      onOpenNode(existing.nodeId);
      return;
    }
    const firstNodeId = conflict.participants[0]?.nodeId;
    if (!firstNodeId || raisingKey === conflictKey) return;
    const targets = Array.from(new Set(conflict.participants.map((p) => p.memberId)));
    const targetNames = targets.map((id) => memberName(id)).join("、");
    setRaisingKey(conflictKey);
    try {
      await rossyApi.createRequest({
        nodeId: firstNodeId,
        authorMemberId: currentMemberId,
        body: `文件冲突：${conflict.repoName}/${conflict.filePath} 在分支 ${conflict.participants
          .map((p) => `${p.branch}（@${memberName(p.memberId)}）`)
          .join("、")} 中同时修改，请确认合并顺序`,
        targetMemberIds: targets,
        blocking: conflict.severity === "high",
        acceptanceCriteria: ["明确先合并分支", "消除代码冲突"],
      });
      onToast(`已通知 ${targetNames}，正在打开讨论`);
      onRefresh();
      onOpenNode(firstNodeId);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRaisingKey(null);
    }
  }

  const distinctMembers = (c: FileConflictAdvisory) =>
    new Set(c.participants.map((p) => p.memberId)).size;
  const ciLabel: Record<string, string> = {
    passing: "CI 通过",
    failing: "CI 失败",
    pending: "CI 运行中",
    unknown: "CI 未知",
  };
  const reviewLabel: Record<string, string> = {
    APPROVED: "已批准",
    CHANGES_REQUESTED: "要求修改",
    REVIEW_REQUIRED: "等 Review",
  };

  return (
    <div className="h-full overflow-y-auto bg-paper p-6">
      <div className="mx-auto max-w-4xl space-y-8">
        {/* Conflicts first: this is what needs attention */}
        <section>
          <h3 className="mb-3 text-section font-semibold text-ink">
            {t(`文件冲突（${snapshot.conflicts.length}）`, `File Conflicts (${snapshot.conflicts.length})`)}
          </h3>
          {snapshot.conflicts.length === 0 ? (
            <p className="text-body text-ink-2">{t("无文件冲突", "No file conflicts detected")}</p>
          ) : (
            <div className="space-y-3">
              {snapshot.conflicts.map((c) => {
                const high = c.severity === "high";
                const n = distinctMembers(c);
                const conflictKey = `${c.repoName}:${c.filePath}`;
                const existingReq = findActiveConflictRequest(c);
                const isRaising = raisingKey === conflictKey;
                return (
                  <div
                    key={conflictKey}
                    className={`rounded-card border bg-surface p-4 ${high ? "border-collide" : "border-rule"}`}
                  >
                    <div
                      className={`mb-1.5 flex items-center gap-1.5 text-caption font-medium ${
                        high ? "text-collide" : "text-wait"
                      }`}
                    >
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {high ? `${n} 人同时修改` : "有重叠修改"}
                    </div>
                    <div className="break-all font-mono text-body font-medium text-ink">
                      {c.filePath}
                    </div>
                    <div className="text-caption text-ink-2">仓库 {c.repoName}</div>
                    <ul
                      className={`relative mt-3.5 before:absolute before:bottom-[10px] before:left-[4px] before:top-[10px] before:w-px before:content-[''] ${
                        high ? "before:bg-collide" : "before:bg-wait"
                      }`}
                    >
                      {c.participants.map((p) => {
                        const ag = agentOf(p.agentId);
                        return (
                          <li
                            key={`${p.memberId}:${p.branch}`}
                            className="grid grid-cols-[10px_auto_1fr] items-baseline gap-x-2.5 py-1"
                          >
                            <IdentityDot memberId={p.memberId} className="relative z-[1] self-center" />
                            <span className="text-body font-medium text-ink">
                              {memberName(p.memberId)}
                            </span>
                            <code className="justify-self-start rounded-tag bg-sunken px-1.5 font-mono text-caption text-ink">
                              {p.branch}
                            </code>
                            <span className="col-start-3 -mt-0.5 text-caption text-ink-2">
                              {nodeTitle(p.nodeId)}
                              {ag && ag.name ? `，经 ${ag.name}` : ""}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                    <div className="mt-3.5 flex flex-wrap items-center gap-3">
                      {existingReq ? (
                        <>
                          <button
                            type="button"
                            onClick={() => onOpenNode(existingReq.nodeId)}
                            className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover"
                          >
                            去讨论
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                          <span className="inline-flex items-center gap-1.5 text-caption text-done">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {memberName(existingReq.authorMemberId)} 已发起沟通，相关成员与 Agent 均已收到
                          </span>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={isRaising}
                          onClick={() => void handleRaiseConflictRequest(c)}
                          className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                        >
                          {isRaising
                            ? "正在发出…"
                            : n <= 2
                              ? "发起沟通"
                              : `通知 ${n} 人沟通`}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Active worktrees */}
        <section className="border-t border-rule pt-6">
          <h3 className="mb-3 text-section font-semibold text-ink">
            {t(
              `正在进行的分支（${snapshot.worktrees.length}）`,
              `Active Branches (${snapshot.worktrees.length})`,
            )}
          </h3>
          {snapshot.worktrees.length === 0 && (
            <p className="text-body text-ink-2">
              {t("暂无活跃分支，可在下方绑定本机仓库", "No active branches yet. Bind a local repo below to track git worktrees.")}
            </p>
          )}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {snapshot.worktrees.map((wt) => {
              const ag = agentOf(wt.agentId);
              return (
                <div
                  key={`${wt.agentId}:${wt.repoName}:${wt.branch}`}
                  className="rounded-card border border-rule bg-surface p-4"
                >
                  <div className="mb-1 flex items-start justify-between gap-2">
                    <span className="min-w-0 break-all font-mono text-body font-medium text-ink">
                      {wt.branch}
                    </span>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1.5 text-caption font-medium ${
                        wt.testStatus === "passing"
                          ? "text-done"
                          : wt.testStatus === "failing"
                            ? "text-collide"
                            : "text-ink-2"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          wt.testStatus === "passing"
                            ? "bg-done"
                            : wt.testStatus === "failing"
                              ? "bg-collide"
                              : "bg-ink-3"
                        }`}
                      />
                      {wt.testStatus === "passing"
                        ? t("测试通过", "Tests pass")
                        : wt.testStatus === "failing"
                          ? t("测试失败", "Tests fail")
                          : t("未测试", "Untested")}
                    </span>
                  </div>
                  <div className="mb-3 text-caption text-ink-3">
                    {t(`仓库 ${wt.repoName}`, `Repo ${wt.repoName}`)}
                  </div>

                  <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-2">
                    <IdentityDot memberId={wt.ownerMemberId} />
                    <span className="font-medium text-ink">{memberName(wt.ownerMemberId)}</span>
                    {ag && <AgentPill kind={ag.kind} name={ag.name} />}
                    <span className="min-w-0 truncate">
                      {t(`节点：${nodeTitle(wt.nodeId)}`, `Node: ${nodeTitle(wt.nodeId)}`)}
                    </span>
                  </div>

                  {wt.githubPr && (
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-2.5 text-caption">
                      <div className="min-w-0">
                        <span className="font-mono font-medium text-ink">#{wt.githubPr.number}</span>
                        <span className="ml-1.5 truncate text-ink-2">{wt.githubPr.title}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        <span
                          className={`font-medium ${
                            wt.githubPr.ciStatus === "failing" ||
                            wt.githubPr.mergeable === "CONFLICTING"
                              ? "text-collide"
                              : wt.githubPr.ciStatus === "passing"
                                ? "text-done"
                                : "text-wait"
                          }`}
                        >
                          {wt.githubPr.mergeable === "CONFLICTING" && wt.githubPr.ciStatus !== "failing"
                            ? "有合并冲突"
                            : ciLabel[wt.githubPr.ciStatus] ?? `CI ${wt.githubPr.ciStatus}`}
                        </span>
                        {wt.githubPr.reviewDecision && (
                          <span className="text-ink-2">
                            {reviewLabel[wt.githubPr.reviewDecision] ?? wt.githubPr.reviewDecision}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {wt.latestCommit && (
                    <div className="mb-3 truncate rounded-tag bg-sunken px-2 py-1 font-mono text-caption text-ink-2">
                      {wt.latestCommit}
                    </div>
                  )}

                  <div>
                    <div className="mb-1.5 text-caption text-ink-3">
                      改动的文件（{wt.changedFiles.length}）
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {wt.changedFiles.map((f) => (
                        <code
                          key={f}
                          className="rounded-tag bg-sunken px-1.5 font-mono text-caption text-ink-2"
                        >
                          {f}
                        </code>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Local repo status & quick actions */}
        <section className="border-t border-rule pt-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h3 className="text-section font-semibold text-ink">本机仓库与同步</h3>
              {onOpenSettingsDevice && (
                <button
                  type="button"
                  onClick={onOpenSettingsDevice}
                  className="text-caption font-medium text-ink-2 hover:text-ink hover:underline"
                >
                  在设置中管理监听
                </button>
              )}
            </div>
            <div className="flex items-center gap-3">
              {isTauriRuntime() && onConfigureAutoWatch && (
                <label className="inline-flex cursor-pointer items-center gap-2 text-caption font-medium text-ink">
                  <input
                    type="checkbox"
                    checked={autoWatchEnabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      if (next && !localRepoPath.trim()) {
                        onToast("请先填写本机 Git 仓库的绝对路径，再开启自动监听");
                        return;
                      }
                      onConfigureAutoWatch({
                        enabled: next,
                        repoPath: localRepoPath.trim(),
                        targetNodeId,
                      });
                    }}
                    className="accent-ink"
                  />
                  <span>自动同步分支变更</span>
                </label>
              )}
              <span className="text-caption text-ink-3">
                {!isTauriRuntime()
                  ? "需要桌面端"
                  : autoWatchEnabled
                    ? "后台监听中"
                    : "未开启自动监听"}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-body">
            <input
              value={localRepoPath}
              onChange={(e) => setLocalRepoPath(e.target.value)}
              disabled={!isTauriRuntime()}
              placeholder={isTauriRuntime() ? "本机 Git 仓库的绝对路径" : "本机仓库扫描需要在 Rossy 桌面端使用"}
              aria-label="本机 Git 仓库路径"
              className="min-w-[240px] flex-1 rounded-tag border border-rule bg-surface px-3 py-1.5 font-mono text-ink outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-ink disabled:bg-sunken disabled:text-ink-3"
            />
            <select
              value={targetNodeId}
              disabled={!isTauriRuntime()}
              onChange={(e) => setTargetNodeId(e.target.value)}
              aria-label="上报到哪个节点"
              className="rounded-tag border border-rule bg-surface px-3 py-1.5 text-ink outline-none focus:border-ink disabled:bg-sunken disabled:text-ink-3"
            >
              {snapshot.nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  上报到：{n.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={scanning || !isTauriRuntime()}
              title={!isTauriRuntime() ? "需要 Rossy 桌面端" : "扫描本机 Git Worktree 并上报"}
              onClick={() => void handleScanLocalWorktrees()}
              className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3 py-1.5 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-45"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
              {scanning ? "正在扫描…" : "扫描并上报"}
            </button>
            <button
              type="button"
              disabled={syncingGithub || !isTauriRuntime()}
              title={!isTauriRuntime() ? "需要 Rossy 桌面端" : "调用本机 gh CLI 同步 PR 与 CI 状态"}
              onClick={() => void handleSyncLocalGitHubPrs()}
              className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-3 py-1.5 font-medium text-ink hover:bg-sunken disabled:opacity-45"
            >
              <GitPullRequest className="h-3.5 w-3.5" />
              {syncingGithub ? "正在同步…" : "同步 PR 和 CI 状态"}
            </button>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-6 text-caption md:grid-cols-2">
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-body font-medium text-ink">本机 gh CLI</span>
                {ghStatus?.authenticated ? (
                  <span className="inline-flex items-center gap-1 text-done">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    已登录 @{ghStatus.account}
                  </span>
                ) : (
                  <span className="text-ink-3">
                    {isTauriRuntime() ? "未登录" : "仅桌面端可用"}
                  </span>
                )}
              </div>
              <p className="leading-relaxed text-ink-2">
                {ghStatus?.note ??
                  "用本机已登录的 gh CLI 拉取分支对应 PR 的 CI、合并冲突和 Review 状态，节点状态会据此更新。不需要公网部署。"}
              </p>
            </div>
            <div>
              <div className="mb-1 text-body font-medium text-ink">团队 GitHub App Webhook</div>
              <div className="truncate rounded-tag bg-sunken px-2 py-1 font-mono text-caption text-ink">
                POST {getServerUrl()}/api/v1/integrations/github/webhook
              </div>
              <p className="mt-1 leading-relaxed text-ink-2">
                接收 pull_request、check_run、pull_request_review 事件，以及评论里的 @rossy。
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  GitBranch,
  GitPullRequest,
  RefreshCw,
} from "lucide-react";
import { useEffect, useState } from "react";
import { getServerUrl, isTauriRuntime, nativeBridge, rossyApi } from "../api";
import { useI18n } from "../i18n";
import type {
  AgentInfo,
  FileConflictAdvisory,
  GitHubCliStatus,
  ProjectSnapshot,
  ThreadItem,
} from "../types";
import { DyadBadge } from "./DyadBadge";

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
  const [localRepoPath, setLocalRepoPath] = useState(repoPath);
  useEffect(() => {
    setLocalRepoPath(repoPath);
  }, [repoPath]);

  const defaultTargetNodeId =
    snapshot.nodes.find((n) => n.track === "engineering")?.id ?? snapshot.nodes[0]?.id ?? "";
  const [targetNodeId, setTargetNodeId] = useState(defaultTargetNodeId);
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
    check(false);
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
  const agentOf = (id: string): AgentInfo | undefined =>
    snapshot.agents.find((a) => a.id === id);
  const fallbackAgentOfMember = (memberId: string): AgentInfo | null => {
    const active = snapshot.agents.filter(
      (a) => a.ownerMemberId === memberId && !a.revokedAt,
    );
    return active.find((a) => a.presence === "online") ?? active[0] ?? null;
  };

  async function handleScanLocalWorktrees() {
    if (!isTauriRuntime()) {
      onToast(t("浏览器预览无法扫描本机仓库，请在 Rossy 桌面端操作。", "Local scanning requires Rossy Desktop."));
      return;
    }
    if (!localRepoPath.trim()) {
      onToast(t("请先填写本机 Git 仓库的绝对路径。", "Enter the absolute path to your local Git repository."));
      return;
    }
    if (!targetNodeId) {
      onToast(t("请先选择一个要上报的目标节点。", "Select a target node first."));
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
        onToast(t("浏览器预览无法扫描本机仓库，请在 Rossy 桌面端操作。", "Local scanning requires Rossy Desktop."));
        return;
      }
      const myAgent = snapshot.agents.find(
        (a) => a.ownerMemberId === currentMemberId && !a.revokedAt,
      );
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
      onToast(t(`已上报 ${entries.length} 个分支`, `Reported ${entries.length} branch(es)`));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  }

  async function handleSyncLocalGitHubPrs() {
    if (!isTauriRuntime()) {
      onToast(t("浏览器预览无法调用本机 gh CLI，请在 Rossy 桌面端同步 PR。", "PR sync requires Rossy Desktop."));
      return;
    }
    if (!localRepoPath.trim()) {
      onToast(t("请先填写本机 Git 仓库的绝对路径。", "Enter the absolute path to your local Git repository."));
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
        onToast(t("浏览器预览无法调用本机 gh CLI，请在 Rossy 桌面端同步 PR。", "PR sync requires Rossy Desktop."));
        return;
      }
      if (prs.length === 0) {
        onToast(t("这些分支还没有关联的 GitHub PR。", "No GitHub PRs linked to these branches yet."));
        return;
      }
      const myAgent = snapshot.agents.find(
        (a) => a.ownerMemberId === currentMemberId && !a.revokedAt,
      );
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
      onToast(t(`已同步 ${syncedCount} 个 PR 的 CI 和 Review 状态`, `Synced CI & review status for ${syncedCount} PR(s)`));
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
      onToast(t(`已通知 ${targetNames}，正在打开讨论`, `Notified ${targetNames}`));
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
    passing: t("CI 通过", "CI Pass"),
    failing: t("CI 失败", "CI Fail"),
    pending: t("CI 运行中", "CI Running"),
    unknown: t("CI 未知", "CI Unknown"),
  };
  const reviewLabel: Record<string, string> = {
    APPROVED: t("已批准", "Approved"),
    CHANGES_REQUESTED: t("要求修改", "Changes Req"),
    REVIEW_REQUIRED: t("等 Review", "Review Req"),
  };

  const conflictCount = snapshot.conflicts.length;
  const branchCount = snapshot.worktrees.length;
  const leaseCount = (snapshot.fileLeases ?? []).length;

  return (
    <div className="h-full overflow-y-auto bg-paper p-6">
      <div className="mx-auto max-w-5xl space-y-8">
        {/* Compact Atelier Telemetry Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule pb-4">
          <div className="flex flex-wrap items-center gap-3 font-mono text-caption tabular-nums">
            <span
              className={`inline-flex items-center gap-1.5 rounded-tag border px-2 py-0.5 font-semibold ${
                conflictCount > 0
                  ? "border-collide/40 bg-collide-soft text-collide"
                  : "border-done/30 bg-done-soft text-done"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  conflictCount > 0 ? "bg-collide" : "bg-done"
                }`}
              />
              {conflictCount > 0
                ? t(`${conflictCount} 处文件撞车`, `${conflictCount} COLLISION(S)`)
                : t("0 文件冲突", "0 COLLISIONS")}
            </span>
            <span className="text-ink-2">
              {t(`${branchCount} 条活跃分支`, `${branchCount} ACTIVE BRANCHES`)}
            </span>
            {leaseCount > 0 && (
              <span className="text-ink-3">
                · {t(`${leaseCount} 项文件租约`, `${leaseCount} FILE LEASES`)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 text-caption text-ink-3">
            <span className="font-mono">
              {ghStatus?.authenticated
                ? `gh @${ghStatus.account}`
                : isTauriRuntime()
                  ? "gh offline"
                  : "desktop only"}
            </span>
            <span className="h-3 w-px bg-rule" />
            <span>
              {!isTauriRuntime()
                ? t("需桌面端", "Desktop required")
                : autoWatchEnabled
                  ? t("自动监听中", "Auto-watch on")
                  : t("手动扫描", "Manual scan")}
            </span>
          </div>
        </div>

        {/* 01. File Conflicts (Hazard Crimson Callouts) */}
        <section>
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h3 className="flex items-center gap-2 text-section font-semibold text-ink">
              <span className="font-mono text-caption text-ink-3 tabular-nums">01</span>
              <span>
                {t(`未提交文件冲突（${conflictCount}）`, `Pre-PR File Collisions (${conflictCount})`)}
              </span>
            </h3>
            <span className="text-caption text-ink-3">
              {t("基于本机 Git Worktree 实时检测", "Live cross-worktree overlap detection")}
            </span>
          </div>

          {conflictCount === 0 ? (
            <div className="rounded-card border border-rule bg-surface px-5 py-4 text-body text-ink-2">
              <span className="inline-flex items-center gap-2 text-done">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                {t("当前所有活跃分支没有重叠修改，可放心并行推进。", "Zero overlapping file edits across active branches.")}
              </span>
            </div>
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
                    className={`overflow-hidden rounded-card border bg-surface shadow-paper ${
                      high ? "border-collide/65" : "border-wait/50"
                    }`}
                  >
                    {/* Hazard header strip */}
                    <div
                      className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-caption font-medium ${
                        high
                          ? "border-collide/25 bg-collide-soft text-collide"
                          : "border-wait/25 bg-wait-soft text-wait"
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {high
                            ? t(`${n} 人同时修改同一文件`, `${n} teammates editing same file`)
                            : t("检测到重叠改动", "Overlapping edits detected")}
                        </span>
                      </span>
                      <span className="font-mono text-caption">
                        REPO {c.repoName}
                      </span>
                    </div>

                    <div className="px-4 py-3.5">
                      <div className="break-all font-mono text-section font-semibold text-ink">
                        {c.filePath}
                      </div>

                      {/* Vertical collision rail connecting Human x Agent dyads */}
                      <ul
                        className={`relative mt-3.5 space-y-2 pl-4 before:absolute before:bottom-2 before:left-1.5 before:top-2 before:w-0.5 before:content-[''] ${
                          high ? "before:bg-collide" : "before:bg-wait"
                        }`}
                      >
                        {c.participants.map((p) => {
                          const ag = agentOf(p.agentId) ?? fallbackAgentOfMember(p.memberId);
                          return (
                            <li
                              key={`${p.memberId}:${p.branch}`}
                              className="flex flex-wrap items-center justify-between gap-2 text-caption"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <DyadBadge
                                  memberId={p.memberId}
                                  memberName={memberName(p.memberId)}
                                  agent={ag}
                                  isMe={p.memberId === currentMemberId}
                                  size="sm"
                                  showLabel
                                />
                                <code className="inline-flex items-center gap-1 rounded-tag border border-rule bg-paper px-1.5 py-0.5 font-mono text-ink">
                                  <GitBranch className="h-3 w-3 text-ink-3" />
                                  {p.branch}
                                </code>
                              </div>
                              <button
                                type="button"
                                onClick={() => onOpenNode(p.nodeId)}
                                className="inline-flex items-center gap-1 text-ink-2 transition-colors hover:text-ink"
                              >
                                <span className="max-w-[200px] truncate">
                                  {nodeTitle(p.nodeId)}
                                </span>
                                <ArrowUpRight className="h-3 w-3 shrink-0" />
                              </button>
                            </li>
                          );
                        })}
                      </ul>

                      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-3">
                        {existingReq ? (
                          <>
                            <span className="inline-flex items-center gap-1.5 text-caption text-done">
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                              {t(
                                `${memberName(existingReq.authorMemberId)} 已发起对齐沟通，相关成员与 Agent 均已收到`,
                                `${memberName(existingReq.authorMemberId)} opened alignment thread`,
                              )}
                            </span>
                            <button
                              type="button"
                              onClick={() => onOpenNode(existingReq.nodeId)}
                              className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3 py-1.5 text-caption font-medium text-ink-fg hover:bg-ink-hover"
                            >
                              {t("打开对齐讨论", "Open Discussion")}
                              <ArrowRight className="h-3.5 w-3.5" />
                            </button>
                          </>
                        ) : (
                          <>
                            <span className="text-caption text-ink-3">
                              {t("提前约定合并顺序，避免 PR 阶段大面积冲突", "Align merge order before PR")}
                            </span>
                            <button
                              type="button"
                              disabled={isRaising}
                              onClick={() => void handleRaiseConflictRequest(c)}
                              className="inline-flex items-center gap-1.5 rounded-btn bg-collide px-3.5 py-1.5 text-caption font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                            >
                              {isRaising
                                ? t("正在发出…", "Sending…")
                                : n <= 2
                                  ? t("约两人对齐", "Align Both Owners")
                                  : t(`通知 ${n} 人对齐`, `Align ${n} Owners`)}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 02. Active Branches Hairline Ledger */}
        <section className="border-t border-rule pt-6">
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h3 className="flex items-center gap-2 text-section font-semibold text-ink">
              <span className="font-mono text-caption text-ink-3 tabular-nums">02</span>
              <span>
                {t(`正在进行的分支（${branchCount}）`, `Active Branches (${branchCount})`)}
              </span>
            </h3>
            <span className="text-caption text-ink-3">
              {t("负责人 × 个人 Agent 与 PR/CI 实时状态", "Owner × Agent pairing & PR/CI status")}
            </span>
          </div>

          {branchCount === 0 ? (
            <div className="rounded-card border border-rule bg-surface px-5 py-6 text-body text-ink-2">
              {t(
                "暂无活跃分支，可在下方绑定本机 Git 仓库自动监听。",
                "No active branches yet. Bind a local Git repo below to track worktrees.",
              )}
            </div>
          ) : (
            <div className="overflow-hidden rounded-card border border-rule bg-surface divide-y divide-rule">
              {snapshot.worktrees.map((wt, idx) => {
                const ag = agentOf(wt.agentId) ?? fallbackAgentOfMember(wt.ownerMemberId);
                const isFailing =
                  wt.testStatus === "failing" ||
                  wt.githubPr?.ciStatus === "failing" ||
                  wt.githubPr?.mergeable === "CONFLICTING";
                const isPassing =
                  wt.testStatus === "passing" || wt.githubPr?.ciStatus === "passing";
                return (
                  <div
                    key={`${wt.agentId}:${wt.repoName}:${wt.branch}`}
                    className="px-4 py-3.5 transition-colors hover:bg-paper/60"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-caption text-ink-3 tabular-nums">
                            {String(idx + 1).padStart(2, "0")}
                          </span>
                          <code className="break-all font-mono text-body font-semibold text-ink">
                            {wt.branch}
                          </code>
                          <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-caption text-ink-3">
                            {wt.repoName}
                          </span>
                          {wt.githubPr && (
                            <span className="inline-flex items-center gap-1 rounded-tag border border-rule bg-paper px-1.5 py-0.5 font-mono text-caption text-ink">
                              <GitPullRequest className="h-3 w-3 text-ink-3" />
                              #{wt.githubPr.number}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5 text-caption">
                          <DyadBadge
                            memberId={wt.ownerMemberId}
                            memberName={memberName(wt.ownerMemberId)}
                            agent={ag}
                            isMe={wt.ownerMemberId === currentMemberId}
                            size="xs"
                            showLabel
                          />
                          <button
                            type="button"
                            onClick={() => onOpenNode(wt.nodeId)}
                            className="inline-flex items-center gap-1 text-ink-2 transition-colors hover:text-ink"
                          >
                            <span className="max-w-[240px] truncate">
                              {nodeTitle(wt.nodeId)}
                            </span>
                            <ArrowUpRight className="h-3 w-3 shrink-0" />
                          </button>
                          {wt.latestCommit && (
                            <span className="max-w-[260px] truncate font-mono text-ink-3">
                              {wt.latestCommit}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Right CI / Review status */}
                      <div className="flex shrink-0 flex-wrap items-center gap-2 text-caption">
                        {wt.githubPr && (
                          <span
                            className={`rounded-tag px-2 py-0.5 font-medium ${
                              wt.githubPr.ciStatus === "failing" ||
                              wt.githubPr.mergeable === "CONFLICTING"
                                ? "bg-collide-soft text-collide"
                                : wt.githubPr.ciStatus === "passing"
                                  ? "bg-done-soft text-done"
                                  : "bg-wait-soft text-wait"
                            }`}
                          >
                            {wt.githubPr.mergeable === "CONFLICTING" &&
                            wt.githubPr.ciStatus !== "failing"
                              ? t("有合并冲突", "Merge Conflict")
                              : ciLabel[wt.githubPr.ciStatus] ?? `CI ${wt.githubPr.ciStatus}`}
                          </span>
                        )}
                        {wt.githubPr?.reviewDecision && (
                          <span className="rounded-tag border border-rule bg-paper px-2 py-0.5 text-ink-2">
                            {reviewLabel[wt.githubPr.reviewDecision] ??
                              wt.githubPr.reviewDecision}
                          </span>
                        )}
                        {!wt.githubPr && (
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-tag px-2 py-0.5 font-medium ${
                              isFailing
                                ? "bg-collide-soft text-collide"
                                : isPassing
                                  ? "bg-done-soft text-done"
                                  : "bg-sunken text-ink-2"
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                isFailing
                                  ? "bg-collide"
                                  : isPassing
                                    ? "bg-done"
                                    : "bg-ink-3"
                              }`}
                            />
                            {wt.testStatus === "passing"
                              ? t("测试通过", "Tests pass")
                              : wt.testStatus === "failing"
                                ? t("测试失败", "Tests fail")
                                : t("未测试", "Untested")}
                          </span>
                        )}
                      </div>
                    </div>

                    {wt.changedFiles.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 pl-6">
                        <span className="font-mono text-caption text-ink-3 tabular-nums">
                          {wt.changedFiles.length} {t("文件：", "files:")}
                        </span>
                        {wt.changedFiles.slice(0, 8).map((f) => (
                          <code
                            key={f}
                            className="rounded-tag border border-rule/80 bg-paper px-1.5 py-0.5 font-mono text-caption text-ink-2"
                          >
                            {f}
                          </code>
                        ))}
                        {wt.changedFiles.length > 8 && (
                          <span className="font-mono text-caption text-ink-3 tabular-nums">
                            +{wt.changedFiles.length - 8}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 03. Local Repo & Sync Workbench */}
        <section className="border-t border-rule pt-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h3 className="flex items-center gap-2 text-section font-semibold text-ink">
                <span className="font-mono text-caption text-ink-3 tabular-nums">03</span>
                <span>{t("本机仓库与同步", "Local Repo & Sync")}</span>
              </h3>
              {onOpenSettingsDevice && (
                <button
                  type="button"
                  onClick={onOpenSettingsDevice}
                  className="text-caption font-medium text-ink-2 hover:text-ink hover:underline"
                >
                  {t("在设置中管理监听", "Manage in Settings")}
                </button>
              )}
            </div>

            {isTauriRuntime() && onConfigureAutoWatch && (
              <label className="inline-flex cursor-pointer items-center gap-2 text-caption font-medium text-ink">
                <input
                  type="checkbox"
                  checked={autoWatchEnabled}
                  onChange={(e) => {
                    const next = e.target.checked;
                    if (next && !localRepoPath.trim()) {
                      onToast(
                        t(
                          "请先填写本机 Git 仓库的绝对路径，再开启自动监听",
                          "Enter a local Git repo path before enabling auto-watch",
                        ),
                      );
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
                <span>{t("自动同步分支变更", "Auto-sync branch changes")}</span>
              </label>
            )}
          </div>

          <div className="rounded-card border border-rule bg-surface p-4">
            <div className="flex flex-wrap items-center gap-2 text-body">
              <input
                value={localRepoPath}
                onChange={(e) => setLocalRepoPath(e.target.value)}
                disabled={!isTauriRuntime()}
                placeholder={
                  isTauriRuntime()
                    ? t("本机 Git 仓库的绝对路径", "Absolute path to local Git repository")
                    : t("本机仓库扫描需要在 Rossy 桌面端使用", "Requires Rossy Desktop app")
                }
                aria-label={t("本机 Git 仓库路径", "Local Git repository path")}
                className="min-w-[240px] flex-1 rounded-btn border border-rule bg-paper px-3 py-1.5 font-mono text-caption text-ink outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-ink focus:bg-surface disabled:bg-sunken disabled:text-ink-3"
              />
              <select
                value={targetNodeId}
                disabled={!isTauriRuntime()}
                onChange={(e) => setTargetNodeId(e.target.value)}
                aria-label={t("上报到哪个节点", "Target node")}
                className="rounded-btn border border-rule bg-paper px-3 py-1.5 text-caption text-ink outline-none focus:border-ink focus:bg-surface disabled:bg-sunken disabled:text-ink-3"
              >
                {snapshot.nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {t(`上报到：${n.title}`, `Report to: ${n.title}`)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={scanning || !isTauriRuntime()}
                title={
                  !isTauriRuntime()
                    ? t("需要 Rossy 桌面端", "Requires Rossy Desktop")
                    : t("扫描本机 Git Worktree 并上报", "Scan local Git worktrees")
                }
                onClick={() => void handleScanLocalWorktrees()}
                className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3 py-1.5 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-45"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
                {scanning ? t("正在扫描…", "Scanning…") : t("扫描并上报", "Scan & Report")}
              </button>
              <button
                type="button"
                disabled={syncingGithub || !isTauriRuntime()}
                title={
                  !isTauriRuntime()
                    ? t("需要 Rossy 桌面端", "Requires Rossy Desktop")
                    : t("调用本机 gh CLI 同步 PR 与 CI 状态", "Sync PR & CI via local gh CLI")
                }
                onClick={() => void handleSyncLocalGitHubPrs()}
                className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-3 py-1.5 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-45"
              >
                <GitPullRequest className="h-3.5 w-3.5" />
                {syncingGithub ? t("正在同步…", "Syncing…") : t("同步 PR 和 CI", "Sync PR & CI")}
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-6 border-t border-rule pt-4 text-caption md:grid-cols-2">
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-medium text-ink">{t("本机 gh CLI", "Local gh CLI")}</span>
                  {ghStatus?.authenticated ? (
                    <span className="inline-flex items-center gap-1 font-mono text-done">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      @{ghStatus.account}
                    </span>
                  ) : (
                    <span className="text-ink-3">
                      {isTauriRuntime() ? t("未登录", "Not logged in") : t("仅桌面端可用", "Desktop only")}
                    </span>
                  )}
                </div>
                <p className="leading-relaxed text-ink-2">
                  {ghStatus?.note ??
                    t(
                      "用本机已登录的 gh CLI 拉取分支对应 PR 的 CI、合并冲突和 Review 状态，节点状态客观更新，无需公网部署。",
                      "Uses your local gh CLI to sync PR CI, mergeability & review status without public webhooks.",
                    )}
                </p>
              </div>
              <div>
                <div className="mb-1 font-medium text-ink">
                  {t("团队 GitHub App Webhook", "Team GitHub App Webhook")}
                </div>
                <div className="truncate rounded-tag border border-rule bg-paper px-2 py-1 font-mono text-caption text-ink">
                  POST {getServerUrl()}/api/v1/integrations/github/webhook
                </div>
                <p className="mt-1 leading-relaxed text-ink-2">
                  {t(
                    "接收 pull_request、check_run、pull_request_review 事件，以及评论里的 @rossy。",
                    "Receives pull_request, check_run, pull_request_review events and @rossy comments.",
                  )}
                </p>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

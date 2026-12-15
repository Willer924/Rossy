import {
  CheckCircle2,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  RefreshCw,
  Send,
  Webhook,
} from "lucide-react";
import { useEffect, useState } from "react";
import { getServerUrl, isTauriRuntime, nativeBridge, rossyApi } from "../api";
import type { FileConflictAdvisory, GitHubCliStatus, ProjectSnapshot } from "../types";
import { AgentPill } from "./StatusBadge";

export function WorktreeRadarView({
  snapshot,
  currentMemberId,
  onRefresh,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const [repoPath, setRepoPath] = useState("/Users/willer/special/Rossy");
  const [targetNodeId, setTargetNodeId] = useState(
    snapshot.nodes.find((n) => n.track === "engineering")?.id ??
      snapshot.nodes[0]?.id ??
      "",
  );
  const [scanning, setScanning] = useState(false);
  const [syncingGithub, setSyncingGithub] = useState(false);
  const [ghStatus, setGhStatus] = useState<GitHubCliStatus | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await nativeBridge.detectGitHubCli();
      if (res) setGhStatus(res);
    })();
  }, []);

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const nodeTitle = (id: string) =>
    snapshot.nodes.find((n) => n.id === id)?.title ?? id;
  const agentOf = (id: string) => snapshot.agents.find((a) => a.id === id);

  async function handleScanLocalWorktrees() {
    if (!repoPath.trim() || !targetNodeId) return;
    setScanning(true);
    try {
      const entries = await nativeBridge.scanLocalWorktrees(repoPath.trim());
      if (!entries) {
        onToast("当前处于浏览器预览模式；在 Rossy 桌面 App 中可直接扫描本机 Git Worktree。");
        return;
      }
      const myAgent =
        snapshot.agents.find((a) => a.ownerMemberId === currentMemberId) ??
        snapshot.agents[0];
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
      onToast(`已扫描并实时上报 ${entries.length} 个本机 Git Worktree`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  }

  async function handleSyncLocalGitHubPrs() {
    if (!repoPath.trim()) return;
    setSyncingGithub(true);
    try {
      const prs = await nativeBridge.scanLocalGitHubPrs(repoPath.trim());
      if (!prs) {
        onToast("在 Rossy 桌面 App 中可通过本机 gh CLI 自动拉取私有仓 PR、CI 与 Review 状态。");
        return;
      }
      if (prs.length === 0) {
        onToast("当前仓库各 Worktree 分支暂未匹配到关联的 GitHub PR。");
        return;
      }
      const myAgent =
        snapshot.agents.find((a) => a.ownerMemberId === currentMemberId) ??
        snapshot.agents[0];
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
      onToast(`已通过本机 gh CLI 同步 ${syncedCount} 个 GitHub PR 与 CI 状态`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingGithub(false);
    }
  }

  async function handleRaiseConflictRequest(conflict: FileConflictAdvisory) {
    const firstNodeId = conflict.participants[0]?.nodeId;
    if (!firstNodeId) return;
    const targets = Array.from(new Set(conflict.participants.map((p) => p.memberId)));
    await rossyApi.createRequest({
      nodeId: firstNodeId,
      authorMemberId: currentMemberId,
      body: `【热点文件冲突协调】${conflict.repoName}/${conflict.filePath} 当前同时在分支 ${conflict.participants
        .map((p) => `${p.branch}(@${memberName(p.memberId)})`)
        .join("、")} 中被修改，请确认合并顺序或拆分边界。`,
      targetMemberIds: targets,
      blocking: conflict.severity === "high",
      acceptanceCriteria: ["明确先合并分支", "消除类型或接口冲突"],
    });
    onToast("已自动发起热点文件冲突协调 Request");
    onRefresh();
  }

  return (
    <div className="h-full overflow-y-auto bg-[#FAF9F5] p-6">
      <div className="mx-auto max-w-4xl space-y-6">
        {/* Local Repo Scanner */}
        <div className="paper-card rounded-[14px] p-5">
          <div className="mb-3 flex items-center justify-between">
            <div className="font-editorial flex items-center gap-2 text-base font-semibold text-[#1B1A18]">
              <FolderGit2 className="h-4 w-4 text-[#C96442]" />
              本机 Git Worktree 实时遥测扫描
            </div>
            <span className="font-tech rounded-full bg-[#F2EFE7] px-2.5 py-0.5 text-[10.5px] text-[#625E55]">
              {isTauriRuntime() ? "Tauri 原生扫描就绪" : "Web 预览模式"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <input
              value={repoPath}
              onChange={(e) => setRepoPath(e.target.value)}
              placeholder="输入本机 Git 仓库绝对路径..."
              className="font-tech min-w-[240px] flex-1 rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
            />
            <select
              value={targetNodeId}
              onChange={(e) => setTargetNodeId(e.target.value)}
              className="rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442]"
            >
              {snapshot.nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  绑定节点：{n.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={scanning}
              onClick={() => void handleScanLocalWorktrees()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#C96442] px-4 py-2 font-medium text-white hover:bg-[#B55535] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
              {scanning ? "扫描中..." : "扫描并实时上报"}
            </button>
            <button
              type="button"
              disabled={syncingGithub}
              onClick={() => void handleSyncLocalGitHubPrs()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5DFD3] bg-white px-3.5 py-2 font-medium text-[#1B1A18] hover:border-[#C96442] hover:bg-[#FAF9F5] disabled:opacity-50"
            >
              <GitPullRequest className="h-3.5 w-3.5 text-[#2D6A4F]" />
              {syncingGithub ? "同步 PR 中..." : "同步 GitHub PR & CI"}
            </button>
          </div>

          {/* GitHub Two-Tier Connection Bar: Local gh CLI + Cloud App Webhook */}
          <div className="mt-4 grid grid-cols-1 gap-3 border-t border-[#EFECE3] pt-3.5 text-[11.5px] md:grid-cols-2">
            <div className="rounded-xl border border-[#ECE7DC] bg-[#FAF9F5] p-3">
              <div className="mb-1 flex items-center justify-between font-semibold text-[#1B1A18]">
                <span className="inline-flex items-center gap-1.5">
                  <GitPullRequest className="h-3.5 w-3.5 text-[#2D6A4F]" />
                  本机直连（gh CLI · 零公网部署）
                </span>
                {ghStatus?.authenticated ? (
                  <span className="inline-flex items-center gap-1 text-[10.5px] text-[#2D6A4F]">
                    <CheckCircle2 className="h-3 w-3" />@{ghStatus.account}
                  </span>
                ) : (
                  <span className="font-tech text-[10px] text-[#938E82]">
                    {isTauriRuntime() ? "待认证" : "桌面端可用"}
                  </span>
                )}
              </div>
              <p className="text-[11px] leading-relaxed text-[#625E55]">
                {ghStatus?.note ??
                  "通过本机已登录的 gh CLI 自动拉取分支对应 PR 的 CI 检查、合并冲突与 Review 状态，直接驱动 Workflow 状态推导。"}
              </p>
            </div>
            <div className="rounded-xl border border-[#ECE7DC] bg-[#FAF9F5] p-3">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-[#1B1A18]">
                <Webhook className="h-3.5 w-3.5 text-[#C96442]" />
                团队云端 GitHub App Webhook（零噪音 4 事件）
              </div>
              <div className="font-tech truncate rounded bg-white px-2 py-1 text-[10.5px] text-[#1B1A18]">
                POST {getServerUrl()}/api/v1/integrations/github/webhook
              </div>
              <p className="mt-1 text-[10.5px] text-[#938E82]">
                支持 pull_request · check_run · pull_request_review · 显式 @rossy 评论触发
              </p>
            </div>
          </div>
        </div>

        {/* Conflict Advisories */}
        <div>
          <h3 className="font-editorial mb-3 text-base font-semibold text-[#1B1A18]">
            跨成员热点文件冲突预警（{snapshot.conflicts.length}）
          </h3>
          {snapshot.conflicts.length === 0 ? (
            <div className="rounded-xl border border-[#CFE3D8] bg-[#E9F3EE]/60 p-4 text-xs text-[#2D6A4F]">
              当前所有活跃 Worktree 未检测到重叠文件修改，可放心并行推进。
            </div>
          ) : (
            <div className="space-y-3">
              {snapshot.conflicts.map((c) => (
                <div
                  key={`${c.repoName}:${c.filePath}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[#E5DFD3] border-l-[3px] border-l-[#B83B3B] bg-white p-4 shadow-[0_1px_2px_rgba(27,26,24,0.04)]"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-[#FCECEC] px-2 py-0.5 text-[10.5px] font-semibold text-[#B83B3B]">
                        {c.severity === "high" ? "高危热点冲突" : "重叠修改预警"}
                      </span>
                      <span className="font-tech text-xs font-medium text-[#1B1A18]">
                        {c.repoName} / {c.filePath}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2 text-[11.5px] text-[#625E55]">
                      {c.participants.map((p) => (
                        <span
                          key={`${p.memberId}:${p.branch}`}
                          className="rounded-md bg-[#F2EFE7] px-2 py-0.5"
                        >
                          {memberName(p.memberId)} ·{" "}
                          <code className="font-tech text-[#1B1A18]">{p.branch}</code>（
                          {nodeTitle(p.nodeId)}）
                        </span>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRaiseConflictRequest(c)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#C96442] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#B55535]"
                  >
                    <Send className="h-3.5 w-3.5" />
                    发起协调 Request
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Active Worktree Cards */}
        <div>
          <h3 className="font-editorial mb-3 flex items-center gap-2 text-base font-semibold text-[#1B1A18]">
            <GitBranch className="h-4 w-4 text-[#625E55]" />
            全队活跃 Git Worktree 视图（{snapshot.worktrees.length}）
          </h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {snapshot.worktrees.map((wt) => {
              const ag = agentOf(wt.agentId);
              return (
                <div
                  key={`${wt.agentId}:${wt.repoName}:${wt.branch}`}
                  className="paper-card rounded-[14px] p-4"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-tech text-xs font-semibold text-[#1B1A18]">
                        {wt.branch}
                      </span>
                      <span className="text-[11px] text-[#938E82]">{wt.repoName}</span>
                    </div>
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          wt.testStatus === "passing"
                            ? "bg-[#2D6A4F]"
                            : wt.testStatus === "failing"
                              ? "bg-[#B83B3B]"
                              : "bg-[#938E82]"
                        }`}
                      />
                      <span
                        className={
                          wt.testStatus === "passing"
                            ? "text-[#2D6A4F]"
                            : wt.testStatus === "failing"
                              ? "text-[#B83B3B]"
                              : "text-[#625E55]"
                        }
                      >
                        {wt.testStatus === "passing"
                          ? "测试通过"
                          : wt.testStatus === "failing"
                            ? "测试失败"
                            : "待测试"}
                      </span>
                    </span>
                  </div>

                  <div className="mb-2.5 flex flex-wrap items-center gap-2 text-xs text-[#625E55]">
                    <span className="font-medium text-[#1B1A18]">
                      {memberName(wt.ownerMemberId)}
                    </span>
                    {ag && <AgentPill kind={ag.kind} name={ag.name} />}
                    <span className="text-[11px] text-[#938E82]">→ {nodeTitle(wt.nodeId)}</span>
                  </div>

                  {wt.githubPr && (
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-2 text-[11px]">
                      <div className="min-w-0">
                        <span className="font-tech font-semibold text-[#1B1A18]">
                          PR #{wt.githubPr.number}
                        </span>
                        <span className="ml-1.5 truncate text-[#625E55]">
                          {wt.githubPr.title}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span
                          className={`font-tech rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            wt.githubPr.ciStatus === "failing" ||
                            wt.githubPr.mergeable === "CONFLICTING"
                              ? "bg-[#FCECEC] text-[#B83B3B]"
                              : wt.githubPr.ciStatus === "passing"
                                ? "bg-[#E9F3EE] text-[#2D6A4F]"
                                : "bg-[#FBF1DF] text-[#A86411]"
                          }`}
                        >
                          CI {wt.githubPr.ciStatus}
                        </span>
                        {wt.githubPr.reviewDecision && (
                          <span className="font-tech rounded bg-white px-1.5 py-0.5 text-[10px] text-[#625E55]">
                            {wt.githubPr.reviewDecision}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {wt.latestCommit && (
                    <div className="font-tech mb-2.5 truncate rounded-lg bg-[#F2EFE7] px-2.5 py-1.5 text-[11px] text-[#625E55]">
                      {wt.latestCommit}
                    </div>
                  )}

                  <div>
                    <div className="mb-1.5 text-[10.5px] text-[#938E82]">
                      活跃改动路径（仅共享路径保护源码，共 {wt.changedFiles.length} 项）：
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {wt.changedFiles.map((f) => (
                        <code
                          key={f}
                          className="font-tech rounded border border-[#E5DFD3] bg-[#FAF9F5] px-1.5 py-0.5 text-[10.5px] text-[#625E55]"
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
        </div>
      </div>
    </div>
  );
}

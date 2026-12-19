import { Play, Square, Terminal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isTauriRuntime, nativeBridge, rossyApi } from "../api";
import type {
  AgentExecutionRun,
  DeviceSettingsV2,
  EnrichedWorkNode,
  ExecutionRunnerInfo,
  ProjectSnapshot,
} from "../types";
import { formatRelativeTime } from "../utils/workflow";
import { selectUpstreamHandoffArtifacts } from "../utils/handoff";

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Wave 2 Dual-Track Local Execution Loop:
 * - Engineering track: creates an isolated git worktree (`rossy/<slug>`) + runs headless CLI
 *   (`codex exec` / `claude -p`), streams logs live, reports worktree changes, and routes
 *   completion through Rossy's L2 Private Pre-Flight confirmation gate.
 * - Non-dev track: runs headless CLI in `~/.rossy/runs/<slug>` (no Git repo needed), uploads
 *   the resulting `deliverable.md` as a previewable node Artifact, and submits via Rossy's
 *   L3 autonomy gate.
 */
export function NodeExecutionSection({
  snapshot,
  node,
  currentMemberId,
  deviceSettings,
  onUpdateDeviceSettings,
  onRefresh,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  node: EnrichedWorkNode;
  currentMemberId: string;
  deviceSettings: DeviceSettingsV2;
  onUpdateDeviceSettings: (next: DeviceSettingsV2) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const isDev = node.track === "engineering";
  const [runners, setRunners] = useState<ExecutionRunnerInfo[]>([]);
  const [selectedRunner, setSelectedRunner] = useState<"auto" | "codex" | "claude" | "agy">(
    deviceSettings.preferredRunner || "auto",
  );
  const [repoInput, setRepoInput] = useState(deviceSettings.repoPath);
  const [customPrompt, setCustomPrompt] = useState("");
  const [showPromptBox, setShowPromptBox] = useState(false);
  const [starting, setStarting] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [liveLogs, setLiveLogs] = useState<Record<string, string>>({});
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const logFlushRef = useRef<Record<string, string>>({});
  const activeRunMetaRef = useRef<{
    runId: string;
    nodeId: string;
    mode: "engineering_worktree" | "general_task";
    agentId: string;
    threadVersion: number;
    openRequestId?: string;
  } | null>(null);

  useEffect(() => {
    setRepoInput(deviceSettings.repoPath);
  }, [deviceSettings.repoPath]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    void nativeBridge.detectExecutionRunners().then((list) => {
      if (active && list) setRunners(list);
    });
    return () => {
      active = false;
    };
  }, []);

  // Subscribe to live Tauri run logs and finish notifications
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlistenLog: (() => void) | null = null;
    let unlistenFin: (() => void) | null = null;

    void (async () => {
      unlistenLog = await nativeBridge.listenRunLog(({ runId, chunk }) => {
        if (disposed) return;
        const nextLog = ((logFlushRef.current[runId] ?? "") + chunk).slice(-8000);
        logFlushRef.current[runId] = nextLog;
        setLiveLogs((prev) => ({ ...prev, [runId]: nextLog }));
      });
      if (disposed) {
        unlistenLog?.();
        return;
      }

      unlistenFin = await nativeBridge.listenRunFinished((ev) => {
        if (disposed) return;
        const meta = activeRunMetaRef.current;
        if (!meta || meta.runId !== ev.runId) return;
        activeRunMetaRef.current = null;
        setActiveRunId(null);

        void (async () => {
          const finalLog = (logFlushRef.current[ev.runId] ?? "").slice(-8000);
          let uploadedArtifactId: string | undefined;

          try {
            // 1. Engineering: report live worktree snapshot back to Rossy Sync Server
            if (ev.ok && meta.mode === "engineering_worktree" && ev.branch && ev.worktreePath) {
              await rossyApi.reportWorktree({
                ownerMemberId: currentMemberId,
                agentId: meta.agentId,
                nodeId: meta.nodeId,
                repoName: ev.repoName || "local-repo",
                branch: ev.branch,
                worktreePath: ev.worktreePath,
                changedFiles: ev.changedFiles ?? [],
                latestCommit: ev.latestCommit || "",
                testStatus: "unknown",
              });
            }

            // 2. Non-Dev: upload produced deliverable.md as a previewable node Artifact
            if (ev.ok && meta.mode === "general_task" && ev.deliverableContent) {
              const titleSlug = node.title.slice(0, 24).replace(/[/\\:*?"<>|]/g, "-");
              const up = await rossyApi.addNodeArtifact(meta.nodeId, {
                mode: "file",
                title: `${titleSlug}-交付稿.md`,
                fileName: `${titleSlug}-deliverable.md`,
                mimeType: "text/markdown",
                contentBase64: utf8ToBase64(ev.deliverableContent),
                uploadedByMemberId: currentMemberId,
              });
              uploadedArtifactId = up.artifact?.id;
            }

            // 3. Route completion summary through Rossy's dual-track autonomy gate!
            let gateNotice = "";
            if (ev.ok) {
              const summaryText =
                ev.outputText?.trim() ||
                (meta.mode === "engineering_worktree"
                  ? `已在隔离分支 ${ev.branch ?? ""} 完成修改，涉及 ${(ev.changedFiles ?? []).length} 个文件。`
                  : "已生成交付文档并上传到节点附件。");
              const actionRes = await rossyApi.submitAgentAction({
                nodeId: meta.nodeId,
                agentId: meta.agentId,
                ownerMemberId: currentMemberId,
                actionType: "reply",
                ...(meta.openRequestId ? { inReplyToRequestId: meta.openRequestId } : {}),
                replyBody: summaryText,
                completionPercent: 100,
                marksNodeComplete: true,
                evidence:
                  meta.mode === "engineering_worktree"
                    ? [
                        `隔离分支：${ev.branch ?? "local"}`,
                        `改动文件：${(ev.changedFiles ?? []).length} 个`,
                      ]
                    : ["已自动生成并上传 deliverable.md 交付稿"],
                confidence: 0.92,
                questionsForOwner:
                  meta.mode === "engineering_worktree"
                    ? ["请核对本地分支改动，确认后对外发布完成汇报。"]
                    : [],
                riskFlags: [],
                baseThreadVersion: meta.threadVersion,
              });
              gateNotice =
                actionRes.status === "auto_published"
                  ? "，已自动发布完成汇报"
                  : "，已生成待确认草稿";
            }

            await rossyApi.updateAgentRun(ev.runId, {
              status: ev.ok ? "completed" : "failed",
              logTail: finalLog,
              ...(ev.branch ? { branch: ev.branch } : {}),
              ...(ev.worktreePath ? { worktreePath: ev.worktreePath } : {}),
              ...(uploadedArtifactId ? { artifactId: uploadedArtifactId } : {}),
              summary: ev.ok
                ? (ev.outputText?.slice(0, 240) || "执行完成")
                : undefined,
              error: ev.ok ? undefined : ev.error || `退出码 ${ev.exitCode ?? -1}`,
            });

            onToast(
              ev.ok
                ? `本机 Agent 执行完成${gateNotice}`
                : `本机 Agent 执行失败：${ev.error || "请展开日志查看"}`,
            );
            onRefresh();
          } catch (err) {
            onToast(err instanceof Error ? err.message : String(err));
            onRefresh();
          }
        })();
      });
    })();

    return () => {
      disposed = true;
      unlistenLog?.();
      unlistenFin?.();
    };
  }, [currentMemberId, node.title, onRefresh, onToast]);

  const nodeRuns = useMemo<AgentExecutionRun[]>(
    () => (snapshot.agentRuns ?? []).filter((r) => r.nodeId === node.id),
    [snapshot.agentRuns, node.id],
  );

  const installedCliRunners = runners.filter(
    (r) => (r.id === "codex" || r.id === "claude" || r.id === "agy") && r.installed,
  );

  const upstreamHandoffs = useMemo(
    () => selectUpstreamHandoffArtifacts(snapshot, node, currentMemberId),
    [snapshot, node, currentMemberId],
  );

  const defaultPrompt = useMemo(() => {
    const openReqs = snapshot.threadItems
      .filter(
        (ti) =>
          ti.nodeId === node.id &&
          ti.kind === "request" &&
          ti.request?.status !== "resolved",
      )
      .map((ti) => `- ${ti.body}`)
      .join("\n");
    const handoffLines = upstreamHandoffs
      .map((h) => {
        const head = `- ${h.artifact.title}（v${h.version}，来自 ${h.sourceNode.title}，artifactId=${h.artifact.id}）`;
        const body = h.artifact.previewText
          ? `\n  正文摘录：\n${h.artifact.previewText.slice(0, 3000)}`
          : h.artifact.summary
            ? `\n  摘要：${h.artifact.summary}`
            : "";
        return `${head}${body}`;
      })
      .join("\n");
    return [
      `任务节点：${node.title}`,
      node.description && node.description !== node.title
        ? `背景说明：${node.description}`
        : "",
      handoffLines ? `上游交接文档（已自动带入上下文）：\n${handoffLines}` : "",
      openReqs ? `待处理请求：\n${openReqs}` : "",
      isDev
        ? "请在当前隔离分支中完成代码实现与必要验证，完成后给出简明改动摘要。"
        : "请完成分析并输出结构清晰的中文交付文档（deliverable.md），最后给出要点摘要。",
    ]
      .filter(Boolean)
      .join("\n\n");
  }, [isDev, node.description, node.id, node.title, snapshot.threadItems, upstreamHandoffs]);

  async function handleStartRun() {
    if (!isTauriRuntime()) {
      onToast("本机执行闭环需要在 Rossy 桌面端中运行");
      return;
    }
    if (isDev && !repoInput.trim()) {
      onToast("研发节点需要先填写本机 Git 仓库绝对路径");
      return;
    }
    const myAgent = snapshot.agents.find(
      (a) => a.ownerMemberId === currentMemberId && !a.revokedAt,
    );
    const mode = isDev ? "engineering_worktree" : "general_task";
    const prompt = (customPrompt.trim() || defaultPrompt).trim();

    if (isDev && repoInput.trim() !== deviceSettings.repoPath) {
      onUpdateDeviceSettings({ ...deviceSettings, repoPath: repoInput.trim() });
    }

    setStarting(true);
    try {
      const created = await rossyApi.createAgentRun(node.id, {
        memberId: currentMemberId,
        ...(myAgent ? { agentId: myAgent.id } : {}),
        agentKind:
          selectedRunner === "claude"
            ? "claude_code"
            : selectedRunner === "codex"
              ? "codex"
              : selectedRunner === "agy"
                ? "antigravity"
                : (myAgent?.kind ?? "codex"),
        mode,
        prompt,
        ...(isDev ? { repoPath: repoInput.trim() } : {}),
      });

      const openReq = snapshot.threadItems.find(
        (ti) =>
          ti.nodeId === node.id &&
          ti.kind === "request" &&
          ti.request &&
          ti.request.status !== "resolved",
      );

      const started = await nativeBridge.startAgentExecution({
        runId: created.run.id,
        mode,
        runner: selectedRunner,
        prompt,
        ...(isDev ? { repoPath: repoInput.trim() } : {}),
        nodeSlug: node.id,
      });

      if (!started) {
        throw new Error("无法调用本机执行引擎");
      }

      activeRunMetaRef.current = {
        runId: created.run.id,
        nodeId: node.id,
        mode,
        agentId: myAgent?.id ?? `local_${currentMemberId}`,
        threadVersion: node.threadVersion,
        ...(openReq?.request ? { openRequestId: openReq.request.requestId } : {}),
      };
      setActiveRunId(created.run.id);
      setExpandedRunId(created.run.id);

      await rossyApi.updateAgentRun(created.run.id, {
        status: "running",
        runnerCli: started.runner,
        ...(started.branch ? { branch: started.branch } : {}),
        ...(started.worktreePath ? { worktreePath: started.worktreePath } : {}),
      });

      onToast(
        isDev
          ? `已创建隔离分支 ${started.branch ?? ""} 并拉起 ${started.runner}`
          : `已拉起 ${started.runner} 生成交付稿`,
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  }

  async function handleCancelRun(runId: string) {
    try {
      await nativeBridge.cancelAgentExecution(runId);
      await rossyApi.updateAgentRun(runId, {
        status: "cancelled",
        logTail: (logFlushRef.current[runId] ?? "").slice(-8000),
      });
      if (activeRunId === runId) {
        activeRunMetaRef.current = null;
        setActiveRunId(null);
      }
      onToast("已停止本地执行");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  }

  const statusText: Record<AgentExecutionRun["status"], string> = {
    queued: "排队中",
    running: "执行中",
    completed: "已完成",
    failed: "失败",
    cancelled: "已停止",
  };

  if (!isTauriRuntime() && nodeRuns.length === 0) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-tag bg-sunken/70 px-3 py-2 text-caption text-ink-2">
        <span className="inline-flex items-center gap-1.5">
          <Terminal className="h-3.5 w-3.5 text-ink-3" />
          本机 CLI 执行与 Git Worktree 仅在 Rossy 桌面端可用
        </span>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-card border border-rule bg-surface p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Terminal className="h-3.5 w-3.5 text-ink-2" />
          <span className="text-body font-medium text-ink">本机 Agent 执行</span>
        </div>
        <span className="text-caption text-ink-3">
          {isDev ? "自动开隔离分支 → 草稿待确认" : "无仓库生成交付稿 → 自动同步"}
        </span>
      </div>

      {!isTauriRuntime() ? (
        <div className="rounded-tag bg-paper px-3 py-2 text-caption text-ink-2">
          本机拉起 CLI 与 Git Worktree 需要在 Rossy 桌面端中操作。
        </div>
      ) : (
        <div className="space-y-2.5 text-caption">
          {isDev && (
            <div>
              <label className="mb-1 block text-ink-2">本机 Git 仓库路径</label>
              <input
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="/Users/you/code/your-repo"
                className="w-full rounded-tag border border-rule bg-paper px-2.5 py-1 font-mono text-caption text-ink outline-none focus:border-ink focus:bg-surface"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-ink-2">执行引擎</span>
              <select
                value={selectedRunner}
                onChange={(e) =>
                  setSelectedRunner(e.target.value as "auto" | "codex" | "claude" | "agy")
                }
                aria-label="选择本地执行引擎"
                className="rounded-tag border border-rule bg-surface px-2 py-1 text-caption text-ink outline-none focus:border-ink"
              >
                <option value="auto">
                  自动检测（{installedCliRunners.map((r) => r.id).join(" / ") || "未检测到 CLI"}）
                </option>
                <option value="agy">Antigravity CLI (agy -p)</option>
                <option value="codex">Codex CLI (codex exec)</option>
                <option value="claude">Claude Code (claude -p)</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => setShowPromptBox((v) => !v)}
              className="text-ink-2 hover:text-ink"
            >
              {showPromptBox ? "收起指令" : "编辑执行指令"}
            </button>
          </div>

          {showPromptBox && (
            <textarea
              value={customPrompt || defaultPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              rows={4}
              className="w-full resize-none rounded-tag border border-rule bg-paper px-2.5 py-1.5 text-caption text-ink outline-none focus:border-ink focus:bg-surface"
            />
          )}

          <div className="flex items-center gap-2">
            {activeRunId ? (
              <button
                type="button"
                onClick={() => void handleCancelRun(activeRunId)}
                className="inline-flex items-center gap-1.5 rounded-btn border border-collide/40 bg-surface px-3 py-1 text-body font-medium text-collide hover:bg-collide-soft"
              >
                <Square className="h-3.5 w-3.5" />
                停止执行
              </button>
            ) : (
              <button
                type="button"
                disabled={starting || installedCliRunners.length === 0}
                onClick={() => void handleStartRun()}
                title={
                  installedCliRunners.length === 0
                    ? "请先在本机安装 agy / codex / claude CLI"
                    : "立即拉起本机 Agent 执行本节点"
                }
                className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-45"
              >
                <Play className="h-3.5 w-3.5" />
                {starting ? "正在启动…" : "交给我的 Agent 执行"}
              </button>
            )}
            {installedCliRunners.length === 0 && (
              <span className="text-ink-3">未检测到 agy / codex / claude CLI</span>
            )}
          </div>
        </div>
      )}

      {/* Recent execution runs for this node */}
      {nodeRuns.length > 0 && (
        <div className="space-y-2 border-t border-rule pt-2.5">
          <div className="text-caption font-medium text-ink-2">
            执行会话（{nodeRuns.length}）
          </div>
          {nodeRuns.slice(0, 4).map((run) => {
            const logText = liveLogs[run.id] || run.logTail;
            const expanded = expandedRunId === run.id || run.status === "running";
            return (
              <div
                key={run.id}
                className="rounded-tag border border-rule bg-paper p-2.5 text-caption"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        run.status === "completed"
                          ? "bg-done"
                          : run.status === "failed"
                            ? "bg-collide"
                            : run.status === "running"
                              ? "bg-wait"
                              : "bg-rule-strong"
                      }`}
                    />
                    <span className="font-medium text-ink">
                      {run.runnerCli || run.agentKind} · {statusText[run.status]}
                    </span>
                    {run.branch && (
                      <code className="truncate rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-ink-2">
                        {run.branch}
                      </code>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-ink-3">
                    <span>{formatRelativeTime(run.startedAt)}</span>
                    {logText && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedRunId((prev) => (prev === run.id ? null : run.id))
                        }
                        className="text-ink-2 hover:text-ink"
                      >
                        {expanded ? "收起日志" : "查看日志"}
                      </button>
                    )}
                  </div>
                </div>
                {run.summary && (
                  <p className="mt-1 line-clamp-2 text-ink-2">{run.summary}</p>
                )}
                {run.error && (
                  <p className="mt-1 text-collide">{run.error}</p>
                )}
                {expanded && logText && (
                  <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-tag border border-rule bg-sunken p-2 font-mono text-caption text-ink">
                    {logText}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

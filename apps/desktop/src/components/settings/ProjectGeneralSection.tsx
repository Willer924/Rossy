import { GitBranch, Lock, RefreshCw, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type { DeletedWorkNodeSummary, GraphMetricsSummary, ProjectTrack } from "../../types";
import { formatRelativeTime } from "../../utils/workflow";
import { SETTINGS_INPUT_CLS, type SettingsSharedContext } from "./types";

export function ProjectGeneralSection({ ctx }: { ctx: SettingsSharedContext }) {
  const { t } = useI18n();
  const { snapshot, isProjectAdmin, onRefresh, onToast } = ctx;

  const [projName, setProjName] = useState("");
  const [projDesc, setProjDesc] = useState("");
  const [projTrack, setProjTrack] = useState<ProjectTrack>("engineering");
  const [projMaxHops, setProjMaxHops] = useState(2);
  const [projAutoGraph, setProjAutoGraph] = useState(true);
  const [repoUrlsText, setRepoUrlsText] = useState("");
  const [savingProject, setSavingProject] = useState(false);

  const [deletedNodes, setDeletedNodes] = useState<DeletedWorkNodeSummary[]>([]);
  const [restoringNodeId, setRestoringNodeId] = useState<string | null>(null);
  const [graphMetrics, setGraphMetrics] = useState<GraphMetricsSummary | null>(null);
  const [loadingMetrics, setLoadingMetrics] = useState(false);

  useEffect(() => {
    if (!snapshot) return;
    setProjName(snapshot.project.name);
    setProjDesc(snapshot.project.description);
    setProjTrack(snapshot.project.defaultTrack);
    setProjMaxHops(snapshot.project.maxAutoHops);
    setProjAutoGraph(snapshot.project.autoGraphFromBlockingRequest ?? true);
    setRepoUrlsText((snapshot.project.repoUrls ?? []).join("\n"));
  }, [
    snapshot?.project.id,
    snapshot?.project.name,
    snapshot?.project.description,
    snapshot?.project.defaultTrack,
    snapshot?.project.maxAutoHops,
    snapshot?.project.autoGraphFromBlockingRequest,
    snapshot?.project.repoUrls,
  ]);

  const loadDeletedNodes = useCallback(async () => {
    if (!snapshot) return;
    try {
      const res = await rossyApi.listDeletedNodes(snapshot.project.id);
      setDeletedNodes(res.nodes);
    } catch {
      setDeletedNodes([]);
    }
  }, [snapshot?.project.id]);

  const loadGraphMetrics = useCallback(async () => {
    if (!snapshot || !isProjectAdmin) {
      setGraphMetrics(null);
      return;
    }
    setLoadingMetrics(true);
    try {
      const res = await rossyApi.getGraphMetrics(snapshot.project.id, 28);
      setGraphMetrics(res);
    } catch {
      setGraphMetrics(null);
    } finally {
      setLoadingMetrics(false);
    }
  }, [snapshot?.project.id, isProjectAdmin]);

  useEffect(() => {
    void loadDeletedNodes();
    if (isProjectAdmin) void loadGraphMetrics();
  }, [loadDeletedNodes, loadGraphMetrics, isProjectAdmin]);

  if (!snapshot) {
    return (
      <div className="rounded-card border border-rule bg-surface p-5 text-body text-ink-2">
        {t("请先连接服务器并选择一个项目。", "Connect to a server and select a project first.")}
      </div>
    );
  }

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;

  async function handleSaveProject() {
    if (!snapshot || !projName.trim()) {
      onToast(t("项目名称不能为空", "Project name cannot be empty"));
      return;
    }
    setSavingProject(true);
    try {
      const repoUrls = repoUrlsText
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await rossyApi.updateProjectSettings(snapshot.project.id, {
        name: projName.trim(),
        description: projDesc.trim(),
        defaultTrack: projTrack,
        maxAutoHops: projMaxHops,
        autoGraphFromBlockingRequest: projAutoGraph,
        repoUrls,
      });
      onToast(t("项目设置已保存", "Project settings saved"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingProject(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Project Basics & Automation */}
      <section className="space-y-4 rounded-card border border-rule bg-surface p-5">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-section font-semibold text-ink">
            {t("项目基础配置与图谱自动化", "Project Basics & Graph Automation")}
          </h4>
          {!isProjectAdmin && (
            <span className="inline-flex items-center gap-1 text-caption text-ink-3">
              <Lock className="h-3.5 w-3.5" />
              {t("仅项目管理员可修改", "Project admin only")}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 text-caption sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-ink-2">{t("项目名称", "Project Name")}</label>
            <input
              disabled={!isProjectAdmin}
              value={projName}
              onChange={(e) => setProjName(e.target.value)}
              className={SETTINGS_INPUT_CLS}
            />
          </div>
          <div>
            <label className="mb-1 block text-ink-2">
              {t("新建节点默认轨道", "Default Node Track")}
            </label>
            <select
              disabled={!isProjectAdmin}
              value={projTrack}
              onChange={(e) => setProjTrack(e.target.value as ProjectTrack)}
              className={SETTINGS_INPUT_CLS}
            >
              <option value="engineering">{t("研发（关联分支与 PR）", "Engineering")}</option>
              <option value="general">{t("非研发（文档 / 运营 / 设计）", "General")}</option>
            </select>
          </div>
        </div>

        <div className="text-caption">
          <label className="mb-1 block text-ink-2">{t("项目说明", "Description")}</label>
          <input
            disabled={!isProjectAdmin}
            value={projDesc}
            onChange={(e) => setProjDesc(e.target.value)}
            className={SETTINGS_INPUT_CLS}
          />
        </div>

        <div className="text-caption">
          <label className="mb-1 flex items-center gap-1.5 text-ink-2">
            <GitBranch className="h-3.5 w-3.5" />
            {t("关联代码仓库地址（每行一个，用于 GitHub PR 自动归属匹配）", "Linked Repository URLs (one per line)")}
          </label>
          <textarea
            rows={2}
            disabled={!isProjectAdmin}
            value={repoUrlsText}
            onChange={(e) => setRepoUrlsText(e.target.value)}
            placeholder="https://github.com/org/repo"
            className={`${SETTINGS_INPUT_CLS} font-mono`}
          />
        </div>

        <div className="border-t border-rule pt-3 text-caption">
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <div>
              <div className="font-medium text-ink">
                {t("跨人阻塞请求自动连线", "Auto-link Cross-Member Blocking Requests")}
              </div>
              <div className="text-ink-3">
                {t(
                  "成员发起跨人阻塞请求时，自动把对方对应节点连成前置依赖（或为无节点方补齐待认领前置卡）",
                  "Automatically links blocking requests into upstream DAG dependencies",
                )}
              </div>
            </div>
            <input
              type="checkbox"
              disabled={!isProjectAdmin}
              checked={projAutoGraph}
              onChange={(e) => setProjAutoGraph(e.target.checked)}
              className="h-4 w-4 shrink-0 accent-ink"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 text-caption">
          <label className="flex items-center gap-2 text-ink-2">
            <span>{t("Agent 自动接力上限（防无限互发）", "Max Agent Auto-Relay Hops")}</span>
            <input
              type="number"
              min={0}
              max={5}
              disabled={!isProjectAdmin}
              value={projMaxHops}
              onChange={(e) => setProjMaxHops(Number(e.target.value) || 0)}
              className="w-16 rounded-tag border border-rule bg-surface px-2 py-1 text-ink disabled:bg-sunken"
            />
          </label>
          {isProjectAdmin && (
            <button
              type="button"
              disabled={savingProject}
              onClick={() => void handleSaveProject()}
              className="rounded-btn bg-ink px-4 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {savingProject ? t("保存中…", "Saving…") : t("保存项目设置", "Save Project")}
            </button>
          )}
        </div>
      </section>

      {/* Admin-only Graph Auto-Building Metrics (28 days) */}
      {isProjectAdmin && (
        <section
          className="space-y-3 rounded-card border border-rule bg-surface p-5"
          data-testid="graph-metrics-card"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h4 className="text-section font-semibold text-ink">
                {t("建图效果（近 28 天）", "Auto-Graph Metrics (Last 28 Days)")}
              </h4>
              <p className="text-caption text-ink-3">
                {t(
                  "统计 Agent 建图提案采纳率、跨轨自动连线占比与误连线反馈",
                  "Proposal acceptance rate, automated edge share & flagged links",
                )}
              </p>
            </div>
            <button
              type="button"
              disabled={loadingMetrics}
              onClick={() => void loadGraphMetrics()}
              className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
            >
              <RefreshCw className="h-3 w-3" />
              {loadingMetrics ? t("刷新中…", "Loading…") : t("刷新", "Refresh")}
            </button>
          </div>

          {graphMetrics ? (
            (() => {
              const totals = Object.values(graphMetrics.bySource).reduce(
                (acc, row) => ({
                  proposed: acc.proposed + row.proposedOps,
                  applied: acc.applied + row.appliedOps,
                  unedited: acc.unedited + row.appliedUnedited,
                  rejected: acc.rejected + row.rejectedOps,
                  reverted: acc.reverted + row.revertedOps,
                  flagged: acc.flagged + (row.flaggedWrong ?? 0),
                }),
                { proposed: 0, applied: 0, unedited: 0, rejected: 0, reverted: 0, flagged: 0 },
              );
              const acceptPct =
                totals.proposed > 0 ? Math.round((totals.applied / totals.proposed) * 100) : 0;
              const uneditedPct =
                totals.applied > 0 ? Math.round((totals.unedited / totals.applied) * 100) : 0;
              const crossTrackTotal =
                graphMetrics.crossTrackEdges.blocks + graphMetrics.crossTrackEdges.related;
              const flaggedCount = Math.max(totals.flagged, graphMetrics.recentFlaggedWrong.length);
              return (
                <>
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div className="rounded-tag border border-rule bg-paper p-3">
                      <div className="text-caption text-ink-3">提案采纳率</div>
                      <div className="mt-1 font-mono text-title font-semibold text-ink">
                        {acceptPct}%
                      </div>
                      <div className="mt-0.5 text-caption text-ink-3">
                        共 {totals.proposed} 项 · 原样落图 {uneditedPct}%
                      </div>
                    </div>
                    <div className="rounded-tag border border-rule bg-paper p-3">
                      <div className="text-caption text-ink-3">自动建图占比</div>
                      <div className="mt-1 font-mono text-title font-semibold text-ink">
                        {Math.round(graphMetrics.autoShareOfNewEdges * 100)}%
                      </div>
                      <div className="mt-0.5 text-caption text-ink-3">
                        节点 {Math.round(graphMetrics.autoShareOfNewNodes * 100)}% · 连线{" "}
                        {Math.round(graphMetrics.autoShareOfNewEdges * 100)}%
                      </div>
                    </div>
                    <div className="rounded-tag border border-rule bg-paper p-3">
                      <div className="text-caption text-ink-3">跨轨连线 / 认领</div>
                      <div className="mt-1 font-mono text-title font-semibold text-ink">
                        {crossTrackTotal}
                      </div>
                      <div className="mt-0.5 text-caption text-ink-3">
                        认领 {graphMetrics.pendingOwner.claimed} / 婉拒{" "}
                        {graphMetrics.pendingOwner.declined}
                      </div>
                    </div>
                    <div className="rounded-tag border border-rule bg-paper p-3">
                      <div className="text-caption text-ink-3">误连线反馈</div>
                      <div className="mt-1 font-mono text-title font-semibold text-ink">
                        {flaggedCount}
                      </div>
                      <div className="mt-0.5 text-caption text-ink-3">
                        已撤回 {totals.reverted} 项 · 拒绝 {totals.rejected} 项
                      </div>
                    </div>
                  </div>

                  {graphMetrics.recentFlaggedWrong.length > 0 && (
                    <div className="space-y-1.5 border-t border-rule pt-3">
                      <div className="text-caption font-medium text-ink-2">
                        近期被标记为不准确的连线
                      </div>
                      <div className="divide-y divide-rule rounded-tag border border-rule bg-paper text-caption">
                        {graphMetrics.recentFlaggedWrong.slice(0, 6).map((fe) => {
                          const fromTitle =
                            (fe.depNodeId &&
                              snapshot.nodes.find((n) => n.id === fe.depNodeId)?.title) ||
                            fe.depNodeId ||
                            "前置节点";
                          const toTitle =
                            (fe.nodeId &&
                              snapshot.nodes.find((n) => n.id === fe.nodeId)?.title) ||
                            fe.nodeId ||
                            "目标节点";
                          return (
                            <div
                              key={fe.id}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
                            >
                              <span className="text-ink">
                                {fromTitle} → {toTitle}
                                {fe.reason ? `（${fe.reason}）` : ""}
                              </span>
                              <span className="text-ink-3">
                                {formatRelativeTime(fe.createdAt)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              );
            })()
          ) : (
            <div className="text-caption text-ink-3">
              {loadingMetrics ? "正在读取指标…" : "暂无建图指标记录"}
            </div>
          )}
        </section>
      )}

      {/* Recently Deleted Nodes (Soft-delete Recovery) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="text-section font-semibold text-ink">
            {t(`最近删除的节点（${deletedNodes.length}）`, `Recently Deleted Nodes (${deletedNodes.length})`)}
          </h4>
          <span className="text-caption text-ink-3">
            {t("恢复后自动接回原上下游依赖与子项", "Restoring reconnects upstream/downstream dependencies")}
          </span>
        </div>
        {deletedNodes.length === 0 ? (
          <div className="rounded-card border border-rule bg-surface px-4 py-4 text-caption text-ink-3">
            {t("暂无已删除节点", "No recently deleted nodes")}
          </div>
        ) : (
          <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
            {deletedNodes.map((dn) => (
              <div
                key={dn.id}
                className="flex items-center justify-between gap-3 px-4 py-3 text-body"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-ink">{dn.title}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-caption text-ink-3">
                    <span>{dn.priority}</span>
                    <span>{dn.track === "engineering" ? "研发" : "非研发"}</span>
                    <span>删除于 {formatRelativeTime(dn.deletedAt)}</span>
                    {dn.deletedByMemberId && <span>操作人 {memberName(dn.deletedByMemberId)}</span>}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={restoringNodeId === dn.id}
                  onClick={async () => {
                    setRestoringNodeId(dn.id);
                    try {
                      await rossyApi.restoreNode(dn.id);
                      onToast(`已恢复节点 ${dn.title}`);
                      await loadDeletedNodes();
                      onRefresh();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : String(err));
                    } finally {
                      setRestoringNodeId(null);
                    }
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {restoringNodeId === dn.id ? "恢复中…" : "恢复"}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

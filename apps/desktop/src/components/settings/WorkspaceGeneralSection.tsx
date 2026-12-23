import { Archive, Building2, Download, Lock, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import {
  buildAgentsMdFromLore,
  buildEfficiencyCsv,
  buildProjectSnapshotJson,
  downloadTextFile,
} from "../../utils/exportFiles";
import { SETTINGS_INPUT_CLS, type SettingsSharedContext } from "./types";

export function WorkspaceGeneralSection({ ctx }: { ctx: SettingsSharedContext }) {
  const { t } = useI18n();
  const {
    snapshot,
    allProjects,
    currentMemberId,
    isWorkspaceAdmin,
    wsOverview,
    onReloadWorkspace,
    onRefresh,
    onToast,
    onConfirm,
    onProjectsChanged,
  } = ctx;

  const workspace = wsOverview?.workspace ?? snapshot?.workspace ?? null;
  const [wsName, setWsName] = useState(workspace?.name ?? "");
  const [wsDesc, setWsDesc] = useState(workspace?.description ?? "");
  const [savingWs, setSavingWs] = useState(false);
  const [busyProjectId, setBusyProjectId] = useState<string | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);

  useEffect(() => {
    setWsName(workspace?.name ?? "");
    setWsDesc(workspace?.description ?? "");
  }, [workspace?.id, workspace?.name, workspace?.description]);

  async function handleSaveWorkspace() {
    if (!wsName.trim()) {
      onToast(t("工作空间名称不能为空", "Workspace name cannot be empty"));
      return;
    }
    setSavingWs(true);
    try {
      await rossyApi.updateWorkspaceSettings({
        name: wsName.trim(),
        description: wsDesc.trim(),
      });
      onToast(t("工作空间信息已保存", "Workspace details updated"));
      await onReloadWorkspace();
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingWs(false);
    }
  }

  async function handleExportEfficiencyCsv() {
    if (!snapshot) return;
    setExportingCsv(true);
    try {
      const { metrics } = await rossyApi.getProjectEfficiencyMetrics(snapshot.project.id, 30);
      const csv = buildEfficiencyCsv(metrics);
      downloadTextFile(
        `rossy-efficiency-${snapshot.project.id}.csv`,
        csv,
        "text/csv;charset=utf-8",
      );
      onToast(t("已导出近 30 天协作效能 CSV 报表", "Exported 30d efficiency CSV"));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingCsv(false);
    }
  }

  const activeCount = allProjects.filter((p) => !p.archivedAt).length;

  return (
    <div className="space-y-6">
      {/* Workspace Profile */}
      <section className="space-y-4 rounded-card border border-rule bg-surface p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Building2 className="h-4 w-4 text-ink-2" />
            <div>
              <h4 className="text-section font-semibold text-ink">
                {t("工作空间基本信息", "Workspace Profile")}
              </h4>
              <p className="text-caption text-ink-3">
                {workspace
                  ? `Slug: ${workspace.slug} · ID: ${workspace.id}`
                  : t("离线或尚未加载空间元数据", "Workspace metadata unavailable")}
              </p>
            </div>
          </div>
          {!isWorkspaceAdmin && (
            <span className="inline-flex items-center gap-1 text-caption text-ink-3">
              <Lock className="h-3.5 w-3.5" />
              {t("仅工作空间管理员可修改", "Workspace admin only")}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 text-caption sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-ink-2">{t("工作空间名称", "Workspace Name")}</label>
            <input
              disabled={!isWorkspaceAdmin}
              value={wsName}
              onChange={(e) => setWsName(e.target.value)}
              className={SETTINGS_INPUT_CLS}
            />
          </div>
          <div>
            <label className="mb-1 block text-ink-2">{t("空间说明", "Description")}</label>
            <input
              disabled={!isWorkspaceAdmin}
              value={wsDesc}
              onChange={(e) => setWsDesc(e.target.value)}
              placeholder={t("团队协作空间简介", "Team workspace summary")}
              className={SETTINGS_INPUT_CLS}
            />
          </div>
        </div>

        {isWorkspaceAdmin && (
          <div className="flex justify-end">
            <button
              type="button"
              disabled={savingWs}
              onClick={() => void handleSaveWorkspace()}
              className="rounded-btn bg-ink px-4 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {savingWs ? t("保存中…", "Saving…") : t("保存空间信息", "Save Workspace")}
            </button>
          </div>
        )}
      </section>

      {/* Workspace Projects Archive / Restore / Delete Management */}
      <section
        data-testid="workspace-projects-lifecycle-section"
        className="space-y-3 rounded-card border border-rule bg-surface p-5"
      >
        <div>
          <div className="flex items-center gap-2">
            <Archive className="h-4 w-4 text-accent" />
            <h4 className="text-section font-semibold text-ink">
              {t("空间项目管理（隐藏与删除）", "Project Lifecycle (Archive & Delete)")}
            </h4>
          </div>
          <p className="mt-1 text-caption text-ink-3">
            {t(
              "已隐藏的项目不会出现在左侧项目列表中，可随时在此恢复显示或彻底删除。空间内至少保留 1 个活跃项目。",
              "Hidden projects stay out of the sidebar and can be restored or deleted here. At least 1 active project must remain.",
            )}
          </p>
        </div>

        {allProjects.length > 0 ? (
          <div className="divide-y divide-rule rounded-tag border border-rule bg-paper text-caption">
            {allProjects.map((proj) => {
              const isArchived = Boolean(proj.archivedAt);
              const isCurrent = snapshot?.project.id === proj.id;
              const canMutateThis =
                isWorkspaceAdmin || Boolean(proj.adminMemberIds?.includes(currentMemberId));
              const canHideOrDelete = isArchived || activeCount > 1;
              const isBusy = busyProjectId === proj.id;
              return (
                <div
                  key={proj.id}
                  className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-body font-medium ${
                          isArchived ? "text-ink-3" : "text-ink"
                        }`}
                      >
                        {proj.name}
                      </span>
                      {isCurrent && !isArchived && (
                        <span className="rounded-tag bg-accent-soft px-1.5 py-0.5 text-accent">
                          当前项目
                        </span>
                      )}
                      {isArchived ? (
                        <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-ink-3">
                          已隐藏
                        </span>
                      ) : (
                        <span className="rounded-tag bg-done-soft/60 px-1.5 py-0.5 text-done">
                          活跃
                        </span>
                      )}
                    </div>
                    {proj.description && (
                      <div className="mt-0.5 truncate text-ink-3">{proj.description}</div>
                    )}
                  </div>

                  {canMutateThis && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      {isArchived ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            setBusyProjectId(proj.id);
                            try {
                              await rossyApi.archiveProject(proj.id, false);
                              onToast(`已恢复显示项目 ${proj.name}`);
                              await onReloadWorkspace();
                              onProjectsChanged?.();
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : String(err));
                            } finally {
                              setBusyProjectId(null);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-ink hover:bg-sunken disabled:opacity-50"
                        >
                          <RotateCcw className="h-3 w-3" />
                          恢复显示
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy || !canHideOrDelete}
                          title={
                            canHideOrDelete
                              ? "从侧边栏隐藏该项目（可随时恢复）"
                              : "至少需要保留 1 个活跃项目"
                          }
                          onClick={async () => {
                            setBusyProjectId(proj.id);
                            try {
                              await rossyApi.archiveProject(proj.id, true);
                              onToast(`已隐藏项目 ${proj.name}`);
                              await onReloadWorkspace();
                              onProjectsChanged?.(proj.id);
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : String(err));
                            } finally {
                              setBusyProjectId(null);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-40"
                        >
                          <Archive className="h-3 w-3" />
                          隐藏
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isBusy || !canHideOrDelete}
                        title={
                          canHideOrDelete
                            ? "永久删除该项目及所有节点和文档"
                            : "至少需要保留 1 个活跃项目"
                        }
                        onClick={() =>
                          onConfirm({
                            title: `彻底删除项目 ${proj.name}？`,
                            description:
                              "将永久删除该项目下的全部节点、交接文档与建图记录，且无法恢复。",
                            confirmLabel: "彻底删除",
                            danger: true,
                            run: async () => {
                              await rossyApi.deleteProject(proj.id);
                              onToast(`已彻底删除项目 ${proj.name}`);
                              await onReloadWorkspace();
                              onProjectsChanged?.(proj.id);
                            },
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-btn border border-collide/30 bg-surface px-2.5 py-1 font-medium text-collide hover:bg-collide-soft/50 disabled:opacity-40"
                      >
                        <Trash2 className="h-3 w-3" />
                        彻底删除
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-tag border border-dashed border-rule px-4 py-3 text-caption text-ink-3">
            暂无项目数据
          </div>
        )}
      </section>

      {/* Data Export Center */}
      {snapshot && (
        <section className="space-y-3 rounded-card border border-rule bg-surface p-5 text-caption">
          <div>
            <h4 className="text-section font-semibold text-ink">
              {t("数据导出与离线备份", "Data Export & Backups")}
            </h4>
            <p className="text-ink-3">
              {t(
                `导出当前项目（${snapshot.project.name}）的结构化数据用于归档、审计或迁移（不包含私密令牌）`,
                `Export structured project data for ${snapshot.project.name} (tokens excluded)`,
              )}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                const json = buildProjectSnapshotJson(snapshot);
                downloadTextFile(
                  `rossy-snapshot-${snapshot.project.id}.json`,
                  json,
                  "application/json;charset=utf-8",
                );
                onToast(t("已导出项目完整快照 JSON", "Exported project JSON snapshot"));
              }}
              className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-paper px-3 py-1.5 font-medium text-ink hover:bg-sunken"
            >
              <Download className="h-3.5 w-3.5" />
              {t("导出项目快照 (JSON)", "Project Snapshot (JSON)")}
            </button>
            <button
              type="button"
              onClick={() => {
                const md = buildAgentsMdFromLore(snapshot.project.name, snapshot.projectLore ?? []);
                downloadTextFile(
                  `rossy-lore-${snapshot.project.id}.md`,
                  md,
                  "text/markdown;charset=utf-8",
                );
                onToast(t("已导出团队记忆 Markdown", "Exported Team Lore Markdown"));
              }}
              className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-paper px-3 py-1.5 font-medium text-ink hover:bg-sunken"
            >
              <Download className="h-3.5 w-3.5" />
              {t("导出团队记忆 (Markdown)", "Team Lore (Markdown)")}
            </button>
            <button
              type="button"
              disabled={exportingCsv}
              onClick={() => void handleExportEfficiencyCsv()}
              className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-paper px-3 py-1.5 font-medium text-ink hover:bg-sunken disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {exportingCsv
                ? t("生成报表中…", "Exporting…")
                : t("导出 30 天效能报表 (CSV)", "Efficiency Report (CSV)")}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

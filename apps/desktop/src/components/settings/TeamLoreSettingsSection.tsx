import {
  Archive,
  BookOpen,
  Download,
  FileCode2,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type { ProjectLoreCategory, ProjectLoreEntry } from "../../types";
import {
  buildAgentsMdFromLore,
  buildCursorMdcFromLore,
  downloadTextFile,
} from "../../utils/exportFiles";
import { resolveProjectCollabPolicy, SETTINGS_INPUT_CLS, type SettingsSharedContext } from "./types";

const CATEGORY_META: Record<
  ProjectLoreCategory,
  { zh: string; en: string; badgeClass: string }
> = {
  architecture: {
    zh: "架构决策",
    en: "Architecture",
    badgeClass: "bg-accent-soft text-accent border-rule",
  },
  convention: {
    zh: "团队规范",
    en: "Convention",
    badgeClass: "bg-sunken text-ink-2 border-rule",
  },
  decision: {
    zh: "业务共识",
    en: "Decision",
    badgeClass: "bg-done-soft text-done border-rule",
  },
  pitfall: {
    zh: "避坑红线",
    en: "Pitfall",
    badgeClass: "bg-wait-soft text-wait border-rule",
  },
};

export function TeamLoreSettingsSection({ ctx }: { ctx: SettingsSharedContext }) {
  const { t } = useI18n();
  const { snapshot, currentMemberId, isProjectAdmin, onRefresh, onToast } = ctx;

  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<ProjectLoreCategory | "all">("all");
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [category, setCategory] = useState<ProjectLoreCategory>("convention");
  const [scopeInput, setScopeInput] = useState("");
  const [pinned, setPinned] = useState(true);
  const [busy, setBusy] = useState(false);

  const policy = resolveProjectCollabPolicy(snapshot?.project.collabPolicy);
  const [loreCap, setLoreCap] = useState(policy.loreMaxInjected);
  const [savingPolicy, setSavingPolicy] = useState(false);

  useEffect(() => {
    setLoreCap(resolveProjectCollabPolicy(snapshot?.project.collabPolicy).loreMaxInjected);
  }, [snapshot?.project.id, snapshot?.project.collabPolicy]);

  const entries = snapshot?.projectLore ?? [];

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((e) => {
      if (!showArchived && e.status === "archived") return false;
      if (categoryFilter !== "all" && e.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        e.title.toLowerCase().includes(q) ||
        e.body.toLowerCase().includes(q) ||
        e.scopeGlobs.some((g) => g.toLowerCase().includes(q))
      );
    });
  }, [entries, showArchived, categoryFilter, search]);

  if (!snapshot) {
    return (
      <div className="rounded-card border border-rule bg-surface p-5 text-body text-ink-2">
        {t("请先连接服务器并选择一个项目。", "Select an active project first.")}
      </div>
    );
  }

  const activeCount = entries.filter((e) => e.status === "active").length;
  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;

  async function handleSaveInjectCap() {
    if (!snapshot) return;
    setSavingPolicy(true);
    try {
      await rossyApi.updateProjectSettings(snapshot.project.id, {
        collabPolicy: { loreMaxInjected: loreCap },
      });
      onToast(t("已更新团队记忆注入策略", "Updated Team Lore injection limit"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPolicy(false);
    }
  }

  async function handleCreate() {
    if (!snapshot) return;
    if (!title.trim() || !body.trim()) {
      onToast(t("请填写标题和约定正文", "Please fill in title and rule body"));
      return;
    }
    setBusy(true);
    try {
      const scopeGlobs = scopeInput
        .split(/[,;\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      await rossyApi.createProjectLore(snapshot.project.id, {
        title: title.trim(),
        body: body.trim(),
        category,
        scopeGlobs,
        pinned,
      });
      setTitle("");
      setBody("");
      setScopeInput("");
      setCreating(false);
      onToast(t("已写入项目团队记忆，所有异构 Agent 将自动对齐", "Saved to Project Team Lore"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePin(entry: ProjectLoreEntry) {
    if (!snapshot) return;
    setBusy(true);
    try {
      await rossyApi.updateProjectLore(snapshot.project.id, entry.id, { pinned: !entry.pinned });
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleArchive(entry: ProjectLoreEntry) {
    if (!snapshot) return;
    setBusy(true);
    try {
      await rossyApi.updateProjectLore(snapshot.project.id, entry.id, {
        status: entry.status === "active" ? "archived" : "active",
      });
      onToast(
        entry.status === "active"
          ? t("已归档该团队约定", "Archived lore entry")
          : t("已恢复生效", "Restored lore entry"),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(entry: ProjectLoreEntry) {
    if (!snapshot) return;
    setBusy(true);
    try {
      await rossyApi.deleteProjectLore(snapshot.project.id, entry.id);
      onToast(t("已删除团队约定", "Deleted lore entry"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Injection Policy & Config-as-Code Export */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5 text-caption">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileCode2 className="h-4 w-4 text-accent" />
            <div>
              <h4 className="text-section font-semibold text-ink">
                {t("注入策略与仓库规则文件互通", "Context Injection & Config-as-Code Export")}
              </h4>
              <p className="text-ink-3">
                {t(
                  `当前生效 ${activeCount} 条 · 按 Glob 路径匹配并优先注入置顶条目，也可一键导出给本地 IDE`,
                  `${activeCount} active rules · matched by file globs and exportable to local IDEs`,
                )}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const md = buildAgentsMdFromLore(snapshot.project.name, entries);
                downloadTextFile("AGENTS.md", md, "text/markdown;charset=utf-8");
                onToast(t("已导出 AGENTS.md，可直接放到代码库根目录", "Exported AGENTS.md"));
              }}
              className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2.5 py-1 font-medium text-ink hover:bg-sunken"
            >
              <Download className="h-3.5 w-3.5" />
              {t("导出 AGENTS.md", "Export AGENTS.md")}
            </button>
            <button
              type="button"
              onClick={() => {
                const mdc = buildCursorMdcFromLore(snapshot.project.name, entries);
                downloadTextFile("rossy-lore.mdc", mdc, "text/markdown;charset=utf-8");
                onToast(
                  t(
                    "已导出 rossy-lore.mdc，放到 .cursor/rules/ 即可生效",
                    "Exported .cursor/rules/rossy-lore.mdc",
                  ),
                );
              }}
              className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2.5 py-1 font-medium text-ink hover:bg-sunken"
            >
              <Download className="h-3.5 w-3.5" />
              {t("导出 Cursor 规则 (.mdc)", "Export Cursor .mdc")}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-3">
          <div className="flex flex-wrap items-center gap-2 text-ink-2">
            <span>{t("每次 MCP / Hook 最多自动注入条数：", "Max rules injected per Agent context:")}</span>
            <input
              type="number"
              min={2}
              max={20}
              disabled={!isProjectAdmin}
              value={loreCap}
              onChange={(e) => setLoreCap(Math.max(2, Math.min(20, Number(e.target.value) || 8)))}
              className="w-16 rounded-tag border border-rule bg-paper px-2 py-1 text-center font-mono text-ink disabled:opacity-50"
            />
            <span className="text-ink-3">{t("（范围 2~20，置顶优先）", "(2–20, pinned first)")}</span>
          </div>
          {isProjectAdmin && (
            <button
              type="button"
              disabled={savingPolicy}
              onClick={() => void handleSaveInjectCap()}
              className="rounded-btn bg-ink px-3 py-1 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {savingPolicy ? t("保存中…", "Saving…") : t("保存注入策略", "Save Policy")}
            </button>
          )}
        </div>
      </section>

      {/* Lore Ledger Toolbar */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-accent" />
            <h4 className="text-section font-semibold text-ink">
              {t(`团队记忆与决策账本（${activeCount}）`, `Team Lore Ledger (${activeCount})`)}
            </h4>
          </div>
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="inline-flex items-center gap-1 rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover"
          >
            <Plus className="h-3.5 w-3.5" />
            {creating ? t("收起表单", "Close Form") : t("新建约定", "New Rule")}
          </button>
        </div>

        {/* Create form */}
        {creating && (
          <div className="space-y-3 rounded-card border border-rule-strong bg-paper p-4 text-caption">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-ink-2">{t("约定标题", "Title")}</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("例如：协议字段变更必须同步 Desktop types.ts", "e.g. Mirror protocol changes to Desktop types")}
                  className={SETTINGS_INPUT_CLS}
                />
              </div>
              <div>
                <label className="mb-1 block text-ink-2">{t("分类", "Category")}</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as ProjectLoreCategory)}
                  className={SETTINGS_INPUT_CLS}
                >
                  {(Object.keys(CATEGORY_META) as ProjectLoreCategory[]).map((k) => (
                    <option key={k} value={k}>
                      {t(CATEGORY_META[k].zh, CATEGORY_META[k].en)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-ink-2">{t("约定正文（将直接注入所有 Agent）", "Rule Body")}</label>
              <textarea
                rows={3}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={t("写清具体边界、原因或禁止事项…", "Describe the convention, invariant, or pitfall…")}
                className={SETTINGS_INPUT_CLS}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-ink-2">
                  {t("生效路径 Globs（留空代表全项目全局生效）", "Scope Globs (blank = project-wide)")}
                </label>
                <input
                  value={scopeInput}
                  onChange={(e) => setScopeInput(e.target.value)}
                  placeholder="apps/server/**, packages/protocol/**"
                  className={`${SETTINGS_INPUT_CLS} font-mono`}
                />
              </div>
              <div className="flex items-end justify-between gap-2 pb-1">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink">
                  <input
                    type="checkbox"
                    checked={pinned}
                    onChange={(e) => setPinned(e.target.checked)}
                    className="accent-ink"
                  />
                  {t("置顶（每次优先注入）", "Pin (always prioritize)")}
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCreate()}
                  className="rounded-btn bg-ink px-3.5 py-1.5 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                >
                  {busy ? t("保存中…", "Saving…") : t("写入账本", "Save Rule")}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Filter bar */}
        <div className="flex flex-wrap items-center gap-2 text-caption">
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-3" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("搜索标题、正文或路径…", "Search title, body, or glob…")}
              className="w-full rounded-tag border border-rule bg-paper py-1 pl-8 pr-2.5 text-caption text-ink outline-none focus:border-ink"
            />
          </div>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as ProjectLoreCategory | "all")}
            className="rounded-tag border border-rule bg-paper px-2.5 py-1 text-caption text-ink"
          >
            <option value="all">{t("全部分类", "All Categories")}</option>
            {(Object.keys(CATEGORY_META) as ProjectLoreCategory[]).map((k) => (
              <option key={k} value={k}>
                {t(CATEGORY_META[k].zh, CATEGORY_META[k].en)}
              </option>
            ))}
          </select>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="accent-ink"
            />
            {t("显示已归档", "Show archived")}
          </label>
        </div>

        {/* Entries list */}
        {filtered.length === 0 ? (
          <div className="rounded-tag border border-dashed border-rule bg-paper px-4 py-6 text-center text-caption text-ink-3">
            {t("暂无符合条件的团队记忆条目。", "No matching Team Lore entries.")}
          </div>
        ) : (
          <div className="divide-y divide-rule rounded-tag border border-rule bg-paper">
            {filtered.map((entry) => {
              const cat = CATEGORY_META[entry.category];
              const canDelete = isProjectAdmin || entry.createdByMemberId === currentMemberId;
              return (
                <div key={entry.id} className="space-y-1.5 px-3.5 py-3 text-caption">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded-tag border px-1.5 py-0.5 font-medium ${cat.badgeClass}`}>
                        {t(cat.zh, cat.en)}
                      </span>
                      <span
                        className={`text-body font-medium ${
                          entry.status === "archived" ? "text-ink-3 line-through" : "text-ink"
                        }`}
                      >
                        {entry.title}
                      </span>
                      {entry.pinned && (
                        <span className="rounded-tag bg-accent-soft px-1.5 py-0.5 text-accent">
                          {t("置顶", "Pinned")}
                        </span>
                      )}
                      <span className="font-mono text-ink-3">v{entry.version}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleTogglePin(entry)}
                        title={entry.pinned ? t("取消置顶", "Unpin") : t("置顶", "Pin")}
                        className="rounded-btn border border-rule bg-surface p-1 text-ink-2 hover:text-ink"
                      >
                        <Pin className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleArchive(entry)}
                        title={entry.status === "active" ? t("归档", "Archive") : t("恢复", "Restore")}
                        className="rounded-btn border border-rule bg-surface p-1 text-ink-2 hover:text-ink"
                      >
                        {entry.status === "active" ? (
                          <Archive className="h-3 w-3" />
                        ) : (
                          <RotateCcw className="h-3 w-3" />
                        )}
                      </button>
                      {canDelete && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDelete(entry)}
                          title={t("删除", "Delete")}
                          className="rounded-btn border border-collide/40 bg-surface p-1 text-collide hover:bg-collide-soft"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="whitespace-pre-wrap text-ink-2">{entry.body}</p>
                  <div className="flex flex-wrap items-center gap-2 text-ink-3">
                    <span>{memberName(entry.createdByMemberId)}</span>
                    {entry.scopeGlobs.length > 0 ? (
                      entry.scopeGlobs.map((g) => (
                        <span
                          key={g}
                          className="rounded-tag border border-rule bg-surface px-1.5 py-0.5 font-mono text-ink-2"
                        >
                          {g}
                        </span>
                      ))
                    ) : (
                      <span>{t("全局生效", "Project-wide")}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

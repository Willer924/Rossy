import {
  Archive,
  BookOpen,
  Check,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { rossyApi } from "../api";
import { useI18n } from "../i18n";
import type { ProjectLoreCategory, ProjectLoreEntry, ProjectSnapshot } from "../types";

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
    badgeClass: "bg-ok-soft text-ok border-rule",
  },
  pitfall: {
    zh: "避坑红线",
    en: "Pitfall",
    badgeClass: "bg-warn-soft text-warn border-rule",
  },
};

export function TeamLoreModal({
  open,
  snapshot,
  currentMemberId,
  onClose,
  onRefresh,
  onToast,
}: {
  open: boolean;
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  onClose: () => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const { t } = useI18n();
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

  const entries = snapshot.projectLore ?? [];
  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const nodeTitle = (id?: string) =>
    id ? snapshot.nodes.find((n) => n.id === id)?.title ?? id : undefined;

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

  const activeCount = entries.filter((e) => e.status === "active").length;

  if (!open) return null;

  async function handleCreate() {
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
    setBusy(true);
    try {
      await rossyApi.updateProjectLore(snapshot.project.id, entry.id, {
        pinned: !entry.pinned,
      });
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleArchive(entry: ProjectLoreEntry) {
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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-panel border border-rule bg-paper shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-rule px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <BookOpen className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-body font-semibold text-ink">
                {t("团队记忆与决策账本 (Team Lore)", "Team Lore & Decision Memory")}
              </h2>
              <p className="text-caption text-ink-3">
                {t(
                  `当前生效 ${activeCount} 条 · 通过 MCP 与 Hook 自动对齐每位队友的异构 Agent`,
                  `${activeCount} active rules · synced to every teammate's heterogeneous Agents via MCP & Hook`,
                )}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCreating((v) => !v)}
              className="inline-flex h-8 items-center gap-1 rounded-btn bg-ink px-3 text-caption font-medium text-ink-fg hover:bg-ink-hover"
            >
              <Plus className="h-3.5 w-3.5" />
              {t("新增约定", "New Rule")}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("关闭", "Close")}
              className="flex h-8 w-8 items-center justify-center rounded-btn border border-rule bg-surface text-ink-2 hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-rule bg-surface px-5 py-2.5 text-caption">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-3" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("搜索规则、路径范围或关键词...", "Search rules, scope paths...")}
              className="h-7 w-full rounded-input border border-rule bg-paper pl-8 pr-2.5 text-caption text-ink focus:border-ink focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {(["all", "architecture", "convention", "decision", "pitfall"] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`rounded-tag border px-2 py-0.5 font-medium transition-colors ${
                  categoryFilter === cat
                    ? "border-ink bg-ink text-ink-fg"
                    : "border-rule bg-paper text-ink-2 hover:text-ink"
                }`}
              >
                {cat === "all"
                  ? t("全部", "All")
                  : t(CATEGORY_META[cat].zh, CATEGORY_META[cat].en)}
              </button>
            ))}
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-3">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="rounded border-rule"
            />
            {t("含已归档", "Show archived")}
          </label>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-5">
          {creating && (
            <div className="space-y-2.5 rounded-card border border-rule-strong bg-surface p-4">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("简短标题，例如：Agent Token 禁止明文落库", "Rule title...")}
                  className="h-8 flex-1 rounded-input border border-rule bg-paper px-2.5 text-body text-ink focus:border-ink focus:outline-none"
                />
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as ProjectLoreCategory)}
                  className="h-8 rounded-input border border-rule bg-paper px-2 text-caption text-ink"
                >
                  {(["convention", "architecture", "decision", "pitfall"] as const).map((c) => (
                    <option key={c} value={c}>
                      {t(CATEGORY_META[c].zh, CATEGORY_META[c].en)}
                    </option>
                  ))}
                </select>
              </div>
              <textarea
                rows={3}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={t(
                  "写明具体要求与原因，异构 Agent 执行该范围任务时会自动读取对齐...",
                  "Write clear actionable convention or decision...",
                )}
                className="w-full rounded-input border border-rule bg-paper p-2.5 text-body text-ink focus:border-ink focus:outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <input
                  type="text"
                  value={scopeInput}
                  onChange={(e) => setScopeInput(e.target.value)}
                  placeholder={t(
                    "可选生效路径 Glob（逗号分隔，留空为全项目生效），如 apps/server/**, packages/protocol/**",
                    "Optional path globs (comma-separated, empty = project-wide)",
                  )}
                  className="h-8 flex-1 min-w-[240px] rounded-input border border-rule bg-paper px-2.5 font-mono text-caption text-ink focus:border-ink focus:outline-none"
                />
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-caption text-ink-2">
                  <input
                    type="checkbox"
                    checked={pinned}
                    onChange={(e) => setPinned(e.target.checked)}
                  />
                  {t("置顶优先注入", "Pin priority")}
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCreating(false)}
                    className="h-8 rounded-btn border border-rule bg-paper px-3 text-caption text-ink-2 hover:text-ink"
                  >
                    {t("取消", "Cancel")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCreate()}
                    className="inline-flex h-8 items-center gap-1 rounded-btn bg-ink px-3 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {t("保存并生效", "Save Rule")}
                  </button>
                </div>
              </div>
            </div>
          )}

          {filtered.length === 0 ? (
            <div className="rounded-card border border-dashed border-rule bg-surface p-8 text-center">
              <p className="text-body font-medium text-ink-2">
                {t("暂无匹配的团队约定", "No matching Team Lore entries")}
              </p>
              <p className="mt-1 text-caption text-ink-3">
                {t(
                  "点击右上角新增约定，或在节点讨论、草稿审批时一键将关键决策沉淀至此，避免不同队友的 AI 反复踩坑。",
                  "Add project conventions here or promote discussions & draft corrections with one click.",
                )}
              </p>
            </div>
          ) : (
            filtered.map((entry) => {
              const meta = CATEGORY_META[entry.category] ?? CATEGORY_META.convention;
              const srcNode = nodeTitle(entry.sourceNodeId);
              const isOwnerOrAdmin =
                entry.createdByMemberId === currentMemberId ||
                (snapshot.project.adminMemberIds ?? []).includes(currentMemberId);
              return (
                <div
                  key={entry.id}
                  className={`rounded-card border bg-surface p-3.5 ${
                    entry.status === "archived" ? "border-rule opacity-65" : "border-rule"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {entry.pinned && (
                          <span className="inline-flex items-center gap-1 rounded-tag bg-accent-soft px-1.5 py-0.5 text-caption font-medium text-accent">
                            <Pin className="h-3 w-3" />
                            {t("置顶", "Pinned")}
                          </span>
                        )}
                        <span
                          className={`rounded-tag border px-1.5 py-0.5 text-caption font-medium ${meta.badgeClass}`}
                        >
                          {t(meta.zh, meta.en)}
                        </span>
                        <span className="text-body font-semibold text-ink">{entry.title}</span>
                        <span className="font-mono text-caption text-ink-3">v{entry.version}</span>
                      </div>
                      <p className="mt-1.5 whitespace-pre-wrap text-body text-ink-2">{entry.body}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-caption text-ink-3">
                        {entry.scopeGlobs.length > 0 ? (
                          entry.scopeGlobs.map((g) => (
                            <span
                              key={g}
                              className="rounded-tag border border-rule bg-paper px-1.5 py-0.5 font-mono text-caption text-ink-2"
                            >
                              {g}
                            </span>
                          ))
                        ) : (
                          <span className="rounded-tag border border-rule bg-paper px-1.5 py-0.5 text-caption text-ink-3">
                            {t("全项目生效", "Project-wide")}
                          </span>
                        )}
                        <span>
                          · {memberName(entry.createdByMemberId)}
                          {srcNode ? ` · 源自 ${srcNode}` : ""}
                        </span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleTogglePin(entry)}
                        title={entry.pinned ? t("取消置顶", "Unpin") : t("置顶", "Pin")}
                        className={`flex h-7 w-7 items-center justify-center rounded-btn border border-rule ${
                          entry.pinned
                            ? "bg-accent-soft text-accent"
                            : "bg-paper text-ink-3 hover:text-ink"
                        }`}
                      >
                        <Pin className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleArchive(entry)}
                        title={
                          entry.status === "active" ? t("归档停用", "Archive") : t("恢复生效", "Restore")
                        }
                        className="flex h-7 w-7 items-center justify-center rounded-btn border border-rule bg-paper text-ink-3 hover:text-ink"
                      >
                        {entry.status === "active" ? (
                          <Archive className="h-3.5 w-3.5" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" />
                        )}
                      </button>
                      {isOwnerOrAdmin && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDelete(entry)}
                          title={t("删除", "Delete")}
                          className="flex h-7 w-7 items-center justify-center rounded-btn border border-rule bg-paper text-ink-3 hover:text-danger"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

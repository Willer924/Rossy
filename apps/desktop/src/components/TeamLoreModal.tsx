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
import type {
  AgentInfo,
  ProjectLoreCategory,
  ProjectLoreEntry,
  ProjectSnapshot,
} from "../types";
import { DyadBadge } from "./DyadBadge";

const CATEGORY_META: Record<
  ProjectLoreCategory,
  { zh: string; en: string; code: string; badgeClass: string }
> = {
  architecture: {
    zh: "架构决策",
    en: "Architecture",
    code: "ARCH",
    badgeClass: "bg-accent-soft text-accent border-accent/30",
  },
  convention: {
    zh: "团队规范",
    en: "Convention",
    code: "CONV",
    badgeClass: "bg-sunken text-ink-2 border-rule",
  },
  decision: {
    zh: "业务共识",
    en: "Decision",
    code: "CONSENSUS",
    badgeClass: "bg-done-soft text-done border-done/30",
  },
  pitfall: {
    zh: "避坑红线",
    en: "Pitfall",
    code: "REDLINE",
    badgeClass: "bg-wait-soft text-wait border-wait/30",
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
  const primaryAgentOf = (memberId: string): AgentInfo | null => {
    const active = snapshot.agents.filter(
      (a) => a.ownerMemberId === memberId && !a.revokedAt,
    );
    return active.find((a) => a.presence === "online") ?? active[0] ?? null;
  };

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
  const pinnedCount = entries.filter((e) => e.status === "active" && e.pinned).length;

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
      className="fixed inset-0 z-50 flex items-center justify-center bg-backdrop p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-modal border border-rule bg-surface shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Editorial Modal Header */}
        <div className="flex items-start justify-between gap-4 border-b border-rule bg-paper/60 px-6 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono text-caption text-ink-3 tabular-nums">
              <BookOpen className="h-3.5 w-3.5 text-accent" />
              <span>
                TEAM LORE LEDGER · {activeCount} ACTIVE · {pinnedCount} PINNED
              </span>
            </div>
            <h2 className="mt-1 text-title font-semibold tracking-tight text-ink">
              {t("团队记忆与决策账本", "Team Lore & Decision Ledger")}
            </h2>
            <p className="mt-0.5 text-caption text-ink-2">
              {t(
                "通过 MCP 与本机 Hook 自动同步给每位队友的异构个人 Agent，确保跨端零漂移。",
                "Synced automatically to every teammate's personal Agents via MCP & local Hooks.",
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setCreating((v) => !v)}
              className="inline-flex h-8 items-center gap-1.5 rounded-btn bg-ink px-3 text-caption font-medium text-ink-fg transition-colors hover:bg-ink-hover"
            >
              <Plus className="h-3.5 w-3.5" />
              {t("新增约定", "New Rule")}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("关闭", "Close")}
              className="flex h-8 w-8 items-center justify-center rounded-btn border border-rule bg-surface text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Filter & Search Toolbar */}
        <div className="flex flex-wrap items-center gap-2.5 border-b border-rule bg-surface px-6 py-2.5 text-caption">
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-3" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("搜索约定标题、正文或生效路径 Glob…", "Search rules, scope globs…")}
              className="h-7 w-full rounded-btn border border-rule bg-paper pl-8 pr-2.5 text-caption text-ink outline-none focus:border-ink focus:bg-surface"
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
              className="accent-ink"
            />
            {t("含已归档", "Archived")}
          </label>
        </div>

        {/* Hairline Creation Drawer */}
        {creating && (
          <div className="space-y-2.5 border-b border-rule bg-paper px-6 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("简短标题，例如：Agent Token 禁止明文落库", "Rule title…")}
                className="h-8 flex-1 rounded-btn border border-rule bg-surface px-2.5 text-body text-ink outline-none focus:border-ink"
              />
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as ProjectLoreCategory)}
                className="h-8 rounded-btn border border-rule bg-surface px-2.5 text-caption text-ink outline-none focus:border-ink"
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
                "写明具体约定与原因，异构 Agent 执行该范围任务时会自动读取对齐…",
                "Write clear actionable convention or ratified decision…",
              )}
              className="w-full rounded-btn border border-rule bg-surface p-2.5 text-body text-ink outline-none focus:border-ink"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <input
                type="text"
                value={scopeInput}
                onChange={(e) => setScopeInput(e.target.value)}
                placeholder={t(
                  "生效路径 Glob（逗号分隔，留空全项目生效），如 apps/server/**",
                  "Optional scope globs (empty = project-wide)",
                )}
                className="h-8 min-w-[220px] flex-1 rounded-btn border border-rule bg-surface px-2.5 font-mono text-caption text-ink outline-none focus:border-ink"
              />
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-caption text-ink-2">
                <input
                  type="checkbox"
                  checked={pinned}
                  onChange={(e) => setPinned(e.target.checked)}
                  className="accent-ink"
                />
                {t("置顶优先注入", "Pin priority")}
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCreating(false)}
                  className="h-8 rounded-btn border border-rule bg-surface px-3 text-caption text-ink-2 hover:text-ink"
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

        {/* Hairline Editorial Ledger (Zero Nested Boxes) */}
        <div className="flex-1 overflow-y-auto bg-surface">
          {filtered.length === 0 ? (
            <div className="px-6 py-14 text-center">
              <p className="text-section font-semibold text-ink">
                {t("暂无匹配的团队约定", "No matching Team Lore entries")}
              </p>
              <p className="mt-1.5 text-caption text-ink-3">
                {t(
                  "点击右上角新增约定，或在多 Agent 协商裁决与草稿审批时一键沉淀至此。",
                  "Add conventions here or ratify them directly from Steward Diplomacy decisions.",
                )}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-rule">
              {filtered.map((entry, idx) => {
                const meta = CATEGORY_META[entry.category] ?? CATEGORY_META.convention;
                const srcNode = nodeTitle(entry.sourceNodeId);
                const isOwnerOrAdmin =
                  entry.createdByMemberId === currentMemberId ||
                  (snapshot.project.adminMemberIds ?? []).includes(currentMemberId);
                const rowNum = String(idx + 1).padStart(2, "0");

                return (
                  <div
                    key={entry.id}
                    className={`relative px-6 py-4 transition-colors hover:bg-paper/60 ${
                      entry.status === "archived" ? "opacity-60" : ""
                    }`}
                  >
                    {entry.pinned && (
                      <span
                        aria-hidden
                        className="absolute bottom-0 left-0 top-0 w-0.5 bg-accent"
                      />
                    )}

                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-caption">
                          <span className="font-mono font-semibold text-ink-3 tabular-nums">
                            {rowNum}
                          </span>
                          <span
                            className={`rounded-tag border px-1.5 py-0.5 font-mono text-caption font-medium ${meta.badgeClass}`}
                          >
                            {t(meta.zh, meta.en)}
                          </span>
                          {entry.pinned && (
                            <span className="inline-flex items-center gap-1 font-mono text-accent">
                              <Pin className="h-3 w-3" />
                              PINNED
                            </span>
                          )}
                          <span className="font-mono text-ink-3 tabular-nums">
                            v{entry.version}
                          </span>
                          {entry.status === "archived" && (
                            <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-ink-3">
                              ARCHIVED
                            </span>
                          )}
                        </div>

                        <div className="mt-1.5 text-section font-semibold text-ink">
                          {entry.title}
                        </div>
                        <p className="mt-1 whitespace-pre-wrap text-body leading-relaxed text-ink-2">
                          {entry.body}
                        </p>

                        <div className="mt-2.5 flex flex-wrap items-center gap-2 text-caption text-ink-3">
                          <DyadBadge
                            memberId={entry.createdByMemberId}
                            memberName={memberName(entry.createdByMemberId)}
                            agent={primaryAgentOf(entry.createdByMemberId)}
                            size="xs"
                            showLabel
                          />
                          {entry.scopeGlobs.length > 0 ? (
                            entry.scopeGlobs.map((g) => (
                              <code
                                key={g}
                                className="rounded-tag border border-rule bg-paper px-1.5 py-0.5 font-mono text-ink-2"
                              >
                                {g}
                              </code>
                            ))
                          ) : (
                            <span className="rounded-tag border border-rule bg-paper px-1.5 py-0.5 font-mono text-ink-3">
                              * ({t("全项目", "Project-wide")})
                            </span>
                          )}
                          {srcNode && (
                            <span className="truncate text-ink-3">
                              {t(`源自 ${srcNode}`, `From ${srcNode}`)}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleTogglePin(entry)}
                          title={entry.pinned ? t("取消置顶", "Unpin") : t("置顶", "Pin")}
                          className={`flex h-7 w-7 items-center justify-center rounded-btn border border-rule transition-colors ${
                            entry.pinned
                              ? "border-accent/40 bg-accent-soft text-accent"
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
                            entry.status === "active"
                              ? t("归档停用", "Archive")
                              : t("恢复生效", "Restore")
                          }
                          className="flex h-7 w-7 items-center justify-center rounded-btn border border-rule bg-paper text-ink-3 transition-colors hover:text-ink"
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
                            className="flex h-7 w-7 items-center justify-center rounded-btn border border-rule bg-paper text-ink-3 transition-colors hover:border-collide/40 hover:text-collide"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

import {
  ArrowRight,
  Bot,
  Command,
  Copy,
  FolderKanban,
  Layers,
  Search,
  Settings,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Project, ProjectSnapshot } from "../types";
import type { NavWorkflowViewMode } from "../utils/navHistory";
import { copyTextToClipboard } from "../utils/clipboard";
import {
  buildCommandPaletteItems,
  filterCommandPaletteItems,
  type CommandPaletteAction,
  type CommandPaletteCategory,
  type CommandPaletteItem,
} from "../utils/commandPalette";

const CATEGORY_TITLES: Record<CommandPaletteCategory, string> = {
  pending: "待你立即处理",
  command: "快捷视图与操作",
  node: "事项节点（回车定位，右侧可复制 MCP URI）",
  project: "切换项目",
  settings: "设置中心",
};

const CATEGORY_ORDER: CommandPaletteCategory[] = [
  "pending",
  "command",
  "node",
  "project",
  "settings",
];

function toneBadgeClass(tone?: CommandPaletteItem["tone"]): string {
  switch (tone) {
    case "collide":
      return "bg-collide-soft text-collide";
    case "wait":
      return "bg-wait-soft text-wait";
    case "done":
      return "bg-done-soft text-done";
    default:
      return "bg-sunken text-ink-2";
  }
}

function categoryIcon(cat: CommandPaletteCategory) {
  switch (cat) {
    case "pending":
      return <Bot className="h-4 w-4 shrink-0 text-wait" />;
    case "command":
      return <Command className="h-4 w-4 shrink-0 text-ink-2" />;
    case "node":
      return <Layers className="h-4 w-4 shrink-0 text-ink-2" />;
    case "project":
      return <FolderKanban className="h-4 w-4 shrink-0 text-ink-2" />;
    case "settings":
      return <Settings className="h-4 w-4 shrink-0 text-ink-2" />;
  }
}

export function CommandPaletteModal({
  open,
  snapshot,
  projects,
  activeProjectId,
  currentMemberId,
  workflowViewMode,
  hasActiveFilter,
  onClose,
  onExecute,
  onToast,
}: {
  open: boolean;
  snapshot: ProjectSnapshot | null;
  projects: Project[];
  activeProjectId: string;
  currentMemberId: string;
  workflowViewMode: NavWorkflowViewMode;
  hasActiveFilter: boolean;
  onClose: () => void;
  onExecute: (action: CommandPaletteAction) => void | Promise<void>;
  onToast: (msg: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLDivElement | null>>([]);

  const allItems = useMemo(
    () =>
      buildCommandPaletteItems({
        snapshot,
        projects,
        activeProjectId,
        currentMemberId,
        workflowViewMode,
        hasActiveFilter,
      }),
    [snapshot, projects, activeProjectId, currentMemberId, workflowViewMode, hasActiveFilter],
  );

  const filtered = useMemo(
    () => filterCommandPaletteItems(allItems, query, 45),
    [allItems, query],
  );

  const grouped = useMemo(() => {
    const byCat = new Map<CommandPaletteCategory, CommandPaletteItem[]>();
    for (const item of filtered) {
      const list = byCat.get(item.category) ?? [];
      list.push(item);
      byCat.set(item.category, list);
    }
    const sections: Array<{ category: CommandPaletteCategory; items: CommandPaletteItem[] }> = [];
    for (const cat of CATEGORY_ORDER) {
      const list = byCat.get(cat);
      if (list && list.length > 0) sections.push({ category: cat, items: list });
    }
    return sections;
  }, [filtered]);

  const flatOrdered = useMemo(
    () => grouped.flatMap((sec) => sec.items),
    [grouped],
  );

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    setActiveIndex((idx) => {
      if (flatOrdered.length === 0) return 0;
      return Math.min(idx, flatOrdered.length - 1);
    });
  }, [flatOrdered.length]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[activeIndex]?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeIndex]);

  if (!open) return null;

  async function triggerItem(item: CommandPaletteItem) {
    onClose();
    await onExecute(item.action);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="全局命令面板"
      data-testid="command-palette-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-start justify-center bg-ink/35 px-4 pt-20"
    >
      <div className="flex max-h-[72vh] w-full max-w-2xl flex-col overflow-hidden rounded-modal border border-rule bg-surface shadow-modal">
        {/* Search Input Header */}
        <div className="flex items-center gap-2.5 border-b border-rule px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-ink-3" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
                return;
              }
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((idx) =>
                  flatOrdered.length > 0 ? (idx + 1) % flatOrdered.length : 0,
                );
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((idx) =>
                  flatOrdered.length > 0
                    ? (idx - 1 + flatOrdered.length) % flatOrdered.length
                    : 0,
                );
                return;
              }
              if (e.key === "Enter" && flatOrdered[activeIndex]) {
                e.preventDefault();
                void triggerItem(flatOrdered[activeIndex]!);
              }
            }}
            placeholder="搜索节点、待办审批、视图切换、项目或设置页..."
            className="w-full bg-transparent text-body text-ink outline-none placeholder:text-ink-3"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="清空输入"
              className="rounded-tag p-1 text-ink-3 hover:bg-sunken hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <span className="shrink-0 rounded-tag border border-rule bg-sunken px-1.5 py-0.5 font-mono text-caption text-ink-3">
            Esc
          </span>
        </div>

        {/* Categorized Results */}
        <div className="flex-1 overflow-y-auto divide-y divide-rule">
          {flatOrdered.length === 0 ? (
            <div className="px-5 py-10 text-center text-body text-ink-3">
              未找到匹配项。试试搜索节点标题、负责人姓名、优先级（如 P0）或设置项名称。
            </div>
          ) : (
            grouped.map((section) => (
              <div key={section.category} className="py-2">
                <div className="px-4 py-1 text-caption font-medium text-ink-3">
                  {CATEGORY_TITLES[section.category]}
                </div>
                <div className="space-y-0.5 px-2">
                  {section.items.map((item) => {
                    const flatIdx = flatOrdered.indexOf(item);
                    const selected = flatIdx === activeIndex;
                    return (
                      <div
                        key={item.id}
                        ref={(el) => {
                          itemRefs.current[flatIdx] = el;
                        }}
                        role="option"
                        aria-selected={selected}
                        onMouseEnter={() => setActiveIndex(flatIdx)}
                        onClick={() => void triggerItem(item)}
                        className={`flex cursor-pointer items-center justify-between gap-3 rounded-btn px-2.5 py-2 transition-colors ${
                          selected ? "bg-sunken text-ink" : "text-ink hover:bg-paper"
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <span className="mt-0.5">{categoryIcon(item.category)}</span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-body font-medium text-ink">
                              {item.title}
                            </div>
                            {item.subtitle && (
                              <div className="truncate text-caption text-ink-3">
                                {item.subtitle}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {item.mcpUri && (
                            <button
                              type="button"
                              title={`复制 MCP URI: ${item.mcpUri}`}
                              onClick={async (e) => {
                                e.stopPropagation();
                                const ok = await copyTextToClipboard(item.mcpUri!);
                                onToast(
                                  ok ? `已复制 ${item.mcpUri}` : "复制失败，请手动复制",
                                );
                              }}
                              className="inline-flex items-center gap-1 rounded-tag border border-rule bg-surface px-1.5 py-0.5 font-mono text-caption text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
                            >
                              <Copy className="h-3 w-3" />
                              MCP
                            </button>
                          )}
                          {item.badge && (
                            <span
                              className={`rounded-tag px-2 py-0.5 text-caption font-medium ${toneBadgeClass(
                                item.tone,
                              )}`}
                            >
                              {item.badge}
                            </span>
                          )}
                          {selected && <ArrowRight className="h-3.5 w-3.5 text-ink-3" />}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer Hints */}
        <div className="flex items-center justify-between border-t border-rule bg-paper px-4 py-2 text-caption text-ink-3">
          <div className="flex items-center gap-3">
            <span>上下键选择</span>
            <span>回车执行</span>
            <span>Esc 关闭</span>
          </div>
          <span className="font-mono">{flatOrdered.length} 项</span>
        </div>
      </div>
    </div>
  );
}

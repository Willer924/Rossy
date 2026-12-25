import { Keyboard, Layers, LayoutGrid, Monitor, Moon, MousePointerClick, Sun } from "lucide-react";
import { LanguageToggle, useI18n } from "../../i18n";
import type { CanvasInputMode, CanvasLayoutMode, ThemeMode, UiDensityMode } from "../../types";
import { getShortcutHints } from "../../utils/platform";
import type { SettingsSharedContext } from "./types";

const SHORTCUTS = getShortcutHints();

export function AppearancePreferencesSection({ ctx }: { ctx: SettingsSharedContext }) {
  const { t } = useI18n();
  const { deviceSettings, onUpdateDeviceSettings, onToast } = ctx;

  const overlays = deviceSettings.canvasOverlays ?? {
    showLeases: true,
    showPresence: true,
    showCoordinatorBadges: true,
  };
  const density: UiDensityMode = deviceSettings.uiDensity ?? "comfortable";
  const defaultLayout: CanvasLayoutMode = deviceSettings.defaultCanvasLayout ?? "free";
  const unmatchedDisplay = deviceSettings.defaultUnmatchedDisplay ?? "dim";

  return (
    <div className="space-y-5">
      {/* Theme, Language & Density */}
      <section className="space-y-4 rounded-card border border-rule bg-surface p-5 text-caption">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-section font-semibold text-ink">
              {t("界面外观与语言", "Theme & Language")}
            </h4>
            <p className="text-ink-3">
              {t("仅对当前电脑生效，立刻应用无需重启", "Applies immediately on this computer")}
            </p>
          </div>
          <LanguageToggle compact />
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {(
            [
              {
                id: "light" as ThemeMode,
                title: t("暖纸浅色", "Warm Paper Light"),
                desc: t("瑞士象牙暖纸 + 陶土点睛", "Swiss ivory paper + terracotta"),
                icon: Sun,
              },
              {
                id: "dark" as ThemeMode,
                title: t("曜石深色", "Obsidian Dark"),
                desc: t("哑光曜石黑 + 暖琥珀微光", "Matte obsidian + warm amber"),
                icon: Moon,
              },
              {
                id: "system" as ThemeMode,
                title: t("跟随系统", "Match System"),
                desc: t("随操作系统深浅外观自动切换", "Follows OS appearance automatically"),
                icon: Monitor,
              },
            ] as const
          ).map((opt) => {
            const active = (deviceSettings.themeMode ?? "light") === opt.id;
            const Icon = opt.icon;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                data-testid={`theme-option-${opt.id}`}
                onClick={() => {
                  onUpdateDeviceSettings({ ...deviceSettings, themeMode: opt.id });
                  onToast(t(`外观主题已切换为 ${opt.title}`, `Theme switched to ${opt.title}`));
                }}
                className={`rounded-card border p-3 text-left transition-colors ${
                  active
                    ? "border-ink bg-sunken"
                    : "border-rule bg-paper hover:border-rule-strong"
                }`}
              >
                <div className="flex items-center gap-1.5 text-body font-medium text-ink">
                  <Icon className="h-3.5 w-3.5 shrink-0 text-ink-2" />
                  <span>{opt.title}</span>
                </div>
                <div className="mt-0.5 text-caption text-ink-2">{opt.desc}</div>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-3">
          <div>
            <div className="text-body font-medium text-ink">
              {t("信息密度", "Interface Density")}
            </div>
            <div className="text-ink-3">
              {t("紧凑模式适合高分辨率大屏同屏查看多条任务链", "Compact mode fits more nodes & list rows on screen")}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {(
              [
                { id: "comfortable" as UiDensityMode, label: t("标准舒展", "Comfortable") },
                { id: "compact" as UiDensityMode, label: t("紧凑高效", "Compact") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={density === opt.id}
                onClick={() => {
                  onUpdateDeviceSettings({ ...deviceSettings, uiDensity: opt.id });
                  onToast(t(`界面密度已设为 ${opt.label}`, `Density set to ${opt.label}`));
                }}
                className={`rounded-btn border px-3 py-1 font-medium transition-colors ${
                  density === opt.id
                    ? "border-ink bg-ink text-ink-fg"
                    : "border-rule bg-paper text-ink-2 hover:text-ink"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Canvas Defaults & Overlays */}
      <section className="space-y-4 rounded-card border border-rule bg-surface p-5 text-caption">
        <div className="flex items-center gap-2">
          <LayoutGrid className="h-4 w-4 text-ink-2" />
          <div>
            <h4 className="text-section font-semibold text-ink">
              {t("画布默认视图与实时叠加层", "Canvas Defaults & Live Overlays")}
            </h4>
            <p className="text-ink-3">
              {t("自定义进入项目时的画布布局、筛选展示方式与多人协作叠加徽标", "Configure default canvas layout, filter dimming & overlay chips")}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block font-medium text-ink-2">
              {t("默认画布布局", "Default Canvas Layout")}
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: "free" as CanvasLayoutMode, label: t("自由拓扑", "Free DAG") },
                  { id: "member" as CanvasLayoutMode, label: t("按成员泳道", "By Member") },
                  { id: "track" as CanvasLayoutMode, label: t("按研发轨道", "By Track") },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={defaultLayout === opt.id}
                  onClick={() => {
                    onUpdateDeviceSettings({ ...deviceSettings, defaultCanvasLayout: opt.id });
                    onToast(t(`默认布局已设为 ${opt.label}`, `Default layout: ${opt.label}`));
                  }}
                  className={`rounded-btn border px-2 py-1.5 font-medium transition-colors ${
                    defaultLayout === opt.id
                      ? "border-ink bg-sunken text-ink"
                      : "border-rule bg-paper text-ink-2 hover:text-ink"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-ink-2">
              {t("筛选未命中节点展示", "Unmatched Filtered Nodes")}
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { id: "dim" as const, label: t("半透明保留链条", "Dim (Keep Context)") },
                  { id: "hide" as const, label: t("直接隐藏", "Hide Unmatched") },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={unmatchedDisplay === opt.id}
                  onClick={() => {
                    onUpdateDeviceSettings({ ...deviceSettings, defaultUnmatchedDisplay: opt.id });
                    onToast(t(`筛选未命中样式已设为 ${opt.label}`, `Filter display: ${opt.label}`));
                  }}
                  className={`rounded-btn border px-2 py-1.5 font-medium transition-colors ${
                    unmatchedDisplay === opt.id
                      ? "border-ink bg-sunken text-ink"
                      : "border-rule bg-paper text-ink-2 hover:text-ink"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="space-y-2.5 border-t border-rule pt-3 text-body">
          <div className="flex items-center gap-1.5 text-caption font-medium text-ink-2">
            <Layers className="h-3.5 w-3.5" />
            {t("画布默认叠加信息", "Canvas Live Overlays")}
          </div>
          {(
            [
              {
                key: "showLeases" as const,
                title: t("显示活跃文件租约标签", "Show active file lease badges"),
                desc: t("在节点卡片上直观标出当前被锁定的代码路径数量", "Display locked file count chips on node cards"),
              },
              {
                key: "showPresence" as const,
                title: t("显示队友实时在线头像与光标", "Show teammate live presence & cursors"),
                desc: t("实时看到其他成员正在查看哪个节点，并支持一键跟随", "See where teammates are focused in real time"),
              },
              {
                key: "showCoordinatorBadges" as const,
                title: t("显示协作助手待确认预警角标", "Show Steward proposal badges"),
                desc: t("节点存在待确认的跨人对齐或阻塞建议时在卡片上高亮提示", "Highlight pending Steward proposals on related nodes"),
              },
            ] as const
          ).map((row) => (
            <label key={row.key} className="flex cursor-pointer items-center justify-between gap-3">
              <div>
                <div className="font-medium text-ink">{row.title}</div>
                <div className="text-caption text-ink-3">{row.desc}</div>
              </div>
              <input
                type="checkbox"
                checked={overlays[row.key]}
                onChange={(e) =>
                  onUpdateDeviceSettings({
                    ...deviceSettings,
                    canvasOverlays: { ...overlays, [row.key]: e.target.checked },
                  })
                }
                className="h-4 w-4 shrink-0 accent-ink"
              />
            </label>
          ))}
        </div>
      </section>

      {/* Trackpad & Mouse Ergonomics */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5 text-caption">
        <div className="flex items-center gap-2">
          <MousePointerClick className="h-4 w-4 text-ink-2" />
          <h4 className="text-section font-semibold text-ink">
            {t("画布触控板与滚轮手势", "Trackpad & Wheel Ergonomics")}
          </h4>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {(
            [
              {
                id: "auto" as CanvasInputMode,
                title: t("自动检测", "Auto Detect"),
                desc: t("触控板双指平移，外接滚轮自动切缩放", "Two-finger pan on trackpad, wheel zoom on mouse"),
              },
              {
                id: "trackpad" as CanvasInputMode,
                title: t("触控板优先", "Trackpad First"),
                desc: t("双指二维平移画布，双指捏合缩放", "Two-finger pan + pinch to zoom"),
              },
              {
                id: "mouse" as CanvasInputMode,
                title: t("鼠标滚轮优先", "Mouse Wheel First"),
                desc: t("滚轮直接缩放，按住空格拖曳平移", "Wheel zooms directly; hold Space to pan"),
              },
            ] as const
          ).map((opt) => {
            const active = (deviceSettings.canvasInputMode ?? "auto") === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  onUpdateDeviceSettings({ ...deviceSettings, canvasInputMode: opt.id });
                  onToast(t(`画布交互已切换为 ${opt.title}`, `Canvas input: ${opt.title}`));
                }}
                className={`rounded-card border p-3 text-left transition-colors ${
                  active
                    ? "border-ink bg-sunken"
                    : "border-rule bg-paper hover:border-rule-strong"
                }`}
              >
                <div className="text-body font-medium text-ink">{opt.title}</div>
                <div className="mt-0.5 text-caption text-ink-2">{opt.desc}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Keyboard Shortcuts Reference */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5 text-caption">
        <div className="flex items-center gap-2">
          <Keyboard className="h-4 w-4 text-ink-2" />
          <h4 className="text-section font-semibold text-ink">
            {t("常用快捷键速查", "Keyboard Shortcuts")}
          </h4>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {[
            { label: t("全局搜索 / 快速跳转", "Command Search"), keys: SHORTCUTS.mac ? "⌘ K" : "Ctrl K" },
            { label: t("显示 / 隐藏左侧边栏", "Toggle Left Sidebar"), keys: SHORTCUTS.mac ? "⌘ B" : "Ctrl B" },
            { label: t("展开 / 收起右侧详情栏", "Toggle Right Inspector"), keys: SHORTCUTS.mac ? "⌘ \\" : "Ctrl \\" },
            { label: t("打开 / 关闭设置中心", "Toggle Settings"), keys: SHORTCUTS.mac ? "⌘ ," : "Ctrl ," },
            { label: t("返回 / 前进历史视图", "Back / Forward"), keys: `${SHORTCUTS.navBack}  /  ${SHORTCUTS.navForward}` },
            { label: t("画布放大 / 缩小 / 复位", "Zoom In / Out / Reset"), keys: `${SHORTCUTS.zoomIn}  /  ${SHORTCUTS.zoomOut}  /  ${SHORTCUTS.zoomReset}` },
            { label: t("删除当前选中节点", "Delete Selected Node"), keys: SHORTCUTS.deleteNode },
            { label: t("退出弹窗 / 取消选中", "Dismiss / Close"), keys: "Esc" },
          ].map((item) => (
            <div
              key={item.label}
              className="flex items-center justify-between gap-3 rounded-tag border border-rule bg-paper px-3 py-2"
            >
              <span className="text-ink-2">{item.label}</span>
              <span className="rounded-tag border border-rule bg-surface px-2 py-0.5 font-mono text-ink">
                {item.keys}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export type DesktopPlatform = "macos" | "windows" | "linux";

export function detectDesktopPlatform(): DesktopPlatform {
  if (typeof navigator === "undefined") return "macos";
  const ua = `${navigator.userAgent ?? ""} ${(navigator as { platform?: string }).platform ?? ""}`.toLowerCase();
  if (ua.includes("win")) return "windows";
  if (ua.includes("mac") || ua.includes("iphone") || ua.includes("ipad")) return "macos";
  return "linux";
}

export function isMacPlatform(): boolean {
  return detectDesktopPlatform() === "macos";
}

export function getDesktopDeviceLabel(isTauri: boolean): string {
  if (!isTauri) return "Rossy Web Companion";
  const platform = detectDesktopPlatform();
  if (platform === "windows") return "Rossy Desktop (Windows)";
  if (platform === "linux") return "Rossy Desktop (Linux)";
  return "Rossy Desktop (macOS)";
}

export function getShortcutHints() {
  const mac = isMacPlatform();
  return {
    mac,
    search: mac ? "⌘K" : "Ctrl+K",
    settings: mac ? "⌘," : "Ctrl+,",
    sidebar: mac ? "⌘B" : "Ctrl+B",
    inspector: mac ? "⌘\\" : "Ctrl+\\",
    navBack: mac ? "⌘←" : "Alt+←",
    navForward: mac ? "⌘→" : "Alt+→",
    deleteNode: mac ? "⌘⌫" : "Ctrl+Backspace",
    zoomIn: mac ? "⌘+" : "Ctrl++",
    zoomOut: mac ? "⌘-" : "Ctrl+-",
    zoomReset: mac ? "⌘0" : "Ctrl+0",
    submitReply: mac ? "⌘回车" : "Ctrl+回车",
  };
}

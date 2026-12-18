import type { ThemeMode } from "../types";

export function resolveThemeMode(mode: ThemeMode = "light"): "light" | "dark" {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

export function applyThemeMode(mode: ThemeMode = "light"): () => void {
  if (typeof document === "undefined") return () => {};
  const apply = () => {
    const resolved = resolveThemeMode(mode);
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  };
  apply();
  if (mode !== "system" || typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => apply();
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

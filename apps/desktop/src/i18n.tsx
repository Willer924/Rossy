import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Globe } from "lucide-react";
import {
  LOCALE_STORAGE_KEY,
  detectInitialLocale,
  getCurrentLocale,
  isStarterProjectName,
  normalizeLocale,
  setCurrentLocaleSnapshot,
  translateServerMessage,
  translateStatusReason,
  type AppLocale,
  type RossyLocale,
} from "./utils/i18nCore";

export {
  detectInitialLocale,
  getCurrentLocale,
  isStarterProjectName,
  normalizeLocale,
  translateServerMessage,
  translateStatusReason,
  type AppLocale,
  type RossyLocale,
};

interface I18nContextValue {
  locale: AppLocale;
  isEn: boolean;
  setLocale: (next: AppLocale) => void;
  toggleLocale: () => void;
  t: (zh: string, en: string) => string;
  trError: (msg: string) => string;
  trReason: (reason: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: "zh",
  isEn: false,
  setLocale: () => {},
  toggleLocale: () => {},
  t: (zh) => zh,
  trError: (msg) => msg,
  trReason: (reason) => reason,
});

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<AppLocale>(() => detectInitialLocale());

  const setLocale = useCallback((next: AppLocale) => {
    setCurrentLocaleSnapshot(next);
    setLocaleState(next);
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocale(locale === "en" ? "zh" : "en");
  }, [locale, setLocale]);

  useEffect(() => {
    setCurrentLocaleSnapshot(locale);
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale === "en" ? "en" : "zh-CN";
      document.title =
        locale === "en"
          ? "Rossy — Multiplayer × Multi-Agent Collaboration Canvas"
          : "Rossy · 多人与个人 Agent 协同工作流画布";
    }
  }, [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      isEn: locale === "en",
      setLocale,
      toggleLocale,
      t: (zh: string, en: string) => (locale === "en" ? en : zh),
      trError: (msg: string) => translateServerMessage(msg, locale),
      trReason: (reason: string) => translateStatusReason(reason, locale),
    }),
    [locale, setLocale, toggleLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export function LanguageToggle({
  compact = false,
  className = "",
}: {
  compact?: boolean;
  className?: string;
}) {
  const { locale, toggleLocale } = useI18n();
  return (
    <button
      type="button"
      onClick={toggleLocale}
      data-testid="language-toggle-btn"
      title={locale === "en" ? "切换到简体中文" : "Switch to English"}
      aria-label={locale === "en" ? "Switch language to Chinese" : "Switch language to English"}
      className={`inline-flex items-center justify-center gap-1 rounded-btn border border-rule bg-surface text-caption font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink ${
        compact ? "h-8 px-2" : "px-2.5 py-1.5"
      } ${className}`}
    >
      <Globe className="h-3.5 w-3.5 shrink-0" />
      <span>{locale === "en" ? "中文" : "EN"}</span>
    </button>
  );
}

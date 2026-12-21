import { AlertCircle, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isTauriRuntime, nativeBridge } from "../api";

interface TurnstileApi {
  ready?: (cb: () => void) => void;
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: "light" | "dark" | "auto";
      language?: string;
      size?: "normal" | "compact" | "flexible";
      appearance?: "always" | "execute" | "interaction-only";
      retry?: "auto" | "never";
      "retry-interval"?: number;
      "refresh-expired"?: "auto" | "manual" | "never";
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "timeout-callback"?: () => void;
      "unsupported-callback"?: () => void;
      "error-callback"?: (errorCode?: string | number) => void;
    },
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
    __rossyTurnstileOnLoad?: () => void;
  }
}

const SCRIPT_TIMEOUT_MS = 10_000;
const WIDGET_READY_TIMEOUT_MS = 12_000;

let turnstileScriptPromise: Promise<TurnstileApi | null> | null = null;

function loadTurnstileScript(forceReload = false): Promise<TurnstileApi | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (!forceReload && window.turnstile && typeof window.turnstile.render === "function") {
    return Promise.resolve(window.turnstile);
  }
  if (!forceReload && turnstileScriptPromise) return turnstileScriptPromise;

  if (forceReload) {
    turnstileScriptPromise = null;
    document
      .querySelectorAll<HTMLScriptElement>('script[data-rossy-turnstile="1"]')
      .forEach((el) => el.remove());
  }

  turnstileScriptPromise = new Promise((resolve) => {
    let settled = false;
    const settle = (api: TurnstileApi | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (!api) {
        turnstileScriptPromise = null;
      }
      resolve(api);
    };

    const resolveWhenReady = () => {
      const api = window.turnstile;
      if (!api || typeof api.render !== "function") {
        settle(null);
        return;
      }
      if (typeof api.ready === "function") {
        try {
          api.ready(() => settle(window.turnstile ?? api));
          return;
        } catch {
          // Fall through to direct settle
        }
      }
      settle(api);
    };

    const timer = window.setTimeout(() => {
      if (window.turnstile && typeof window.turnstile.render === "function") {
        resolveWhenReady();
      } else {
        settle(null);
      }
    }, SCRIPT_TIMEOUT_MS);

    const existing = !forceReload
      ? document.querySelector<HTMLScriptElement>('script[data-rossy-turnstile="1"]')
      : null;
    if (existing) {
      if (window.turnstile && typeof window.turnstile.render === "function") {
        resolveWhenReady();
        return;
      }
      existing.addEventListener("load", resolveWhenReady, { once: true });
      existing.addEventListener("error", () => settle(null), { once: true });
      return;
    }

    window.__rossyTurnstileOnLoad = () => {
      resolveWhenReady();
    };

    const script = document.createElement("script");
    script.src =
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__rossyTurnstileOnLoad";
    script.async = true;
    script.defer = true;
    script.dataset.rossyTurnstile = "1";
    script.onload = () => {
      if (window.turnstile && typeof window.turnstile.render === "function") {
        resolveWhenReady();
      }
    };
    script.onerror = () => settle(null);
    document.head.appendChild(script);
  });

  return turnstileScriptPromise;
}

function describeTurnstileError(code?: string): string {
  if (!code) {
    return "人机验证加载超时或被网络拦截。请检查浏览器是否拦截了 Cloudflare（如 Edge 严格跟踪防护 / 广告拦截插件）或网络能否访问 challenges.cloudflare.com。";
  }
  if (code.startsWith("1102")) {
    return `人机验证域名校验未通过（错误码 ${code}），请确认访问地址为 https://getrossy.me。`;
  }
  if (code.startsWith("400") || code.startsWith("600")) {
    return `安全验证被浏览器环境或网络阻断（错误码 ${code}），可关闭拦截插件或切换网络后点下方重试。`;
  }
  return `安全验证加载异常（错误码 ${code}），请点击重试或刷新页面。`;
}

export function TurnstileWidget({
  siteKey,
  theme = "light",
  serverUrl,
  resetNonce = 0,
  onToken,
}: {
  siteKey: string;
  theme?: "light" | "dark";
  serverUrl: string;
  resetNonce?: number;
  onToken: (token: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  const [widgetState, setWidgetState] = useState<"loading" | "ready" | "error">("loading");
  const [errorCode, setErrorCode] = useState<string | undefined>(undefined);
  const [reloadAttempt, setReloadAttempt] = useState(0);

  const isDesktopWebview = isTauriRuntime();

  useEffect(() => {
    if (isDesktopWebview || !siteKey) return;
    let disposed = false;
    let renderWatchdog: number | null = null;
    let iframeObserver: MutationObserver | null = null;

    setWidgetState("loading");
    setErrorCode(undefined);

    const markIframeVisible = () => {
      if (disposed) return;
      if (renderWatchdog !== null) {
        window.clearTimeout(renderWatchdog);
        renderWatchdog = null;
      }
      setWidgetState("ready");
    };

    void loadTurnstileScript(reloadAttempt > 0).then((api) => {
      if (disposed || !containerRef.current) return;
      if (!api) {
        setErrorCode(undefined);
        setWidgetState("error");
        return;
      }
      if (widgetIdRef.current) {
        try {
          api.remove(widgetIdRef.current);
        } catch {
          // ignore
        }
        widgetIdRef.current = null;
      }
      containerRef.current.innerHTML = "";

      try {
        // Watch for Turnstile injecting its iframe so we clear the loading placeholder immediately
        iframeObserver = new MutationObserver(() => {
          const iframe = containerRef.current?.querySelector("iframe");
          if (iframe) {
            markIframeVisible();
            iframeObserver?.disconnect();
            iframeObserver = null;
          }
        });
        iframeObserver.observe(containerRef.current, { childList: true, subtree: true });

        // If no iframe renders within 12s (e.g. blocked network / browser policy), surface retry UI
        renderWatchdog = window.setTimeout(() => {
          if (disposed) return;
          const iframe = containerRef.current?.querySelector("iframe");
          if (iframe && iframe.getBoundingClientRect().height > 10) {
            markIframeVisible();
          } else {
            onTokenRef.current("");
            setErrorCode(undefined);
            setWidgetState("error");
          }
        }, WIDGET_READY_TIMEOUT_MS);

        widgetIdRef.current = api.render(containerRef.current, {
          sitekey: siteKey,
          theme,
          language: "zh-CN",
          size: "flexible",
          appearance: "always",
          retry: "auto",
          "retry-interval": 2000,
          "refresh-expired": "auto",
          callback: (token) => {
            if (!disposed) {
              markIframeVisible();
              onTokenRef.current(token);
            }
          },
          "expired-callback": () => {
            if (!disposed) onTokenRef.current("");
          },
          "timeout-callback": () => {
            if (!disposed) {
              onTokenRef.current("");
              setErrorCode("timeout");
              setWidgetState("error");
            }
          },
          "unsupported-callback": () => {
            if (!disposed) {
              onTokenRef.current("");
              setErrorCode("unsupported");
              setWidgetState("error");
            }
          },
          "error-callback": (code) => {
            if (!disposed) {
              if (renderWatchdog !== null) {
                window.clearTimeout(renderWatchdog);
                renderWatchdog = null;
              }
              onTokenRef.current("");
              setErrorCode(code !== undefined ? String(code) : undefined);
              setWidgetState("error");
            }
          },
        });

        // Some builds insert the iframe synchronously inside api.render
        if (containerRef.current.querySelector("iframe")) {
          markIframeVisible();
        }
      } catch {
        setErrorCode(undefined);
        setWidgetState("error");
      }
    });

    return () => {
      disposed = true;
      if (renderWatchdog !== null) window.clearTimeout(renderWatchdog);
      if (iframeObserver) iframeObserver.disconnect();
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore
        }
        widgetIdRef.current = null;
      }
    };
  }, [isDesktopWebview, siteKey, theme, reloadAttempt]);

  useEffect(() => {
    if (!resetNonce || !widgetIdRef.current || !window.turnstile) return;
    try {
      window.turnstile.reset(widgetIdRef.current);
      onTokenRef.current("");
    } catch {
      // ignore
    }
  }, [resetNonce]);

  if (isDesktopWebview) {
    return (
      <div className="rounded-btn border border-rule bg-sunken/70 px-3 py-2.5 text-caption text-ink-2">
        <p className="leading-relaxed">
          该服务器已开启网页人机验证，请在默认浏览器中打开完成验证后回到桌面端登录。
        </p>
        <button
          type="button"
          onClick={() => void nativeBridge.openExternalUrl(serverUrl)}
          className="mt-2 inline-flex items-center gap-1.5 rounded-btn border border-rule-strong bg-surface px-2.5 py-1 font-medium text-ink transition-colors hover:bg-hover"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          <span>在浏览器中打开</span>
        </button>
      </div>
    );
  }

  return (
    <div data-testid="turnstile-widget-wrap" className="space-y-1.5">
      <div className="relative min-h-[65px] w-full">
        {widgetState === "loading" && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 rounded-btn border border-rule bg-sunken/60 px-3 text-caption text-ink-2">
            <Loader2 className="h-4 w-4 animate-spin text-ink-3" />
            <span>正在加载安全人机验证…</span>
          </div>
        )}
        <div
          ref={containerRef}
          className={widgetState === "error" ? "hidden" : "min-h-[65px] w-full"}
        />
        {widgetState === "error" && (
          <div
            data-testid="turnstile-error-box"
            className="rounded-btn border border-collide/35 bg-collide-soft/50 px-3 py-2.5 text-caption text-collide"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="leading-relaxed">{describeTurnstileError(errorCode)}</p>
                <button
                  type="button"
                  data-testid="turnstile-retry-btn"
                  onClick={() => {
                    onTokenRef.current("");
                    setReloadAttempt((n) => n + 1);
                  }}
                  className="inline-flex items-center gap-1 rounded-btn border border-collide/35 bg-surface px-2.5 py-1 font-medium text-ink hover:bg-hover"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>重新加载验证</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

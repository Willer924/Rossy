import { ExternalLink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isTauriRuntime, nativeBridge } from "../api";

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: "light" | "dark" | "auto";
      language?: string;
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    },
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let turnstileScriptPromise: Promise<TurnstileApi | null> | null = null;

function loadTurnstileScript(): Promise<TurnstileApi | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (turnstileScriptPromise) return turnstileScriptPromise;

  turnstileScriptPromise = new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[data-rossy-turnstile="1"]',
    );
    const finish = () => resolve(window.turnstile ?? null);
    if (existing) {
      existing.addEventListener("load", finish, { once: true });
      existing.addEventListener("error", () => resolve(null), { once: true });
      setTimeout(finish, 4000);
      return;
    }
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.dataset.rossyTurnstile = "1";
    script.onload = finish;
    script.onerror = () => {
      turnstileScriptPromise = null;
      resolve(null);
    };
    document.head.appendChild(script);
  });
  return turnstileScriptPromise;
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
  const [loadFailed, setLoadFailed] = useState(false);

  const isDesktopWebview = isTauriRuntime();

  useEffect(() => {
    if (isDesktopWebview || !siteKey) return;
    let disposed = false;
    setLoadFailed(false);

    void loadTurnstileScript().then((api) => {
      if (disposed || !containerRef.current) return;
      if (!api) {
        setLoadFailed(true);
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
      try {
        widgetIdRef.current = api.render(containerRef.current, {
          sitekey: siteKey,
          theme,
          language: "zh-CN",
          callback: (token) => {
            if (!disposed) onTokenRef.current(token);
          },
          "expired-callback": () => {
            if (!disposed) onTokenRef.current("");
          },
          "error-callback": () => {
            if (!disposed) {
              onTokenRef.current("");
              setLoadFailed(true);
            }
          },
        });
      } catch {
        setLoadFailed(true);
      }
    });

    return () => {
      disposed = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore
        }
        widgetIdRef.current = null;
      }
    };
  }, [isDesktopWebview, siteKey, theme]);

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
    <div className="space-y-1">
      <div ref={containerRef} className="min-h-[65px]" />
      {loadFailed && (
        <p className="text-caption text-collide">
          安全验证组件加载失败，请检查网络能否访问 Cloudflare 后刷新页面重试。
        </p>
      )}
    </div>
  );
}

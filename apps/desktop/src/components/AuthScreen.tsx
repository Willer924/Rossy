import {
  AlertCircle,
  ArrowLeft,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Eye,
  EyeOff,
  FolderKanban,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  Moon,
  Sun,
  Ticket,
  User,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { isTauriRuntime, nativeBridge, rossyApi } from "../api";
import {
  detectDefaultServerUrl,
  isLocalServerUrl,
  loadDeviceSettings,
  parseInviteInput,
  saveDeviceSettings,
  upsertSavedProfile,
} from "../authStorage";
import { LanguageToggle, useI18n } from "../i18n";
import type {
  AuthStatusResponse,
  InvitePreviewResponse,
  SavedAccountProfile,
} from "../types";
import { solveAuthChallenge } from "../utils/authChallenge";
import { getDesktopDeviceLabel } from "../utils/platform";
import { applyThemeMode, resolveThemeMode } from "../utils/theme";
import {
  AntigravityIcon,
  ClaudeIcon,
  CodexIcon,
  DingTalkIcon,
  FeishuIcon,
  GitHubIcon,
  WeComIcon,
  WorkBuddyIcon,
} from "./BrandIcons";
import { DyadBadge } from "./DyadBadge";
import { TurnstileWidget } from "./TurnstileWidget";

type AuthTab = "login" | "register" | "join" | "bootstrap" | "reset";

const SPECIALTY_PRESETS = [
  { zh: "产品", en: "Product" },
  { zh: "设计", en: "Design" },
  { zh: "前端", en: "Frontend" },
  { zh: "后端", en: "Backend" },
  { zh: "测试", en: "QA" },
  { zh: "运营", en: "Ops" },
] as const;

function readInviteCodeFromLocation(): string {
  if (typeof window === "undefined") return "";
  try {
    const sp = new URLSearchParams(window.location.search);
    return (sp.get("invite") || sp.get("code") || "").trim();
  } catch {
    return "";
  }
}

function formatHostLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return rawUrl.replace(/^https?:\/\//, "").replace(/\/.*$/, "") || "getrossy.me";
  }
}

function computeHeroDagScale(): number {
  if (typeof window === "undefined") return 1;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const colW = Math.min(vw * 0.58 - (vw >= 1380 ? 112 : 72), 724);
  const scaleW = Math.min(1, Math.max(0.68, colW / 724));
  const maxDagH = vh <= 735 ? 182 : vh <= 790 ? 196 : vh < 860 ? 210 : 224;
  const scaleH = Math.min(1, maxDagH / 224);
  return Math.min(scaleW, scaleH);
}

/**
 * Borderless Open-Linen 3-Node V2-A Interactive Atelier DAG (matches approved V2-Final).
 * Floats directly on Mineral Linen / Carbon Obsidian with zero enclosing window frame.
 */
function HeroOpenLinenDag({
  t,
}: {
  t: (zh: string, en: string) => string;
}) {
  const [gateApproved, setGateApproved] = useState(false);
  const [dagScale, setDagScale] = useState<number>(computeHeroDagScale);

  useEffect(() => {
    const onResize = () => setDagScale(computeHeroDagScale());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const scaledHeight = Math.round(224 * dagScale);

  return (
    <div
      className="relative w-full max-w-[724px] shrink-0 select-none"
      style={{ marginTop: "clamp(12px, 2.2vh, 26px)", height: scaledHeight }}
    >
      <div
        className="relative h-[224px] w-[724px] origin-top-left"
        style={{ transform: `scale(${dagScale})` }}
      >
        {/* Silky SVG bezier wires & collision tension arc */}
        <svg
          className="pointer-events-none absolute inset-0 z-[2] h-[224px] w-[724px] overflow-visible"
          viewBox="0 0 724 224"
          fill="none"
          aria-hidden="true"
        >
          <defs>
            <marker
              id="v2f-coral"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5.5"
              markerHeight="5.5"
              orient="auto"
            >
              <path
                d="M 1 1.5 L 8.5 5 L 1 8.5"
                stroke="var(--color-accent)"
                strokeWidth="1.75"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </marker>
            <marker
              id="v2f-sage"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5.5"
              markerHeight="5.5"
              orient="auto"
            >
              <path
                d="M 1 1.5 L 8.5 5 L 1 8.5"
                stroke="var(--color-done)"
                strokeWidth="1.75"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </marker>
            <marker
              id="v2f-muted"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto"
            >
              <path
                d="M 1 1.5 L 8.5 5 L 1 8.5"
                stroke="var(--color-rule-strong)"
                strokeWidth="1.6"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </marker>
          </defs>

          {/* Whisper-faint architectural '+' drafting ticks resting directly on open canvas */}
          <g stroke="var(--grid-tick)" strokeWidth="1">
            <path d="M 120 18 h 7 M 123.5 14.5 v 7" />
            <path d="M 300 18 h 7 M 303.5 14.5 v 7" />
            <path d="M 120 198 h 7 M 123.5 194.5 v 7" />
            <path d="M 300 198 h 7 M 303.5 194.5 v 7" />
          </g>

          {/* Curve 1: Card 1 (220, 111) -> Gate Pill (344, 52) -> Card 2 (454, 52) */}
          <path
            d="M 220 111 C 264 111, 254 52, 304 52 L 454 52"
            stroke={gateApproved ? "var(--color-done)" : "var(--color-accent)"}
            strokeWidth="1.85"
            strokeDasharray={gateApproved ? undefined : "5 4"}
            className={gateApproved ? undefined : "rossy-flow-dash"}
            markerEnd={gateApproved ? "url(#v2f-sage)" : "url(#v2f-coral)"}
          />
          <circle
            cx="220"
            cy="111"
            r="3.2"
            fill="var(--color-surface)"
            stroke={gateApproved ? "var(--color-done)" : "var(--color-accent)"}
            strokeWidth="1.6"
          />

          {/* Curve 2: Card 1 (220, 111) -> Card 3 (454, 174) [Calm Neutral Dependency] */}
          <path
            d="M 220 111 C 304 111, 336 174, 454 174"
            stroke="var(--color-rule-strong)"
            strokeWidth="1.35"
            markerEnd="url(#v2f-muted)"
          />

          {/* Collision Tension Arc: Card 2 Bottom (590, 90) <-> Card 3 Top (590, 132) */}
          <path
            d="M 590 90 L 590 132"
            stroke="var(--color-collide)"
            strokeWidth="1.6"
            strokeDasharray="3 3"
          />
          <circle cx="590" cy="90" r="3" fill="var(--color-collide)" />
          <circle cx="590" cy="132" r="3" fill="var(--color-collide)" />
        </svg>

        {/* Interactive Consent Gate Pill Centered Cleanly on Open-Linen Coral Curve */}
        <button
          type="button"
          aria-pressed={gateApproved}
          data-testid="hero-consent-toggle-btn"
          onClick={() => setGateApproved((prev) => !prev)}
          style={{ left: 344, top: 52 }}
          className={`absolute z-[9] inline-flex h-[30px] -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-btn pl-[7px] pr-2.5 text-caption font-medium text-accent-fg ring-[3px] ring-paper transition-colors ${
            gateApproved
              ? "bg-done shadow-paper"
              : "bg-accent shadow-paper hover:bg-accent-hover"
          }`}
        >
          <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-sm border border-white/35 bg-white/20 px-1 font-mono text-caption leading-none">
            {gateApproved ? "✓" : "↵"}
          </span>
          <span>
            {gateApproved
              ? t("Codex 已直读 · 0.4s", "Read by Codex · 0.4s")
              : t("同意并推给 Codex", "Approve & Push to Codex")}
          </span>
        </button>

        {/* Compact Hazard Crimson Collision Tag Centered Between Dev Cards */}
        <div
          style={{
            left: 590,
            top: 111,
            backgroundColor: "color-mix(in srgb, var(--color-collide) 14%, var(--color-surface))",
          }}
          className="absolute z-[9] inline-flex h-[24px] -translate-x-1/2 -translate-y-1/2 items-center gap-1 whitespace-nowrap rounded-tag border border-collide/40 px-2 text-caption font-medium text-collide ring-[3px] ring-paper"
        >
          <span aria-hidden>▲</span>
          <span className="font-mono">types.ts</span>
          <span>· {t("2 人改重", "2 edits")}</span>
        </div>

        {/* CARD 1 (Left — General Editorial Deliverable Card): 0, 56, w=220, h=110 */}
        <article
          style={{ left: 0, top: 56, width: 220, height: 110 }}
          className="surface-plate absolute z-[5] flex flex-col overflow-hidden rounded-card shadow-paper"
        >
          <div className="mx-3 mt-1.5 h-0.5 shrink-0 bg-ink/50" />
          <div className="flex flex-1 flex-col justify-center gap-1 px-3 py-1.5">
            <div className="flex items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1.5 text-caption font-medium text-done">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-done" />
                <span>{t("已定稿", "Finalized")}</span>
              </span>
              <DyadBadge
                memberId="hero_chen"
                memberName={t("陈", "C")}
                agentKind="workbuddy"
                agentName="WorkBuddy"
                size="xs"
              />
            </div>
            <div className="truncate text-body font-semibold leading-tight text-ink">
              {t("需求定稿 · 飞书 PRD v2", "Spec Frozen · Feishu PRD v2")}
            </div>
            <div className="truncate text-caption text-ink-2">
              {t("宽限期与错误码口径已冻结", "Grace window & error codes locked")}
            </div>
          </div>
          <div className="mt-auto flex h-[26px] shrink-0 items-center justify-between border-t border-rule/80 bg-sunken/45 px-3 text-caption">
            <span className="inline-flex min-w-0 items-center gap-1 truncate font-medium text-done">
              <FeishuIcon className="h-3 w-3 shrink-0" />
              <span>✓ {t("已验收", "Verified")}</span>
            </span>
            <span className="shrink-0 font-mono">
              <span className="text-done">+42</span>
              <span className="ml-1 text-accent">-8</span>
            </span>
          </div>
        </article>

        {/* CARD 2 (Top-Right — Dev Technical Plate, Active Coral -> Sage on Approve): 456, 6, w=268, h=84 */}
        <article
          style={{ left: 456, top: 6, width: 268, height: 84 }}
          className={`absolute z-[5] flex flex-col overflow-hidden rounded-card bg-surface shadow-paper transition-colors ${
            gateApproved
              ? "border border-done ring-1 ring-done/30"
              : "border border-accent ring-1 ring-accent/30"
          }`}
        >
          <div className="flex flex-1 flex-col justify-center gap-1 px-3 py-1.5">
            <div className="flex items-center justify-between gap-1.5">
              <span
                className={`inline-flex items-center gap-1.5 text-caption font-medium ${
                  gateApproved ? "text-done" : "text-accent"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    gateApproved ? "bg-done" : "bg-accent"
                  }`}
                />
                <span>
                  {gateApproved
                    ? t("Codex 已直读", "Read by Codex")
                    : t("待批准直读", "Awaiting Approval")}
                </span>
              </span>
              <DyadBadge
                memberId="hero_wang"
                memberName={t("王", "W")}
                agentKind="codex"
                agentName="OpenAI Codex"
                active
                size="xs"
              />
            </div>
            <div className="truncate text-body font-semibold leading-tight text-ink">
              {t("Token 刷新宽限期接口", "Token Refresh Grace API")}
            </div>
          </div>
          <div className="mt-auto flex h-[26px] shrink-0 items-center justify-between border-t border-rule/80 bg-sunken/45 px-3 text-caption">
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-mono text-ink-2">
              <GitHubIcon className="h-3 w-3 shrink-0 opacity-75" />
              <span className="truncate">#42 feat/auth-refresh</span>
            </span>
            <span className="shrink-0 font-medium text-done">{t("CI 通过", "CI Pass")}</span>
          </div>
        </article>

        {/* CARD 3 (Bottom-Right — Dev Technical Plate): 456, 132, w=268, h=84 */}
        <article
          style={{ left: 456, top: 132, width: 268, height: 84 }}
          className="surface-plate absolute z-[5] flex flex-col overflow-hidden rounded-card shadow-paper"
        >
          <div className="flex flex-1 flex-col justify-center gap-1 px-3 py-1.5">
            <div className="flex items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1.5 text-caption font-medium text-ink-2">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-ink-3" />
                <span>{t("进行中", "In Progress")}</span>
              </span>
              <DyadBadge
                memberId="hero_li"
                memberName={t("李", "L")}
                agentKind="antigravity"
                agentName="Google Antigravity"
                active
                size="xs"
              />
            </div>
            <div className="truncate text-body font-semibold leading-tight text-ink">
              {t("超时弹窗与实时画布交互", "Timeout Modal & Live Canvas")}
            </div>
          </div>
          <div className="mt-auto flex h-[26px] shrink-0 items-center justify-between border-t border-rule/80 bg-sunken/45 px-3 text-caption">
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-mono text-ink-2">
              <GitHubIcon className="h-3 w-3 shrink-0 opacity-75" />
              <span className="truncate">#43 feat/timeout-modal</span>
            </span>
            <span className="shrink-0 font-medium text-done">{t("CI 通过", "CI Pass")}</span>
          </div>
        </article>
      </div>
    </div>
  );
}

export function AuthScreen({
  mode = "fullscreen",
  initialServerUrl,
  initialEmail,
  expiredProfile,
  otherValidProfiles,
  onSwitchValidProfile,
  onDismissExpiredProfile,
  onAuthenticated,
  onClose,
}: {
  mode?: "fullscreen" | "modal";
  initialServerUrl?: string;
  initialEmail?: string;
  expiredProfile?: SavedAccountProfile;
  otherValidProfiles?: SavedAccountProfile[];
  onSwitchValidProfile?: (profile: SavedAccountProfile) => void;
  onDismissExpiredProfile?: (profileId: string) => void;
  onAuthenticated: (profile: SavedAccountProfile) => void;
  onClose?: () => void;
}) {
  const { locale, t, trError } = useI18n();
  const [serverUrl, setServerUrl] = useState(
    () => (initialServerUrl || detectDefaultServerUrl()).replace(/\/$/, ""),
  );
  const initialInviteCode = readInviteCodeFromLocation();
  const [status, setStatus] = useState<AuthStatusResponse | null>(null);
  const [checking, setChecking] = useState(true);
  const [serverError, setServerError] = useState<string | null>(null);
  const [showServerEditor, setShowServerEditor] = useState(false);
  const [serverDirty, setServerDirty] = useState(false);
  const [tab, setTab] = useState<AuthTab>(() => (initialInviteCode ? "join" : "login"));
  const [busy, setBusy] = useState(false);
  const [githubBusy, setGithubBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() =>
    resolveThemeMode(loadDeviceSettings().themeMode ?? "light"),
  );

  // Login form
  const prefillEmail = (() => {
    const candidate = (initialEmail ?? expiredProfile?.email ?? "").trim();
    return candidate && !candidate.endsWith("@rossy.local") ? candidate : "";
  })();
  const [email, setEmail] = useState(prefillEmail);
  const [password, setPassword] = useState("");

  // Public self-registration form (minimal: email + OTP + password; display name editable after login)
  const [regEmail, setRegEmail] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [regCode, setRegCode] = useState("");
  const [regCodeSending, setRegCodeSending] = useState(false);
  const [regCodeCooldown, setRegCodeCooldown] = useState(0);

  // Reset password via email OTP form
  const [resetEmail, setResetEmail] = useState("");
  const [resetCode, setResetCode] = useState("");
  const [resetNewPassword, setResetNewPassword] = useState("");
  const [resetCodeSending, setResetCodeSending] = useState(false);
  const [resetCodeCooldown, setResetCodeCooldown] = useState(0);

  // Cloudflare Turnstile token (shared per active form view) & invisible bot honeypot
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileResetNonce, setTurnstileResetNonce] = useState(0);
  const [honeypot, setHoneypot] = useState("");

  // Join with invite form
  const [inviteRaw, setInviteRaw] = useState(initialInviteCode);
  const [invitePreview, setInvitePreview] = useState<InvitePreviewResponse | null>(null);
  const [inviteChecking, setInviteChecking] = useState(false);
  const [invitePreviewUnsupported, setInvitePreviewUnsupported] = useState(false);
  const [editingInviteCode, setEditingInviteCode] = useState(false);
  const [joinName, setJoinName] = useState("");
  const [joinEmail, setJoinEmail] = useState("");
  const [joinPassword, setJoinPassword] = useState("");
  const [joinTags, setJoinTags] = useState<string[]>([]);
  const [joinKeywords, setJoinKeywords] = useState("");
  const [showJoinOptional, setShowJoinOptional] = useState(false);

  // Bootstrap fresh workspace form
  const [wsName, setWsName] = useState("我的团队");
  const [wsProject, setWsProject] = useState("第一个项目");
  const [bootName, setBootName] = useState("");
  const [bootEmail, setBootEmail] = useState("");
  const [bootPassword, setBootPassword] = useState("");
  const [bootToken, setBootToken] = useState("");

  // F19: only the most recent probe may update the status panel.
  const probeSeqRef = useRef(0);
  const inviteCheckSeqRef = useRef(0);
  const serverInputRef = useRef<HTMLInputElement | null>(null);

  const probeServer = useCallback(
    async (targetUrl: string) => {
      const seq = ++probeSeqRef.current;
      setChecking(true);
      setServerError(null);
      try {
        const clean = targetUrl.trim().replace(/\/$/, "");
        const res = await rossyApi.getAuthStatus(clean);
        if (seq !== probeSeqRef.current) return;
        setStatus(res);
        setServerDirty(false);
        if (!initialInviteCode && !res.initialized) {
          setTab(res.publicSignupEnabled ? "register" : "bootstrap");
        }
      } catch (err) {
        if (seq !== probeSeqRef.current) return;
        setStatus(null);
        setServerError(
          err instanceof Error
            ? t(
                `连不上服务器：${err.message}。请检查地址，或确认服务器已经启动。`,
                `Cannot reach server: ${err.message}. Check the URL or make sure the server is running.`,
              )
            : t(
                "连不上服务器。请检查地址，或确认服务器已经启动。",
                "Cannot reach server. Check the URL or make sure the server is running.",
              ),
        );
        setShowServerEditor(true);
      } finally {
        if (seq === probeSeqRef.current) setChecking(false);
      }
    },
    [initialInviteCode, t],
  );

  // F19: an invite link pointing at a different server must be explicitly confirmed
  // (phishing guard) instead of silently replacing the server address.
  const [inviteServerPrompt, setInviteServerPrompt] = useState<string | null>(null);

  const verifyInviteCode = useCallback(
    async (rawInput: string, targetServerUrl?: string) => {
      const parsed = parseInviteInput(rawInput);
      const cleanUrl = (targetServerUrl ?? serverUrl).trim().replace(/\/$/, "");
      if (!parsed.inviteCode) {
        setInvitePreview(null);
        setInviteChecking(false);
        return;
      }
      if (parsed.serverUrl && parsed.serverUrl !== cleanUrl) {
        setInviteServerPrompt(parsed.serverUrl);
        setInvitePreview(null);
        setInviteChecking(false);
        return;
      }
      const seq = ++inviteCheckSeqRef.current;
      setInviteChecking(true);
      setError(null);
      try {
        const res = await rossyApi.previewInvite(cleanUrl, parsed.inviteCode);
        if (seq !== inviteCheckSeqRef.current) return;
        setInvitePreviewUnsupported(false);
        setInvitePreview(res);
        if (res.valid) {
          setEditingInviteCode(false);
        }
      } catch (err) {
        if (seq !== inviteCheckSeqRef.current) return;
        const errStatus = (err as { status?: number })?.status;
        if (errStatus === 404 || errStatus === 405) {
          // Older self-hosted servers without /invite-preview fall back cleanly
          setInvitePreviewUnsupported(true);
          setInvitePreview(null);
        } else {
          setInvitePreview({
            valid: false,
            code: parsed.inviteCode,
            reason: err instanceof Error ? err.message : "暂时无法核验邀请码，请稍后重试",
          });
        }
      } finally {
        if (seq === inviteCheckSeqRef.current) setInviteChecking(false);
      }
    },
    [serverUrl],
  );

  useEffect(() => {
    void probeServer(serverUrl);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Handle GitHub OAuth callback fragment (#github_auth=<exchangeCode> or #github_auth_error=<msg>)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const rawHash = window.location.hash.replace(/^#/, "");
    if (!rawHash) return;
    const hp = new URLSearchParams(rawHash);
    const ghCode = hp.get("github_auth")?.trim();
    const ghErr = hp.get("github_auth_error")?.trim();
    if (!ghCode && !ghErr) return;

    // Immediately scrub sensitive hash fragment from URL bar & browser history.
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}`,
    );

    if (ghErr) {
      setError(trError(ghErr));
      return;
    }
    if (!ghCode) return;

    let cancelled = false;
    setGithubBusy(true);
    setBusy(true);
    setError(null);
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    void rossyApi
      .exchangeGithubOAuthCode(cleanUrl, ghCode)
      .then((res) => {
        if (cancelled) return;
        const profile = upsertSavedProfile(cleanUrl, res.user, res.sessionToken);
        onAuthenticated(profile);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(trError(err instanceof Error ? err.message : String(err)));
      })
      .finally(() => {
        if (!cancelled) {
          setGithubBusy(false);
          setBusy(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function handleGithubOAuth(inviteCode?: string) {
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    setGithubBusy(true);
    setError(null);
    const oauthUrl = rossyApi.getGithubOAuthStartUrl(cleanUrl, {
      ...(inviteCode ? { inviteCode } : {}),
      locale,
    });
    window.location.assign(oauthUrl);
  }

  // Auto-verify initial URL invite code once server is ready
  useEffect(() => {
    if (!status || tab !== "join" || !initialInviteCode) return;
    if (invitePreview || inviteChecking) return;
    void verifyInviteCode(initialInviteCode);
  }, [status, tab, initialInviteCode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Debounced live verification when typing/pasting invite code
  useEffect(() => {
    if (tab !== "join" || !status) return;
    const parsed = parseInviteInput(inviteRaw);
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    if (!parsed.inviteCode || (parsed.serverUrl && parsed.serverUrl !== cleanUrl)) {
      return;
    }
    if (invitePreview?.valid && invitePreview.code === parsed.inviteCode && !editingInviteCode) {
      return;
    }
    if (parsed.inviteCode.length < 6) return;
    const timer = setTimeout(() => {
      void verifyInviteCode(inviteRaw);
    }, 360);
    return () => clearTimeout(timer);
  }, [inviteRaw, tab, status, serverUrl, editingInviteCode, invitePreview, verifyInviteCode]);

  // Re-probe automatically when disconnected and the window regains focus (e.g. after running
  // start-rossy.command) or while Tauri finishes starting the local server in the background.
  useEffect(() => {
    if (status) return;
    const onFocus = () => {
      void probeServer(serverUrl);
    };
    window.addEventListener("focus", onFocus);
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (isTauriRuntime() && isLocalServerUrl(serverUrl)) {
      timer = setTimeout(() => {
        void probeServer(serverUrl);
      }, 1400);
    }
    return () => {
      window.removeEventListener("focus", onFocus);
      if (timer) clearTimeout(timer);
    };
  }, [status, serverUrl, probeServer]);

  useEffect(() => {
    if (regCodeCooldown <= 0) return;
    const timer = setTimeout(() => setRegCodeCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(timer);
  }, [regCodeCooldown]);

  useEffect(() => {
    if (resetCodeCooldown <= 0) return;
    const timer = setTimeout(() => setResetCodeCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(timer);
  }, [resetCodeCooldown]);

  function switchTab(next: AuthTab) {
    setTab(next);
    setError(null);
    setNotice(null);
    setShowPassword(false);
    setTurnstileToken("");
    setTurnstileResetNonce((n) => n + 1);
  }

  function handleToggleTheme() {
    const next = resolvedTheme === "dark" ? "light" : "dark";
    setResolvedTheme(next);
    applyThemeMode(next);
    const current = loadDeviceSettings();
    saveDeviceSettings({ ...current, themeMode: next });
  }

  // Auto-parse invite URL if pasted in invite box (e.g. rossy://join?server=...&code=...)
  function handleInviteChange(val: string) {
    setInviteRaw(val);
    setError(null);
    const parsed = parseInviteInput(val);
    const current = serverUrl.trim().replace(/\/$/, "");
    setInviteServerPrompt(
      parsed.serverUrl && parsed.serverUrl !== current ? parsed.serverUrl : null,
    );
    if (!parsed.inviteCode || parsed.inviteCode !== invitePreview?.code) {
      setInvitePreview(null);
    }
  }

  function handleConfirmInviteServer() {
    if (!inviteServerPrompt) return;
    const nextUrl = inviteServerPrompt;
    setServerUrl(nextUrl);
    setInviteServerPrompt(null);
    setInvitePreview(null);
    setError(null);
    void probeServer(nextUrl).then(() => verifyInviteCode(inviteRaw, nextUrl));
  }

  function toggleJoinTag(tag: string) {
    setJoinTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  }

  async function handleStartLocalServer() {
    setBusy(true);
    setError(null);
    try {
      const msg = await nativeBridge.startLocalSyncServer();
      if (msg) {
        await new Promise((r) => setTimeout(r, 900));
        await probeServer(serverUrl);
      } else {
        setError(
          t(
            "没能自动启动。请在终端运行 npm run server:start，或 docker compose up -d。",
            "Could not auto-start local server. Run npm run server:start or docker compose up -d in your terminal.",
          ),
        );
      }
    } catch (err) {
      setError(trError(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  async function handleLogin(overrideEmail?: string, overridePassword?: string) {
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    const targetEmail = (overrideEmail ?? email).trim();
    const targetPwd = overridePassword ?? password;
    if (!targetEmail || !targetPwd) {
      setError(t("请输入邮箱和密码", "Please enter your email and password."));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await rossyApi.login(cleanUrl, {
        email: targetEmail,
        password: targetPwd,
        deviceLabel: getDesktopDeviceLabel(isTauriRuntime()),
      });
      const profile = upsertSavedProfile(cleanUrl, res.user, res.sessionToken);
      onAuthenticated(profile);
    } catch (err) {
      setError(trError(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  async function handleJoin() {
    const parsed = parseInviteInput(inviteRaw);
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    if (!parsed.inviteCode) {
      setError(
        t(
          "请填写邀请码，或粘贴 rossy://join 开头的邀请链接",
          "Please enter an invite code or paste an invite link.",
        ),
      );
      return;
    }
    if (parsed.serverUrl && parsed.serverUrl !== cleanUrl) {
      setInviteServerPrompt(parsed.serverUrl);
      setError(
        t(
          `邀请链接指向另一台服务器（${parsed.serverUrl}），确认可信后请先点击上方切换到这台服务器`,
          `This invite points to another server (${parsed.serverUrl}). Confirm above to switch first.`,
        ),
      );
      return;
    }
    const extraKeywords = joinKeywords
      .split(/[,，、\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const mergedKeywords = Array.from(new Set([...joinTags, ...extraKeywords]));

    setBusy(true);
    setError(null);
    try {
      const res = await rossyApi.joinWithInvite(cleanUrl, {
        inviteCode: parsed.inviteCode,
        email: joinEmail.trim(),
        password: joinPassword,
        displayName: joinName.trim(),
        ...(mergedKeywords.length > 0 ? { keywords: mergedKeywords } : {}),
        deviceLabel: getDesktopDeviceLabel(isTauriRuntime()),
      });
      const profile = upsertSavedProfile(cleanUrl, res.user, res.sessionToken);
      onAuthenticated(profile);
    } catch (err) {
      setError(trError(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  async function handleSendOtpCode(purpose: "register" | "reset_password") {
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    const targetEmail = (purpose === "register" ? regEmail : resetEmail).trim();
    if (!targetEmail || !targetEmail.includes("@")) {
      setError(t("请先填写有效的邮箱地址", "Please enter a valid email address first."));
      return;
    }
    if (status?.turnstileSiteKey && !turnstileToken) {
      setError(t("请先完成安全人机验证", "Please complete the human verification check first."));
      return;
    }
    const setSending = purpose === "register" ? setRegCodeSending : setResetCodeSending;
    const setCooldown = purpose === "register" ? setRegCodeCooldown : setResetCodeCooldown;
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      let challengeProof: Awaited<ReturnType<typeof solveAuthChallenge>> | undefined;
      if (status?.antiAbuseChallengeRequired && !status?.turnstileSiteKey) {
        const { challenge } = await rossyApi.getAuthChallenge(cleanUrl);
        challengeProof = await solveAuthChallenge(challenge);
      }
      const res = await rossyApi.sendEmailVerificationCode(cleanUrl, {
        email: targetEmail,
        purpose,
        locale,
        ...(turnstileToken ? { turnstileToken } : {}),
        ...(challengeProof ? { challengeProof } : {}),
        ...(honeypot ? { honeypot } : {}),
      });
      setCooldown(res.cooldownSeconds || 60);
      setNotice(
        t(
          res.message,
          `Verification code sent to ${targetEmail}. Check your inbox (valid for ${res.expiresInMinutes || 10} min).`,
        ),
      );
      if (status?.turnstileSiteKey) {
        setTurnstileToken("");
        setTurnstileResetNonce((n) => n + 1);
      }
    } catch (err) {
      setError(trError(err instanceof Error ? err.message : String(err)));
      if (status?.turnstileSiteKey) {
        setTurnstileToken("");
        setTurnstileResetNonce((n) => n + 1);
      }
    } finally {
      setSending(false);
    }
  }

  async function handleResetPassword() {
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    const targetEmail = resetEmail.trim();
    const cleanCode = resetCode.trim();
    if (!targetEmail || !cleanCode || !resetNewPassword) {
      setError(
        t(
          "请完整填写邮箱、6 位验证码和新密码",
          "Please fill in your email, 6-digit code, and new password.",
        ),
      );
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await rossyApi.resetPasswordWithCode(cleanUrl, {
        email: targetEmail,
        code: cleanCode,
        newPassword: resetNewPassword,
      });
      setEmail(targetEmail);
      setPassword("");
      setResetCode("");
      setResetNewPassword("");
      setTab("login");
      setShowPassword(false);
      setNotice(
        t(
          "密码已重置成功，原登录会话已失效，请使用新密码登录。",
          "Password updated. Previous sessions were revoked — sign in with your new password.",
        ),
      );
    } catch (err) {
      setError(trError(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  async function handleRegister() {
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    if (!regEmail.trim() || !regPassword) {
      setError(t("请填写邮箱和密码", "Please enter your email and password."));
      return;
    }
    if (status?.emailVerificationRequired && !/^\d{6}$/.test(regCode.trim())) {
      setError(
        t("请先获取并填写 6 位邮箱验证码", "Please request and enter the 6-digit email code."),
      );
      return;
    }
    if (!status?.emailVerificationRequired && status?.turnstileSiteKey && !turnstileToken) {
      setError(t("请先完成安全人机验证", "Please complete the human verification check first."));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await rossyApi.registerWorkspace(cleanUrl, {
        email: regEmail.trim(),
        password: regPassword,
        seedStarterNodes: true,
        locale,
        deviceLabel: getDesktopDeviceLabel(isTauriRuntime()),
        ...(status?.emailVerificationRequired ? { verificationCode: regCode.trim() } : {}),
        ...(!status?.emailVerificationRequired && turnstileToken ? { turnstileToken } : {}),
        ...(honeypot ? { honeypot } : {}),
      });
      const profile = upsertSavedProfile(cleanUrl, res.user, res.sessionToken);
      onAuthenticated(profile);
    } catch (err) {
      setError(trError(err instanceof Error ? err.message : String(err)));
      if (!status?.emailVerificationRequired && status?.turnstileSiteKey) {
        setTurnstileToken("");
        setTurnstileResetNonce((n) => n + 1);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleBootstrap() {
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    setBusy(true);
    setError(null);
    try {
      const res = await rossyApi.bootstrapWorkspace(cleanUrl, {
        workspaceName: wsName.trim() || t("我的团队", "My Team"),
        initialProjectName: wsProject.trim() || t("第一个项目", "First Project"),
        displayName: bootName.trim(),
        email: bootEmail.trim(),
        password: bootPassword,
        ...(bootToken.trim() ? { bootstrapToken: bootToken.trim() } : {}),
        deviceLabel: getDesktopDeviceLabel(isTauriRuntime()),
      });
      const profile = upsertSavedProfile(cleanUrl, res.user, res.sessionToken);
      onAuthenticated(profile);
    } catch (err) {
      setError(trError(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  // Crisp hairline archival inputs (Atelier Instrument)
  const hairlineInputCls =
    "h-[40px] w-full rounded-btn border border-rule bg-elevated px-3 text-body text-ink outline-none transition-colors placeholder:text-ink-3 hover:border-rule-strong focus:border-ink";
  const hairlineIconInputCls =
    "h-[40px] w-full rounded-btn border border-rule bg-elevated pl-9 pr-3 text-body text-ink outline-none transition-colors placeholder:text-ink-3 hover:border-rule-strong focus:border-ink";
  const hairlinePwdInputCls =
    "h-[40px] w-full rounded-btn border border-rule bg-elevated pl-9 pr-10 text-body text-ink outline-none transition-colors placeholder:text-ink-3 hover:border-rule-strong focus:border-ink";

  // Carbon-Ink primary CTA with recessed coral [→] hardware arrow keycap
  const renderPrimaryCta = (label: string, loadingLabel: string, disabled: boolean, testId?: string) => (
    <button
      type="submit"
      disabled={disabled}
      data-testid={testId}
      className="group mt-1 flex h-[42px] w-full items-center justify-between rounded-btn bg-ink pl-4 pr-2 text-body font-medium text-ink-fg shadow-paper transition-colors hover:bg-ink-hover disabled:pointer-events-none disabled:opacity-50"
    >
      <span className="inline-flex items-center gap-2">
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}
        <span>{busy ? loadingLabel : label}</span>
      </span>
      <span
        aria-hidden
        className="inline-flex h-7 w-7 items-center justify-center rounded-tag bg-accent font-mono text-body text-accent-fg transition-transform group-hover:translate-x-0.5"
      >
        →
      </span>
    </button>
  );

  // Clean hairline mode tabs at top of the Archival Paper Auth Sheet
  const secondaryTabSpec: { id: AuthTab; label: string; testId?: string } =
    status?.publicSignupEnabled
      ? { id: "register", label: t("注册", "Sign Up"), testId: "auth-tab-register" }
      : status && !status.initialized
        ? { id: "bootstrap", label: t("创建空间", "Initialize") }
        : { id: "join", label: t("加入团队", "Join Team"), testId: "auth-tab-join" };

  const sheetTabs: Array<{ id: AuthTab; label: string; testId?: string }> = [
    { id: "login", label: t("登录", "Sign In"), testId: "auth-tab-login" },
    secondaryTabSpec,
  ];

  const isInviteVerified = Boolean(invitePreview?.valid && !editingInviteCode);
  const showJoinProfileStep = isInviteVerified || invitePreviewUnsupported;

  const renderGithubSsoSection = (labelZh: string, labelEn: string, inviteCode?: string) => {
    if (!status?.githubOAuthEnabled) return null;
    return (
      <div className="mt-3">
        <div className="mb-2.5 flex items-center gap-3 text-caption text-ink-3">
          <span className="h-px flex-1 bg-rule" />
          <span>{t("或", "or")}</span>
          <span className="h-px flex-1 bg-rule" />
        </div>
        <button
          type="button"
          disabled={busy || githubBusy}
          data-testid="auth-github-oauth-btn"
          onClick={() => handleGithubOAuth(inviteCode)}
          className="flex h-[38px] w-full items-center justify-center gap-2 rounded-btn border border-rule bg-elevated px-3 text-caption font-medium text-ink transition-colors hover:border-rule-strong hover:bg-sunken/50 disabled:pointer-events-none disabled:opacity-50"
        >
          {githubBusy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <GitHubIcon className="h-4 w-4 shrink-0" />
          )}
          <span>{githubBusy ? t("正在连接 GitHub…", "Connecting GitHub…") : t(labelZh, labelEn)}</span>
        </button>
      </div>
    );
  };

  // Collapsible self-hosted server switcher (hidden by default when server is reachable)
  const renderServerPanel = () => {
    if (!showServerEditor && !serverError) return null;
    return (
      <div className="border-t border-rule bg-paper/75 px-6 py-3 text-caption xl:px-7">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label htmlFor="rossy-server-url" className="font-medium text-ink">
            {t("服务器地址", "Server URL")}
          </label>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 text-caption">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  checking ? "bg-ink-3" : status && !serverDirty ? "bg-done" : "bg-collide"
                }`}
              />
              <span
                className={
                  checking
                    ? "text-ink-3"
                    : status && !serverDirty
                      ? "text-done"
                      : "text-collide"
                }
              >
                {checking
                  ? t("连接中…", "Connecting…")
                  : status && !serverDirty
                    ? t("已连接", "Connected")
                    : t("未连接", "Offline")}
              </span>
            </span>
            {!serverError && (
              <button
                type="button"
                onClick={() => setShowServerEditor(false)}
                className="text-ink-3 transition-colors hover:text-ink"
              >
                {t("收起", "Hide")}
              </button>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            ref={serverInputRef}
            id="rossy-server-url"
            data-testid="server-url-input"
            type="text"
            value={serverUrl}
            onChange={(e) => {
              setServerUrl(e.target.value);
              setServerDirty(true);
              setStatus(null);
              setServerError(null);
              setInvitePreview(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void probeServer(serverUrl);
              }
            }}
            placeholder="https://rossy.yourteam.com"
            className="h-[36px] min-w-0 flex-1 rounded-btn border border-rule bg-elevated px-2.5 font-mono text-caption text-ink outline-none transition-colors placeholder:text-ink-3 hover:border-rule-strong focus:border-ink"
          />
          <button
            type="button"
            disabled={checking}
            onClick={() => void probeServer(serverUrl)}
            className="h-[36px] shrink-0 rounded-btn border border-rule bg-surface px-3 text-caption font-medium text-ink transition-colors hover:border-rule-strong hover:bg-sunken/60 disabled:opacity-50"
          >
            {t("连接", "Connect")}
          </button>
        </div>
        {serverError && (
          <div className="mt-2 rounded-btn border border-collide/35 bg-collide-soft px-2.5 py-2 text-caption text-collide">
            <div className="leading-relaxed">{serverError}</div>
            {isTauriRuntime() && isLocalServerUrl(serverUrl) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleStartLocalServer()}
                className="mt-2 rounded-btn bg-ink px-2.5 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
              >
                {t("启动本机服务器", "Start local server")}
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  // Crisp #fcfbf9 Archival Paper Auth Sheet (shared between Fullscreen V2-Final & Modal Mode)
  const authSheetCard = (
    <div className="w-full overflow-hidden rounded-card border border-rule bg-surface shadow-paper">
      {/* Top Hairline Switcher: 登录 | 加入团队 (or 注册 / 创建空间) */}
      {tab !== "reset" && (
        <div
          role="tablist"
          aria-label={t("认证模式", "Auth mode")}
          className="grid grid-cols-2 border-b border-rule bg-sunken/45"
        >
          {sheetTabs.map((item, idx) => {
            const active =
              tab === item.id ||
              (item.id === "join" && tab === "bootstrap" && !status?.publicSignupEnabled);
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={item.testId}
                onClick={() => switchTab(item.id)}
                className={`relative flex h-11 items-center justify-center px-5 text-body transition-colors ${
                  idx === 0 ? "border-r border-rule" : ""
                } ${
                  active
                    ? "bg-surface font-semibold text-ink"
                    : "font-medium text-ink-2 hover:bg-hover/40 hover:text-ink"
                }`}
              >
                {active && (
                  <>
                    <span
                      aria-hidden
                      className="absolute inset-x-0 top-0 h-0.5 bg-accent"
                    />
                    <span
                      aria-hidden
                      className="absolute inset-x-0 -bottom-px h-px bg-surface"
                    />
                  </>
                )}
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Sheet Body */}
      <div className="px-6 py-5 xl:px-7 xl:py-6">
        {tab === "reset" ? (
          <div className="mb-4">
            <button
              type="button"
              onClick={() => switchTab("login")}
              className="-ml-1.5 mb-2 inline-flex items-center gap-1.5 rounded-btn px-1.5 py-1 text-caption font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>{t("返回登录", "Back to Sign In")}</span>
            </button>
            <h2 className="text-title font-semibold tracking-tight text-ink">
              {t("重置密码", "Reset password")}
            </h2>
            <p className="mt-1 text-caption text-ink-2">
              {t(
                "通过注册邮箱接收 6 位验证码，重置后原有登录会话将自动退出。",
                "Verify your email with a 6-digit code. Existing sessions will be signed out.",
              )}
            </p>
          </div>
        ) : (
          <div className="mb-4">
            <h2 className="text-title font-semibold tracking-tight text-ink">
              {mode === "modal"
                ? t("切换账号", "Switch account")
                : tab === "join"
                  ? t("加入团队", "Join a team")
                  : tab === "register"
                    ? t("注册 Rossy", "Create your account")
                    : tab === "bootstrap"
                      ? t("创建工作空间", "Create workspace")
                      : t("登录 Rossy", "Sign in to Rossy")}
            </h2>
            <p className="mt-1 text-caption text-ink-2">
              {mode === "modal"
                ? t(
                    "登录后保存在本机，随时可在侧栏切换多个空间。",
                    "Saved locally so you can switch workspaces anytime from the sidebar.",
                  )
                : tab === "join"
                  ? t(
                      "输入队友发来的邀请码或链接即可加入协作。",
                      "Paste an invite code or link from your teammate to join.",
                    )
                  : tab === "register"
                    ? t(
                        "邮箱即可免费开启专属协作空间，空间信息随时可改。",
                        "Start a free workspace with your email — customize details anytime.",
                      )
                    : tab === "bootstrap"
                      ? t(
                          "完成初始化后，你将成为该私有空间的管理员。",
                          "You will become the administrator of this self-hosted workspace.",
                        )
                      : t(
                          "欢迎回来，继续团队协作。",
                          "Welcome back to your team workspace.",
                        )}
            </p>
          </div>
        )}

        {expiredProfile && (
          <div
            role="status"
            data-testid="expired-session-notice"
            className="rossy-fade-up mb-4 rounded-btn border border-wait/35 bg-wait-soft px-3 py-2.5 text-caption text-ink"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 leading-relaxed">
                <span className="font-medium">{expiredProfile.displayName}</span>{" "}
                {t(
                  "的登录状态已失效，请重新登录或切换账号。",
                  "'s session expired. Sign in again or switch accounts.",
                )}
              </div>
              {onDismissExpiredProfile && (
                <button
                  type="button"
                  onClick={() => onDismissExpiredProfile(expiredProfile.id)}
                  title={t("清除本地失效记录", "Dismiss expired account")}
                  aria-label={t("清除本地失效记录", "Dismiss expired account")}
                  className="shrink-0 rounded-tag p-0.5 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {otherValidProfiles && otherValidProfiles.length > 0 && onSwitchValidProfile && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-wait/25 pt-2">
                <span className="text-ink-2">{t("切换已登录账号：", "Switch account:")}</span>
                {otherValidProfiles.map((prof) => (
                  <button
                    key={prof.id}
                    type="button"
                    onClick={() => onSwitchValidProfile(prof)}
                    className="rounded-btn border border-rule bg-surface px-2 py-0.5 font-medium text-ink transition-colors hover:bg-hover"
                  >
                    {prof.displayName} · {prof.workspaceName}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {notice && (
          <div
            role="status"
            data-testid="auth-notice"
            className="rossy-fade-up mb-4 flex items-start gap-2 rounded-btn border border-done/35 bg-done-soft px-3 py-2.5 text-caption text-done"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="leading-relaxed">{notice}</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rossy-fade-up mb-4 flex items-start gap-2 rounded-btn border border-collide/35 bg-collide-soft px-3 py-2.5 text-caption text-collide"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="leading-relaxed">{error}</span>
          </div>
        )}

        {/* TAB 1: Login */}
        {tab === "login" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleLogin();
            }}
            className="rossy-fade-up space-y-3 text-caption"
          >
            <div className="space-y-1.5">
              <label htmlFor="rossy-login-email" className="block font-medium text-ink">
                {t("邮箱", "Email")}
              </label>
              <div className="group relative flex items-center">
                <Mail className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                <input
                  id="rossy-login-email"
                  type="email"
                  autoComplete="email"
                  required
                  autoFocus={mode === "fullscreen"}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t("输入邮箱", "Enter email")}
                  className={hairlineIconInputCls}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="rossy-login-password" className="font-medium text-ink">
                  {t("密码", "Password")}
                </label>
                <button
                  type="button"
                  data-testid="auth-forgot-password"
                  onClick={() => {
                    setResetEmail(email.trim());
                    switchTab("reset");
                  }}
                  className="text-caption text-ink-2 transition-colors hover:text-ink"
                >
                  {t("忘记密码？", "Forgot password?")}
                </button>
              </div>
              <div className="group relative flex items-center">
                <Lock className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                <input
                  id="rossy-login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t("输入密码", "Enter password")}
                  className={hairlinePwdInputCls}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
                  className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                >
                  {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            <div className="pt-1">
              {renderPrimaryCta(
                t("登录", "Sign In"),
                t("登录中…", "Signing in…"),
                busy || !status,
              )}
            </div>

            {renderGithubSsoSection("使用 GitHub 登录", "Continue with GitHub")}

            {/* Cloud signup mode: keep dedicated Join via Invite accessible right below login */}
            {status?.publicSignupEnabled && (
              <button
                type="button"
                data-testid="auth-tab-join"
                onClick={() => switchTab("join")}
                className="flex w-full items-center justify-between gap-2 rounded-btn border border-dashed border-rule-strong bg-paper/60 px-3 py-2 text-left text-caption text-ink-2 transition-colors hover:border-ink/50 hover:text-ink"
              >
                <span className="inline-flex items-center gap-2">
                  <Ticket className="h-3.5 w-3.5 text-accent" />
                  <span>{t("收到邀请码？加入已有团队", "Have an invite code? Join team")}</span>
                </span>
                <span className="font-mono text-ink-3">→</span>
              </button>
            )}

            {/* Demo Mode: 1-Click Real-Session Login Shortcuts */}
            {status?.authMode === "demo" &&
              status.demoAccounts &&
              status.demoAccounts.length > 0 && (
                <div className="border-t border-rule pt-3">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-caption font-medium text-ink-2">
                      {t("体验账号 · 一键登录", "Demo accounts · 1-click sign in")}
                    </span>
                    <span className="font-mono text-caption text-ink-3">
                      {status.demoAccounts[0]?.defaultPassword}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {status.demoAccounts.map((acc) => (
                      <button
                        key={acc.memberId}
                        type="button"
                        disabled={busy}
                        onClick={() => void handleLogin(acc.email, acc.defaultPassword)}
                        className="flex items-center justify-between gap-1.5 rounded-btn border border-rule bg-elevated px-2.5 py-1.5 text-left transition-colors hover:border-rule-strong hover:bg-sunken/50 disabled:opacity-50"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-caption font-semibold text-ink">
                            {acc.displayName}
                          </div>
                          <div className="truncate font-mono text-caption text-ink-3">
                            {acc.email}
                          </div>
                        </div>
                        <span className="shrink-0 text-caption text-ink-3">
                          {acc.workspaceRole === "admin" ? t("管", "Adm") : t("员", "Mem")}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
          </form>
        )}

        {/* TAB 2: Public Self-Registration */}
        {tab === "register" && status?.publicSignupEnabled && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleRegister();
            }}
            className="rossy-fade-up space-y-3 text-caption"
          >
            {/* Invisible honeypot trap against automated form-filling bots */}
            <input
              type="text"
              name="company_website"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              value={honeypot}
              onChange={(e) => setHoneypot(e.target.value)}
              className="sr-only"
            />

            <div className="space-y-1.5">
              <label htmlFor="rossy-reg-email" className="block font-medium text-ink">
                {t("邮箱", "Email")}
              </label>
              <div className="group relative flex items-center">
                <Mail className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                <input
                  id="rossy-reg-email"
                  type="email"
                  autoComplete="email"
                  required
                  autoFocus={mode === "fullscreen"}
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  placeholder={t("输入邮箱", "Enter email")}
                  data-testid="reg-email"
                  className={hairlineIconInputCls}
                />
              </div>
            </div>

            {status.turnstileSiteKey && (
              <TurnstileWidget
                siteKey={status.turnstileSiteKey}
                theme={resolvedTheme}
                serverUrl={serverUrl}
                resetNonce={turnstileResetNonce}
                onToken={setTurnstileToken}
              />
            )}

            {status.emailVerificationRequired && (
              <div className="space-y-1.5">
                <label htmlFor="rossy-reg-code" className="block font-medium text-ink">
                  {t("邮箱验证码", "Verification Code")}
                </label>
                <div className="flex items-center gap-2">
                  <div className="group relative flex flex-1 items-center">
                    <KeyRound className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                    <input
                      id="rossy-reg-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      required
                      value={regCode}
                      onChange={(e) => setRegCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                      placeholder={t("输入 6 位验证码", "6-digit code")}
                      data-testid="reg-verification-code"
                      className={`${hairlineIconInputCls} font-mono tracking-widest placeholder:font-sans placeholder:tracking-normal`}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={regCodeSending || regCodeCooldown > 0 || !regEmail.trim()}
                    onClick={() => void handleSendOtpCode("register")}
                    data-testid="reg-send-code"
                    className="h-[40px] shrink-0 rounded-btn border border-rule-strong bg-elevated px-3 text-caption font-medium text-ink transition-colors hover:bg-sunken/60 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {regCodeSending
                      ? t("发送中…", "Sending…")
                      : regCodeCooldown > 0
                        ? t(`${regCodeCooldown}s 后重发`, `Resend (${regCodeCooldown}s)`)
                        : t("获取验证码", "Send Code")}
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="rossy-reg-password" className="font-medium text-ink">
                  {t("密码", "Password")}
                </label>
                <span
                  className={`inline-flex items-center gap-1 text-caption transition-colors ${
                    regPassword.length >= 6 ? "font-medium text-done" : "text-ink-3"
                  }`}
                >
                  {regPassword.length >= 6 && <Check className="h-3 w-3" />}
                  <span>
                    {regPassword.length >= 6 ? t("已满足 6 位", "6+ chars") : t("至少 6 位", "Min 6 chars")}
                  </span>
                </span>
              </div>
              <div className="group relative flex items-center">
                <Lock className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                <input
                  id="rossy-reg-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  required
                  minLength={6}
                  value={regPassword}
                  onChange={(e) => setRegPassword(e.target.value)}
                  placeholder={t("至少 6 位密码", "At least 6 characters")}
                  data-testid="reg-password"
                  className={hairlinePwdInputCls}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
                  className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                >
                  {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            <div className="pt-1">
              {renderPrimaryCta(
                t("注册", "Sign Up"),
                t("注册中…", "Creating account…"),
                busy || !status,
                "auth-register-submit",
              )}
            </div>

            {renderGithubSsoSection("使用 GitHub 注册", "Sign up with GitHub")}

            <button
              type="button"
              data-testid="auth-tab-join"
              onClick={() => switchTab("join")}
              className="flex w-full items-center justify-between gap-2 rounded-btn border border-dashed border-rule-strong bg-paper/60 px-3 py-2 text-left text-caption text-ink-2 transition-colors hover:border-ink/50 hover:text-ink"
            >
              <span className="inline-flex items-center gap-2">
                <Ticket className="h-3.5 w-3.5 text-accent" />
                <span>{t("收到邀请码？加入已有团队", "Have an invite code? Join team")}</span>
              </span>
              <span className="font-mono text-ink-3">→</span>
            </button>
          </form>
        )}

        {/* TAB 3: Dedicated Join via Invite Code / Ticket Pass */}
        {tab === "join" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!showJoinProfileStep) {
                void verifyInviteCode(inviteRaw);
                return;
              }
              void handleJoin();
            }}
            className="rossy-fade-up space-y-3 text-caption"
          >
            {isInviteVerified && invitePreview ? (
              <div
                data-testid="invite-pass-card"
                className="rounded-card border border-done/40 bg-done-soft/50 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-medium text-done">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{t("有效团队邀请通行证", "Valid team invite pass")}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingInviteCode(true);
                      setError(null);
                    }}
                    className="text-caption font-medium text-ink-2 underline decoration-rule-strong decoration-dashed underline-offset-4 transition-colors hover:text-ink"
                  >
                    {t("更换邀请码", "Change")}
                  </button>
                </div>
                <div className="mt-2 rounded-btn border border-rule bg-surface px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Building2 className="h-3.5 w-3.5 shrink-0 text-ink-2" />
                      <span className="truncate text-body font-semibold text-ink">
                        {invitePreview.workspaceName}
                      </span>
                    </div>
                    <span className="shrink-0 rounded-tag bg-pill-doc px-2 py-0.5 font-medium text-pill-doc-ink">
                      {invitePreview.role === "admin" ? t("管理员", "Admin") : t("团队成员", "Member")}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-1.5 text-caption text-ink-3">
                    <span className="inline-flex items-center gap-1">
                      <FolderKanban className="h-3 w-3" />
                      {invitePreview.projectCount && invitePreview.projectCount > 0
                        ? t(
                            `自动加入 ${invitePreview.projectCount} 个项目`,
                            `Auto-joins ${invitePreview.projectCount} project(s)`,
                          )
                        : t("加入后访问授权项目", "Access granted projects")}
                    </span>
                    <span className="font-mono text-ink-2">{invitePreview.code}</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <label htmlFor="rossy-invite-input" className="block font-medium text-ink">
                  {t("邀请码", "Invite Code")}
                </label>
                <div className="group relative flex items-center">
                  <Ticket className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                  <input
                    id="rossy-invite-input"
                    required
                    autoFocus={mode === "fullscreen"}
                    value={inviteRaw}
                    onChange={(e) => handleInviteChange(e.target.value)}
                    placeholder={t("粘贴邀请码或邀请链接", "Paste invite code or link")}
                    data-testid="invite-code-input"
                    className={`${hairlineIconInputCls} pr-9 font-mono`}
                  />
                  {inviteChecking ? (
                    <Loader2 className="absolute right-2.5 h-4 w-4 animate-spin text-ink-3" />
                  ) : (
                    inviteRaw && (
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={t("清空邀请码", "Clear invite code")}
                        onClick={() => {
                          setInviteRaw("");
                          setInvitePreview(null);
                          setInviteServerPrompt(null);
                          setError(null);
                        }}
                        className="absolute right-2 inline-flex h-6 w-6 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )
                  )}
                </div>

                {invitePreview && !invitePreview.valid && (
                  <div className="flex items-center gap-1.5 text-caption text-collide">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {trError(invitePreview.reason || "") ||
                        t("该邀请码无效，请核对后重试", "Invalid invite code. Check and retry.")}
                    </span>
                  </div>
                )}

                {inviteServerPrompt && (
                  <div className="rounded-btn border border-wait/40 bg-wait-soft/60 px-3 py-2 text-caption text-ink">
                    <div className="leading-relaxed">
                      <span className="font-medium text-wait">
                        {t("邀请链接指向另一台服务器 ", "Invite points to another server ")}
                      </span>
                      <span className="break-all font-mono">{inviteServerPrompt}</span>
                      {t("，请确认可信后切换。", ". Confirm trust before switching.")}
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleConfirmInviteServer}
                      className="mt-2 rounded-btn bg-ink px-2.5 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                    >
                      {t("切换到这台服务器并核验", "Switch server & verify")}
                    </button>
                  </div>
                )}

                {!showJoinProfileStep && (
                  <div className="pt-1">
                    {renderPrimaryCta(
                      t("下一步", "Continue"),
                      t("核验中…", "Verifying…"),
                      inviteChecking || !inviteRaw.trim() || !status || Boolean(inviteServerPrompt),
                    )}
                  </div>
                )}
              </div>
            )}

            {showJoinProfileStep && (
              <div className="rossy-fade-up space-y-3">
                <div className="space-y-1.5">
                  <label htmlFor="rossy-join-name" className="block font-medium text-ink">
                    {t("你的名字", "Your Name")}
                  </label>
                  <div className="group relative flex items-center">
                    <User className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                    <input
                      id="rossy-join-name"
                      required
                      autoFocus
                      value={joinName}
                      onChange={(e) => setJoinName(e.target.value)}
                      placeholder={t("例如：苏晴", "e.g., Alex Chen")}
                      className={hairlineIconInputCls}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="rossy-join-email" className="block font-medium text-ink">
                    {t("邮箱", "Email")}
                  </label>
                  <div className="group relative flex items-center">
                    <Mail className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                    <input
                      id="rossy-join-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={joinEmail}
                      onChange={(e) => setJoinEmail(e.target.value)}
                      placeholder={t("输入邮箱", "Enter email")}
                      className={hairlineIconInputCls}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="rossy-join-password" className="font-medium text-ink">
                      {t("密码", "Password")}
                    </label>
                    <span
                      className={`inline-flex items-center gap-1 text-caption transition-colors ${
                        joinPassword.length >= 6 ? "font-medium text-done" : "text-ink-3"
                      }`}
                    >
                      {joinPassword.length >= 6 && <Check className="h-3 w-3" />}
                      <span>
                        {joinPassword.length >= 6 ? t("已满足 6 位", "6+ chars") : t("至少 6 位", "Min 6 chars")}
                      </span>
                    </span>
                  </div>
                  <div className="group relative flex items-center">
                    <Lock className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                    <input
                      id="rossy-join-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      required
                      minLength={6}
                      value={joinPassword}
                      onChange={(e) => setJoinPassword(e.target.value)}
                      placeholder={t("至少 6 位密码", "At least 6 characters")}
                      className={hairlinePwdInputCls}
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
                      className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                    >
                      {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                {/* Quick Clickable Role/Specialty Tags (Collapsible) */}
                <div className="rounded-btn border border-rule bg-paper/60">
                  <button
                    type="button"
                    onClick={() => setShowJoinOptional((v) => !v)}
                    aria-expanded={showJoinOptional}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-sunken/60"
                  >
                    <span className="truncate text-caption text-ink-2">
                      <span className="font-medium text-ink">{t("负责方向（可选）", "Role / Focus (optional)")}</span>
                      {joinTags.length > 0 && (
                        <span className="ml-1.5 text-ink-3">
                          {joinTags.join(t("、", ", "))}
                        </span>
                      )}
                    </span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 shrink-0 text-ink-3 transition-transform ${
                        showJoinOptional ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                  {showJoinOptional && (
                    <div className="space-y-2 border-t border-rule px-3 py-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {SPECIALTY_PRESETS.map((preset) => {
                          const tag = t(preset.zh, preset.en);
                          const selected = joinTags.includes(tag);
                          return (
                            <button
                              key={preset.en}
                              type="button"
                              onClick={() => toggleJoinTag(tag)}
                              className={`rounded-tag border px-2 py-0.5 text-caption font-medium transition-colors ${
                                selected
                                  ? "border-ink bg-ink text-ink-fg"
                                  : "border-rule bg-surface text-ink-2 hover:border-rule-strong hover:text-ink"
                              }`}
                            >
                              {tag}
                            </button>
                          );
                        })}
                      </div>
                      <input
                        value={joinKeywords}
                        onChange={(e) => setJoinKeywords(e.target.value)}
                        placeholder={t("补充自定义关键词，空格分隔", "Custom keywords, space-separated")}
                        className={hairlineInputCls}
                      />
                    </div>
                  )}
                </div>

                <div className="pt-1">
                  {renderPrimaryCta(
                    invitePreview?.workspaceName
                      ? t(`加入 ${invitePreview.workspaceName}`, `Join ${invitePreview.workspaceName}`)
                      : t("加入团队", "Join Team"),
                    t("加入中…", "Joining…"),
                    busy || !status,
                  )}
                </div>

                {renderGithubSsoSection(
                  "使用 GitHub 加入团队",
                  "Join with GitHub",
                  parseInviteInput(inviteRaw).inviteCode || undefined,
                )}
              </div>
            )}
          </form>
        )}

        {/* TAB 4: Bootstrap a Brand-New Private Workspace */}
        {tab === "bootstrap" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleBootstrap();
            }}
            className="rossy-fade-up space-y-2.5 text-caption"
          >
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="block font-medium text-ink">{t("工作空间名称", "Workspace")}</label>
                <input
                  required
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                  className={hairlineInputCls}
                />
              </div>
              <div className="space-y-1">
                <label className="block font-medium text-ink">{t("第一个项目", "First Project")}</label>
                <input
                  required
                  value={wsProject}
                  onChange={(e) => setWsProject(e.target.value)}
                  className={hairlineInputCls}
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-ink">{t("你的名字", "Your Name")}</label>
              <div className="group relative flex items-center">
                <User className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                <input
                  required
                  value={bootName}
                  onChange={(e) => setBootName(e.target.value)}
                  placeholder={t("例如：林晨", "e.g., Alex Chen")}
                  className={hairlineIconInputCls}
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-ink">{t("管理员邮箱", "Admin Email")}</label>
              <div className="group relative flex items-center">
                <Mail className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                <input
                  type="email"
                  required
                  value={bootEmail}
                  onChange={(e) => setBootEmail(e.target.value)}
                  placeholder="admin@yourteam.com"
                  className={hairlineIconInputCls}
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-ink">{t("设置密码", "Password")}</label>
              <div className="group relative flex items-center">
                <Lock className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                <input
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={6}
                  value={bootPassword}
                  onChange={(e) => setBootPassword(e.target.value)}
                  placeholder={t("输入至少 6 位密码", "At least 6 characters")}
                  className={hairlinePwdInputCls}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
                  className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                >
                  {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-ink">
                {t("初始化令牌", "Bootstrap Token")}
                {status?.requiresBootstrapToken ? t("（必填）", " (required)") : t("（可选）", " (optional)")}
              </label>
              <div className="group relative flex items-center">
                <KeyRound className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                <input
                  required={Boolean(status?.requiresBootstrapToken)}
                  value={bootToken}
                  onChange={(e) => setBootToken(e.target.value)}
                  placeholder="ROSSY_BOOTSTRAP_TOKEN"
                  className={`${hairlineIconInputCls} font-mono`}
                />
              </div>
            </div>

            <div className="pt-1">
              {renderPrimaryCta(
                t("创建空间", "Create Workspace"),
                t("创建中…", "Creating…"),
                busy,
              )}
            </div>
          </form>
        )}

        {/* TAB 5: Forgot / Reset Password via Email OTP */}
        {tab === "reset" && (
          <div className="rossy-fade-up space-y-3.5 text-caption">
            {!status?.passwordResetEnabled ? (
              <div className="rounded-btn border border-rule bg-paper p-3.5 text-body leading-relaxed text-ink-2">
                <p className="font-medium text-ink">
                  {t("当前服务器暂未开启邮箱自助找回密码", "Self-service password reset is not enabled")}
                </p>
                <p className="mt-1 text-caption text-ink-3">
                  {t(
                    "私有部署请联系工作空间管理员协助重置；如需启用自助找回，部署者在环境变量配置 ROSSY_RESEND_API_KEY 后即可自动生效。",
                    "Contact your workspace admin for a reset, or set ROSSY_RESEND_API_KEY on your server to enable email resets.",
                  )}
                </p>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleResetPassword();
                }}
                className="space-y-3.5"
              >
                <div className="space-y-1.5">
                  <label htmlFor="rossy-reset-email" className="block font-medium text-ink">
                    {t("注册邮箱", "Registered Email")}
                  </label>
                  <div className="group relative flex items-center">
                    <Mail className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                    <input
                      id="rossy-reset-email"
                      type="email"
                      autoComplete="email"
                      required
                      autoFocus={mode === "fullscreen"}
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      placeholder="name@yourteam.com"
                      data-testid="reset-email"
                      className={hairlineIconInputCls}
                    />
                  </div>
                </div>

                {status.turnstileSiteKey && (
                  <TurnstileWidget
                    siteKey={status.turnstileSiteKey}
                    theme={resolvedTheme}
                    serverUrl={serverUrl}
                    resetNonce={turnstileResetNonce}
                    onToken={setTurnstileToken}
                  />
                )}

                <div className="space-y-1.5">
                  <label htmlFor="rossy-reset-code" className="block font-medium text-ink">
                    {t("邮箱验证码", "Verification Code")}
                  </label>
                  <div className="flex items-center gap-2">
                    <div className="group relative flex flex-1 items-center">
                      <KeyRound className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                      <input
                        id="rossy-reset-code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        required
                        value={resetCode}
                        onChange={(e) =>
                          setResetCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                        }
                        placeholder={t("6 位数字验证码", "6-digit code")}
                        data-testid="reset-code"
                        className={`${hairlineIconInputCls} font-mono tracking-widest placeholder:font-sans placeholder:tracking-normal`}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={resetCodeSending || resetCodeCooldown > 0 || !resetEmail.trim()}
                      onClick={() => void handleSendOtpCode("reset_password")}
                      data-testid="reset-send-code"
                      className="h-[40px] shrink-0 rounded-btn border border-rule-strong bg-elevated px-3 text-caption font-medium text-ink transition-colors hover:bg-sunken/60 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {resetCodeSending
                        ? t("发送中…", "Sending…")
                        : resetCodeCooldown > 0
                          ? t(`${resetCodeCooldown}s 后重发`, `Resend (${resetCodeCooldown}s)`)
                          : t("获取验证码", "Send Code")}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="rossy-reset-password" className="font-medium text-ink">
                      {t("设置新密码", "New Password")}
                    </label>
                    <span
                      className={`inline-flex items-center gap-1 text-caption transition-colors ${
                        resetNewPassword.length >= 6 ? "font-medium text-done" : "text-ink-3"
                      }`}
                    >
                      {resetNewPassword.length >= 6 && <Check className="h-3 w-3" />}
                      <span>
                        {resetNewPassword.length >= 6 ? t("已满足 6 位", "6+ chars") : t("至少 6 位", "Min 6 chars")}
                      </span>
                    </span>
                  </div>
                  <div className="group relative flex items-center">
                    <Lock className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-ink-3 transition-colors group-focus-within:text-ink" />
                    <input
                      id="rossy-reset-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      required
                      minLength={6}
                      value={resetNewPassword}
                      onChange={(e) => setResetNewPassword(e.target.value)}
                      placeholder={t("输入至少 6 位新密码", "At least 6 characters")}
                      data-testid="reset-new-password"
                      className={hairlinePwdInputCls}
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
                      className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                    >
                      {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                <div className="pt-1">
                  {renderPrimaryCta(
                    t("确认重置", "Reset Password"),
                    t("重置中…", "Resetting…"),
                    busy,
                    "reset-submit",
                  )}
                </div>
              </form>
            )}
          </div>
        )}
      </div>

      {/* Expandable self-hosted server switcher panel (hidden by default when reachable) */}
      {renderServerPanel()}

      {/* Archival Privacy & Quiet Server Switcher Footer inside Auth Sheet */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule bg-sunken/45 px-6 py-2.5 text-caption text-ink-2 xl:px-7">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <Check className="h-3.5 w-3.5 shrink-0 text-done" />
            <span>{t("草稿 403 隔离", "403 isolation")}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Check className="h-3.5 w-3.5 shrink-0 text-done" />
            <span>{t("本地 SQLite", "Local SQLite")}</span>
          </span>
        </div>
        <button
          type="button"
          data-testid="toggle-server-config-btn"
          onClick={() => {
            setShowServerEditor((prev) => {
              const next = !prev;
              if (next) {
                setTimeout(() => {
                  serverInputRef.current?.focus();
                  serverInputRef.current?.select();
                }, 0);
              }
              return next;
            });
          }}
          className="text-caption text-ink-3 underline decoration-rule-strong decoration-dashed underline-offset-4 transition-colors hover:text-ink"
        >
          {isTauriRuntime()
            ? t(`当前服务：${formatHostLabel(serverUrl)} · 切换`, `Server: ${formatHostLabel(serverUrl)} · Switch`)
            : t("切换自托管服务器", "Switch server")}
        </button>
      </div>
    </div>
  );

  // Modal mode (inside app: compact single-column dialog reusing the V2-Final Auth Sheet)
  if (mode === "modal") {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-backdrop p-4">
        <div className="relative max-h-[90vh] w-full max-w-[448px] overflow-y-auto rounded-modal shadow-modal">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={t("关闭", "Close")}
              className="absolute right-3 top-3 z-20 rounded-btn p-1.5 text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          {authSheetCard}
        </div>
      </div>
    );
  }

  // Fullscreen Approved V2-Final Home & AuthScreen (zero vertical scroll on laptop 1280x720 / 1440x750)
  return (
    <div
      className="relative flex h-screen w-screen flex-col overflow-y-auto overflow-x-hidden bg-paper text-ink"
      style={{
        backgroundImage: "linear-gradient(to right, var(--grid-line) 1px, transparent 1px)",
        backgroundSize: "180px 100%",
        backgroundPosition: "-1px 0",
      }}
    >
      {/* TOP 44px FULL-WIDTH ARCHITECTURAL MASTHEAD BAR (zero healthy server badge) */}
      <header className="relative z-20 flex h-11 shrink-0 items-center justify-between gap-4 border-b border-rule bg-paper/90 px-5 sm:px-8 xl:px-10 min-[1380px]:px-14">
        <div className="inline-flex min-w-0 items-center gap-2 font-mono text-caption tracking-wider text-ink-3">
          <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-sm bg-accent" />
          <span className="truncate">MULTI-HUMAN × HETEROGENEOUS AGENTS</span>
        </div>

        <div className="flex shrink-0 items-center gap-3 text-caption text-ink-2">
          {/* Show subtle inline reconnect pill ONLY when server is genuinely unreachable */}
          {!checking && !status && Boolean(serverError) && (
            <button
              type="button"
              onClick={() => {
                setShowServerEditor(true);
                setTimeout(() => {
                  serverInputRef.current?.focus();
                  serverInputRef.current?.select();
                }, 0);
              }}
              className="inline-flex h-7 items-center gap-1.5 rounded-tag border border-collide/40 bg-collide-soft px-2.5 text-caption font-medium text-collide transition-colors hover:border-collide"
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-collide" />
              <span className="font-mono">{formatHostLabel(serverUrl)}</span>
              <span>· {t("无法连接", "Unreachable")}</span>
            </button>
          )}

          {!isTauriRuntime() && (
            <a
              href="https://github.com/Willer924/Rossy/releases"
              target="_blank"
              rel="noreferrer"
              className="hidden items-center gap-1 text-ink-2 transition-colors hover:text-ink md:inline-flex"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t("桌面端", "Desktop")}</span>
            </a>
          )}

          <a
            href="https://github.com/Willer924/Rossy"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-ink-2 transition-colors hover:text-ink"
          >
            <GitHubIcon className="h-3.5 w-3.5" />
            <span>GitHub</span>
          </a>

          <LanguageToggle compact />

          <button
            type="button"
            onClick={handleToggleTheme}
            title={
              resolvedTheme === "dark"
                ? t("切换到矿物暖纸（浅色）", "Switch to Mineral Linen (Light)")
                : t("切换到碳黑曜石（深色）", "Switch to Carbon Obsidian (Dark)")
            }
            aria-label={
              resolvedTheme === "dark"
                ? t("切换到浅色", "Switch to light mode")
                : t("切换到深色", "Switch to dark mode")
            }
            className="inline-flex h-7 w-7 items-center justify-center rounded-tag border border-rule bg-surface text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
          >
            {resolvedTheme === "dark" ? (
              <Sun className="h-3.5 w-3.5" />
            ) : (
              <Moon className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </header>

      {/* MAIN 58% / 42% STRUCTURAL SPLIT (fills remaining calc(100vh - 44px) cleanly) */}
      <div className="relative grid min-h-0 flex-1 lg:grid-cols-[minmax(0,58fr)_minmax(420px,42fr)]">
        {/* Subtle Architectural Seam Crosshair at Header/Column Intersection */}
        <span
          aria-hidden
          className="pointer-events-none absolute left-[58%] top-0 z-20 hidden h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 lg:block"
        >
          <span className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-ink-3" />
          <span className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-ink-3" />
        </span>

        {/* LEFT 58%: OPEN-LINEN WATERCOLOR ROSSY + BORDERLESS LIVE 3-NODE DAG */}
        <section
          className="relative hidden min-h-0 flex-col border-r border-rule px-8 lg:flex xl:px-10 min-[1380px]:px-14"
          style={{
            paddingTop: "clamp(10px, 2vh, 28px)",
            paddingBottom: "clamp(10px, 2vh, 24px)",
          }}
        >
          <div className="mx-auto flex h-full w-full max-w-[740px] flex-col">
            {/* Hand-painted translucent watercolor Rossy (Light) / Vibrant carbon ribbon (Dark) */}
            <div className="flex shrink-0 items-start">
              {resolvedTheme === "dark" ? (
                <img
                  src="/rossy-wordmark-dark.png"
                  alt="Rossy"
                  style={{ height: "clamp(92px, 16vh, 178px)", width: "auto" }}
                  className="rossy-wordmark-dark mix-blend-lighten -ml-2 max-w-full"
                />
              ) : (
                <img
                  src="/rossy-wordmark-watercolor.png"
                  alt="Rossy"
                  style={{ height: "clamp(88px, 16vh, 172px)", width: "auto" }}
                  className="rossy-wordmark-watercolor -ml-2 max-w-full"
                />
              )}
            </div>

            <h1
              className="mt-1 shrink-0 font-medium tracking-[-0.025em] text-ink"
              style={{ fontSize: "clamp(22px, 3.1vh, 32px)", lineHeight: 1.22 }}
            >
              {t("各自趁手的 AI，同一张实时协作图", "Bring your own AI. One live team graph.")}
            </h1>

            <p className="mt-1.5 max-w-[540px] shrink-0 text-body leading-[1.52] text-ink-2">
              {t(
                "每个人继续用自己最顺手的个人 Agent。Rossy 把分散的文档、代码分支与验收流程连成一张活图，并在关键交接处留出清晰的人类确认边界。",
                "Keep the personal Agent you already love. Rossy connects scattered docs, code branches, and delivery sign-offs into one live graph with explicit human consent gates.",
              )}
            </p>

            {/* 100% Borderless Open-Linen 3-Node Live DAG */}
            <HeroOpenLinenDag t={t} />

            {/* Bottom 3-Column Hairline Value Grid */}
            <div
              className="mt-auto grid shrink-0 grid-cols-3 border-t border-rule"
              style={{ paddingTop: "clamp(10px, 1.8vh, 20px)" }}
            >
              <div className="flex flex-col gap-0.5 border-r border-rule/75 pr-4 xl:pr-5">
                <div className="flex items-baseline gap-1.5">
                  <span className="font-mono text-caption font-medium text-accent">01</span>
                  <span className="text-body font-semibold text-ink">
                    {t("零越权直读", "Consent-First Read")}
                  </span>
                </div>
                <p className="text-caption leading-[1.48] text-ink-2">
                  {t(
                    "未经本人点头，Agent 严禁读取文档正文；批准后自动注入并回写已读回执。",
                    "Agents stay blocked until you approve; once granted, hooks inject context and stamp read receipts.",
                  )}
                </p>
              </div>

              <div className="flex flex-col gap-0.5 border-r border-rule/75 px-4 xl:px-5">
                <div className="flex items-baseline gap-1.5">
                  <span className="font-mono text-caption font-medium text-done">02</span>
                  <span className="text-body font-semibold text-ink">
                    {t("双轨客观同步", "Objective Dual-Track")}
                  </span>
                </div>
                <p className="text-caption leading-[1.48] text-ink-2">
                  {t(
                    "研发分支、PR 校验与产品验收同图流转，节点状态由事实客观推断。",
                    "Engineering branches, PR checks, and non-dev sign-offs live on one graph with inferred state.",
                  )}
                </p>
              </div>

              <div className="flex flex-col gap-0.5 pl-4 xl:pl-5">
                <div className="flex items-baseline gap-1.5">
                  <span className="font-mono text-caption font-medium text-ink-3">03</span>
                  <span className="text-body font-semibold text-ink">
                    {t("开源本地自托管", "Open & Self-Hostable")}
                  </span>
                </div>
                <p className="text-caption leading-[1.48] text-ink-2">
                  {t(
                    "零外部运行时依赖，协作图与团队记忆留存本机 SQLite，支持一键私有部署。",
                    "Zero external runtime deps. Your graph and Team Lore stay in local SQLite or private Docker.",
                  )}
                </p>
              </div>
            </div>

            {/* Quiet Monochrome WORKS WITH Ecosystem Bar */}
            <div
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-rule/70"
              style={{
                marginTop: "clamp(8px, 1.4vh, 16px)",
                paddingTop: "clamp(8px, 1.2vh, 12px)",
              }}
            >
              <span className="shrink-0 font-mono text-caption tracking-wider text-ink-3">
                WORKS WITH
              </span>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-2">
                <span className="inline-flex items-center gap-1.5">
                  <AntigravityIcon className="h-3.5 w-3.5 shrink-0 opacity-75 grayscale" />
                  <span>Antigravity</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <CodexIcon className="h-3 w-3 shrink-0 opacity-75 grayscale" />
                  <span>Codex</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <ClaudeIcon className="h-3.5 w-3.5 shrink-0 opacity-75 grayscale" />
                  <span>Claude</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <WorkBuddyIcon className="h-3.5 w-3.5 shrink-0 opacity-75 grayscale" />
                  <span>WorkBuddy</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <FeishuIcon className="h-3.5 w-3.5 shrink-0 opacity-75 grayscale" />
                  <span>{t("飞书", "Feishu")}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <DingTalkIcon className="h-3.5 w-3.5 shrink-0 opacity-75 grayscale" />
                  <span>{t("钉钉", "DingTalk")}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <WeComIcon className="h-3.5 w-3.5 shrink-0 opacity-75 grayscale" />
                  <span>{t("企微", "WeCom")}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <GitHubIcon className="h-3.5 w-3.5 shrink-0 opacity-75 grayscale" />
                  <span>GitHub</span>
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* RIGHT 42%: CRISP ARCHIVAL PAPER AUTH SHEET */}
        <main className="flex min-h-0 flex-col items-center justify-center px-5 py-4 sm:px-8 xl:px-12">
          {/* Compact mobile/narrow-screen watercolor Rossy wordmark */}
          <div className="mb-3 flex w-full max-w-[432px] items-center justify-start lg:hidden">
            {resolvedTheme === "dark" ? (
              <img
                src="/rossy-wordmark-dark.png"
                alt="Rossy"
                className="rossy-wordmark-dark mix-blend-lighten -ml-2 h-[84px] w-auto"
              />
            ) : (
              <img
                src="/rossy-wordmark-watercolor.png"
                alt="Rossy"
                className="rossy-wordmark-watercolor -ml-2 h-[80px] w-auto"
              />
            )}
          </div>

          <div className="w-full max-w-[432px]">{authSheetCard}</div>

          <p className="mt-3 max-w-[432px] text-center text-caption text-ink-3">
            {t(
              "登录后可在 3 分钟内通过单人演练体验完整跨 Agent 直读交接闭环",
              "Try the full cross-Agent zero-copy handoff drill solo in 3 minutes after signing in",
            )}
          </p>
        </main>
      </div>
    </div>
  );
}

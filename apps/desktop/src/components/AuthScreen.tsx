import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Eye,
  EyeOff,
  FolderKanban,
  Github,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  Moon,
  Server,
  Sparkles,
  Sun,
  Ticket,
  User,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { isTauriRuntime, nativeBridge, rossyApi } from "../api";
import {
  AntigravityIcon,
  ClaudeIcon,
  CodexIcon,
  DingTalkIcon,
  FeishuIcon,
  GitHubIcon,
  SlackIcon,
  WeComIcon,
  WorkBuddyIcon,
} from "./BrandIcons";
import { LanguageToggle, useI18n } from "../i18n";
import { TurnstileWidget } from "./TurnstileWidget";
import { solveAuthChallenge } from "../utils/authChallenge";
import {
  detectDefaultServerUrl,
  isLocalServerUrl,
  loadDeviceSettings,
  parseInviteInput,
  saveDeviceSettings,
  upsertSavedProfile,
} from "../authStorage";
import type {
  AuthStatusResponse,
  InvitePreviewResponse,
  SavedAccountProfile,
} from "../types";
import { getDesktopDeviceLabel } from "../utils/platform";
import { applyThemeMode, resolveThemeMode } from "../utils/theme";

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
    [initialInviteCode],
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
    const t = setTimeout(() => setRegCodeCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [regCodeCooldown]);

  useEffect(() => {
    if (resetCodeCooldown <= 0) return;
    const t = setTimeout(() => setResetCodeCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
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

  const fieldInputCls =
    "h-[42px] w-full rounded-btn border border-rule bg-paper pl-10 pr-3.5 text-body text-ink outline-none transition-all placeholder:text-ink-3 hover:border-rule-strong focus:border-ink focus:bg-surface focus:ring-2 focus:ring-ink/10";
  const passwordInputCls =
    "h-[42px] w-full rounded-btn border border-rule bg-paper pl-10 pr-10 text-body text-ink outline-none transition-all placeholder:text-ink-3 hover:border-rule-strong focus:border-ink focus:bg-surface focus:ring-2 focus:ring-ink/10";
  const plainInputCls =
    "h-[40px] w-full rounded-btn border border-rule bg-surface px-3 text-body text-ink outline-none transition-all placeholder:text-ink-3 hover:border-rule-strong focus:border-ink focus:ring-2 focus:ring-ink/10";
  const primaryBtnCls =
    "group flex h-[44px] w-full items-center justify-center gap-2 rounded-btn bg-ink px-4 text-body font-semibold text-ink-fg shadow-card transition-all hover:bg-ink-hover active:scale-[0.99] disabled:pointer-events-none disabled:opacity-50";

  // Option A: Primary underline tabs (Login + Register/Bootstrap); Join via Invite is a dedicated ticket flow.
  const primaryTabs: Array<{ id: AuthTab; label: string; testId?: string }> = [
    { id: "login", label: t("登录", "Sign In"), testId: "auth-tab-login" },
    ...(status?.publicSignupEnabled
      ? [{ id: "register" as const, label: t("免费注册", "Sign Up Free"), testId: "auth-tab-register" }]
      : []),
    ...(!status || (!status.initialized && !status.publicSignupEnabled)
      ? [{ id: "bootstrap" as const, label: t("创建空间", "Initialize") }]
      : []),
  ];

  const isInviteVerified = Boolean(invitePreview?.valid && !editingInviteCode);
  const showJoinProfileStep = isInviteVerified || invitePreviewUnsupported;

  const renderGithubOAuthBlock = (labelZh: string, labelEn: string, inviteCode?: string) => {
    if (!status?.githubOAuthEnabled) return null;
    return (
      <div className="mb-3.5">
        <button
          type="button"
          disabled={busy || githubBusy}
          data-testid="auth-github-oauth-btn"
          onClick={() => handleGithubOAuth(inviteCode)}
          className="flex h-[42px] w-full items-center justify-center gap-2 rounded-btn border border-rule-strong bg-surface px-4 text-body font-semibold text-ink shadow-card transition-all hover:bg-sunken active:scale-[0.99] disabled:pointer-events-none disabled:opacity-50"
        >
          {githubBusy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <GitHubIcon className="h-4 w-4 shrink-0" />
          )}
          <span>{githubBusy ? t("正在连接 GitHub…", "Connecting GitHub…") : t(labelZh, labelEn)}</span>
        </button>
        <div className="mt-3 flex items-center gap-3 text-caption text-ink-3">
          <span className="h-px flex-1 bg-rule" />
          <span>{t("或使用邮箱", "or continue with email")}</span>
          <span className="h-px flex-1 bg-rule" />
        </div>
      </div>
    );
  };

  const authFormPanel = (
    <div className="w-full">
      {tab === "join" ? (
        /* Dedicated Invited Teammate Header */
        <div className="mb-5">
          <button
            type="button"
            onClick={() => switchTab("login")}
            className="mb-3 inline-flex items-center gap-1.5 rounded-btn px-1.5 py-1 -ml-1.5 text-caption font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t("返回登录 / 注册", "Back to Sign In")}</span>
          </button>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-tag bg-pill-doc px-2 py-0.5 text-caption font-medium text-pill-doc-ink">
              <Ticket className="h-3 w-3" />
              {t("受邀入队", "Team Invite")}
            </span>
          </div>
          <h2 className="mt-2 text-display font-semibold tracking-tight text-ink">
            {t("凭邀请码加入团队", "Join a team workspace")}
          </h2>
          <p className="mt-1 text-body text-ink-2">
            {t(
              "粘贴队友发来的邀请码或链接，核验团队后直接加入协作画布",
              "Paste an invite code or link from your teammate to join their shared canvas",
            )}
          </p>
        </div>
      ) : tab === "reset" ? (
        /* Dedicated Reset Password Header */
        <div className="mb-5">
          <button
            type="button"
            onClick={() => switchTab("login")}
            className="mb-3 inline-flex items-center gap-1.5 rounded-btn px-1.5 py-1 -ml-1.5 text-caption font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t("返回登录", "Back to Sign In")}</span>
          </button>
          <h2 className="text-display font-semibold tracking-tight text-ink">
            {t("重置登录密码", "Reset your password")}
          </h2>
          <p className="mt-1 text-body text-ink-2">
            {t(
              "通过注册邮箱接收 6 位验证码，重置后原有登录会话将自动失效",
              "Verify your email with a 6-digit code. Existing sessions will be signed out automatically.",
            )}
          </p>
        </div>
      ) : (
        /* Primary Login / Register Header + Minimalist Underline Tabs */
        <>
          <div className="mb-4">
            <h2 className="text-display font-semibold tracking-tight text-ink">
              {mode === "modal"
                ? t("添加或切换账号", "Add or switch account")
                : tab === "register"
                  ? t("免费创建独立空间", "Create your workspace")
                  : tab === "bootstrap"
                    ? t("初始化私有工作空间", "Initialize private workspace")
                    : t("欢迎回到 Rossy", "Welcome back to Rossy")}
            </h2>
            <p className="mt-1 text-body text-ink-2">
              {mode === "modal"
                ? t(
                    "登录后保存在本机，可在左下角随时切换多个空间",
                    "Saved locally so you can switch workspaces anytime from the bottom-left menu",
                  )
                : tab === "register"
                  ? t(
                      "邮箱即可开启专属画布，昵称与空间名可在登录后随时设置",
                      "Start your isolated canvas in seconds — customize your name and workspace later",
                    )
                  : tab === "bootstrap"
                    ? t(
                        "你将成为该私有部署工作空间的管理员",
                        "You will become the administrator of this self-hosted workspace",
                      )
                    : status?.publicSignupEnabled
                      ? t(
                          "输入账号登录已有空间，或 30 秒免费创建新空间",
                          "Sign in to your workspace or start a free cloud canvas in 30 seconds",
                        )
                      : t("输入团队账号密码登录协作工作台", "Sign in with your team credentials")}
            </p>
          </div>

          {primaryTabs.length > 1 && (
            <div
              role="tablist"
              className="mb-4 flex items-center gap-6 border-b border-rule"
            >
              {primaryTabs.map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={item.testId}
                    onClick={() => switchTab(item.id)}
                    className={`relative pb-2.5 text-body transition-colors ${
                      active
                        ? "font-semibold text-ink"
                        : "font-medium text-ink-3 hover:text-ink-2"
                    }`}
                  >
                    {item.label}
                    {active && (
                      <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-ink" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </>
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
                "的登录状态已失效，请重新登录或注册新空间。",
                "'s session has expired. Sign in again or create a new workspace.",
              )}
            </div>
            {onDismissExpiredProfile && (
              <button
                type="button"
                onClick={() => onDismissExpiredProfile(expiredProfile.id)}
                title={t("清除本地失效记录", "Dismiss expired account")}
                aria-label={t("清除本地失效记录", "Dismiss expired account")}
                className="shrink-0 rounded p-0.5 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {otherValidProfiles && otherValidProfiles.length > 0 && onSwitchValidProfile && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-wait/20 pt-2">
              <span className="text-ink-2">{t("或切换到已登录账号：", "Or switch to signed-in account:")}</span>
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
          className="rossy-fade-up space-y-3.5 text-caption"
        >
          {renderGithubOAuthBlock("使用 GitHub 一键登录", "Continue with GitHub")}

          <div>
            <label htmlFor="rossy-login-email" className="mb-1.5 block font-medium text-ink-2">
              {t("邮箱", "Email")}
            </label>
            <div className="group relative flex items-center">
              <Mail className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
              <input
                id="rossy-login-email"
                type="email"
                autoComplete="email"
                required
                autoFocus={mode === "fullscreen"}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@yourteam.com"
                className={fieldInputCls}
              />
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label htmlFor="rossy-login-password" className="font-medium text-ink-2">
                {t("密码", "Password")}
              </label>
              <button
                type="button"
                data-testid="auth-forgot-password"
                onClick={() => {
                  setResetEmail(email.trim());
                  switchTab("reset");
                }}
                className="text-caption font-medium text-ink-3 transition-colors hover:text-ink"
              >
                {t("忘记密码？", "Forgot password?")}
              </button>
            </div>
            <div className="group relative flex items-center">
              <Lock className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
              <input
                id="rossy-login-password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t("输入登录密码", "Enter your password")}
                className={passwordInputCls}
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
                className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <button type="submit" disabled={busy || !status} className={primaryBtnCls}>
            {busy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>{t("正在登录…", "Signing in…")}</span>
              </>
            ) : (
              <>
                <span>{t("登录进入工作台", "Sign In")}</span>
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </>
            )}
          </button>

          {/* Demo Mode: 1-Click Real-Session Login Shortcuts */}
          {status?.authMode === "demo" &&
            status.demoAccounts &&
            status.demoAccounts.length > 0 && (
              <div className="mt-5 border-t border-rule pt-4">
                <div className="mb-2 flex items-center justify-between gap-3">
                  <span className="text-caption font-medium text-ink-2">
                    {t("体验账号，点击快速登录", "Demo accounts — 1-click sign in")}
                  </span>
                  <span className="text-caption text-ink-3">
                    {t("默认密码", "Password")}{" "}
                    <span className="font-mono">{status.demoAccounts[0]?.defaultPassword}</span>
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {status.demoAccounts.map((acc) => (
                    <button
                      key={acc.memberId}
                      type="button"
                      disabled={busy}
                      onClick={() => void handleLogin(acc.email, acc.defaultPassword)}
                      className="flex items-center justify-between gap-2 rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-left transition-colors hover:bg-sunken disabled:opacity-50"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-body font-medium text-ink">
                          {acc.displayName}
                        </div>
                        <div className="truncate text-caption text-ink-3">{acc.email}</div>
                      </div>
                      <span className="shrink-0 text-caption text-ink-3">
                        {acc.workspaceRole === "admin" ? "管理员" : "成员"}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
        </form>
      )}

      {/* TAB 2: Public Self-Registration (Ultra-compact so CTA always stays above the fold on 13" laptops) */}
      {tab === "register" && status?.publicSignupEnabled && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleRegister();
          }}
          className="rossy-fade-up space-y-3 text-caption"
        >
          {renderGithubOAuthBlock("使用 GitHub 一键免费注册", "Continue with GitHub (Instant)")}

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
          <div>
            <label htmlFor="rossy-reg-email" className="mb-1.5 block font-medium text-ink-2">
              {t("工作邮箱", "Work Email")}
            </label>
            <div className="group relative flex items-center">
              <Mail className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
              <input
                id="rossy-reg-email"
                type="email"
                autoComplete="email"
                required
                autoFocus={mode === "fullscreen"}
                value={regEmail}
                onChange={(e) => setRegEmail(e.target.value)}
                placeholder="you@yourteam.com"
                data-testid="reg-email"
                className={fieldInputCls}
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
            <div>
              <label htmlFor="rossy-reg-code" className="mb-1.5 block font-medium text-ink-2">
                {t("邮箱验证码", "Email Verification Code")}
              </label>
              <div className="flex items-center gap-2">
                <div className="group relative flex flex-1 items-center">
                  <KeyRound className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
                  <input
                    id="rossy-reg-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    value={regCode}
                    onChange={(e) => setRegCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder={t("输入 6 位数字验证码", "6-digit code")}
                    data-testid="reg-verification-code"
                    className={`${fieldInputCls} font-mono tracking-widest placeholder:font-sans placeholder:tracking-normal`}
                  />
                </div>
                <button
                  type="button"
                  disabled={regCodeSending || regCodeCooldown > 0 || !regEmail.trim()}
                  onClick={() => void handleSendOtpCode("register")}
                  data-testid="reg-send-code"
                  className="h-[42px] shrink-0 rounded-btn border border-rule-strong bg-surface px-3.5 text-caption font-medium text-ink transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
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

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label htmlFor="rossy-reg-password" className="font-medium text-ink-2">
                {t("设置密码", "Password")}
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
              <Lock className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
              <input
                id="rossy-reg-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                minLength={6}
                value={regPassword}
                onChange={(e) => setRegPassword(e.target.value)}
                placeholder={t("输入至少 6 位密码", "At least 6 characters")}
                data-testid="reg-password"
                className={passwordInputCls}
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
                className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={busy || !status}
            data-testid="auth-register-submit"
            className={primaryBtnCls}
          >
            {busy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>{t("正在创建专属空间…", "Creating workspace…")}</span>
              </>
            ) : (
              <>
                <span>{t("免费创建独立空间", "Create Free Workspace")}</span>
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </>
            )}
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
          className="rossy-fade-up space-y-3.5 text-caption"
        >
          {/* Step 1: Verified Team Pass Card OR Invite Code Paste Box */}
          {isInviteVerified && invitePreview ? (
            <div
              data-testid="invite-pass-card"
              className="rounded-card border border-done/35 bg-done-soft/45 p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium text-done">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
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
                  {t("更换邀请码", "Change code")}
                </button>
              </div>
              <div className="mt-2.5 rounded-btn border border-rule bg-surface px-3 py-2.5 shadow-card">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Building2 className="h-4 w-4 shrink-0 text-ink-2" />
                    <span className="truncate text-section font-semibold text-ink">
                      {invitePreview.workspaceName}
                    </span>
                  </div>
                  <span className="shrink-0 rounded-tag bg-pill-doc px-2 py-0.5 font-medium text-pill-doc-ink">
                    {invitePreview.role === "admin" ? t("管理员", "Admin") : t("团队成员", "Member")}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-2 text-caption text-ink-3">
                  <span className="inline-flex items-center gap-1">
                    <FolderKanban className="h-3.5 w-3.5" />
                    {invitePreview.projectCount && invitePreview.projectCount > 0
                      ? t(
                          `自动加入 ${invitePreview.projectCount} 个协作项目`,
                          `Auto-joins ${invitePreview.projectCount} project(s)`,
                        )
                      : t("加入后可访问授权项目", "Access granted projects upon joining")}
                  </span>
                  <span className="font-mono text-ink-2">{invitePreview.code}</span>
                </div>
              </div>
            </div>
          ) : (
            <div>
              <label htmlFor="rossy-invite-input" className="mb-1.5 block font-medium text-ink-2">
                {t("邀请码或邀请链接", "Invite Code or Link")}
              </label>
              <div className="group relative flex items-center">
                <Ticket className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
                <input
                  id="rossy-invite-input"
                  required
                  autoFocus={mode === "fullscreen"}
                  value={inviteRaw}
                  onChange={(e) => handleInviteChange(e.target.value)}
                  placeholder={t("粘贴 INV-XXXX 或邀请链接", "Paste INV-XXXX or invite link")}
                  data-testid="invite-code-input"
                  className={`${fieldInputCls} pr-10 font-mono`}
                />
                {inviteChecking ? (
                  <Loader2 className="absolute right-3 h-4 w-4 animate-spin text-ink-3" />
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
                      className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )
                )}
              </div>

              {invitePreview && !invitePreview.valid && (
                <div className="mt-2 flex items-center gap-1.5 text-caption text-collide">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {trError(invitePreview.reason || "") ||
                      t("该邀请码无效，请核对后重试", "Invalid invite code. Please check and retry.")}
                  </span>
                </div>
              )}

              {inviteServerPrompt && (
                <div className="mt-2.5 rounded-btn border border-wait/40 bg-wait-soft/45 px-3 py-2.5 text-caption text-ink">
                  <div className="leading-relaxed">
                    <span className="font-medium text-wait">
                      {t("这个邀请链接指向另一台服务器 ", "This invite link points to another server ")}
                    </span>
                    <span className="break-all font-mono">{inviteServerPrompt}</span>
                    {t("，当前是 ", " (current: ")}
                    <span className="break-all font-mono">{serverUrl}</span>
                    {t(
                      "。切换后你的邮箱和密码会发到那台服务器，请确认它可信。",
                      "). Confirm you trust that server before switching.",
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleConfirmInviteServer}
                    className="mt-2 rounded-btn bg-ink px-3 py-1.5 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                  >
                    {t("切换到这台服务器并核验", "Switch server & verify")}
                  </button>
                </div>
              )}

              {!showJoinProfileStep && (
                <button
                  type="submit"
                  disabled={inviteChecking || !inviteRaw.trim() || !status || Boolean(inviteServerPrompt)}
                  className={`${primaryBtnCls} mt-3.5`}
                >
                  {inviteChecking ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{t("正在核验邀请码…", "Verifying invite…")}</span>
                    </>
                  ) : (
                    <>
                      <span>{t("核验邀请码并继续", "Verify Invite & Continue")}</span>
                      <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                    </>
                  )}
                </button>
              )}
            </div>
          )}

          {/* Step 2: Member Profile Form (revealed cleanly after ticket verification or on legacy servers) */}
          {showJoinProfileStep && (
            <div className="rossy-fade-up space-y-3.5">
              {renderGithubOAuthBlock(
                "使用 GitHub 一键加入团队",
                "Join workspace with GitHub",
                parseInviteInput(inviteRaw).inviteCode || undefined,
              )}

              <div>
                <label htmlFor="rossy-join-name" className="mb-1.5 block font-medium text-ink-2">
                  {t("你的名字", "Your Name")}
                </label>
                <div className="group relative flex items-center">
                  <User className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
                  <input
                    id="rossy-join-name"
                    required
                    autoFocus
                    value={joinName}
                    onChange={(e) => setJoinName(e.target.value)}
                    placeholder={t("例如：苏晴", "e.g., Alex Chen")}
                    className={fieldInputCls}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="rossy-join-email" className="mb-1.5 block font-medium text-ink-2">
                  {t("工作邮箱", "Work Email")}
                </label>
                <div className="group relative flex items-center">
                  <Mail className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
                  <input
                    id="rossy-join-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={joinEmail}
                    onChange={(e) => setJoinEmail(e.target.value)}
                    placeholder="you@yourteam.com"
                    className={fieldInputCls}
                  />
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label htmlFor="rossy-join-password" className="font-medium text-ink-2">
                    {t("设置登录密码", "Set Password")}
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
                  <Lock className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
                  <input
                    id="rossy-join-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    required
                    minLength={6}
                    value={joinPassword}
                    onChange={(e) => setJoinPassword(e.target.value)}
                    placeholder={t("输入至少 6 位密码", "At least 6 characters")}
                    className={passwordInputCls}
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
                    className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {/* Quick Clickable Role/Specialty Tags (Collapsible) */}
              <div className="rounded-btn border border-rule bg-paper/70">
                <button
                  type="button"
                  onClick={() => setShowJoinOptional((v) => !v)}
                  aria-expanded={showJoinOptional}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-sunken/70"
                >
                  <span className="truncate text-caption text-ink-2">
                    <span className="font-medium text-ink">{t("负责方向（可选）", "Role / Focus (optional)")}</span>
                    {joinTags.length > 0 && (
                      <span className="ml-1.5 text-ink-3">
                        {t("已选 ", "Selected: ")}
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
                  <div className="space-y-2.5 border-t border-rule px-3 py-2.5">
                    <div className="flex flex-wrap gap-1.5">
                      {SPECIALTY_PRESETS.map((preset) => {
                        const tag = t(preset.zh, preset.en);
                        const selected = joinTags.includes(tag);
                        return (
                          <button
                            key={preset.en}
                            type="button"
                            onClick={() => toggleJoinTag(tag)}
                            className={`rounded-tag border px-2.5 py-1 text-caption font-medium transition-colors ${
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
                      placeholder={t("也可补充自定义关键词，空格分隔", "Optional custom keywords, space-separated")}
                      className={plainInputCls}
                    />
                  </div>
                )}
              </div>

              <button type="submit" disabled={busy || !status} className={primaryBtnCls}>
                {busy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>{t("正在加入团队…", "Joining team…")}</span>
                  </>
                ) : (
                  <>
                    <span>
                      {invitePreview?.workspaceName
                        ? t(`加入 ${invitePreview.workspaceName}`, `Join ${invitePreview.workspaceName}`)
                        : t("加入工作空间", "Join Workspace")}
                    </span>
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </>
                )}
              </button>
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
          className="rossy-fade-up space-y-3.5 text-caption"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">工作空间名称</label>
              <input
                required
                value={wsName}
                onChange={(e) => setWsName(e.target.value)}
                className={plainInputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">第一个项目</label>
              <input
                required
                value={wsProject}
                onChange={(e) => setWsProject(e.target.value)}
                className={plainInputCls}
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-ink-2">你的名字</label>
            <div className="group relative flex items-center">
              <User className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
              <input
                required
                value={bootName}
                onChange={(e) => setBootName(e.target.value)}
                placeholder="例如：林晨"
                className={fieldInputCls}
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-ink-2">管理员邮箱</label>
            <div className="group relative flex items-center">
              <Mail className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
              <input
                type="email"
                required
                value={bootEmail}
                onChange={(e) => setBootEmail(e.target.value)}
                placeholder="admin@yourteam.com"
                className={fieldInputCls}
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-ink-2">设置密码</label>
            <div className="group relative flex items-center">
              <Lock className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
              <input
                type={showPassword ? "text" : "password"}
                required
                minLength={6}
                value={bootPassword}
                onChange={(e) => setBootPassword(e.target.value)}
                placeholder="输入至少 6 位密码"
                className={passwordInputCls}
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-ink-2">
              初始化令牌{status?.requiresBootstrapToken ? "（必填）" : "（可选）"}
            </label>
            <div className="group relative flex items-center">
              <KeyRound className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
              <input
                required={Boolean(status?.requiresBootstrapToken)}
                value={bootToken}
                onChange={(e) => setBootToken(e.target.value)}
                placeholder="ROSSY_BOOTSTRAP_TOKEN"
                className={`${fieldInputCls} font-mono`}
              />
            </div>
          </div>

          <button type="submit" disabled={busy} className={primaryBtnCls}>
            {busy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在创建…</span>
              </>
            ) : (
              <>
                <span>创建工作空间</span>
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </>
            )}
          </button>
        </form>
      )}

      {/* TAB 5: Forgot / Reset Password via Email OTP */}
      {tab === "reset" && (
        <div className="rossy-fade-up space-y-4 text-caption">
          {!status?.passwordResetEnabled ? (
            <div className="rounded-card border border-rule bg-paper/75 p-4 text-body leading-relaxed text-ink-2">
              <p className="font-medium text-ink">
                {t("当前服务器暂未开启邮箱自助找回密码", "Self-service password reset is not enabled")}
              </p>
              <p className="mt-1.5 text-caption text-ink-3">
                {t(
                  "私有部署请联系工作空间管理员协助重置；如需启用自助找回，部署者在环境变量配置 ROSSY_RESEND_API_KEY 后即可自动生效。",
                  "Contact your workspace admin for a reset, or configure ROSSY_RESEND_API_KEY on your server to enable email resets.",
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
              <div>
                <label htmlFor="rossy-reset-email" className="mb-1.5 block font-medium text-ink-2">
                  {t("注册邮箱", "Registered Email")}
                </label>
                <div className="group relative flex items-center">
                  <Mail className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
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
                    className={fieldInputCls}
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

              <div>
                <label htmlFor="rossy-reset-code" className="mb-1.5 block font-medium text-ink-2">
                  {t("邮箱验证码", "Verification Code")}
                </label>
                <div className="flex items-center gap-2">
                  <div className="group relative flex flex-1 items-center">
                    <KeyRound className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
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
                      placeholder={t("输入 6 位数字验证码", "6-digit code")}
                      data-testid="reset-code"
                      className={`${fieldInputCls} font-mono tracking-widest placeholder:font-sans placeholder:tracking-normal`}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={resetCodeSending || resetCodeCooldown > 0 || !resetEmail.trim()}
                    onClick={() => void handleSendOtpCode("reset_password")}
                    data-testid="reset-send-code"
                    className="h-[42px] shrink-0 rounded-btn border border-rule-strong bg-surface px-3.5 text-caption font-medium text-ink transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {resetCodeSending
                      ? t("发送中…", "Sending…")
                      : resetCodeCooldown > 0
                        ? t(`${resetCodeCooldown}s 后重发`, `Resend (${resetCodeCooldown}s)`)
                        : t("获取验证码", "Send Code")}
                  </button>
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label htmlFor="rossy-reset-password" className="font-medium text-ink-2">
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
                  <Lock className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-3 transition-colors group-focus-within:text-ink" />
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
                    className={passwordInputCls}
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
                    className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-tag text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={busy}
                data-testid="reset-submit"
                className={primaryBtnCls}
              >
                {busy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>{t("正在重置密码…", "Resetting password…")}</span>
                  </>
                ) : (
                  <>
                    <span>{t("确认重置密码", "Reset Password")}</span>
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </>
                )}
              </button>
            </form>
          )}
        </div>
      )}

      {/* Option A: Subtle Dashed Invite Ticket Banner below Login / Register */}
      {tab !== "join" && tab !== "reset" && (
        <button
          type="button"
          data-testid="auth-tab-join"
          onClick={() => switchTab("join")}
          className="group mt-4 flex w-full items-center gap-3 rounded-card border border-dashed border-rule-strong bg-paper/60 px-3.5 py-2.5 text-left transition-all hover:border-ink/45 hover:bg-paper"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-btn bg-pill-doc text-pill-doc-ink transition-colors group-hover:bg-accent-soft group-hover:text-accent">
            <Ticket className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-body font-medium text-ink">{t("收到队友邀请码？", "Have a team invite code?")}</div>
            <div className="truncate text-caption text-ink-3">
              {t("凭邀请码或邀请链接直接加入已有团队空间", "Join an existing workspace with a code or link")}
            </div>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-ink-3 transition-all group-hover:translate-x-0.5 group-hover:text-ink" />
        </button>
      )}

      {/* Quiet Collapsible Self-Hosted Server Switcher (hidden by default!) */}
      <div className="mt-5 border-t border-rule pt-3.5 text-caption">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-ink-3">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                checking ? "bg-ink-3" : status ? "bg-done" : "bg-collide"
              }`}
            />
            {checking
              ? t("正在连接…", "Connecting…")
              : status
                ? status.workspace?.name
                  ? t(`已连接 · ${status.workspace.name}`, `Connected · ${status.workspace.name}`)
                  : isLocalServerUrl(serverUrl)
                    ? t("已连接本机服务", "Connected to local server")
                    : t("已连接云端", "Cloud connected")
                : t("连接异常", "Disconnected")}
          </span>
          <button
            type="button"
            data-testid="toggle-server-config-btn"
            onClick={() => setShowServerEditor((v) => !v)}
            className="inline-flex items-center gap-1 text-ink-2 underline decoration-rule-strong decoration-dashed underline-offset-4 transition-colors hover:text-ink"
          >
            <Server className="h-3 w-3" />
            {showServerEditor
              ? t("收起服务器设置", "Hide server settings")
              : t("使用自托管服务器？切换地址", "Self-hosting? Switch server")}
          </button>
        </div>

        {(showServerEditor || Boolean(serverError)) && (
          <div className="mt-3 space-y-2 rounded-btn border border-rule bg-paper p-3">
            <div className="flex items-center justify-between gap-2 text-caption text-ink-2">
              <label htmlFor="rossy-server-url" className="font-medium">
                {t("服务器地址", "Server URL")}
              </label>
              {status && (
                <span className="text-ink-3">
                  {status.authMode === "strict" ? t("团队模式", "Team mode") : t("本地体验环境", "Local demo")}
                  {status.publicSignupEnabled ? t(" · 开放注册", " · Open signup") : ""}
                </span>
              )}
            </div>
            <div className="flex gap-1.5">
              <input
                id="rossy-server-url"
                value={serverUrl}
                onChange={(e) => {
                  setServerUrl(e.target.value);
                  setStatus(null);
                  setServerError(null);
                  setInvitePreview(null);
                }}
                placeholder="https://rossy.yourteam.com"
                className="min-w-0 flex-1 rounded-tag border border-rule bg-surface px-2.5 py-1.5 font-mono text-caption text-ink outline-none focus:border-ink"
              />
              <button
                type="button"
                onClick={() => void probeServer(serverUrl)}
                className="shrink-0 rounded-btn border border-rule bg-surface px-3 py-1 text-caption font-medium text-ink hover:bg-hover"
              >
                {t("连接", "Connect")}
              </button>
            </div>

            {serverError && (
              <div className="text-caption text-collide">
                <div>{serverError}</div>
                {isTauriRuntime() && isLocalServerUrl(serverUrl) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStartLocalServer()}
                    className="mt-2 rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                  >
                    {t("启动本机服务器", "Start local server")}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  // Modal mode (inside app: clean compact single-column dialog)
  if (mode === "modal") {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-backdrop p-4">
        <div className="relative max-h-[90vh] w-full max-w-[460px] overflow-y-auto rounded-modal border border-rule bg-surface p-6 shadow-modal">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="absolute right-4 top-4 rounded-btn p-1.5 text-ink-2 hover:bg-sunken hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          {authFormPanel}
        </div>
      </div>
    );
  }

  // Fullscreen Option 1 + Option A Auth Panel: Asymmetric Split Living Canvas + Calm Single-Column Auth
  return (
    <div className="grid min-h-screen w-screen bg-surface lg:grid-cols-[1.2fr_0.8fr]">
      {/* Left Showcase: Swiss Dot-Grid Canvas + Micro Live Workflow Story */}
      <aside className="rossy-auth-dots relative hidden flex-col justify-between overflow-hidden border-r border-rule px-10 py-8 lg:sticky lg:top-0 lg:flex lg:h-screen xl:px-14 xl:py-10">
        <div className="rossy-auth-glow pointer-events-none absolute inset-0 opacity-80" />

        {/* Top Brand Row */}
        <div className="relative z-10 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <img
              src="/favicon.png"
              alt="Rossy"
              className="h-8 w-8 rounded-btn shadow-card ring-1 ring-rule-strong/50"
            />
            <span className="text-title font-bold tracking-tight text-ink">Rossy</span>
            <span className="rounded-tag bg-pill-doc px-2 py-0.5 font-mono text-caption font-medium text-pill-doc-ink">
              BYOA · MCP v0.5
            </span>
          </div>
          <span className="font-mono text-caption text-ink-3">{formatHostLabel(serverUrl)}</span>
        </div>

        {/* Centerpiece: 3-Node Zero-Overlap Mini Spatial Canvas */}
        <div className="relative z-10 mx-auto my-4 h-[356px] w-full max-w-[660px]">
          <svg
            viewBox="0 0 660 356"
            className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
            aria-hidden="true"
          >
            <defs>
              <marker
                id="rossy-auth-arr-accent"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--color-accent)" />
              </marker>
              <marker
                id="rossy-auth-arr-muted"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--color-rule-strong)" />
              </marker>
            </defs>
            {/* Card 1 -> Card 2 living handoff curve */}
            <path
              d="M 244 74 C 316 74, 314 146, 384 146"
              fill="none"
              stroke="var(--color-accent)"
              strokeWidth="2"
              strokeDasharray="5 4"
              className="rossy-flow-dash"
              markerEnd="url(#rossy-auth-arr-accent)"
            />
            {/* Card 2 -> Card 3 Ghost proposal curve */}
            <path
              d="M 520 250 C 520 292, 410 294, 306 294"
              fill="none"
              stroke="var(--color-rule-strong)"
              strokeWidth="1.6"
              strokeDasharray="4 4"
              markerEnd="url(#rossy-auth-arr-muted)"
            />
          </svg>

          {/* Card 1: Product Upstream Handoff (WorkBuddy) */}
          <div className="absolute left-0 top-3 w-[244px] rounded-card border border-rule bg-surface p-3.5 shadow-card">
            <div className="mb-2 flex items-center justify-between gap-2 text-caption">
              <span className="inline-flex items-center gap-1 rounded-tag bg-done-soft px-2 py-0.5 font-medium text-done">
                {t("已定稿", "Finalized")}
              </span>
              <div className="flex items-center gap-1">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-id-blue text-caption font-semibold text-surface">
                  {t("刘", "A")}
                </span>
                <span className="flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-id-blue bg-surface font-mono text-caption font-semibold text-id-blue">
                  W
                </span>
              </div>
            </div>
            <div className="text-body font-semibold text-ink">
              {t("确认登录错误码与限流文案", "Finalize Auth Error Codes & Rate Limits")}
            </div>
            <div className="mt-2.5 flex items-center justify-between border-t border-rule pt-2 text-caption text-ink-3">
              <span className="rounded-tag bg-pill-doc px-1.5 py-0.5 text-pill-doc-ink">
                {t("登录错误码规范.md · v1", "auth-errors.md · v1")}
              </span>
              <span className="inline-flex items-center gap-1 font-medium text-ink-2">
                <WorkBuddyIcon className="h-3.5 w-3.5 shrink-0" />
                WorkBuddy
              </span>
            </div>
          </div>

          {/* Clean Floating Pill positioned ABOVE the curve (zero card overlap) */}
          <div className="absolute left-[260px] top-[28px] z-20 inline-flex items-center gap-1.5 rounded-full border border-accent/50 bg-surface px-3 py-1 text-caption font-medium text-accent shadow-card">
            <Sparkles className="h-3 w-3 shrink-0" />
            <span>{t("同意直读 · 零复制自动注入", "Approve once · Zero-copy MCP read")}</span>
          </div>

          {/* Card 2: Engineering Downstream Active (Codex + Antigravity) */}
          <div className="absolute right-0 top-[96px] w-[274px] rounded-card border border-accent bg-surface p-3.5 shadow-pop ring-4 ring-accent-soft">
            <div className="mb-2 flex items-center justify-between gap-2 text-caption">
              <span className="inline-flex items-center gap-1 rounded-tag bg-accent-soft px-2 py-0.5 font-medium text-accent">
                {t("进行中 · P1", "In Progress · P1")}
              </span>
              <div className="flex items-center gap-1">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-id-teal text-caption font-semibold text-surface">
                  {t("陈", "B")}
                </span>
                <span className="flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-id-teal bg-surface font-mono text-caption font-semibold text-id-teal">
                  C
                </span>
                <span className="flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-id-purple bg-surface font-mono text-caption font-semibold text-id-purple">
                  A
                </span>
              </div>
            </div>
            <div className="text-body font-semibold text-ink">
              {t("联调登录接口与错误码处理", "Integrate Auth API & Error Handlers")}
            </div>
            <div className="mt-2 flex items-center gap-1.5 rounded-tag bg-done-soft px-2.5 py-1.5 text-caption font-medium text-done">
              <CodexIcon className="h-3.5 w-3.5 shrink-0" />
              <span>{t("已由 Codex 自动直读规范文档", "Read directly by Codex via MCP")}</span>
            </div>
            <div className="mt-2.5 flex items-center justify-between border-t border-rule pt-2 font-mono text-caption text-ink-2">
              <span>{t("feat/login-err · CI 通过", "feat/login-err · CI passing")}</span>
              <span>65%</span>
            </div>
          </div>

          {/* Card 3: Ghost AI Graph Proposal (Antigravity) */}
          <div className="absolute bottom-3 left-7 w-[272px] rounded-card border border-dashed border-accent bg-surface/90 p-3.5 shadow-card">
            <div className="mb-2 flex items-center justify-between gap-2 text-caption">
              <span className="inline-flex items-center gap-1 rounded-tag bg-wait-soft px-2 py-0.5 font-medium text-wait">
                <Sparkles className="h-3 w-3" />
                {t("AI 建图提案 · 待确认", "AI Draft Node · Pending")}
              </span>
              <span className="inline-flex items-center gap-1 font-medium text-ink-2">
                <AntigravityIcon className="h-3.5 w-3.5 shrink-0" />
                Antigravity
              </span>
            </div>
            <div className="text-body font-semibold text-ink">
              {t("补齐 429 频率限制回归验收节点", "Add 429 Rate-Limit Regression Tests")}
            </div>
            <div className="mt-2.5 flex items-center justify-between border-t border-rule pt-2 text-caption">
              <span className="font-medium text-accent">{t("预览落图", "Preview on canvas")}</span>
              <span className="text-ink-3">{t("不经审批不改图", "Human confirms before landing")}</span>
            </div>
          </div>
        </div>

        {/* Bottom Editorial Copy + Ecosystem Pills + Trust Footer */}
        <div className="relative z-10">
          <h1 className="text-display font-bold tracking-tight text-ink xl:text-[26px] xl:leading-[34px]">
            {t("用你自己的 AI，做整个团队的协作。", "Bring your own AI. Collaborate as one team.")}
          </h1>
          <p className="mt-2.5 max-w-[520px] text-body leading-relaxed text-ink-2">
            {t(
              "专为多人与多 Agent 打造的工作流画布。",
              "A shared workflow canvas built for multi-user, multi-agent teams.",
            )}
            <br className="hidden sm:inline" />
            {t(
              "跨人交接自动流转，关键决策与文档授权始终由本人把关。",
              "Zero-copy handoffs across every teammate's AI — with you always in control.",
            )}
          </p>

          <div className="mt-4 space-y-2 text-caption">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-ink shadow-card">
                <AntigravityIcon className="h-4 w-4 shrink-0" />
                Antigravity
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-ink shadow-card">
                <CodexIcon className="h-3.5 w-3.5 shrink-0 text-ink" />
                Codex
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-ink shadow-card">
                <WorkBuddyIcon className="h-4 w-4 shrink-0" />
                WorkBuddy
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-ink shadow-card">
                <ClaudeIcon className="h-4 w-4 shrink-0" />
                Claude Code
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-0.5 text-ink-3">{t("群推送", "Alerts")}</span>
              <span className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface/90 px-2 py-0.5 font-medium text-ink-2">
                <FeishuIcon className="h-3.5 w-3.5 shrink-0" />
                {t("飞书", "Feishu")}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface/90 px-2 py-0.5 font-medium text-ink-2">
                <DingTalkIcon className="h-3.5 w-3.5 shrink-0" />
                {t("钉钉", "DingTalk")}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface/90 px-2 py-0.5 font-medium text-ink-2">
                <WeComIcon className="h-3.5 w-3.5 shrink-0" />
                {t("企业微信", "WeCom")}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface/90 px-2 py-0.5 font-medium text-ink-2">
                <SlackIcon className="h-3.5 w-3.5 shrink-0" />
                Slack
              </span>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-rule pt-4 text-caption text-ink-3">
            <span className="inline-flex items-center gap-1">
              <Check className="h-3.5 w-3.5 text-done" />
              {t("本人同意才开放文档正文", "Consent-first doc access")}
            </span>
            <span className="inline-flex items-center gap-1">
              <Check className="h-3.5 w-3.5 text-done" />
              {t("个人令牌与草稿严格隔离", "Isolated agent tokens & drafts")}
            </span>
            <span className="inline-flex items-center gap-1">
              <Check className="h-3.5 w-3.5 text-done" />
              {t("MIT 开源 · 支持 Docker 私有部署", "MIT Open Source · Docker Self-Host")}
            </span>
          </div>
        </div>
      </aside>

      {/* Right Column: Clean Breathing Auth Form */}
      <main className="flex flex-col justify-between bg-surface px-6 py-4 sm:px-10 sm:py-5">
        {/* Top Utility Row (Mobile logo + Desktop Releases / GitHub / Language / Theme Toggle) */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 lg:invisible">
            <img
              src="/favicon.png"
              alt="Rossy"
              className="h-7 w-7 rounded-btn shadow-card ring-1 ring-rule-strong/50"
            />
            <span className="text-section font-bold text-ink">Rossy</span>
          </div>

          <div className="flex items-center gap-1.5 text-caption">
            {!isTauriRuntime() && (
              <a
                href="https://github.com/Willer924/Rossy/releases"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-btn px-2.5 py-1.5 text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{t("下载桌面端", "Desktop App")}</span>
              </a>
            )}
            <a
              href="https://github.com/Willer924/Rossy"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-btn px-2.5 py-1.5 text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
            >
              <Github className="h-3.5 w-3.5" />
              <span>GitHub</span>
            </a>
            <LanguageToggle compact />
            <button
              type="button"
              onClick={handleToggleTheme}
              title={
                resolvedTheme === "dark"
                  ? t("切换到暖纸浅色", "Switch to Light Mode")
                  : t("切换到曜石深色", "Switch to Dark Mode")
              }
              aria-label={
                resolvedTheme === "dark"
                  ? t("切换到暖纸浅色", "Switch to Light Mode")
                  : t("切换到曜石深色", "Switch to Dark Mode")
              }
              className="inline-flex h-8 w-8 items-center justify-center rounded-btn border border-rule bg-paper text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
            >
              {resolvedTheme === "dark" ? (
                <Sun className="h-3.5 w-3.5" />
              ) : (
                <Moon className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Centered Form */}
        <div className="mx-auto my-2 w-full max-w-[404px]">{authFormPanel}</div>

        {/* Subtle Bottom Hint */}
        <div className="text-center text-caption text-ink-3">
          {t(
            "登录后可在 3 分钟内通过单人模拟队友交接体验完整闭环",
            "Try the full multi-agent handoff loop solo in 3 minutes after signing in",
          )}
        </div>
      </main>
    </div>
  );
}

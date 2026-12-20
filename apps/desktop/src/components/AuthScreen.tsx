import { Check, Download, Github, Moon, Server, Sparkles, Sun, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { isTauriRuntime, nativeBridge, rossyApi } from "../api";
import {
  AntigravityIcon,
  ClaudeIcon,
  CodexIcon,
  DingTalkIcon,
  FeishuIcon,
  SlackIcon,
  WeComIcon,
  WorkBuddyIcon,
} from "./BrandIcons";
import {
  detectDefaultServerUrl,
  isLocalServerUrl,
  loadDeviceSettings,
  parseInviteInput,
  saveDeviceSettings,
  upsertSavedProfile,
} from "../authStorage";
import type { AuthStatusResponse, SavedAccountProfile } from "../types";
import { getDesktopDeviceLabel } from "../utils/platform";
import { applyThemeMode, resolveThemeMode } from "../utils/theme";

type AuthTab = "login" | "register" | "join" | "bootstrap";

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
  onAuthenticated,
  onClose,
}: {
  mode?: "fullscreen" | "modal";
  initialServerUrl?: string;
  onAuthenticated: (profile: SavedAccountProfile) => void;
  onClose?: () => void;
}) {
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
  const [error, setError] = useState<string | null>(null);
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() =>
    resolveThemeMode(loadDeviceSettings().themeMode ?? "light"),
  );

  // Login form
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // Public self-registration form (isolated workspace per signup)
  const [regName, setRegName] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [regWsName, setRegWsName] = useState("");
  const [regStarterNodes, setRegStarterNodes] = useState(true);

  // Join with invite form
  const [inviteRaw, setInviteRaw] = useState(initialInviteCode);
  const [joinName, setJoinName] = useState("");
  const [joinEmail, setJoinEmail] = useState("");
  const [joinPassword, setJoinPassword] = useState("");
  const [joinKeywords, setJoinKeywords] = useState("");

  // Bootstrap fresh workspace form
  const [wsName, setWsName] = useState("我的团队");
  const [wsProject, setWsProject] = useState("第一个项目");
  const [bootName, setBootName] = useState("");
  const [bootEmail, setBootEmail] = useState("");
  const [bootPassword, setBootPassword] = useState("");
  const [bootToken, setBootToken] = useState("");

  // F19: only the most recent probe may update the status panel.
  const probeSeqRef = useRef(0);
  const probeServer = useCallback(async (targetUrl: string) => {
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
          ? `连不上服务器：${err.message}。请检查地址，或确认服务器已经启动。`
          : "连不上服务器。请检查地址，或确认服务器已经启动。",
      );
      setShowServerEditor(true);
    } finally {
      if (seq === probeSeqRef.current) setChecking(false);
    }
  }, [initialInviteCode]);

  // F19: an invite link pointing at a different server must be explicitly confirmed
  // (phishing guard) instead of silently replacing the server address.
  const [inviteServerPrompt, setInviteServerPrompt] = useState<string | null>(null);

  useEffect(() => {
    void probeServer(serverUrl);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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
    const parsed = parseInviteInput(val);
    const current = serverUrl.trim().replace(/\/$/, "");
    setInviteServerPrompt(
      parsed.serverUrl && parsed.serverUrl !== current ? parsed.serverUrl : null,
    );
  }

  function handleConfirmInviteServer() {
    if (!inviteServerPrompt) return;
    setServerUrl(inviteServerPrompt);
    setInviteServerPrompt(null);
    setError(null);
    void probeServer(inviteServerPrompt);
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
        setError("没能自动启动。请在终端运行 npm run server:start，或 docker compose up -d。");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleLogin(overrideEmail?: string, overridePassword?: string) {
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    const targetEmail = (overrideEmail ?? email).trim();
    const targetPwd = overridePassword ?? password;
    if (!targetEmail || !targetPwd) {
      setError("请输入邮箱和密码");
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
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleJoin() {
    const parsed = parseInviteInput(inviteRaw);
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    if (!parsed.inviteCode) {
      setError("请填写邀请码，或粘贴 rossy://join 开头的邀请链接");
      return;
    }
    if (parsed.serverUrl && parsed.serverUrl !== cleanUrl) {
      setInviteServerPrompt(parsed.serverUrl);
      setError(`邀请链接指向另一台服务器（${parsed.serverUrl}），确认可信后请先点击上方切换到这台服务器`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await rossyApi.joinWithInvite(cleanUrl, {
        inviteCode: parsed.inviteCode,
        email: joinEmail.trim(),
        password: joinPassword,
        displayName: joinName.trim(),
        keywords: joinKeywords
          .split(/[,，、\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
        deviceLabel: getDesktopDeviceLabel(isTauriRuntime()),
      });
      const profile = upsertSavedProfile(cleanUrl, res.user, res.sessionToken);
      onAuthenticated(profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRegister() {
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    if (!regName.trim() || !regEmail.trim() || !regPassword) {
      setError("请填写昵称、邮箱和密码");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await rossyApi.registerWorkspace(cleanUrl, {
        displayName: regName.trim(),
        email: regEmail.trim(),
        password: regPassword,
        ...(regWsName.trim() ? { workspaceName: regWsName.trim() } : {}),
        seedStarterNodes: regStarterNodes,
        deviceLabel: getDesktopDeviceLabel(isTauriRuntime()),
      });
      const profile = upsertSavedProfile(cleanUrl, res.user, res.sessionToken);
      onAuthenticated(profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
        workspaceName: wsName.trim() || "我的团队",
        initialProjectName: wsProject.trim() || "第一个项目",
        displayName: bootName.trim(),
        email: bootEmail.trim(),
        password: bootPassword,
        ...(bootToken.trim() ? { bootstrapToken: bootToken.trim() } : {}),
        deviceLabel: getDesktopDeviceLabel(isTauriRuntime()),
      });
      const profile = upsertSavedProfile(cleanUrl, res.user, res.sessionToken);
      onAuthenticated(profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const inputCls =
    "w-full rounded-btn border border-rule bg-surface px-3 py-2 text-body text-ink outline-none transition-colors placeholder:text-ink-3 focus:border-ink";

  const availableTabs: Array<{ id: AuthTab; label: string; testId?: string }> = [
    { id: "login", label: "登录", testId: "auth-tab-login" },
    ...(status?.publicSignupEnabled
      ? [{ id: "register" as const, label: "免费注册", testId: "auth-tab-register" }]
      : []),
    { id: "join", label: "邀请码加入", testId: "auth-tab-join" },
    ...(!status || (!status.initialized && !status.publicSignupEnabled)
      ? [{ id: "bootstrap" as const, label: "创建空间" }]
      : []),
  ];

  const authFormPanel = (
    <div className="w-full">
      <div className="mb-5">
        <h2 className="text-display font-semibold tracking-tight text-ink">
          {mode === "modal"
            ? "添加或切换账号"
            : tab === "register"
              ? "免费创建独立空间"
              : tab === "bootstrap"
                ? "初始化工作空间"
                : tab === "join"
                  ? "用邀请码加入团队"
                  : "欢迎来到 Rossy"}
        </h2>
        <p className="mt-1 text-body text-ink-2">
          {mode === "modal"
            ? "登录后保存在本机，可在左下角随时切换多个空间"
            : tab === "register"
              ? "30 秒开启专属协作画布，数据与其他团队严格隔离"
              : tab === "bootstrap"
                ? "你将成为该私有部署工作空间的管理员"
                : status?.publicSignupEnabled
                  ? "登录已有空间，或 30 秒免费创建团队工作流"
                  : "输入账号密码登录，或粘贴团队邀请码加入"}
        </p>
      </div>

      {/* Segmented Mode Switcher */}
      <div
        role="tablist"
        className="mb-5 grid gap-1 rounded-card border border-rule bg-sunken p-1 text-body"
        style={{ gridTemplateColumns: `repeat(${availableTabs.length}, minmax(0, 1fr))` }}
      >
        {availableTabs.map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={item.testId}
              onClick={() => {
                setTab(item.id);
                setError(null);
              }}
              className={`rounded-btn px-2 py-1.5 text-center font-medium transition-colors ${
                active
                  ? "bg-surface text-ink shadow-card"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-btn border border-collide/40 bg-collide-soft px-3 py-2 text-body text-collide"
        >
          {error}
        </div>
      )}

      {/* TAB 1: Login */}
      {tab === "login" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleLogin();
          }}
          className="space-y-3.5 text-caption"
        >
          <div>
            <label className="mb-1.5 block font-medium text-ink-2">邮箱</label>
            <input
              type="email"
              required
              autoFocus={mode === "fullscreen"}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@yourteam.com"
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1.5 block font-medium text-ink-2">密码</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入密码"
              className={inputCls}
            />
          </div>

          <button
            type="submit"
            disabled={busy || !status}
            className="mt-1.5 w-full rounded-btn bg-ink px-4 py-2.5 text-body font-semibold text-ink-fg transition-colors hover:bg-ink-hover disabled:opacity-50"
          >
            {busy ? "正在登录…" : "登录进入工作台"}
          </button>

          {/* Demo Mode: 1-Click Real-Session Login Shortcuts */}
          {status?.authMode === "demo" &&
            status.demoAccounts &&
            status.demoAccounts.length > 0 && (
              <div className="mt-5 border-t border-rule pt-4">
                <div className="mb-2 flex items-center justify-between gap-3">
                  <span className="text-caption font-medium text-ink-2">体验账号，点击快速登录</span>
                  <span className="text-caption text-ink-3">
                    默认密码 <span className="font-mono">{status.demoAccounts[0]?.defaultPassword}</span>
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {status.demoAccounts.map((acc) => (
                    <button
                      key={acc.memberId}
                      type="button"
                      disabled={busy}
                      onClick={() => void handleLogin(acc.email, acc.defaultPassword)}
                      className="flex items-center justify-between gap-2 rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-left hover:bg-sunken disabled:opacity-50"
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

      {/* TAB 1.5: Public Self-Registration */}
      {tab === "register" && status?.publicSignupEnabled && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleRegister();
          }}
          className="space-y-3 text-caption"
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">你的名字</label>
              <input
                required
                value={regName}
                onChange={(e) => setRegName(e.target.value)}
                placeholder="例如：Willer"
                data-testid="reg-display-name"
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">邮箱</label>
              <input
                type="email"
                required
                value={regEmail}
                onChange={(e) => setRegEmail(e.target.value)}
                placeholder="you@yourteam.com"
                data-testid="reg-email"
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">密码</label>
              <input
                type="password"
                required
                minLength={6}
                value={regPassword}
                onChange={(e) => setRegPassword(e.target.value)}
                placeholder="至少 6 位"
                data-testid="reg-password"
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">工作空间名称（可选）</label>
              <input
                value={regWsName}
                onChange={(e) => setRegWsName(e.target.value)}
                placeholder="留空按昵称自动命名"
                data-testid="reg-workspace-name"
                className={inputCls}
              />
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2 rounded-btn border border-rule bg-paper px-3 py-2 text-caption text-ink-2">
            <input
              type="checkbox"
              checked={regStarterNodes}
              onChange={(e) => setRegStarterNodes(e.target.checked)}
              className="h-3.5 w-3.5 accent-ink"
            />
            <span>预置 3 个双轨入门示例节点（方便快速上手，可随时删除）</span>
          </label>

          <button
            type="submit"
            disabled={busy}
            data-testid="auth-register-submit"
            className="mt-1 w-full rounded-btn bg-ink px-4 py-2.5 text-body font-semibold text-ink-fg transition-colors hover:bg-ink-hover disabled:opacity-50"
          >
            {busy ? "正在创建专属空间…" : "免费创建独立空间"}
          </button>
        </form>
      )}

      {/* TAB 2: Join via Invite Code or rossy://join Link */}
      {tab === "join" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleJoin();
          }}
          className="space-y-3 text-caption"
        >
          <div>
            <label className="mb-1.5 block font-medium text-ink-2">邀请码或邀请链接</label>
            <input
              required
              value={inviteRaw}
              onChange={(e) => handleInviteChange(e.target.value)}
              placeholder="INV-DEMO-2026 或 rossy://join?server=…"
              className={`${inputCls} font-mono`}
            />
            {inviteServerPrompt && (
              <div className="mt-2 rounded-btn border border-wait/40 bg-wait-soft/40 px-3 py-2 text-caption text-ink">
                <div>
                  <span className="font-medium text-wait">这个邀请链接指向另一台服务器 </span>
                  <span className="break-all font-mono">{inviteServerPrompt}</span>
                  ，当前是 <span className="break-all font-mono">{serverUrl}</span>
                  。切换后你的邮箱和密码会发到那台服务器，请确认它可信。
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleConfirmInviteServer}
                  className="mt-2 rounded-btn bg-ink px-3 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                >
                  切换到这台服务器
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">名字</label>
              <input
                required
                value={joinName}
                onChange={(e) => setJoinName(e.target.value)}
                placeholder="例如：设计小张"
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">邮箱</label>
              <input
                type="email"
                required
                value={joinEmail}
                onChange={(e) => setJoinEmail(e.target.value)}
                placeholder="zhang@team.com"
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">密码</label>
              <input
                type="password"
                required
                minLength={6}
                value={joinPassword}
                onChange={(e) => setJoinPassword(e.target.value)}
                placeholder="至少 6 位"
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">负责方向（可选）</label>
              <input
                value={joinKeywords}
                onChange={(e) => setJoinKeywords(e.target.value)}
                placeholder="设计、前端、接口"
                className={inputCls}
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="mt-1 w-full rounded-btn bg-ink px-4 py-2.5 text-body font-semibold text-ink-fg transition-colors hover:bg-ink-hover disabled:opacity-50"
          >
            {busy ? "正在加入…" : "加入工作空间"}
          </button>
        </form>
      )}

      {/* TAB 3: Bootstrap a Brand-New Private Workspace */}
      {tab === "bootstrap" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleBootstrap();
          }}
          className="space-y-3 text-caption"
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">工作空间名称</label>
              <input
                required
                value={wsName}
                onChange={(e) => setWsName(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">第一个项目</label>
              <input
                required
                value={wsProject}
                onChange={(e) => setWsProject(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">你的名字</label>
              <input
                required
                value={bootName}
                onChange={(e) => setBootName(e.target.value)}
                placeholder="例如：Willer"
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">邮箱</label>
              <input
                type="email"
                required
                value={bootEmail}
                onChange={(e) => setBootEmail(e.target.value)}
                placeholder="admin@yourteam.com"
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">密码</label>
              <input
                type="password"
                required
                minLength={6}
                value={bootPassword}
                onChange={(e) => setBootPassword(e.target.value)}
                placeholder="至少 6 位"
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block font-medium text-ink-2">
                初始化令牌{status?.requiresBootstrapToken ? "（必填）" : "（可选）"}
              </label>
              <input
                required={Boolean(status?.requiresBootstrapToken)}
                value={bootToken}
                onChange={(e) => setBootToken(e.target.value)}
                placeholder="ROSSY_BOOTSTRAP_TOKEN"
                className={`${inputCls} font-mono`}
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="mt-1 w-full rounded-btn bg-ink px-4 py-2.5 text-body font-semibold text-ink-fg transition-colors hover:bg-ink-hover disabled:opacity-50"
          >
            {busy ? "正在创建…" : "创建工作空间"}
          </button>
        </form>
      )}

      {/* Quiet Collapsible Self-Hosted Server Switcher (hidden by default!) */}
      <div className="mt-6 border-t border-rule pt-4 text-caption">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-ink-3">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                checking ? "bg-ink-3" : status ? "bg-done" : "bg-collide"
              }`}
            />
            {checking
              ? "正在连接…"
              : status
                ? status.workspace?.name
                  ? `已连接 · ${status.workspace.name}`
                  : isLocalServerUrl(serverUrl)
                    ? "已连接本机服务"
                    : "已连接云端"
                : "连接异常"}
          </span>
          <button
            type="button"
            data-testid="toggle-server-config-btn"
            onClick={() => setShowServerEditor((v) => !v)}
            className="inline-flex items-center gap-1 text-ink-2 underline decoration-rule-strong decoration-dashed underline-offset-4 transition-colors hover:text-ink"
          >
            <Server className="h-3 w-3" />
            {showServerEditor ? "收起服务器设置" : "使用自托管服务器？切换地址"}
          </button>
        </div>

        {(showServerEditor || Boolean(serverError)) && (
          <div className="mt-3 space-y-2 rounded-btn border border-rule bg-paper p-3">
            <div className="flex items-center justify-between gap-2 text-caption text-ink-2">
              <label htmlFor="rossy-server-url" className="font-medium">
                服务器地址
              </label>
              {status && (
                <span className="text-ink-3">
                  {status.authMode === "strict" ? "团队模式" : "本地体验环境"}
                  {status.publicSignupEnabled ? " · 开放注册" : ""}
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
                }}
                placeholder="https://rossy.yourteam.com"
                className="min-w-0 flex-1 rounded-tag border border-rule bg-surface px-2.5 py-1.5 font-mono text-caption text-ink outline-none focus:border-ink"
              />
              <button
                type="button"
                onClick={() => void probeServer(serverUrl)}
                className="shrink-0 rounded-btn border border-rule bg-surface px-3 py-1 text-caption font-medium text-ink hover:bg-hover"
              >
                连接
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
                    启动本机服务器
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
        <div className="relative w-full max-w-[460px] rounded-modal border border-rule bg-surface p-6 shadow-modal">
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

  // Fullscreen Option 1: Asymmetric Split Living Canvas Showcase + Calm Auth Panel
  return (
    <div className="grid min-h-screen w-screen bg-surface lg:grid-cols-[1.22fr_0.78fr]">
      {/* Left Showcase: Swiss Dot-Grid Canvas + Micro Live Workflow Story */}
      <aside className="rossy-auth-dots relative hidden flex-col justify-between overflow-hidden border-r border-rule px-10 py-8 lg:flex xl:px-14 xl:py-10">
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
                已定稿
              </span>
              <div className="flex items-center gap-1">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-id-blue text-caption font-semibold text-surface">
                  刘
                </span>
                <span className="flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-id-blue bg-surface font-mono text-caption font-semibold text-id-blue">
                  W
                </span>
              </div>
            </div>
            <div className="text-body font-semibold text-ink">确认登录错误码与限流文案</div>
            <div className="mt-2.5 flex items-center justify-between border-t border-rule pt-2 text-caption text-ink-3">
              <span className="rounded-tag bg-pill-doc px-1.5 py-0.5 text-pill-doc-ink">
                登录错误码规范.md · v1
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
            <span>同意直读 · 零复制自动注入</span>
          </div>

          {/* Card 2: Engineering Downstream Active (Codex + Antigravity) */}
          <div className="absolute right-0 top-[96px] w-[274px] rounded-card border border-accent bg-surface p-3.5 shadow-pop ring-4 ring-accent-soft">
            <div className="mb-2 flex items-center justify-between gap-2 text-caption">
              <span className="inline-flex items-center gap-1 rounded-tag bg-accent-soft px-2 py-0.5 font-medium text-accent">
                进行中 · P1
              </span>
              <div className="flex items-center gap-1">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-id-teal text-caption font-semibold text-surface">
                  W
                </span>
                <span className="flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-id-teal bg-surface font-mono text-caption font-semibold text-id-teal">
                  C
                </span>
                <span className="flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-id-purple bg-surface font-mono text-caption font-semibold text-id-purple">
                  A
                </span>
              </div>
            </div>
            <div className="text-body font-semibold text-ink">联调登录接口与错误码处理</div>
            <div className="mt-2 flex items-center gap-1.5 rounded-tag bg-done-soft px-2.5 py-1.5 text-caption font-medium text-done">
              <CodexIcon className="h-3.5 w-3.5 shrink-0" />
              <span>已由 Willer Codex 自动直读规范文档</span>
            </div>
            <div className="mt-2.5 flex items-center justify-between border-t border-rule pt-2 font-mono text-caption text-ink-2">
              <span>feat/login-err · CI 通过</span>
              <span>65%</span>
            </div>
          </div>

          {/* Card 3: Ghost AI Graph Proposal (Antigravity) */}
          <div className="absolute bottom-3 left-7 w-[272px] rounded-card border border-dashed border-accent bg-surface/90 p-3.5 shadow-card">
            <div className="mb-2 flex items-center justify-between gap-2 text-caption">
              <span className="inline-flex items-center gap-1 rounded-tag bg-wait-soft px-2 py-0.5 font-medium text-wait">
                <Sparkles className="h-3 w-3" />
                AI 建图提案 · 待确认
              </span>
              <span className="inline-flex items-center gap-1 font-medium text-ink-2">
                <AntigravityIcon className="h-3.5 w-3.5 shrink-0" />
                Antigravity
              </span>
            </div>
            <div className="text-body font-semibold text-ink">补齐 429 频率限制回归验收节点</div>
            <div className="mt-2.5 flex items-center justify-between border-t border-rule pt-2 text-caption">
              <span className="font-medium text-accent">预览落图</span>
              <span className="text-ink-3">不经审批不改图</span>
            </div>
          </div>
        </div>

        {/* Bottom Editorial Copy + Ecosystem Pills + Trust Footer */}
        <div className="relative z-10">
          <h1 className="text-display font-bold tracking-tight text-ink xl:text-[26px] xl:leading-[34px]">
            人和个人 Agent，在同一张图上协同。
          </h1>
          <p className="mt-2.5 max-w-[540px] text-body leading-relaxed text-ink-2">
            不用统一模型，也不用再手动复制粘贴。上游定稿一键推给你的个人 Agent 零复制直读，依赖变化、代码冲突与建图提案实时同步在一张画布上。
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
              <span className="mr-0.5 text-ink-3">群推送</span>
              <span className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface/90 px-2 py-0.5 font-medium text-ink-2">
                <FeishuIcon className="h-3.5 w-3.5 shrink-0" />
                飞书
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface/90 px-2 py-0.5 font-medium text-ink-2">
                <DingTalkIcon className="h-3.5 w-3.5 shrink-0" />
                钉钉
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-surface/90 px-2 py-0.5 font-medium text-ink-2">
                <WeComIcon className="h-3.5 w-3.5 shrink-0" />
                企业微信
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
              本人同意才开放文档正文
            </span>
            <span className="inline-flex items-center gap-1">
              <Check className="h-3.5 w-3.5 text-done" />
              个人令牌与草稿严格隔离
            </span>
            <span className="inline-flex items-center gap-1">
              <Check className="h-3.5 w-3.5 text-done" />
              MIT 开源 · 支持 Docker 私有部署
            </span>
          </div>
        </div>
      </aside>

      {/* Right Column: Clean Breathing Auth Form */}
      <main className="flex flex-col justify-between bg-surface px-6 py-6 sm:px-10 sm:py-8">
        {/* Top Utility Row (Mobile logo + Desktop Releases / GitHub / Theme Toggle) */}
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
                <span>下载桌面端</span>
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
            <button
              type="button"
              onClick={handleToggleTheme}
              title={resolvedTheme === "dark" ? "切换到暖纸浅色" : "切换到曜石深色"}
              aria-label={resolvedTheme === "dark" ? "切换到暖纸浅色" : "切换到曜石深色"}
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
        <div className="mx-auto my-8 w-full max-w-[384px]">{authFormPanel}</div>

        {/* Subtle Bottom Hint */}
        <div className="text-center text-caption text-ink-3">
          登录后可在 3 分钟内通过单人模拟队友交接体验完整闭环
        </div>
      </main>
    </div>
  );
}

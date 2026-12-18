import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { isTauriRuntime, nativeBridge, rossyApi } from "../api";
import {
  detectDefaultServerUrl,
  parseInviteInput,
  upsertSavedProfile,
} from "../authStorage";
import type { AuthStatusResponse, SavedAccountProfile } from "../types";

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
  const [tab, setTab] = useState<AuthTab>(() => (initialInviteCode ? "join" : "login"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    } finally {
      if (seq === probeSeqRef.current) setChecking(false);
    }
  }, []);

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
    if (
      isTauriRuntime() &&
      /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(serverUrl.trim().replace(/\/$/, ""))
    ) {
      timer = setTimeout(() => {
        void probeServer(serverUrl);
      }, 1400);
    }
    return () => {
      window.removeEventListener("focus", onFocus);
      if (timer) clearTimeout(timer);
    };
  }, [status, serverUrl, probeServer]);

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
        deviceLabel: isTauriRuntime() ? "Rossy Desktop (macOS)" : "Rossy Web Companion",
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
      setError(`邀请链接指向另一台服务器（${parsed.serverUrl}），确认可信后请先点击上方“切换到这台服务器”`);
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
        deviceLabel: isTauriRuntime() ? "Rossy Desktop (macOS)" : "Rossy Web Companion",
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
        deviceLabel: isTauriRuntime() ? "Rossy Desktop (macOS)" : "Rossy Web Companion",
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
        deviceLabel: isTauriRuntime() ? "Rossy Desktop (macOS)" : "Rossy Web Companion",
      });
      const profile = upsertSavedProfile(cleanUrl, res.user, res.sessionToken);
      onAuthenticated(profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const card = (
    <div className="relative grid w-full max-w-[880px] overflow-hidden rounded-modal border border-rule bg-paper shadow-modal md:grid-cols-[310px_1fr]">
      {mode === "modal" && onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          className="absolute right-4 top-4 z-10 rounded-btn p-1.5 text-ink-2 hover:bg-sunken hover:text-ink"
        >
          <X className="h-4 w-4" />
        </button>
      )}

      {/* Left: product + server */}
      <div className="flex flex-col justify-between border-b border-rule bg-sunken p-6 md:border-b-0 md:border-r">
        <div>
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-2.5">
              <img
                src="/favicon.png"
                alt="Rossy"
                className="h-8 w-8 rounded-btn shadow-card ring-1 ring-rule-strong/50"
              />
              <span className="text-display font-semibold text-ink">Rossy</span>
            </span>
            <span className="text-caption text-ink-3">
              {isTauriRuntime() ? "桌面端" : "浏览器"}
            </span>
          </div>
          <p className="mt-2 text-body text-ink-2">
            人和 Agent 在同一张图上分工：谁在做什么，哪件事在等人，谁和谁改到了同一个文件。
          </p>

          {/* Server Connection Block */}
          <div className="mt-6 border-t border-rule pt-4">
            <div className="mb-1.5 flex items-center justify-between text-caption">
              <label htmlFor="rossy-server-url" className="font-medium text-ink-2">
                服务器地址
              </label>
              {checking ? (
                <span className="text-ink-3">正在连接…</span>
              ) : status ? (
                <span className="inline-flex items-center gap-1.5 text-done">
                  <span className="h-1.5 w-1.5 rounded-full bg-done" />
                  已连接
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-collide">
                  <span className="h-1.5 w-1.5 rounded-full bg-collide" />
                  连不上
                </span>
              )}
            </div>
            <div className="flex gap-1.5">
              <input
                id="rossy-server-url"
                value={serverUrl}
                onChange={(e) => {
                  setServerUrl(e.target.value);
                  // B-15 fix: clear stale probe result immediately when user edits server URL
                  setStatus(null);
                  setServerError(null);
                }}
                placeholder="https://rossy.yourteam.com"
                className="min-w-0 flex-1 rounded-tag border border-rule bg-surface px-2.5 py-1.5 font-mono text-caption text-ink outline-none focus:border-ink"
              />
              <button
                type="button"
                onClick={() => void probeServer(serverUrl)}
                className="shrink-0 rounded-btn border border-rule bg-surface px-2.5 py-1 text-body font-medium text-ink hover:bg-hover"
              >
                连接
              </button>
            </div>

            {status && (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption">
                {status.workspace && (
                  <span className="truncate font-medium text-ink">{status.workspace.name}</span>
                )}
                <span className={status.authMode === "strict" ? "text-ink-2" : "text-wait"}>
                  {status.authMode === "strict" ? "团队模式" : "本地体验环境"}
                </span>
                {status.publicSignupEnabled && (
                  <span className="rounded-tag bg-done-soft px-1.5 py-0.5 font-medium text-done">
                    开放注册
                  </span>
                )}
              </div>
            )}

            {serverError && (
              <div className="mt-2 text-caption text-collide">
                <div>{serverError}</div>
                {isTauriRuntime() && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStartLocalServer()}
                    className="mt-2 rounded-btn bg-ink px-3 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                  >
                    启动本机服务器
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <ul className="mt-6 space-y-1.5 border-t border-rule pt-4 text-caption text-ink-2">
          <li>你的登录和你的 Agent 令牌分开管理。等你确认的草稿只有你能看到。</li>
          <li>可以保存多个账号，在左下角随时切换。</li>
        </ul>
      </div>

      {/* Right: auth forms */}
      <div className="bg-surface p-6">
        <div className="mb-4">
          <h2 className="text-title font-semibold text-ink">
            {mode === "modal"
              ? "添加账号"
              : tab === "register"
                ? "免费注册独立工作空间"
                : tab === "bootstrap"
                  ? "创建工作空间"
                  : tab === "join"
                    ? "用邀请码加入"
                    : "登录"}
          </h2>
          <p className="mt-0.5 text-caption text-ink-2">
            {mode === "modal"
              ? "登录后保存在本机，可在左下角随时切换"
              : tab === "register"
                ? "30 秒创建你的专属协作空间，数据与其他团队严格隔离，可随时邀请队友"
                : tab === "bootstrap"
                  ? "你将成为工作空间管理员"
                  : status?.publicSignupEnabled
                    ? "登录已有账号、免费注册独立空间，或输入邀请码加入团队"
                    : "输入账号密码，或通过邀请码加入"}
          </p>
        </div>

        {/* Mode Switcher Tabs */}
        <div role="tablist" className="mb-5 flex gap-5 border-b border-rule text-body">
          <button
            type="button"
            onClick={() => {
              setTab("login");
              setError(null);
            }}
            role="tab"
            aria-selected={tab === "login"}
            data-testid="auth-tab-login"
            className={`-mb-px border-b-2 pb-2 ${
              tab === "login"
                ? "border-ink font-medium text-ink"
                : "border-transparent text-ink-2 hover:text-ink"
            }`}
          >
            登录
          </button>
          {status?.publicSignupEnabled && (
            <button
              type="button"
              onClick={() => {
                setTab("register");
                setError(null);
              }}
              role="tab"
              aria-selected={tab === "register"}
              data-testid="auth-tab-register"
              className={`-mb-px border-b-2 pb-2 ${
                tab === "register"
                  ? "border-ink font-medium text-ink"
                  : "border-transparent text-ink-2 hover:text-ink"
              }`}
            >
              免费注册
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setTab("join");
              setError(null);
            }}
            role="tab"
            aria-selected={tab === "join"}
            data-testid="auth-tab-join"
            className={`-mb-px border-b-2 pb-2 ${
              tab === "join"
                ? "border-ink font-medium text-ink"
                : "border-transparent text-ink-2 hover:text-ink"
            }`}
          >
            用邀请码加入
          </button>
          {(!status || (!status.initialized && !status.publicSignupEnabled)) && (
            <button
              type="button"
              onClick={() => {
                setTab("bootstrap");
                setError(null);
              }}
              role="tab"
              aria-selected={tab === "bootstrap"}
              className={`-mb-px border-b-2 pb-2 ${
                tab === "bootstrap"
                  ? "border-ink font-medium text-ink"
                  : "border-transparent text-ink-2 hover:text-ink"
              }`}
            >
              创建工作空间
            </button>
          )}
        </div>

        {error && (
          <div role="alert" className="mb-4 rounded-tag border border-collide/40 bg-collide-soft px-3 py-2 text-body text-collide">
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
              <label className="mb-1 block font-medium text-ink-2">邮箱</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@yourteam.com"
                className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
              />
            </div>
            <div>
              <label className="mb-1 block font-medium text-ink-2">密码</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
              />
            </div>

            <button
              type="submit"
              disabled={busy || !status}
              className="mt-1 w-full rounded-btn bg-ink px-4 py-2 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {busy ? "正在登录…" : "登录"}
            </button>

            {/* Demo Mode: 1-Click Real-Session Login Shortcuts (Calls real scrypt login!) */}
            {status?.authMode === "demo" &&
              status.demoAccounts &&
              status.demoAccounts.length > 0 && (
                <div className="mt-6 border-t border-rule pt-4">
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

        {/* TAB 1.5: Public Self-Registration (Isolated Multi-Tenant Workspace) */}
        {tab === "register" && status?.publicSignupEnabled && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleRegister();
            }}
            className="space-y-3 text-caption"
          >
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-medium text-ink-2">你的名字</label>
                <input
                  required
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder="例如：Willer"
                  data-testid="reg-display-name"
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-ink-2">邮箱</label>
                <input
                  type="email"
                  required
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  placeholder="you@yourteam.com"
                  data-testid="reg-email"
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-medium text-ink-2">密码</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={regPassword}
                  onChange={(e) => setRegPassword(e.target.value)}
                  placeholder="至少 6 位"
                  data-testid="reg-password"
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-ink-2">
                  工作空间名称（可选）
                </label>
                <input
                  value={regWsName}
                  onChange={(e) => setRegWsName(e.target.value)}
                  placeholder="留空则按昵称自动命名"
                  data-testid="reg-workspace-name"
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2 rounded-tag border border-rule bg-paper px-3 py-2 text-caption text-ink-2">
              <input
                type="checkbox"
                checked={regStarterNodes}
                onChange={(e) => setRegStarterNodes(e.target.checked)}
                className="h-3.5 w-3.5 accent-ink"
              />
              <span>创建 3 个双轨入门示例节点（方便快速体验，可随时编辑或删除）</span>
            </label>

            <button
              type="submit"
              disabled={busy}
              data-testid="auth-register-submit"
              className="mt-1 w-full rounded-btn bg-ink px-4 py-2 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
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
              <label className="mb-1 block font-medium text-ink-2">邀请码或邀请链接</label>
              <input
                required
                value={inviteRaw}
                onChange={(e) => handleInviteChange(e.target.value)}
                placeholder="INV-DEMO-2026 或 rossy://join?server=…"
                className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 font-mono text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
              />
              {inviteServerPrompt && (
                <div className="mt-2 rounded-tag border border-wait/40 px-3 py-2 text-caption text-ink">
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

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-medium text-ink-2">名字</label>
                <input
                  required
                  value={joinName}
                  onChange={(e) => setJoinName(e.target.value)}
                  placeholder="例如：设计小张"
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-ink-2">邮箱</label>
                <input
                  type="email"
                  required
                  value={joinEmail}
                  onChange={(e) => setJoinEmail(e.target.value)}
                  placeholder="zhang@team.com"
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-medium text-ink-2">密码</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={joinPassword}
                  onChange={(e) => setJoinPassword(e.target.value)}
                  placeholder="至少 6 位"
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-ink-2">
                  你负责的方向（Agent 据此分派消息）
                </label>
                <input
                  value={joinKeywords}
                  onChange={(e) => setJoinKeywords(e.target.value)}
                  placeholder="设计、视觉、Figma"
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="mt-1 w-full rounded-btn bg-ink px-4 py-2 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {busy ? "正在加入…" : "加入"}
            </button>
          </form>
        )}

        {/* TAB 3: Bootstrap a Brand-New Cloud Workspace */}
        {tab === "bootstrap" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleBootstrap();
            }}
            className="space-y-3 text-caption"
          >
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-medium text-ink-2">工作空间名称</label>
                <input
                  required
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-ink-2">第一个项目</label>
                <input
                  required
                  value={wsProject}
                  onChange={(e) => setWsProject(e.target.value)}
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-medium text-ink-2">你的名字</label>
                <input
                  required
                  value={bootName}
                  onChange={(e) => setBootName(e.target.value)}
                  placeholder="例如：Willer"
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-ink-2">邮箱</label>
                <input
                  type="email"
                  required
                  value={bootEmail}
                  onChange={(e) => setBootEmail(e.target.value)}
                  placeholder="admin@yourteam.com"
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-medium text-ink-2">密码</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={bootPassword}
                  onChange={(e) => setBootPassword(e.target.value)}
                  placeholder="至少 6 位"
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-ink-2">
                  初始化令牌{status?.requiresBootstrapToken ? "（必填）" : "（服务器配置了才需要）"}
                </label>
                <input
                  required={Boolean(status?.requiresBootstrapToken)}
                  value={bootToken}
                  onChange={(e) => setBootToken(e.target.value)}
                  placeholder="ROSSY_BOOTSTRAP_TOKEN"
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 font-mono text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="mt-1 w-full rounded-btn bg-ink px-4 py-2 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {busy ? "正在创建…" : "创建工作空间"}
            </button>
          </form>
        )}
      </div>
    </div>
  );

  if (mode === "modal") {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-backdrop p-4">
        {card}
      </div>
    );
  }

  return (
    <div className="flex min-h-screen w-screen items-center justify-center bg-paper p-6">
      {card}
    </div>
  );
}

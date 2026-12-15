import {
  CheckCircle2,
  KeyRound,
  Link2,
  LogIn,
  Server,
  ShieldCheck,
  Sparkles,
  UserPlus,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { isTauriRuntime, nativeBridge, rossyApi } from "../api";
import {
  detectDefaultServerUrl,
  parseInviteInput,
  upsertSavedProfile,
} from "../authStorage";
import type { AuthStatusResponse, SavedAccountProfile } from "../types";

type AuthTab = "login" | "join" | "bootstrap";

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
  const [status, setStatus] = useState<AuthStatusResponse | null>(null);
  const [checking, setChecking] = useState(true);
  const [serverError, setServerError] = useState<string | null>(null);
  const [tab, setTab] = useState<AuthTab>("login");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Login form
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // Join with invite form
  const [inviteRaw, setInviteRaw] = useState("");
  const [joinName, setJoinName] = useState("");
  const [joinEmail, setJoinEmail] = useState("");
  const [joinPassword, setJoinPassword] = useState("");
  const [joinKeywords, setJoinKeywords] = useState("");

  // Bootstrap fresh workspace form
  const [wsName, setWsName] = useState("我的 Rossy 协作空间");
  const [wsProject, setWsProject] = useState("Q1 核心协作路线图");
  const [bootName, setBootName] = useState("");
  const [bootEmail, setBootEmail] = useState("");
  const [bootPassword, setBootPassword] = useState("");
  const [bootToken, setBootToken] = useState("");

  const probeServer = useCallback(async (targetUrl: string) => {
    setChecking(true);
    setServerError(null);
    try {
      const clean = targetUrl.trim().replace(/\/$/, "");
      const res = await rossyApi.getAuthStatus(clean);
      setStatus(res);
      if (!res.initialized) {
        setTab("bootstrap");
      }
    } catch (err) {
      setStatus(null);
      setServerError(
        err instanceof Error ? err.message : "无法连接到 Rossy Sync Server",
      );
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void probeServer(serverUrl);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-parse invite URL if pasted in invite box (e.g. rossy://join?server=...&code=...)
  function handleInviteChange(val: string) {
    setInviteRaw(val);
    const parsed = parseInviteInput(val);
    if (parsed.serverUrl && parsed.serverUrl !== serverUrl) {
      setServerUrl(parsed.serverUrl);
      void probeServer(parsed.serverUrl);
    }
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
        setError("请在终端运行：npm run server:start（或 docker compose up -d）");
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
    const cleanUrl = (parsed.serverUrl || serverUrl).trim().replace(/\/$/, "");
    if (!parsed.inviteCode) {
      setError("请输入邀请码或粘贴 rossy://join 邀请链接");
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

  async function handleBootstrap() {
    const cleanUrl = serverUrl.trim().replace(/\/$/, "");
    setBusy(true);
    setError(null);
    try {
      const res = await rossyApi.bootstrapWorkspace(cleanUrl, {
        workspaceName: wsName.trim() || "Rossy 协作空间",
        initialProjectName: wsProject.trim() || "首个双轨协作项目",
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
    <div className="relative grid w-full max-w-[880px] overflow-hidden rounded-2xl border border-[#E5DFD3] bg-[#FAF9F5] shadow-[0_24px_64px_rgba(27,26,24,0.14)] md:grid-cols-[310px_1fr]">
      {mode === "modal" && onClose && (
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 z-10 rounded-lg border border-[#E5DFD3] bg-white p-1.5 text-[#625E55] hover:bg-[#F3F0E8] hover:text-[#1B1A18]"
        >
          <X className="h-4 w-4" />
        </button>
      )}

      {/* Left Warm Editorial Manifesto + Server Selector */}
      <div className="flex flex-col justify-between border-b border-[#E5DFD3] bg-[#F3F0E8] p-6 md:border-b-0 md:border-r">
        <div>
          <div className="flex items-center justify-between">
            <span className="font-editorial text-[24px] font-semibold tracking-tight text-[#1B1A18]">
              Rossy
            </span>
            <span className="font-tech rounded-full border border-[#DDD6C8] bg-white px-2 py-0.5 text-[10px] text-[#625E55]">
              {isTauriRuntime() ? "DESKTOP" : "WEB"}
            </span>
          </div>
          <p className="mt-2.5 text-xs leading-relaxed text-[#625E55]">
            面向多人与多私人 Agent（Codex · Antigravity · WorkBuddy · OpenClaw · LangGraph）的实时协作工作空间。
          </p>

          {/* Server Connection Block */}
          <div className="mt-5 rounded-xl border border-[#E5DFD3] bg-white p-3.5">
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-[#1B1A18]">
              <span className="inline-flex items-center gap-1.5">
                <Server className="h-3.5 w-3.5 text-[#C96442]" />
                同步中枢地址
              </span>
              {checking ? (
                <span className="font-tech text-[10px] text-[#938E82]">检测中…</span>
              ) : status ? (
                <span className="font-tech inline-flex items-center gap-1 text-[10px] text-[#2D6A4F]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#2D6A4F]" />
                  已连通
                </span>
              ) : (
                <span className="font-tech text-[10px] text-[#B83B3B]">未连通</span>
              )}
            </div>
            <div className="flex gap-1.5">
              <input
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="https://rossy.yourteam.com"
                className="font-tech min-w-0 flex-1 rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-1.5 text-[11px] text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
              />
              <button
                type="button"
                onClick={() => void probeServer(serverUrl)}
                className="shrink-0 rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-1.5 text-[11px] font-medium text-[#625E55] hover:bg-[#F3F0E8] hover:text-[#1B1A18]"
              >
                连接
              </button>
            </div>

            {status && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${
                    status.authMode === "strict"
                      ? "bg-[#E9F3EE] text-[#2D6A4F]"
                      : "bg-[#FBF1DF] text-[#A86411]"
                  }`}
                >
                  <ShieldCheck className="h-3 w-3" />
                  {status.authMode === "strict" ? "云端严格鉴权" : "本地演示鉴权"}
                </span>
                {status.workspace && (
                  <span className="truncate rounded-full bg-[#F3F0E8] px-2 py-0.5 text-[#625E55]">
                    {status.workspace.name}
                  </span>
                )}
              </div>
            )}

            {serverError && (
              <div className="mt-2.5 rounded-lg bg-[#FCECEC] p-2 text-[10.5px] leading-snug text-[#B83B3B]">
                <div>{serverError}</div>
                {isTauriRuntime() && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStartLocalServer()}
                    className="mt-1.5 rounded-md bg-[#C96442] px-2.5 py-1 text-[10.5px] font-medium text-white hover:bg-[#B55535]"
                  >
                    一键拉起本地 Sync Server
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="mt-6 space-y-2 border-t border-[#E5DFD3] pt-4 text-[11px] leading-relaxed text-[#625E55]">
          <div className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#2D6A4F]" />
            <span>双轨会话隔离：人类会话与个人 Agent 令牌完全分轨，私密确认草稿严格仅本人可见。</span>
          </div>
          <div className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#2D6A4F]" />
            <span>支持多工作空间与同空间多真实账号凭据保存，0.3 秒真会话切换。</span>
          </div>
        </div>
      </div>

      {/* Right Interactive Auth Panel */}
      <div className="bg-white p-6">
        <div className="mb-5 flex items-center justify-between">
          <div>
            <h2 className="font-editorial text-[20px] font-semibold text-[#1B1A18]">
              {mode === "modal"
                ? "添加或登录真实账号"
                : tab === "bootstrap"
                  ? "初始化团队工作空间"
                  : tab === "join"
                    ? "通过邀请码加入工作空间"
                    : "登录 Rossy 工作空间"}
            </h2>
            <p className="mt-0.5 text-xs text-[#938E82]">
              {mode === "modal"
                ? "新登录的账号将以真实会话令牌存入本地切换器，便于多账号实时联调"
                : "仅保留管理员与成员两类角色，成员可按需平等自建协作小组"}
            </p>
          </div>
        </div>

        {/* Mode Switcher Tabs */}
        <div className="mb-5 inline-flex rounded-[10px] bg-[#F3F0E8] p-1 text-xs font-medium">
          <button
            type="button"
            onClick={() => {
              setTab("login");
              setError(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-[8px] px-3 py-1.5 transition ${
              tab === "login"
                ? "bg-white text-[#1B1A18] shadow-xs"
                : "text-[#625E55] hover:text-[#1B1A18]"
            }`}
          >
            <LogIn className="h-3.5 w-3.5" />
            账号登录
          </button>
          <button
            type="button"
            onClick={() => {
              setTab("join");
              setError(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-[8px] px-3 py-1.5 transition ${
              tab === "join"
                ? "bg-white text-[#1B1A18] shadow-xs"
                : "text-[#625E55] hover:text-[#1B1A18]"
            }`}
          >
            <UserPlus className="h-3.5 w-3.5" />
            邀请码加入
          </button>
          {(!status || !status.initialized) && (
            <button
              type="button"
              onClick={() => {
                setTab("bootstrap");
                setError(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-[8px] px-3 py-1.5 transition ${
                tab === "bootstrap"
                  ? "bg-white text-[#1B1A18] shadow-xs"
                  : "text-[#625E55] hover:text-[#1B1A18]"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              初始化新空间
            </button>
          )}
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-[#EABABA] bg-[#FCECEC] px-3.5 py-2.5 text-xs text-[#B83B3B]">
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
            className="space-y-3.5 text-xs"
          >
            <div>
              <label className="mb-1 block font-medium text-[#625E55]">账号邮箱</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@yourteam.com"
                className="w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3.5 py-2.5 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
              />
            </div>
            <div>
              <label className="mb-1 block font-medium text-[#625E55]">密码</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入登录密码"
                className="w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3.5 py-2.5 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
              />
            </div>

            <button
              type="submit"
              disabled={busy || !status}
              className="mt-1 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#C96442] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[#B55535] disabled:opacity-50"
            >
              <KeyRound className="h-3.5 w-3.5" />
              {busy ? "正在验证身份…" : "签发会话并进入工作空间"}
            </button>

            {/* Demo Mode: 1-Click Real-Session Login Shortcuts (Calls real scrypt login!) */}
            {status?.authMode === "demo" &&
              status.demoAccounts &&
              status.demoAccounts.length > 0 && (
                <div className="mt-5 rounded-xl border border-[#ECE7DC] bg-[#FAF8F3] p-3.5">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-[#1B1A18]">
                      本地演示快捷登录（真实签发独立会话令牌）
                    </span>
                    <span className="font-tech text-[10px] text-[#938E82]">
                      默认密码 {status.demoAccounts[0]?.defaultPassword}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {status.demoAccounts.map((acc) => (
                      <button
                        key={acc.memberId}
                        type="button"
                        disabled={busy}
                        onClick={() => void handleLogin(acc.email, acc.defaultPassword)}
                        className="flex items-center justify-between rounded-lg border border-[#E5DFD3] bg-white px-2.5 py-2 text-left transition hover:border-[#C96442] hover:bg-[#FFFBF8]"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[11.5px] font-semibold text-[#1B1A18]">
                            {acc.displayName}
                          </div>
                          <div className="font-tech truncate text-[10px] text-[#938E82]">
                            {acc.email}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[9.5px] font-semibold ${
                            acc.workspaceRole === "admin"
                              ? "bg-[#F9EAE3] text-[#C96442]"
                              : "bg-[#F3F0E8] text-[#625E55]"
                          }`}
                        >
                          {acc.workspaceRole === "admin" ? "管理员" : "成员"}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
          </form>
        )}

        {/* TAB 2: Join via Invite Code or rossy://join Link */}
        {tab === "join" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleJoin();
            }}
            className="space-y-3 text-xs"
          >
            <div>
              <label className="mb-1 flex items-center gap-1.5 font-medium text-[#625E55]">
                <Link2 className="h-3.5 w-3.5 text-[#C96442]" />
                邀请码或邀请链接（支持直接粘贴 rossy://join?...）
              </label>
              <input
                required
                value={inviteRaw}
                onChange={(e) => handleInviteChange(e.target.value)}
                placeholder="例如：INV-DEMO-2026 或 rossy://join?server=..."
                className="font-tech w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3.5 py-2 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-medium text-[#625E55]">显示昵称</label>
                <input
                  required
                  value={joinName}
                  onChange={(e) => setJoinName(e.target.value)}
                  placeholder="例如：设计小张"
                  className="w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#625E55]">登录邮箱</label>
                <input
                  type="email"
                  required
                  value={joinEmail}
                  onChange={(e) => setJoinEmail(e.target.value)}
                  placeholder="zhang@team.com"
                  className="w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-medium text-[#625E55]">设置密码（≥6 位）</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={joinPassword}
                  onChange={(e) => setJoinPassword(e.target.value)}
                  placeholder="至少 6 位"
                  className="w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#625E55]">
                  职责关键词（供私人 Agent 研判）
                </label>
                <input
                  value={joinKeywords}
                  onChange={(e) => setJoinKeywords(e.target.value)}
                  placeholder="设计、视觉、Figma"
                  className="w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="mt-1 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#C96442] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[#B55535] disabled:opacity-50"
            >
              <UserPlus className="h-3.5 w-3.5" />
              {busy ? "正在加入工作空间…" : "验证邀请码并加入团队"}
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
            className="space-y-3 text-xs"
          >
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-medium text-[#625E55]">工作空间名称</label>
                <input
                  required
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                  className="w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#625E55]">首个协作项目</label>
                <input
                  required
                  value={wsProject}
                  onChange={(e) => setWsProject(e.target.value)}
                  className="w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-medium text-[#625E55]">首个管理员昵称</label>
                <input
                  required
                  value={bootName}
                  onChange={(e) => setBootName(e.target.value)}
                  placeholder="例如：Willer"
                  className="w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#625E55]">管理员邮箱</label>
                <input
                  type="email"
                  required
                  value={bootEmail}
                  onChange={(e) => setBootEmail(e.target.value)}
                  placeholder="admin@yourteam.com"
                  className="w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-medium text-[#625E55]">管理员密码（≥6 位）</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={bootPassword}
                  onChange={(e) => setBootPassword(e.target.value)}
                  placeholder="至少 6 位"
                  className="w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#625E55]">
                  初始化令牌 {status?.requiresBootstrapToken ? "（必填）" : "（如已配置）"}
                </label>
                <input
                  required={Boolean(status?.requiresBootstrapToken)}
                  value={bootToken}
                  onChange={(e) => setBootToken(e.target.value)}
                  placeholder="ROSSY_BOOTSTRAP_TOKEN"
                  className="font-tech w-full rounded-xl border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-xs text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="mt-1 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#2D6A4F] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[#23533E] disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {busy ? "正在初始化工作空间…" : "创建工作空间并成为首位管理员"}
            </button>
          </form>
        )}
      </div>
    </div>
  );

  if (mode === "modal") {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1B1A18]/40 p-4 backdrop-blur-[2px]">
        {card}
      </div>
    );
  }

  return (
    <div className="flex min-h-screen w-screen items-center justify-center bg-[#FAF9F5] p-6">
      {card}
    </div>
  );
}

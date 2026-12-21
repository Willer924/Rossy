import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Terminal,
  User,
  X,
  Zap,
} from "lucide-react";
import { type ComponentType, useEffect, useMemo, useState } from "react";
import { getServerUrl, isTauriRuntime, nativeBridge, rossyApi } from "../api";
import type { AgentKind, ProjectSnapshot, SavedAccountProfile } from "../types";
import {
  AntigravityIcon,
  AppleOsIcon,
  ClaudeIcon,
  CodexIcon,
  WindowsOsIcon,
  WorkBuddyIcon,
} from "./BrandIcons";

export type ConnectClientId = "antigravity" | "codex" | "workbuddy" | "claude";

interface ConnectClientMeta {
  id: ConnectClientId;
  agentKind: AgentKind;
  label: string;
  tagline: string;
  restartHint: string;
  Icon: ComponentType<{ className?: string }>;
}

const CONNECT_CLIENTS: ConnectClientMeta[] = [
  {
    id: "antigravity",
    agentKind: "antigravity",
    label: "Antigravity",
    tagline: "桌面端与 CLI",
    restartHint: "安装完成后重启一次 Antigravity 即可生效",
    Icon: AntigravityIcon,
  },
  {
    id: "codex",
    agentKind: "codex",
    label: "Codex",
    tagline: "Desktop / CLI",
    restartHint: "安装完成后重启一次 Codex 即可生效",
    Icon: CodexIcon,
  },
  {
    id: "workbuddy",
    agentKind: "workbuddy",
    label: "WorkBuddy",
    tagline: "办公协作客户端",
    restartHint: "安装完成后重启一次 WorkBuddy 即可生效",
    Icon: WorkBuddyIcon,
  },
  {
    id: "claude",
    agentKind: "claude_code",
    label: "Claude Code",
    tagline: "桌面端与终端",
    restartHint: "安装完成后重启一次 Claude Code 即可生效",
    Icon: ClaudeIcon,
  },
];

function detectDefaultOs(): "unix" | "windows" {
  if (typeof navigator === "undefined") return "unix";
  const ua = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();
  return ua.includes("win") ? "windows" : "unix";
}

function buildInstallerCommand(opts: {
  os: "unix" | "windows";
  client: ConnectClientId;
  serverUrl: string;
  agentId: string;
  token: string;
}): string {
  const cleanServer = opts.serverUrl.replace(/\/+$/, "");
  const installerUrl = `${cleanServer}/api/v1/plugins/install-rossy-plugin.mjs`;
  const args = [
    `--client ${opts.client}`,
    `--server ${cleanServer}`,
    `--agent-id ${opts.agentId}`,
    `--token ${opts.token}`,
  ].join(" ");
  if (opts.os === "windows") {
    return `curl.exe -sS ${installerUrl} -o "$env:TEMP\\install-rossy-plugin.mjs" ; node "$env:TEMP\\install-rossy-plugin.mjs" ${args}`;
  }
  return `curl -sS ${installerUrl} -o /tmp/install-rossy-plugin.mjs && node /tmp/install-rossy-plugin.mjs ${args}`;
}

function buildAiInstallPrompt(
  clientLabel: string,
  command: string,
  os: "unix" | "windows",
): string {
  const osLabel = os === "windows" ? "Windows PowerShell" : "macOS / Linux";
  return [
    `请帮我把 Rossy 团队协作插件安装到本机的 ${clientLabel}（当前命令针对 ${osLabel}，直接运行下面这行命令即可；若你的本机操作系统不同，请自动改用对应系统的 curl / PowerShell 语法下载脚本并传入相同参数执行，完成后告诉我结果）：`,
    "",
    command,
  ].join("\n");
}

function maskTokenInText(text: string, token?: string): string {
  if (!token || token.length < 12) return text;
  const masked = `${token.slice(0, 8)}••••••••${token.slice(-4)}`;
  return text.split(token).join(masked);
}

interface IssuedTokenEntry {
  agentId: string;
  token: string;
  agentName: string;
}

export interface AgentConnectFlowProps {
  snapshot: ProjectSnapshot | null;
  activeProfile: SavedAccountProfile;
  onRefresh: () => void;
  onToast: (msg: string) => void;
  onRunSimulation?: () => void;
  onConnectedContinue?: () => void;
  connectedCtaLabel?: string;
  onCloseModal?: () => void;
  simBusy?: boolean;
  /** Compact variant when rendered inside the dedicated modal vs settings page */
  variant?: "modal" | "embedded";
}

export function AgentConnectFlow({
  snapshot,
  activeProfile,
  onRefresh,
  onToast,
  onRunSimulation,
  onConnectedContinue,
  connectedCtaLabel,
  onCloseModal,
  simBusy = false,
  variant = "embedded",
}: AgentConnectFlowProps) {
  const currentMemberId = activeProfile.memberId;
  const currentMember = snapshot?.members.find((m) => m.id === currentMemberId);
  const myAgents = useMemo(
    () =>
      (snapshot?.agents ?? []).filter(
        (a) => a.ownerMemberId === currentMemberId && !a.revokedAt,
      ),
    [snapshot?.agents, currentMemberId],
  );

  // Default to the first client the user already connected/registered, or Codex for brand-new users
  const [selectedClient, setSelectedClient] = useState<ConnectClientId>(() => {
    const activeFirst = myAgents.find((a) => Boolean(a.lastHeartbeatAt));
    const candidate = activeFirst ?? myAgents[0];
    if (candidate) {
      const matched = CONNECT_CLIENTS.find((c) => c.agentKind === candidate.kind);
      if (matched) return matched.id;
    }
    return "codex";
  });

  const [installMethod, setInstallMethod] = useState<"ai_prompt" | "terminal">("ai_prompt");
  const detectedOs = useMemo(() => detectDefaultOs(), []);
  const [targetOs, setTargetOs] = useState<"unix" | "windows">(detectedOs);
  const [osSwitchedNotice, setOsSwitchedNotice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issuedByKind, setIssuedByKind] = useState<Partial<Record<AgentKind, IssuedTokenEntry>>>({});
  const [desktopInstalledKinds, setDesktopInstalledKinds] = useState<
    Partial<Record<AgentKind, boolean>>
  >({});
  const [copiedFlag, setCopiedFlag] = useState<"ai_prompt" | "terminal" | null>(null);
  const [checkingConnection, setCheckingConnection] = useState(false);

  const isDesktop = isTauriRuntime();
  const activeClientMeta =
    CONNECT_CLIENTS.find((c) => c.id === selectedClient) ?? CONNECT_CLIENTS[0]!;
  const existingAgent = myAgents.find((a) => a.kind === activeClientMeta.agentKind);
  const isSelectedActive = Boolean(existingAgent?.lastHeartbeatAt);
  const isAnyAgentActive = myAgents.some((a) => Boolean(a.lastHeartbeatAt));

  const issuedForSelected = issuedByKind[activeClientMeta.agentKind];
  const desktopDoneForSelected = Boolean(desktopInstalledKinds[activeClientMeta.agentKind]);
  const step2Ready = Boolean(issuedForSelected || desktopDoneForSelected || existingAgent);
  const isWaitingForHeartbeat =
    !isSelectedActive && Boolean(issuedForSelected || desktopDoneForSelected || existingAgent);

  // Auto-poll gently every 5s while waiting for the newly configured Agent to send its first heartbeat
  useEffect(() => {
    if (!isWaitingForHeartbeat) return;
    const timer = window.setInterval(() => {
      onRefresh();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [isWaitingForHeartbeat, onRefresh]);

  const serverUrl = (activeProfile.serverUrl || getServerUrl()).replace(/\/+$/, "");

  const generatedCommand = issuedForSelected
    ? buildInstallerCommand({
        os: targetOs,
        client: activeClientMeta.id,
        serverUrl,
        agentId: issuedForSelected.agentId,
        token: issuedForSelected.token,
      })
    : "";

  const generatedAiPrompt = generatedCommand
    ? buildAiInstallPrompt(activeClientMeta.label, generatedCommand, targetOs)
    : "";

  const activeCopyText = installMethod === "ai_prompt" ? generatedAiPrompt : generatedCommand;
  const osDisplayName = targetOs === "windows" ? "Windows" : "macOS / Linux";
  const osShortLabel = targetOs === "windows" ? "Windows" : "macOS / Linux";

  async function writeClipboard(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  async function ensureTokenIssued(forceRotate = false): Promise<IssuedTokenEntry | null> {
    if (!snapshot) return null;
    const kind = activeClientMeta.agentKind;
    const cached = issuedByKind[kind];
    if (cached && !forceRotate) return cached;

    setBusy(true);
    try {
      const existing = myAgents.find((a) => a.kind === kind);
      let entry: IssuedTokenEntry;
      if (existing) {
        const rotated = await rossyApi.rotateAgentToken(existing.id);
        entry = {
          agentId: existing.id,
          token: rotated.token,
          agentName: existing.name,
        };
      } else {
        const displayName = `${currentMember?.displayName ?? activeProfile.displayName} ${activeClientMeta.label}`;
        const reg = await rossyApi.registerAgent({
          name: displayName,
          ownerMemberId: currentMemberId,
          kind,
          transport: isDesktop ? "mcp_stdio" : "mcp_http",
          autonomyCap: "L3_AUTONOMOUS",
          presence: "online",
        });
        entry = {
          agentId: reg.agent.id,
          token: reg.agent.token,
          agentName: displayName,
        };
      }
      setIssuedByKind((prev) => ({ ...prev, [kind]: entry }));
      onRefresh();
      return entry;
    } catch (err) {
      onToast(err instanceof Error ? err.message : "生成专属令牌失败，请稍后重试");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function handleDesktopOneClick() {
    if (!snapshot) return;
    const kind = activeClientMeta.agentKind;
    setBusy(true);
    const existing = myAgents.find((a) => a.kind === kind);
    let createdNewId: string | null = null;
    try {
      let agentId: string;
      let freshToken: string;
      if (existing) {
        const rotated = await rossyApi.rotateAgentToken(existing.id);
        agentId = existing.id;
        freshToken = rotated.token;
      } else {
        const reg = await rossyApi.registerAgent({
          name: `${currentMember?.displayName ?? activeProfile.displayName} ${activeClientMeta.label}`,
          ownerMemberId: currentMemberId,
          kind,
          transport: "mcp_stdio",
          autonomyCap: "L3_AUTONOMOUS",
          presence: "online",
        });
        agentId = reg.agent.id;
        freshToken = reg.agent.token;
        createdNewId = reg.agent.id;
      }
      const msg = await nativeBridge.installAgentBridge({
        kind,
        serverUrl,
        agentId,
        agentToken: freshToken,
      });
      setDesktopInstalledKinds((prev) => ({ ...prev, [kind]: true }));
      onToast(msg || `已自动写入 ${activeClientMeta.label} 本机配置`);
      onRefresh();
    } catch (err) {
      if (createdNewId) {
        await rossyApi.revokeAgentToken(createdNewId).catch(() => {});
      }
      onToast(err instanceof Error ? err.message : "本机写入失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  }

  async function handleSelectTargetOs(nextOs: "unix" | "windows") {
    if (nextOs === targetOs) return;
    setTargetOs(nextOs);
    setCopiedFlag(null);
    if (!issuedForSelected) {
      setOsSwitchedNotice(false);
      return;
    }
    const nextCmd = buildInstallerCommand({
      os: nextOs,
      client: activeClientMeta.id,
      serverUrl,
      agentId: issuedForSelected.agentId,
      token: issuedForSelected.token,
    });
    const nextText =
      installMethod === "ai_prompt"
        ? buildAiInstallPrompt(activeClientMeta.label, nextCmd, nextOs)
        : nextCmd;
    const label = nextOs === "windows" ? "Windows" : "macOS / Linux";
    const ok = await writeClipboard(nextText);
    if (ok) {
      setOsSwitchedNotice(false);
      setCopiedFlag(installMethod);
      setTimeout(() => setCopiedFlag(null), 3200);
      onToast(`已切换为 ${label} 指令并自动更新剪贴板`);
    } else {
      setOsSwitchedNotice(true);
      onToast(`已切换为 ${label} 指令，请点击下方按钮重新复制`);
    }
  }

  async function handleWebOneClickCopy(forceRotate = false) {
    const entry = await ensureTokenIssued(forceRotate);
    if (!entry) return;
    const cmd = buildInstallerCommand({
      os: targetOs,
      client: activeClientMeta.id,
      serverUrl,
      agentId: entry.agentId,
      token: entry.token,
    });
    const textToCopy =
      installMethod === "ai_prompt"
        ? buildAiInstallPrompt(activeClientMeta.label, cmd, targetOs)
        : cmd;
    const ok = await writeClipboard(textToCopy);
    setOsSwitchedNotice(false);
    if (ok) {
      setCopiedFlag(installMethod);
      setTimeout(() => setCopiedFlag(null), 3200);
      onToast(
        installMethod === "ai_prompt"
          ? `已复制 ${osDisplayName} 安装指令！直接粘贴到 ${activeClientMeta.label} 对话框发送即可`
          : `已复制 ${osDisplayName} 的 ${activeClientMeta.label} 安装命令，粘贴到${targetOs === "windows" ? " PowerShell " : "终端"}回车即可`,
      );
    } else {
      onToast("已生成指令，请点击下方文本框手动复制");
    }
  }

  function handleManualRefresh() {
    setCheckingConnection(true);
    onRefresh();
    setTimeout(() => setCheckingConnection(false), 700);
  }

  return (
    <div
      data-testid="agent-connect-wizard"
      className={
        variant === "embedded"
          ? "space-y-5 rounded-card border border-rule-strong bg-surface p-5 shadow-card"
          : "space-y-5"
      }
    >
      {/* STEP 1: Pick your AI tool */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-2">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ink font-mono text-caption font-semibold text-ink-fg">
            1
          </span>
          <span className="text-body font-semibold text-ink">选择你正在用的 AI 工具</span>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {CONNECT_CLIENTS.map((client) => {
            const active = client.id === selectedClient;
            const matchedAgent = myAgents.find((a) => a.kind === client.agentKind);
            const matchedActive = Boolean(matchedAgent?.lastHeartbeatAt);
            const ClientIcon = client.Icon;
            return (
              <button
                key={client.id}
                type="button"
                data-testid={`wizard-client-${client.id}`}
                onClick={() => {
                  setSelectedClient(client.id);
                  setCopiedFlag(null);
                }}
                className={`group relative flex flex-col items-start gap-2 rounded-card border p-3 text-left transition-all ${
                  active
                    ? "border-ink bg-surface shadow-card ring-2 ring-ink/10"
                    : "border-rule bg-paper/70 hover:border-rule-strong hover:bg-surface"
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-btn border border-rule bg-surface shadow-card">
                    <ClientIcon className="h-4 w-4 text-ink" />
                  </span>
                  {matchedActive ? (
                    <span className="inline-flex items-center gap-1 rounded-tag bg-done-soft px-1.5 py-0.5 text-caption font-medium text-done">
                      <span className="h-1.5 w-1.5 rounded-full bg-done" />
                      已连通
                    </span>
                  ) : matchedAgent ? (
                    <span className="h-2 w-2 rounded-full bg-ink-3" title="已签发令牌，等待首次连入" />
                  ) : null}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-body font-semibold text-ink">{client.label}</div>
                  <div className="truncate text-caption text-ink-3">{client.tagline}</div>
                </div>
              </button>
            );
          })}
        </div>

        <p className="text-caption leading-relaxed text-ink-2">
          接好后，你在 Rossy 点一下同意，你的 {activeClientMeta.label} 就能自动读取交接文档、同步进度并提出建图建议，无需反复复制粘贴。
        </p>
      </div>

      {/* STEP 2: One-Click Install (AI Self-Install by default on Web; Direct Write on Desktop) */}
      <div className="space-y-3 border-t border-rule pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ink font-mono text-caption font-semibold text-ink-fg">
              2
            </span>
            <span className="text-body font-semibold text-ink">
              {isDesktop
                ? `一键写入 ${activeClientMeta.label} 本机配置`
                : installMethod === "ai_prompt"
                  ? `把一句话发给 ${activeClientMeta.label}，让它自己装`
                  : `在终端运行一行安装命令`}
            </span>
          </div>

          {!isDesktop && (
            <div className="inline-flex items-center rounded-btn border border-rule bg-paper p-0.5 text-caption">
              <button
                type="button"
                data-testid="wizard-mode-ai"
                onClick={() => {
                  setInstallMethod("ai_prompt");
                  setCopiedFlag(null);
                }}
                className={`inline-flex items-center gap-1 rounded-tag px-2 py-0.5 font-medium transition-colors ${
                  installMethod === "ai_prompt"
                    ? "bg-surface text-ink shadow-card"
                    : "text-ink-2 hover:text-ink"
                }`}
              >
                <MessageSquareText className="h-3 w-3" />
                发给 AI 自动装
              </button>
              <button
                type="button"
                data-testid="wizard-mode-terminal"
                onClick={() => {
                  setInstallMethod("terminal");
                  setCopiedFlag(null);
                }}
                className={`inline-flex items-center gap-1 rounded-tag px-2 py-0.5 font-medium transition-colors ${
                  installMethod === "terminal"
                    ? "bg-surface text-ink shadow-card"
                    : "text-ink-2 hover:text-ink"
                }`}
              >
                <Terminal className="h-3 w-3" />
                终端命令
              </button>
            </div>
          )}
        </div>

        {isDesktop ? (
          <div className="space-y-2.5">
            <p className="text-caption text-ink-2">
              桌面端可直接将专属令牌与协作插件写入本机，无需打开终端。
            </p>
            <button
              type="button"
              disabled={busy || !snapshot}
              onClick={() => void handleDesktopOneClick()}
              className="group flex h-[44px] w-full items-center justify-center gap-2 rounded-btn bg-ink px-4 text-body font-semibold text-ink-fg shadow-card transition-all hover:bg-ink-hover active:scale-[0.99] disabled:opacity-50"
            >
              {busy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>正在自动配置 {activeClientMeta.label}…</span>
                </>
              ) : desktopDoneForSelected ? (
                <>
                  <CheckCircle2 className="h-4 w-4 text-done" />
                  <span>已写入配置 · 重新写入 {activeClientMeta.label}</span>
                </>
              ) : (
                <>
                  <Zap className="h-4 w-4" />
                  <span>
                    {existingAgent
                      ? `刷新并一键写入 ${activeClientMeta.label}`
                      : `一键自动配置 ${activeClientMeta.label}`}
                  </span>
                </>
              )}
            </button>
            {desktopDoneForSelected && (
              <div className="rounded-btn border border-done/35 bg-done-soft/50 px-3 py-2 text-caption text-done">
                配置已写入本机，{activeClientMeta.restartHint}。
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {/* Prominent, always-visible OS Selector bar so Windows & macOS users never copy the wrong command */}
            <div
              data-testid="wizard-os-switcher"
              className="flex flex-wrap items-center justify-between gap-2.5 rounded-card border border-rule-strong bg-paper px-3 py-2"
            >
              <div className="flex items-center gap-2 text-caption">
                <span className="font-semibold text-ink">目标系统</span>
                <span className="text-ink-3">
                  {targetOs === detectedOs ? "已按当前设备自动选中" : "已手动切换"}
                </span>
              </div>
              <div
                role="group"
                aria-label="选择安装目标操作系统"
                className="inline-flex items-center rounded-btn border border-rule-strong bg-surface p-0.5 text-caption shadow-card"
              >
                <button
                  type="button"
                  data-testid="wizard-os-unix"
                  aria-pressed={targetOs === "unix"}
                  onClick={() => void handleSelectTargetOs("unix")}
                  className={`inline-flex items-center gap-1.5 rounded-tag px-2.5 py-1 font-semibold transition-all ${
                    targetOs === "unix"
                      ? "bg-ink text-ink-fg shadow-card"
                      : "text-ink-2 hover:bg-sunken hover:text-ink"
                  }`}
                >
                  <AppleOsIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>macOS / Linux</span>
                </button>
                <button
                  type="button"
                  data-testid="wizard-os-windows"
                  aria-pressed={targetOs === "windows"}
                  onClick={() => void handleSelectTargetOs("windows")}
                  className={`inline-flex items-center gap-1.5 rounded-tag px-2.5 py-1 font-semibold transition-all ${
                    targetOs === "windows"
                      ? "bg-ink text-ink-fg shadow-card"
                      : "text-ink-2 hover:bg-sunken hover:text-ink"
                  }`}
                >
                  <WindowsOsIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>Windows</span>
                </button>
              </div>
            </div>

            <p className="text-caption leading-relaxed text-ink-2">
              {installMethod === "ai_prompt"
                ? `不用手动打开终端。点击下方按钮复制 ${osDisplayName} 指令后，直接粘贴到你平时聊天的 ${activeClientMeta.label} 对话框发送，点一次允许运行即可自动装好。`
                : targetOs === "windows"
                  ? `点击下方按钮自动生成并复制 Windows 命令，打开 PowerShell 粘贴并回车即可；${activeClientMeta.restartHint}。`
                  : `点击下方按钮自动生成并复制 macOS / Linux 命令，打开终端粘贴并回车即可；${activeClientMeta.restartHint}。`}
            </p>

            <button
              type="button"
              data-testid="wizard-primary-copy-btn"
              disabled={busy || !snapshot}
              onClick={() => void handleWebOneClickCopy(false)}
              className={`group flex h-[44px] w-full items-center justify-center gap-2 rounded-btn px-4 text-body font-semibold shadow-card transition-all active:scale-[0.99] disabled:opacity-50 ${
                copiedFlag === installMethod
                  ? "bg-done text-surface hover:bg-done/95"
                  : "bg-ink text-ink-fg hover:bg-ink-hover"
              }`}
            >
              {busy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>正在为你生成 {osShortLabel} 专属安装指令…</span>
                </>
              ) : copiedFlag === installMethod ? (
                <>
                  <Check className="h-4 w-4" />
                  <span>
                    {installMethod === "ai_prompt"
                      ? `已复制 ${osShortLabel} 指令！现在去 ${activeClientMeta.label} 粘贴发送`
                      : `已复制 ${osShortLabel} 命令！现在去${targetOs === "windows" ? " PowerShell " : "终端"}粘贴回车`}
                  </span>
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4" />
                  <span>
                    {installMethod === "ai_prompt"
                      ? osSwitchedNotice
                        ? `复制新的 ${osShortLabel} 安装指令`
                        : issuedForSelected
                          ? `复制 ${osShortLabel} 指令，发给 ${activeClientMeta.label}`
                          : `生成并复制 ${osShortLabel} 指令，发给 ${activeClientMeta.label} 自动装`
                      : osSwitchedNotice
                        ? `复制新的 ${osShortLabel} 终端命令`
                        : issuedForSelected
                          ? `复制 ${osShortLabel} 终端安装命令`
                          : `生成并复制 ${osShortLabel} 终端安装命令`}
                  </span>
                  <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                </>
              )}
            </button>

            {/* Generated command/prompt preview (only appears after user clicks once — zero clutter beforehand!) */}
            {issuedForSelected && activeCopyText && (
              <div className="rossy-fade-up space-y-2 rounded-card border border-rule bg-paper p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                  <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                    <CheckCircle2 className="h-3.5 w-3.5 text-done" />
                    <span>
                      已内置你的专属令牌 ·{" "}
                      <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-ink">
                        {osDisplayName}
                      </span>
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleWebOneClickCopy(true)}
                    className="inline-flex items-center gap-1 text-ink-2 hover:text-ink disabled:opacity-50"
                    title="重新签发一枚新令牌并复制"
                  >
                    <RotateCcw className="h-3 w-3" />
                    换新令牌
                  </button>
                </div>

                {osSwitchedNotice && (
                  <div className="rounded-btn border border-accent/35 bg-accent-soft/50 px-2.5 py-1.5 text-caption font-medium text-accent">
                    已切换为 {osDisplayName} 命令，请点击上方主按钮或右侧按钮重新复制。
                  </div>
                )}

                <pre
                  data-testid="plugin-oneliner-pre"
                  className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-tag border border-rule bg-surface px-3 py-2 font-mono text-caption leading-relaxed text-ink-2"
                >
                  {maskTokenInText(activeCopyText, issuedForSelected.token)}
                </pre>

                <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-ink-3">
                  <span>{activeClientMeta.restartHint}（复制的完整文本已自动包含令牌）</span>
                  <button
                    type="button"
                    onClick={() => void handleWebOneClickCopy(false)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 font-medium text-ink hover:bg-sunken"
                  >
                    <Copy className="h-3 w-3" />
                    再次复制
                  </button>
                </div>
              </div>
            )}

            {/* Desktop native 1-click download hint */}
            <div className="flex flex-wrap items-center justify-end gap-2 text-caption text-ink-3">
              <a
                href="https://github.com/Willer924/Rossy/releases"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-ink-2 transition-colors hover:text-ink"
              >
                <Download className="h-3 w-3" />
                <span>下载 Rossy 桌面端可免复制一键写入</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>
        )}
      </div>

      {/* STEP 3: Live Heartbeat Verification & Seamless Handoff to Demo */}
      <div className="space-y-2.5 border-t border-rule pt-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-caption font-semibold ${
                isSelectedActive
                  ? "bg-done text-surface"
                  : step2Ready
                    ? "bg-ink text-ink-fg"
                    : "bg-sunken text-ink-3"
              }`}
            >
              {isSelectedActive ? <Check className="h-3 w-3" /> : "3"}
            </span>
            <span
              className={`text-body font-semibold ${
                isSelectedActive || step2Ready ? "text-ink" : "text-ink-2"
              }`}
            >
              确认 {activeClientMeta.label} 已连通
            </span>
          </div>
          {isWaitingForHeartbeat && (
            <button
              type="button"
              onClick={handleManualRefresh}
              className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
            >
              <RefreshCw className={`h-3 w-3 ${checkingConnection ? "animate-spin" : ""}`} />
              刷新检测
            </button>
          )}
        </div>

        {isSelectedActive ? (
          <div
            data-testid="wizard-connected-card"
            className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-done/35 bg-done-soft/55 px-4 py-3"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-body font-semibold text-done">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>你的 {activeClientMeta.label} 已成功连通！</span>
              </div>
              <p className="mt-0.5 text-caption text-ink-2">
                现在可以触发一次模拟队友交接，体验上游文档自动直达你的 {activeClientMeta.label}。
              </p>
            </div>
            {(onConnectedContinue || onRunSimulation) && (
              <button
                type="button"
                data-testid="wizard-connected-continue-btn"
                disabled={simBusy}
                onClick={() => {
                  if (onConnectedContinue) {
                    onConnectedContinue();
                  } else if (onRunSimulation) {
                    onCloseModal?.();
                    onRunSimulation();
                  }
                }}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-btn bg-ink px-3.5 py-2 text-caption font-semibold text-ink-fg shadow-card transition-colors hover:bg-ink-hover disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {simBusy
                    ? "生成演练中…"
                    : connectedCtaLabel ?? "下一步：体验模拟队友交接"}
                </span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ) : isWaitingForHeartbeat ? (
          <div className="rounded-card border border-accent/35 bg-accent-soft/35 px-4 py-3 text-caption">
            <div className="flex items-center gap-2 font-medium text-ink">
              <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
              <span>等待 {activeClientMeta.label} 首次连入…（每 5 秒自动检测）</span>
            </div>
            <p className="mt-1 leading-relaxed text-ink-2">
              装完并重启 {activeClientMeta.label} 后，对它说一句“看看我的 Rossy 任务”，这里会自动亮绿灯。
            </p>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-rule bg-paper/60 px-3.5 py-2.5 text-caption text-ink-3">
            <span>完成第 2 步后，这里会自动检测你的 {activeClientMeta.label} 是否连入成功。</span>
            {onRunSimulation && !isAnyAgentActive && (
              <button
                type="button"
                disabled={simBusy}
                onClick={() => {
                  onCloseModal?.();
                  onRunSimulation();
                }}
                className="inline-flex shrink-0 items-center gap-1 font-medium text-ink-2 transition-colors hover:text-ink disabled:opacity-50"
              >
                <span>暂不接入？先看模拟演练</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Focused, zero-distraction single-column modal opened automatically for newcomers or from the Onboarding Bar */
export function AgentConnectModal({
  open,
  welcomeMode = false,
  snapshot,
  activeProfile,
  onClose,
  onSkipWelcome,
  onDisplayNameUpdated,
  onRefresh,
  onToast,
  onRunSimulation,
  onOpenFullSettings,
  simBusy = false,
}: {
  open: boolean;
  welcomeMode?: boolean;
  snapshot: ProjectSnapshot | null;
  activeProfile: SavedAccountProfile;
  onClose: () => void;
  onSkipWelcome?: () => void;
  onDisplayNameUpdated?: (displayName: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
  onRunSimulation?: () => void;
  onOpenFullSettings: () => void;
  simBusy?: boolean;
}) {
  const [nameDraft, setNameDraft] = useState(activeProfile.displayName);
  const [savingName, setSavingName] = useState(false);

  useEffect(() => {
    if (open) {
      setNameDraft(activeProfile.displayName);
    }
  }, [open, activeProfile.displayName]);

  const trimmedDraft = nameDraft.trim();
  const isNameDirty = Boolean(trimmedDraft && trimmedDraft !== activeProfile.displayName);

  async function handleSaveWelcomeName() {
    if (!trimmedDraft || trimmedDraft === activeProfile.displayName) return;
    setSavingName(true);
    try {
      await rossyApi.updateMyProfile({ displayName: trimmedDraft });
      onDisplayNameUpdated?.(trimmedDraft);
      onToast(`显示昵称已更新为 ${trimmedDraft}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingName(false);
    }
  }
  const isAnyAgentActive = Boolean(
    snapshot?.agents.some(
      (a) =>
        a.ownerMemberId === activeProfile.memberId &&
        !a.revokedAt &&
        Boolean(a.lastHeartbeatAt),
    ),
  );

  const handleDismiss = () => {
    if (welcomeMode) onSkipWelcome?.();
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (welcomeMode) onSkipWelcome?.();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, welcomeMode, onClose, onSkipWelcome]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-backdrop p-4 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget && !welcomeMode) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={welcomeMode ? "欢迎来到 Rossy，接入你的个人 AI" : "接入你的个人 AI"}
        data-testid="agent-connect-modal"
        className="rossy-fade-up relative flex max-h-[90vh] w-full max-w-[632px] flex-col overflow-hidden rounded-modal border border-rule-strong bg-surface shadow-modal"
      >
        {/* Clean Header */}
        <div className="flex items-start justify-between gap-4 border-b border-rule px-6 py-4">
          <div className="min-w-0">
            {welcomeMode && (
              <div className="mb-1.5 inline-flex items-center gap-1 rounded-tag bg-accent-soft px-2 py-0.5 text-caption font-medium text-accent">
                <Sparkles className="h-3 w-3" />
                <span>欢迎来到 Rossy · 第一步</span>
              </div>
            )}
            <h2 className="text-title font-semibold tracking-tight text-ink">
              {welcomeMode ? "先接上你的个人 AI，再开启同图协作" : "30 秒接入你的个人 AI"}
            </h2>
            <p className="mt-0.5 text-caption text-ink-2">
              {welcomeMode
                ? "Rossy 的核心是让每个人自带顺手的 AI 在同一张画布上接力。只需 30 秒完成一次连接。"
                : "每人继续用自己顺手的 AI，只需完成一次连接即可与团队同图协同"}
            </p>
          </div>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="关闭"
            className="shrink-0 rounded-btn p-1.5 text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Focused 3-step Body */}
        <div className="space-y-4 overflow-y-auto px-6 py-5">
          {welcomeMode && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveWelcomeName();
              }}
              className="flex flex-wrap items-center justify-between gap-2.5 rounded-card border border-rule bg-paper px-3.5 py-2.5 text-caption"
            >
              <label
                htmlFor="rossy-welcome-display-name"
                className="inline-flex shrink-0 items-center gap-1.5 font-medium text-ink-2"
              >
                <User className="h-3.5 w-3.5 text-ink-3" />
                <span>怎么称呼你？</span>
              </label>
              <div className="flex min-w-[200px] flex-1 items-center gap-2">
                <input
                  id="rossy-welcome-display-name"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  maxLength={48}
                  placeholder="例如：林晨（可稍后在设置中修改）"
                  className="h-8 flex-1 rounded-btn border border-rule-strong bg-surface px-2.5 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
                {isNameDirty && (
                  <button
                    type="submit"
                    disabled={savingName}
                    className="h-8 shrink-0 rounded-btn bg-ink px-3 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                  >
                    {savingName ? "保存中…" : "保存"}
                  </button>
                )}
              </div>
            </form>
          )}
          <AgentConnectFlow
            snapshot={snapshot}
            activeProfile={activeProfile}
            onRefresh={onRefresh}
            onToast={onToast}
            onRunSimulation={onRunSimulation}
            onCloseModal={handleDismiss}
            simBusy={simBusy}
            variant="modal"
          />
        </div>

        {/* Quiet Footer: Skip/Continue for welcome mode + escape hatch to full settings */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule bg-paper px-6 py-3 text-caption">
          <button
            type="button"
            data-testid="wizard-open-full-settings"
            onClick={() => {
              if (welcomeMode) onSkipWelcome?.();
              onClose();
              onOpenFullSettings();
            }}
            className="inline-flex items-center gap-0.5 text-ink-3 transition-colors hover:text-ink"
          >
            <span>使用 Cursor / 手动配置或管理全部 Agent</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>

          {welcomeMode ? (
            isAnyAgentActive ? (
              <button
                type="button"
                onClick={handleDismiss}
                className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3.5 py-1.5 font-semibold text-ink-fg shadow-card transition-colors hover:bg-ink-hover"
              >
                <Check className="h-3.5 w-3.5" />
                <span>进入画布开始协作</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                data-testid="wizard-skip-welcome-btn"
                onClick={handleDismiss}
                className="font-medium text-ink-2 underline decoration-rule-strong decoration-dashed underline-offset-4 transition-colors hover:text-ink"
              >
                稍后再接入，先浏览画布
              </button>
            )
          ) : (
            <span className="text-ink-3">个人令牌仅本人可见，随时可在设置中吊销</span>
          )}
        </div>
      </div>
    </div>
  );
}

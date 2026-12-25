import { FolderGit2, KeyRound, Radio, RefreshCw, Server, ShieldCheck, Terminal } from "lucide-react";
import { useEffect, useState } from "react";
import { isTauriRuntime, nativeBridge } from "../../api";
import { deleteSecretValue, saveSecretValue } from "../../authStorage";
import { useI18n } from "../../i18n";
import type { ExecutionRunnerInfo, GitHubCliStatus, ProactiveResponderLogEntry } from "../../types";
import {
  clearProactiveResponderLogs,
  loadProactiveResponderLogs,
} from "../../utils/proactiveResponder";
import { formatRelativeTime } from "../../utils/workflow";
import { SETTINGS_INPUT_CLS, type SettingsSharedContext } from "./types";

export function WorkbenchSection({
  ctx,
  runners,
  ghStatus,
  onReloadLocalEnv,
}: {
  ctx: SettingsSharedContext;
  runners: ExecutionRunnerInfo[];
  ghStatus: GitHubCliStatus | null;
  onReloadLocalEnv: () => Promise<void>;
}) {
  const { t } = useI18n();
  const {
    snapshot,
    allProjects,
    activeProfile,
    serverOnline,
    deviceSettings,
    onUpdateDeviceSettings,
    currentMember,
    onRefresh,
    onToast,
    onCloseSettings,
    onSwitchServerLogin,
  } = ctx;

  const currentProjectId = snapshot?.project.id ?? "";
  const effectiveCurrentRepo =
    (currentProjectId ? deviceSettings.repoPathsByProject?.[currentProjectId] : undefined) ??
    deviceSettings.repoPath;

  const [repoPathDraft, setRepoPathDraft] = useState(effectiveCurrentRepo);
  const [tier1ApiBase, setTier1ApiBase] = useState(deviceSettings.tier1ApiBase);
  const [tier1Model, setTier1Model] = useState(deviceSettings.tier1Model);
  const [tier1NewKey, setTier1NewKey] = useState("");
  const [testingTier1, setTestingTier1] = useState(false);
  const [tier1TestOutput, setTier1TestOutput] = useState<string | null>(null);
  const [customPaths, setCustomPaths] = useState<Record<"agy" | "codex" | "claude", string>>({
    agy: deviceSettings.customRunnerPaths?.agy ?? "",
    codex: deviceSettings.customRunnerPaths?.codex ?? "",
    claude: deviceSettings.customRunnerPaths?.claude ?? "",
  });
  const [proactiveLogs, setProactiveLogs] = useState<ProactiveResponderLogEntry[]>(() =>
    loadProactiveResponderLogs(),
  );
  const proactiveCfg = deviceSettings.proactiveResponder ?? {
    enabled: false,
    runner: "auto" as const,
    timeoutSeconds: 60,
    maxRunsPerHour: 10,
    autoVoteTriage: true,
    autoEvalTickets: true,
    respectDnd: true,
    activeCodexThreadId: "",
  };
  const [codexThreadDraft, setCodexThreadDraft] = useState(
    proactiveCfg.activeCodexThreadId ?? "",
  );

  useEffect(() => {
    setCodexThreadDraft(deviceSettings.proactiveResponder?.activeCodexThreadId ?? "");
  }, [deviceSettings.proactiveResponder?.activeCodexThreadId]);

  useEffect(() => {
    setRepoPathDraft(effectiveCurrentRepo);
  }, [effectiveCurrentRepo]);

  useEffect(() => {
    setTier1ApiBase(deviceSettings.tier1ApiBase);
    setTier1Model(deviceSettings.tier1Model);
    setTier1NewKey("");
  }, [deviceSettings.tier1ApiBase, deviceSettings.tier1Model]);

  useEffect(() => {
    setCustomPaths({
      agy: deviceSettings.customRunnerPaths?.agy ?? "",
      codex: deviceSettings.customRunnerPaths?.codex ?? "",
      claude: deviceSettings.customRunnerPaths?.claude ?? "",
    });
  }, [deviceSettings.customRunnerPaths]);

  function saveProjectRepoPath(nextPath: string) {
    const clean = nextPath.trim();
    const nextMap = { ...(deviceSettings.repoPathsByProject ?? {}) };
    if (currentProjectId) {
      if (clean) nextMap[currentProjectId] = clean;
      else delete nextMap[currentProjectId];
    }
    onUpdateDeviceSettings({
      ...deviceSettings,
      repoPath: clean,
      repoPathsByProject: nextMap,
    });
    onToast(t("本机仓库路径已保存并生效", "Local repository path saved"));
  }

  async function handleSaveTier1Settings() {
    let hasKey = deviceSettings.tier1HasKeychainKey;
    if (tier1NewKey.trim()) {
      if (isTauriRuntime()) {
        const saved = await saveSecretValue("tier1_api_key", tier1NewKey.trim());
        if (!saved) {
          onToast(t("写入系统钥匙串失败", "Failed to save key to OS Keychain"));
          return;
        }
        hasKey = true;
        setTier1NewKey("");
      } else {
        onToast(t("浏览器预览不保存 API Key，请在桌面端写入钥匙串", "Save API keys in the desktop app Keychain"));
        return;
      }
    }
    onUpdateDeviceSettings({
      ...deviceSettings,
      tier1ApiBase: tier1ApiBase.trim(),
      tier1Model: tier1Model.trim() || "gpt-4o-mini",
      tier1HasKeychainKey: hasKey,
    });
    onToast(t("初筛模型设置已保存", "Tier-1 triage settings saved"));
  }

  async function handleClearTier1Key() {
    await deleteSecretValue("tier1_api_key");
    onUpdateDeviceSettings({ ...deviceSettings, tier1HasKeychainKey: false });
    onToast(t("已从钥匙串清除初筛 API Key", "Cleared Tier-1 API key from Keychain"));
  }

  async function handleTestTier1() {
    if (!isTauriRuntime()) {
      onToast(t("初筛测试需要在 Rossy 桌面端运行", "Tier-1 test requires the desktop app"));
      return;
    }
    setTestingTier1(true);
    setTier1TestOutput(null);
    try {
      const res = await nativeBridge.runTier1Triage({
        requestText: "请确认登录刷新宽限期的后端接口返回字段并补充单元测试",
        memberSummary: currentMember?.manifest.summary || "研发成员",
        keywords: currentMember?.manifest.keywords ?? ["接口", "测试"],
        ...(tier1ApiBase.trim() ? { apiBaseUrl: tier1ApiBase.trim() } : {}),
        ...(tier1Model.trim() ? { model: tier1Model.trim() } : {}),
        ...(tier1NewKey.trim() ? { apiKey: tier1NewKey.trim() } : {}),
      });
      if (res) {
        setTier1TestOutput(
          `引擎：${res.engine} · 判定：${res.verdict}（${Math.round(res.confidence * 100)}%）· ${res.reason}`,
        );
      }
    } catch (err) {
      setTier1TestOutput(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingTier1(false);
    }
  }

  const mappedEntries = Object.entries(deviceSettings.repoPathsByProject ?? {}).filter(([, p]) =>
    Boolean(p.trim()),
  );
  const watchInterval = deviceSettings.autoWatchIntervalSec ?? 12;

  return (
    <div className="space-y-5">
      {/* Server Connection */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-ink-2" />
            <h4 className="text-section font-semibold text-ink">
              {t("服务器连接与运行环境", "Sync Server Connection")}
            </h4>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 text-caption font-medium ${
              serverOnline ? "text-done" : "text-collide"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${serverOnline ? "bg-done" : "bg-collide"}`}
            />
            {serverOnline ? t("已连接（SSE 实时同步）", "Connected (SSE live)") : t("已断开", "Offline")}
          </span>
        </div>
        <div className="rounded-tag border border-rule bg-paper px-3 py-2 font-mono text-caption text-ink">
          {activeProfile.serverUrl}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              onCloseSettings();
              onSwitchServerLogin();
            }}
            className="rounded-btn border border-rule bg-surface px-3 py-1 text-caption font-medium text-ink hover:bg-sunken"
          >
            {t("切换到其他服务器 / 重新登录", "Switch Server / Re-login")}
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="rounded-btn border border-rule bg-surface px-3 py-1 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
          >
            {t("立即重试连接", "Retry Now")}
          </button>
        </div>
      </section>

      {/* Per-Project Local Git Repository & Worktree Auto-Watch */}
      <section className="space-y-3.5 rounded-card border border-rule bg-surface p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FolderGit2 className="h-4 w-4 text-ink-2" />
            <div>
              <h4 className="text-section font-semibold text-ink">
                {t("本机 Git 仓库映射与自动监听", "Per-Project Git Repo & Worktree Watcher")}
              </h4>
              <p className="text-caption text-ink-3">
                {snapshot
                  ? t(
                      `当前项目：${snapshot.project.name}（切换项目自动切换对应本机目录）`,
                      `Current project: ${snapshot.project.name} (auto-switches repo when changing project)`,
                    )
                  : t("支持为每个 Rossy 项目绑定不同的本机代码库路径", "Map each Rossy project to its own local repository path")}
              </p>
            </div>
          </div>
          <span className="text-caption text-ink-3">
            {!isTauriRuntime()
              ? t("需要桌面端", "Desktop only")
              : deviceSettings.autoWatchEnabled
                ? t("后台监听中", "Watching")
                : t("未开启", "Off")}
          </span>
        </div>

        <div className="flex gap-2">
          <input
            value={repoPathDraft}
            onChange={(e) => setRepoPathDraft(e.target.value)}
            placeholder="/Users/you/code/your-repo"
            className={`${SETTINGS_INPUT_CLS} font-mono`}
          />
          <button
            type="button"
            onClick={() => saveProjectRepoPath(repoPathDraft)}
            className="shrink-0 rounded-btn bg-ink px-3.5 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover"
          >
            {t("保存映射", "Save Path")}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 text-caption">
          <label className="inline-flex cursor-pointer items-center gap-2 text-ink">
            <input
              type="checkbox"
              disabled={!isTauriRuntime()}
              checked={deviceSettings.autoWatchEnabled}
              onChange={(e) => {
                if (e.target.checked && !repoPathDraft.trim()) {
                  onToast(t("请先填写本机 Git 仓库绝对路径", "Enter a local Git repository path first"));
                  return;
                }
                const clean = repoPathDraft.trim();
                const nextMap = { ...(deviceSettings.repoPathsByProject ?? {}) };
                if (currentProjectId && clean) nextMap[currentProjectId] = clean;
                onUpdateDeviceSettings({
                  ...deviceSettings,
                  repoPath: clean,
                  repoPathsByProject: nextMap,
                  autoWatchEnabled: e.target.checked,
                });
              }}
              className="accent-ink"
            />
            {t("自动同步分支变更与冲突检测", "Auto-sync branch changes & conflict radar")}
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={watchInterval}
              onChange={(e) =>
                onUpdateDeviceSettings({
                  ...deviceSettings,
                  autoWatchIntervalSec: Number(e.target.value) || 12,
                })
              }
              aria-label={t("监听扫描频率", "Scan interval")}
              className="rounded-tag border border-rule bg-paper px-2 py-1 text-caption text-ink outline-none focus:border-ink"
            >
              <option value={12}>{t("每 12 秒扫描（推荐）", "Scan every 12s")}</option>
              <option value={30}>{t("每 30 秒扫描（省电）", "Scan every 30s")}</option>
              <option value={60}>{t("每 60 秒扫描", "Scan every 60s")}</option>
            </select>

            {snapshot && (
              <select
                value={deviceSettings.autoWatchTargetNodeId}
                onChange={(e) =>
                  onUpdateDeviceSettings({
                    ...deviceSettings,
                    autoWatchTargetNodeId: e.target.value,
                  })
                }
                aria-label={t("默认上报节点", "Default target node")}
                className="rounded-tag border border-rule bg-paper px-2 py-1 text-caption text-ink outline-none focus:border-ink"
              >
                <option value="">{t("自动选择首个研发节点", "Auto-pick first engineering node")}</option>
                {snapshot.nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {t(`上报到：${n.title}`, `Report to: ${n.title}`)}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {mappedEntries.length > 0 && (
          <div className="space-y-1.5 border-t border-rule pt-3 text-caption">
            <div className="font-medium text-ink-2">
              {t(`已保存的项目仓库映射（${mappedEntries.length}）`, `Saved Project Mappings (${mappedEntries.length})`)}
            </div>
            <div className="divide-y divide-rule rounded-tag border border-rule bg-paper">
              {mappedEntries.map(([pid, path]) => {
                const projName = allProjects.find((p) => p.id === pid)?.name ?? pid;
                return (
                  <div
                    key={pid}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
                  >
                    <span className="font-medium text-ink">{projName}</span>
                    <span className="truncate font-mono text-ink-3">{path}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Local CLI Execution Runners & Path Overrides */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5 text-caption">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-ink-2" />
            <h4 className="text-section font-semibold text-ink">
              {t("本地 CLI 执行器与路径覆盖", "Local CLI Runners & Binary Paths")}
            </h4>
          </div>
          <div className="flex items-center gap-2">
            {isTauriRuntime() && (
              <button
                type="button"
                onClick={() => void onReloadLocalEnv()}
                className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2 py-1 text-ink-2 hover:text-ink"
              >
                <RefreshCw className="h-3 w-3" />
                {t("重新检测", "Rescan")}
              </button>
            )}
            <select
              value={deviceSettings.preferredRunner}
              onChange={(e) =>
                onUpdateDeviceSettings({
                  ...deviceSettings,
                  preferredRunner: e.target.value as "auto" | "codex" | "claude" | "agy",
                })
              }
              aria-label={t("首选本地执行器", "Preferred runner")}
              className="rounded-tag border border-rule bg-paper px-2 py-1 text-ink outline-none focus:border-ink"
            >
              <option value="auto">{t("默认执行器：自动选择", "Default: Auto")}</option>
              <option value="agy">{t("优先 Antigravity CLI", "Prefer Antigravity CLI")}</option>
              <option value="codex">{t("优先 Codex CLI", "Prefer Codex CLI")}</option>
              <option value="claude">{t("优先 Claude Code", "Prefer Claude Code")}</option>
            </select>
          </div>
        </div>

        {runners.length > 0 && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {runners.map((r) => (
              <div
                key={r.id}
                className="flex items-center justify-between rounded-tag border border-rule bg-paper px-3 py-2"
              >
                <span className="font-medium text-ink">{r.label}</span>
                <span className={r.installed ? "text-done" : "text-ink-3"}>
                  {r.installed ? t("就绪", "Ready") : t("未安装", "Not found")}
                </span>
              </div>
            ))}
          </div>
        )}

        {ghStatus && (
          <div className="rounded-tag border border-rule bg-paper px-3 py-2 text-ink-2">
            GitHub CLI (gh)：{ghStatus.authenticated ? `已登录 @${ghStatus.account}` : ghStatus.note}
          </div>
        )}

        <div className="space-y-2 border-t border-rule pt-3">
          <div className="text-ink-2">
            {t(
              "自定义可执行文件路径（可选 · 解决非标准 PATH 安装，留空则自动探测）",
              "Custom executable paths (optional · leave blank for auto-detection)",
            )}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(["agy", "codex", "claude"] as const).map((k) => (
              <div key={k}>
                <label className="mb-1 block font-mono text-ink-3">{k}</label>
                <input
                  value={customPaths[k]}
                  onChange={(e) => setCustomPaths((prev) => ({ ...prev, [k]: e.target.value }))}
                  placeholder={`/usr/local/bin/${k}`}
                  className={`${SETTINGS_INPUT_CLS} font-mono`}
                />
              </div>
            ))}
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                onUpdateDeviceSettings({
                  ...deviceSettings,
                  customRunnerPaths: {
                    ...(customPaths.agy.trim() ? { agy: customPaths.agy.trim() } : {}),
                    ...(customPaths.codex.trim() ? { codex: customPaths.codex.trim() } : {}),
                    ...(customPaths.claude.trim() ? { claude: customPaths.claude.trim() } : {}),
                  },
                });
                onToast(t("已保存本地执行器路径覆盖", "Custom CLI runner paths saved"));
              }}
              className="rounded-btn border border-rule bg-paper px-3 py-1 font-medium text-ink hover:bg-sunken"
            >
              {t("保存路径覆盖", "Save Paths")}
            </button>
          </div>
        </div>
      </section>

      {/* Local Tier-1 Triage Model (Keychain-backed) */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="text-section font-semibold text-ink">
              {t("本机后台初筛模型（Tier-1 分工投票）", "Local Tier-1 Triage Model")}
            </h4>
            <p className="text-caption text-ink-3">
              {t(
                "仅在本机用于快速判断广播请求是否归属你（不同于项目级协作助手的云端值班模型）",
                "Runs locally on your device to triage broadcast requests (separate from project Steward)",
              )}
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-caption text-ink">
            <input
              type="checkbox"
              checked={deviceSettings.tier1Enabled}
              onChange={(e) =>
                onUpdateDeviceSettings({ ...deviceSettings, tier1Enabled: e.target.checked })
              }
              className="accent-ink"
            />
            {t("启用", "Enabled")}
          </label>
        </div>

        <div className="grid grid-cols-1 gap-3 text-caption sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-ink-2">
              {t("OpenAI 兼容 API 地址", "OpenAI-Compatible Base URL")}
            </label>
            <input
              value={tier1ApiBase}
              onChange={(e) => setTier1ApiBase(e.target.value)}
              placeholder={t("留空则使用本机关键词快速初筛", "Leave blank for local keyword triage")}
              className={`${SETTINGS_INPUT_CLS} font-mono`}
            />
          </div>
          <div>
            <label className="mb-1 block text-ink-2">{t("模型名称", "Model Name")}</label>
            <input
              value={tier1Model}
              onChange={(e) => setTier1Model(e.target.value)}
              placeholder="gpt-4o-mini"
              className={`${SETTINGS_INPUT_CLS} font-mono`}
            />
          </div>
        </div>

        <div className="text-caption">
          <div className="mb-1 flex items-center justify-between text-ink-2">
            <span className="inline-flex items-center gap-1">
              <KeyRound className="h-3.5 w-3.5" />
              {t(
                "API Key（加密存放在系统钥匙串，不落明文缓存）",
                "API Key (stored encrypted in OS Keychain)",
              )}
            </span>
            {deviceSettings.tier1HasKeychainKey && (
              <button
                type="button"
                onClick={() => void handleClearTier1Key()}
                className="text-collide hover:underline"
              >
                {t("清除已保存的 Key", "Clear saved key")}
              </button>
            )}
          </div>
          <input
            type="password"
            value={tier1NewKey}
            onChange={(e) => setTier1NewKey(e.target.value)}
            placeholder={
              deviceSettings.tier1HasKeychainKey
                ? t("已在钥匙串保存；输入新值即可替换", "Saved in Keychain; type to replace")
                : t("输入 API Key 后点击保存", "Paste API Key and save")
            }
            className={`${SETTINGS_INPUT_CLS} font-mono`}
          />
        </div>

        {tier1TestOutput && (
          <div className="rounded-tag border border-rule bg-paper px-3 py-2 text-caption text-ink-2">
            {tier1TestOutput}
          </div>
        )}

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={testingTier1}
            onClick={() => void handleTestTier1()}
            className="rounded-btn border border-rule bg-surface px-3 py-1 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
          >
            {testingTier1 ? t("测试中…", "Testing…") : t("测试一次", "Test Once")}
          </button>
          <button
            type="button"
            onClick={() => void handleSaveTier1Settings()}
            className="rounded-btn bg-ink px-3.5 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover"
          >
            {t("保存模型设置", "Save Triage Model")}
          </button>
        </div>
      </section>

      {/* Phase 3: Opt-In Local Read-Only Proactive Responder */}
      <section
        data-testid="proactive-responder-section"
        className="space-y-3.5 rounded-card border border-rule bg-surface p-5 text-caption"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Radio className="h-4 w-4 text-accent" />
              <h4 className="text-section font-semibold text-ink">
                {t(
                  "本机只读后台主动响应器（默认关闭 · 显式授权开启）",
                  "Local Read-Only Proactive Responder (Opt-In)",
                )}
              </h4>
            </div>
            <p className="mt-1 text-ink-3">
              {t(
                "收到跨成员协同评估工单或多轮协商推进事件时，后台自动在严格只读沙箱中唤起本机 CLI 核查代码并静默回报（强制校验 git status 零改动，且跨设备自动互斥防重复）",
                "Automatically runs local read-only CLI checks when coordination tickets or negotiation rounds arrive (strict sandbox + git clean guard + multi-device claim lock)",
              )}
            </p>
          </div>
          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-btn border border-rule bg-paper px-3 py-1 font-medium text-ink">
            <input
              type="checkbox"
              disabled={!isTauriRuntime()}
              checked={proactiveCfg.enabled}
              onChange={(e) => {
                onUpdateDeviceSettings({
                  ...deviceSettings,
                  proactiveResponder: {
                    ...proactiveCfg,
                    enabled: e.target.checked,
                  },
                });
                onToast(
                  e.target.checked
                    ? t("已开启本机只读后台主动响应器", "Enabled local read-only proactive responder")
                    : t("已关闭后台主动响应器", "Disabled proactive responder"),
                );
              }}
              className="accent-ink"
            />
            {proactiveCfg.enabled ? t("值守中", "Active") : t("未开启", "Off")}
          </label>
        </div>

        <div className="flex items-center gap-2 rounded-tag border border-rule bg-paper px-3 py-2 text-ink-2">
          <ShieldCheck className="h-4 w-4 shrink-0 text-done" />
          <span>
            {t(
              "安全底线：Codex 强制 --sandbox read-only、Claude 强制 --permission-mode plan 仅开只读工具；若检测到工作区意外改动将立即熔断并自动关闭。",
              "Guardrail: Codex uses --sandbox read-only, Claude uses --permission-mode plan read-only tools, and unexpected git changes auto-halt.",
            )}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-ink-2">{t("只读评估执行器", "Read-Only Runner")}</label>
            <select
              value={proactiveCfg.runner}
              onChange={(e) =>
                onUpdateDeviceSettings({
                  ...deviceSettings,
                  proactiveResponder: {
                    ...proactiveCfg,
                    runner: e.target.value as "auto" | "codex" | "claude" | "agy" | "tier1_only",
                  },
                })
              }
              className={SETTINGS_INPUT_CLS}
            >
              <option value="auto">{t("自动选择 (Codex / Claude / Agy)", "Auto (Codex / Claude / Agy)")}</option>
              <option value="codex">Codex CLI (--sandbox read-only)</option>
              <option value="claude">Claude Code (--permission-mode plan)</option>
              <option value="agy">Antigravity CLI (-p)</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-ink-2">{t("单次超时上限", "Per-Run Timeout")}</label>
            <select
              value={proactiveCfg.timeoutSeconds}
              onChange={(e) =>
                onUpdateDeviceSettings({
                  ...deviceSettings,
                  proactiveResponder: {
                    ...proactiveCfg,
                    timeoutSeconds: Number(e.target.value) || 60,
                  },
                })
              }
              className={SETTINGS_INPUT_CLS}
            >
              <option value={30}>30 秒</option>
              <option value={60}>60 秒（推荐）</option>
              <option value={90}>90 秒</option>
              <option value={120}>120 秒</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-ink-2">{t("每小时额度上限", "Hourly Cap")}</label>
            <select
              value={proactiveCfg.maxRunsPerHour}
              onChange={(e) =>
                onUpdateDeviceSettings({
                  ...deviceSettings,
                  proactiveResponder: {
                    ...proactiveCfg,
                    maxRunsPerHour: Number(e.target.value) || 10,
                  },
                })
              }
              className={SETTINGS_INPUT_CLS}
            >
              <option value={5}>5 次 / 小时</option>
              <option value={10}>10 次 / 小时（推荐）</option>
              <option value={20}>20 次 / 小时</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-4">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink">
            <input
              type="checkbox"
              checked={proactiveCfg.autoEvalTickets}
              onChange={(e) =>
                onUpdateDeviceSettings({
                  ...deviceSettings,
                  proactiveResponder: { ...proactiveCfg, autoEvalTickets: e.target.checked },
                })
              }
              className="accent-ink"
            />
            {t("自动参与协同评估工单与多轮协商", "Auto-respond to coordination tickets & rounds")}
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink">
            <input
              type="checkbox"
              checked={proactiveCfg.respectDnd}
              onChange={(e) =>
                onUpdateDeviceSettings({
                  ...deviceSettings,
                  proactiveResponder: { ...proactiveCfg, respectDnd: e.target.checked },
                })
              }
              className="accent-ink"
            />
            {t("免打扰时段暂停后台响应", "Pause during Do Not Disturb hours")}
          </label>
        </div>

        {/* Optional Level-B Hot Injection for Active Codex Session */}
        <div className="space-y-1.5 border-t border-rule pt-3">
          <label className="block text-ink-2">
            {t(
              "活跃 Codex 会话热注入 Thread ID（可选 · 本人同意交接或纠偏后直接写入队列）",
              "Active Codex Thread ID for hot injection (optional)",
            )}
          </label>
          <div className="flex gap-2">
            <input
              value={codexThreadDraft}
              onChange={(e) => setCodexThreadDraft(e.target.value)}
              placeholder="留空则继续走标准 Hook 零复制注入"
              className={`${SETTINGS_INPUT_CLS} font-mono`}
            />
            <button
              type="button"
              onClick={() => {
                onUpdateDeviceSettings({
                  ...deviceSettings,
                  proactiveResponder: {
                    ...proactiveCfg,
                    activeCodexThreadId: codexThreadDraft.trim(),
                  },
                });
                onToast(t("已保存活跃会话热注入设置", "Saved active session hot-inject setting"));
              }}
              className="shrink-0 rounded-btn border border-rule bg-paper px-3 py-1 font-medium text-ink hover:bg-sunken"
            >
              {t("保存", "Save")}
            </button>
          </div>
        </div>

        {/* Recent Proactive Execution Audit Log */}
        <div className="space-y-1.5 border-t border-rule pt-3">
          <div className="flex items-center justify-between">
            <span className="font-medium text-ink-2">
              {t(`最近后台响应记录（${proactiveLogs.length}）`, `Recent Local Runs (${proactiveLogs.length})`)}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setProactiveLogs(loadProactiveResponderLogs())}
                className="text-ink-3 hover:text-ink"
              >
                {t("刷新", "Refresh")}
              </button>
              {proactiveLogs.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    clearProactiveResponderLogs();
                    setProactiveLogs([]);
                  }}
                  className="text-ink-3 hover:text-collide"
                >
                  {t("清空", "Clear")}
                </button>
              )}
            </div>
          </div>
          {proactiveLogs.length === 0 ? (
            <div className="text-ink-3">
              {t("暂无后台自动响应记录。", "No background responder runs yet.")}
            </div>
          ) : (
            <div className="divide-y divide-rule rounded-tag border border-rule bg-paper">
              {proactiveLogs.slice(0, 6).map((log) => (
                <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                  <div className="min-w-0 flex-1">
                    <span className="mr-1.5 rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-ink-2">
                      {log.runner}
                    </span>
                    <span className="text-ink">{log.summary}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 font-mono text-ink-3">
                    <span
                      className={
                        log.status === "submitted"
                          ? "text-done"
                          : log.status === "dirty_blocked" || log.status === "failed"
                            ? "text-collide"
                            : "text-ink-3"
                      }
                    >
                      {log.status}
                    </span>
                    <span>{formatRelativeTime(log.timestamp)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

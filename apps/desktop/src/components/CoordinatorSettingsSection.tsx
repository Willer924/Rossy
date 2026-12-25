import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Copy,
  Cpu,
  ExternalLink,
  GitCommitHorizontal,
  KeyRound,
  Laptop,
  Play,
  RefreshCw,
  ShieldCheck,
  Wand2,
  Wifi,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { rossyApi } from "../api";
import { useI18n } from "../i18n";
import type {
  CoordinatorCompatMode,
  CoordinatorFallbackPolicy,
  CoordinatorHealthMetrics,
  CoordinatorMode,
  CoordinatorOllamaDetectResult,
  CoordinatorRun,
  CoordinatorRunOutcome,
  CoordinatorScenario,
  CoordinatorSettings,
} from "../types";
import {
  canUseOpenRouterBrowserOAuth,
  startOpenRouterPkceRedirect,
} from "../utils/openrouterPkce";
import { formatRelativeTime } from "../utils/workflow";

interface ProviderPreset {
  id: string;
  nameZh: string;
  nameEn: string;
  badgeZh: string;
  badgeEn: string;
  baseUrl: string;
  defaultModel: string;
  keyUrl?: string;
  stepsZh?: string;
  stepsEn?: string;
  keyOptional?: boolean;
  requiresPrivateHosts?: boolean;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "siliconflow",
    nameZh: "硅基流动",
    nameEn: "SiliconFlow",
    badgeZh: "国内直连 · 送免费额度",
    badgeEn: "Free starter credit",
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "Qwen/Qwen2.5-7B-Instruct",
    keyUrl: "https://cloud.siliconflow.cn/account/ak",
    stepsZh: "1. 手机号登录硅基流动 -> 2. 点击新建 API 密钥 -> 3. 复制粘到下方框里",
    stepsEn: "1. Sign in to SiliconFlow -> 2. Create API key -> 3. Paste it below",
  },
  {
    id: "deepseek",
    nameZh: "DeepSeek",
    nameEn: "DeepSeek",
    badgeZh: "性价比极高",
    badgeEn: "Low cost",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    keyUrl: "https://platform.deepseek.com/api_keys",
    stepsZh: "1. 登录 DeepSeek 开放平台 -> 2. 点击创建 API key -> 3. 复制粘到下方框里",
    stepsEn: "1. Sign in to DeepSeek Platform -> 2. Create API key -> 3. Paste it below",
  },
  {
    id: "zhipu",
    nameZh: "智谱清言",
    nameEn: "Zhipu BigModel",
    badgeZh: "含免费轻量模型",
    badgeEn: "Free flash tier",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4-flash",
    keyUrl: "https://open.bigmodel.cn/usercenter/apikeys",
    stepsZh: "1. 登录智谱开放平台 -> 2. 点击添加新的 API Key -> 3. 复制粘到下方框里",
    stepsEn: "1. Sign in to Zhipu BigModel -> 2. Add a new API Key -> 3. Paste it below",
  },
  {
    id: "gemini",
    nameZh: "Google Gemini",
    nameEn: "Google Gemini",
    badgeZh: "含免费额度",
    badgeEn: "Free tier",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
    keyUrl: "https://aistudio.google.com/apikey",
    stepsZh: "1. 打开 Google AI Studio -> 2. 点击 Create API key -> 3. 复制粘到下方框里",
    stepsEn: "1. Open Google AI Studio -> 2. Click Create API key -> 3. Paste it below",
  },
  {
    id: "qwen",
    nameZh: "通义千问",
    nameEn: "Qwen (DashScope)",
    badgeZh: "阿里云百炼",
    badgeEn: "Alibaba Cloud",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-turbo",
    keyUrl: "https://bailian.console.aliyun.com/?apiKey=1",
    stepsZh: "1. 登录阿里云百炼 -> 2. 创建我的 API-KEY -> 3. 复制粘到下方框里",
    stepsEn: "1. Sign in to DashScope -> 2. Create an API key -> 3. Paste it below",
  },
  {
    id: "openai",
    nameZh: "OpenAI",
    nameEn: "OpenAI",
    badgeZh: "官方接口",
    badgeEn: "Official",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    keyUrl: "https://platform.openai.com/api-keys",
    stepsZh: "1. 登录 OpenAI 控制台 -> 2. 点击 Create new secret key -> 3. 复制粘到下方框里",
    stepsEn: "1. Sign in to OpenAI Platform -> 2. Create secret key -> 3. Paste it below",
  },
  {
    id: "ollama",
    nameZh: "本机 Ollama",
    nameEn: "Local Ollama",
    badgeZh: "免费 · 免密钥",
    badgeEn: "Free · No key",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen2.5:7b",
    keyOptional: true,
    requiresPrivateHosts: true,
  },
  {
    id: "custom",
    nameZh: "自定义接口",
    nameEn: "Custom Endpoint",
    badgeZh: "中转 / 私有部署",
    badgeEn: "Proxy / Self-hosted",
    baseUrl: "",
    defaultModel: "",
  },
];

const OPENROUTER_MODEL_CHOICES: Array<{ id: string; zh: string; en: string }> = [
  { id: "openai/gpt-4o-mini", zh: "GPT-4o mini（均衡推荐）", en: "GPT-4o mini (Balanced)" },
  {
    id: "google/gemini-2.0-flash-001",
    zh: "Gemini 2.0 Flash（快速省钱）",
    en: "Gemini 2.0 Flash (Fast & low cost)",
  },
  {
    id: "deepseek/deepseek-chat-v3-0324",
    zh: "DeepSeek V3（中文理解强）",
    en: "DeepSeek V3 (Strong Chinese)",
  },
];

const SCENARIO_LIST: Array<{
  id: CoordinatorScenario;
  zh: string;
  en: string;
  descZh: string;
  descEn: string;
}> = [
  {
    id: "handoff_drift",
    zh: "上游文档更新时，提醒下游对齐",
    en: "Alert downstream when handoff docs change",
    descZh: "上游发布新版本交接文档时，自动判断是否影响正在推进的下游任务，并草拟一条待本人确认的调整提醒。",
    descEn:
      "Checks updated handoff documents against active downstream work and drafts an adjustment reminder for the owner to approve.",
  },
  {
    id: "plan_alignment",
    zh: "多人方案撞车提前预警",
    en: "Catch cross-person plan conflicts early",
    descZh: "对比不同成员的 AI 正在执行的计划和改动文件，如果可能改到同一处或违背团队约定，提前发提醒。",
    descEn:
      "Compares active member AI plans, planned files, and team conventions to flag overlaps before rework happens.",
  },
  {
    id: "blocker_cascade",
    zh: "任务卡住时，梳理受影响范围",
    en: "Summarize impact when a key task stalls",
    descZh: "当某个关键任务失败、超时或审批积压时，自动汇总它拖慢了哪些下游任务，合并成一条简洁提醒。",
    descEn:
      "Rolls up stalled approvals, failing checks, and downstream impact into one clear alert instead of noisy pings.",
  },
];

const CARD_CAP_PRESETS = [
  { value: 3, zh: "克制（3 条）", en: "Quiet (3)" },
  { value: 5, zh: "适中（5 条）", en: "Balanced (5)" },
  { value: 10, zh: "积极（10 条）", en: "Active (10)" },
];

const BUDGET_PRESETS = [
  { value: 50_000, zh: "省心（约 50 次/天）", en: "Light (~50 checks/day)" },
  { value: 100_000, zh: "标准（约 100 次/天）", en: "Standard (~100 checks/day)" },
  { value: 300_000, zh: "充裕（约 300 次/天）", en: "Generous (~300 checks/day)" },
];

const FEDERATED_TIMEOUT_PRESETS = [
  { value: 30, zh: "30 秒（快速兜底）", en: "30s (Fast fallback)" },
  { value: 120, zh: "2 分钟（推荐）", en: "2 min (Recommended)" },
  { value: 300, zh: "5 分钟（宽裕等待）", en: "5 min (Patient)" },
];

function inferProviderId(llmProvider: string, apiBaseUrl: string): string {
  const normalized = llmProvider.trim().toLowerCase();
  if (normalized === "openrouter" || apiBaseUrl.includes("openrouter.ai")) return "openrouter";
  if (normalized === "siliconflow" || apiBaseUrl.includes("siliconflow")) return "siliconflow";
  if (normalized === "deepseek" || apiBaseUrl.includes("deepseek.com")) return "deepseek";
  if (normalized === "zhipu" || apiBaseUrl.includes("bigmodel.cn")) return "zhipu";
  if (normalized === "gemini" || apiBaseUrl.includes("generativelanguage.googleapis.com")) {
    return "gemini";
  }
  if (normalized === "qwen" || apiBaseUrl.includes("dashscope.aliyuncs.com")) return "qwen";
  if (normalized === "openai" || apiBaseUrl.includes("api.openai.com")) return "openai";
  if (normalized === "ollama" || apiBaseUrl.includes(":11434")) return "ollama";
  if (apiBaseUrl.trim()) return "custom";
  return "siliconflow";
}

function formatProviderName(providerId: string, isZh: boolean): string {
  if (providerId === "openrouter") return "OpenRouter";
  const found = PROVIDER_PRESETS.find((p) => p.id === providerId);
  if (found) return isZh ? found.nameZh : found.nameEn;
  return isZh ? "自定义 AI 服务" : "Custom AI";
}

function formatScenarioName(scenario: CoordinatorScenario, isZh: boolean): string {
  if (scenario === "handoff_drift") return isZh ? "文档变更检查" : "Doc Update Check";
  if (scenario === "plan_alignment") return isZh ? "方案冲突检查" : "Plan Conflict Check";
  return isZh ? "进度卡滞检查" : "Blocker Impact Check";
}

function formatOutcomeMeta(
  outcome: CoordinatorRunOutcome,
  isZh: boolean,
): { label: string; cls: string } {
  switch (outcome) {
    case "proposed":
      return {
        label: isZh ? "已生成提醒" : "Alert Sent",
        cls: "bg-accent-soft text-accent",
      };
    case "awaiting_agents":
      return {
        label: isZh ? "等待成员 AI 复核" : "Awaiting Team Agents",
        cls: "bg-accent-soft text-accent",
      };
    case "noop":
    case "noop_low_confidence":
      return {
        label: isZh ? "无需打扰" : "No Action Needed",
        cls: "bg-done-soft text-done",
      };
    case "guardrail_rejected":
      return {
        label: isZh ? "依据不足已过滤" : "Filtered Out",
        cls: "bg-sunken text-ink-2",
      };
    case "rules_fallback":
      return {
        label: isZh ? "已用基础规则完成" : "Handled by Rules",
        cls: "bg-sunken text-ink-2",
      };
    case "aborted_budget":
      return {
        label: isZh ? "已达今日上限" : "Daily Cap Reached",
        cls: "bg-wait-soft text-wait",
      };
    default:
      return {
        label: isZh ? "本次未完成" : "Incomplete",
        cls: "bg-wait-soft text-wait",
      };
  }
}

export function CoordinatorSettingsSection({
  projectId,
  projectName,
  isAdmin,
  onRefreshSnapshot,
  onToast,
}: {
  projectId: string;
  projectName: string;
  isAdmin: boolean;
  onRefreshSnapshot: () => void;
  onToast: (msg: string) => void;
}) {
  const { locale, t } = useI18n();
  const isZh = locale === "zh";

  const [settings, setSettings] = useState<CoordinatorSettings | null>(null);
  const [health, setHealth] = useState<CoordinatorHealthMetrics | null>(null);
  const [recentRuns, setRecentRuns] = useState<CoordinatorRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [patrolling, setPatrolling] = useState(false);
  const [startingOAuth, setStartingOAuth] = useState(false);
  const [detectingOllama, setDetectingOllama] = useState(false);
  const [ollamaResult, setOllamaResult] = useState<CoordinatorOllamaDetectResult | null>(null);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    error?: string;
  } | null>(null);

  // Progressive disclosure states
  const [editingAiConfig, setEditingAiConfig] = useState(false);
  const [showAdvancedApi, setShowAdvancedApi] = useState(false);
  const [showBudgetSection, setShowBudgetSection] = useState(false);
  const [showHistorySection, setShowHistorySection] = useState(false);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  // Editable state
  const [enabled, setEnabled] = useState(true);
  const [mode, setMode] = useState<CoordinatorMode>("federated_agents");
  const [fallbackPolicy, setFallbackPolicy] = useState<CoordinatorFallbackPolicy>("cloud_then_rules");
  const [federatedTimeoutSeconds, setFederatedTimeoutSeconds] = useState(120);
  const [providerId, setProviderId] = useState("siliconflow");
  const [apiBaseUrl, setApiBaseUrl] = useState("https://api.siliconflow.cn/v1");
  const [model, setModel] = useState("Qwen/Qwen2.5-7B-Instruct");
  const [compatMode, setCompatMode] = useState<CoordinatorCompatMode>("auto");
  const [newApiKey, setNewApiKey] = useState("");
  const [openRouterModel, setOpenRouterModel] = useState("openai/gpt-4o-mini");
  const [enabledScenarios, setEnabledScenarios] = useState<CoordinatorScenario[]>([
    "handoff_drift",
    "plan_alignment",
    "blocker_cascade",
  ]);
  const [dailyTokenLimit, setDailyTokenLimit] = useState(100_000);
  const [maxCardsPerDay, setMaxCardsPerDay] = useState(5);
  const [quietEnabled, setQuietEnabled] = useState(false);
  const [quietStart, setQuietStart] = useState("22:00");
  const [quietEnd, setQuietEnd] = useState("09:00");

  const applyLoadedSettings = useCallback((st: CoordinatorSettings) => {
    setSettings(st);
    setEnabled(st.enabled);
    setMode(st.mode);
    setFallbackPolicy(st.fallbackPolicy ?? "cloud_then_rules");
    setFederatedTimeoutSeconds(st.federatedTimeoutSeconds ?? 120);
    const inferred = inferProviderId(st.llmProvider, st.apiBaseUrl);
    setProviderId(inferred === "openrouter" ? "siliconflow" : inferred);
    if (st.apiBaseUrl) {
      setApiBaseUrl(st.apiBaseUrl);
      setModel(st.model);
    } else {
      const defPreset = PROVIDER_PRESETS[0]!;
      setApiBaseUrl(defPreset.baseUrl);
      setModel(defPreset.defaultModel);
    }
    if (inferred === "openrouter" && st.model) {
      setOpenRouterModel(st.model);
    }
    setCompatMode(st.compatMode);
    setEnabledScenarios(st.enabledScenarios);
    setDailyTokenLimit(st.dailyTokenLimit);
    setMaxCardsPerDay(st.maxProactiveCardsPerDay);
    setQuietEnabled(st.quietHours.enabled);
    setQuietStart(st.quietHours.start);
    setQuietEnd(st.quietHours.end);
    setShowAdvancedApi(inferred === "custom");
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sRes, hRes, rRes] = await Promise.all([
        rossyApi.getCoordinatorSettings(projectId),
        rossyApi.getCoordinatorHealthMetrics(projectId, 14),
        rossyApi.listCoordinatorRuns(projectId, 12),
      ]);
      applyLoadedSettings(sRes.settings);
      setHealth(hRes.metrics);
      setRecentRuns(rRes.runs);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [projectId, applyLoadedSettings, onToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Reload automatically when OpenRouter OAuth PKCE finishes in App.tsx
  useEffect(() => {
    const onUpdated = () => {
      setEditingAiConfig(false);
      void loadAll();
    };
    window.addEventListener("rossy:coordinator-settings-updated", onUpdated);
    return () => window.removeEventListener("rossy:coordinator-settings-updated", onUpdated);
  }, [loadAll]);

  const visiblePresets = useMemo(
    () =>
      PROVIDER_PRESETS.filter(
        (p) => !p.requiresPrivateHosts || settings?.allowPrivateLlmHosts !== false,
      ),
    [settings?.allowPrivateLlmHosts],
  );

  const selectedPreset = useMemo(
    () => visiblePresets.find((p) => p.id === providerId) ?? visiblePresets[0]!,
    [visiblePresets, providerId],
  );

  const configuredProviderId = settings
    ? inferProviderId(settings.llmProvider, settings.apiBaseUrl)
    : "";
  const hasSavedAiConnection = Boolean(
    settings &&
      settings.apiBaseUrl &&
      settings.model &&
      (settings.hasApiKey || configuredProviderId === "ollama"),
  );
  const canUseOpenRouterOAuth = canUseOpenRouterBrowserOAuth();

  function selectProviderPreset(preset: ProviderPreset) {
    setProviderId(preset.id);
    setTestResult(null);
    setOllamaResult(null);
    if (preset.id === "custom") {
      setShowAdvancedApi(true);
      return;
    }
    setApiBaseUrl(preset.baseUrl);
    setModel(preset.defaultModel);
    setShowAdvancedApi(false);
    if (preset.id === "ollama" && isAdmin) {
      void handleDetectOllama(true);
    }
  }

  function handleKeyInputChange(raw: string) {
    setNewApiKey(raw);
    setTestResult(null);
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (trimmed.startsWith("AIza") && providerId !== "gemini") {
      const gemini = PROVIDER_PRESETS.find((p) => p.id === "gemini");
      if (gemini) {
        setProviderId("gemini");
        setApiBaseUrl(gemini.baseUrl);
        setModel(gemini.defaultModel);
        onToast(t("已自动识别为 Google Gemini 密钥", "Auto-detected Google Gemini API key"));
      }
    } else if (trimmed.startsWith("sk-or-v1-")) {
      setProviderId("custom");
      setApiBaseUrl("https://openrouter.ai/api/v1");
      if (!model || !model.includes("/")) setModel("openai/gpt-4o-mini");
      onToast(t("已自动识别为 OpenRouter 密钥", "Auto-detected OpenRouter API key"));
    }
  }

  async function handleToggleMaster(nextEnabled: boolean) {
    if (!isAdmin || saving) return;
    setEnabled(nextEnabled);
    setSaving(true);
    try {
      const res = await rossyApi.updateCoordinatorSettings(projectId, { enabled: nextEnabled });
      applyLoadedSettings(res.settings);
      onToast(
        nextEnabled
          ? t("已开启当前项目的协作助手", "Enabled Collab Assistant for this project")
          : t("已暂停当前项目的协作助手", "Paused Collab Assistant for this project"),
      );
      onRefreshSnapshot();
    } catch (err) {
      setEnabled(!nextEnabled);
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleScenario(id: CoordinatorScenario) {
    if (!isAdmin || saving) return;
    const prev = enabledScenarios;
    const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
    setEnabledScenarios(next);
    setSaving(true);
    try {
      const res = await rossyApi.updateCoordinatorSettings(projectId, { enabledScenarios: next });
      applyLoadedSettings(res.settings);
      onRefreshSnapshot();
    } catch (err) {
      setEnabledScenarios(prev);
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleSelectMode(nextMode: CoordinatorMode) {
    if (!isAdmin || saving) return;
    setTestResult(null);
    if (nextMode === "federated_agents" || nextMode === "rules_only" || nextMode === "trial_llm") {
      setMode(nextMode);
      setEditingAiConfig(false);
      setSaving(true);
      try {
        const res = await rossyApi.updateCoordinatorSettings(projectId, {
          enabled: true,
          mode: nextMode,
        });
        applyLoadedSettings(res.settings);
        onToast(
          nextMode === "federated_agents"
            ? t("已开启团队 Agent 联合协同模式（自动兜底）", "Switched to Team Agent Co-Coordination")
            : nextMode === "trial_llm"
              ? t("已一键开启 AI 免费体验模式", "Switched to Free AI Trial mode")
              : t("已切换为基础规则模式", "Switched to Basic Rules mode"),
        );
        onRefreshSnapshot();
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
      return;
    }

    // byok_llm selected
    setMode("byok_llm");
    if (hasSavedAiConnection && settings?.mode !== "byok_llm") {
      setSaving(true);
      try {
        const res = await rossyApi.updateCoordinatorSettings(projectId, {
          enabled: true,
          mode: "byok_llm",
        });
        applyLoadedSettings(res.settings);
        setEditingAiConfig(false);
        onToast(t("已开启云端 AI 值班模式", "Enabled Cloud On-Call AI mode"));
        onRefreshSnapshot();
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
    } else if (!hasSavedAiConnection) {
      setEditingAiConfig(true);
    }
  }

  async function handleUpdateFederatedFallback(
    patch: { fallbackPolicy?: CoordinatorFallbackPolicy; federatedTimeoutSeconds?: number },
  ) {
    if (!isAdmin || saving) return;
    if (patch.fallbackPolicy) setFallbackPolicy(patch.fallbackPolicy);
    if (patch.federatedTimeoutSeconds) setFederatedTimeoutSeconds(patch.federatedTimeoutSeconds);
    setSaving(true);
    try {
      const res = await rossyApi.updateCoordinatorSettings(projectId, {
        mode: "federated_agents",
        ...patch,
      });
      applyLoadedSettings(res.settings);
      onToast(t("已更新协同等待与兜底策略", "Updated co-coordination fallback policy"));
      onRefreshSnapshot();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleReuseFromProject(sourceProjectId: string, sourceProjectName: string) {
    if (!isAdmin || saving) return;
    setSaving(true);
    try {
      const targetMode: CoordinatorMode = mode === "federated_agents" ? "federated_agents" : "byok_llm";
      const res = await rossyApi.updateCoordinatorSettings(projectId, {
        enabled: true,
        mode: targetMode,
        ...(targetMode === "federated_agents" ? { fallbackPolicy: "cloud_then_rules" as const } : {}),
        copyLlmFromProjectId: sourceProjectId,
      });
      applyLoadedSettings(res.settings);
      setEditingAiConfig(false);
      setNewApiKey("");
      onToast(
        t(
          `已沿用 ${sourceProjectName} 的 AI 配置`,
          `Reused AI setup from ${sourceProjectName}`,
        ),
      );
      onRefreshSnapshot();
      void loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleStartOpenRouterOAuth() {
    if (!isAdmin || startingOAuth) return;
    if (!canUseOpenRouterOAuth) {
      onToast(
        t(
          "请用浏览器打开 Rossy 网页版进行一键授权，或在下方填入密钥",
          "Open Rossy in your browser for 1-click OAuth, or paste a key below",
        ),
      );
      return;
    }
    setStartingOAuth(true);
    try {
      const authUrl = await startOpenRouterPkceRedirect({
        projectId,
        model: openRouterModel,
        mode: mode === "federated_agents" ? "federated_agents" : "byok_llm",
      });
      window.location.assign(authUrl);
    } catch (err) {
      setStartingOAuth(false);
      onToast(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDetectOllama(silentIfUnavailable = false) {
    if (!isAdmin || detectingOllama) return;
    setDetectingOllama(true);
    try {
      const res = await rossyApi.detectCoordinatorLocalOllama(projectId);
      setOllamaResult(res.result);
      if (res.result.available && res.result.models.length > 0) {
        setApiBaseUrl(res.result.baseUrl);
        setModel(res.result.models[0]!);
      } else if (!silentIfUnavailable) {
        onToast(
          res.result.reason === "no_models"
            ? t("检测到本机 Ollama 已启动，但还没有下载对话模型", "Ollama is running but no chat models were found")
            : t("未检测到运行中的本机 Ollama，请先启动 Ollama 后重试", "Local Ollama was not detected"),
        );
      }
    } catch (err) {
      if (!silentIfUnavailable) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setDetectingOllama(false);
    }
  }

  async function handleActivateOllamaModel(modelName: string) {
    if (!isAdmin || saving) return;
    setSaving(true);
    try {
      const targetMode: CoordinatorMode = mode === "federated_agents" ? "federated_agents" : "byok_llm";
      const res = await rossyApi.updateCoordinatorSettings(projectId, {
        enabled: true,
        mode: targetMode,
        ...(targetMode === "federated_agents" ? { fallbackPolicy: "cloud_then_rules" as const } : {}),
        llmProvider: "ollama",
        apiBaseUrl: "http://127.0.0.1:11434/v1",
        model: modelName,
        compatMode: "auto",
        clearApiKey: true,
      });
      applyLoadedSettings(res.settings);
      setEditingAiConfig(false);
      onToast(
        t(
          `已连接本机 Ollama（${modelName}），AI 深度理解已开启`,
          `Connected local Ollama (${modelName})`,
        ),
      );
      onRefreshSnapshot();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleVerifyAndActivate(skipTest = false) {
    if (!isAdmin || saving || testing) return;
    const cleanBaseUrl = apiBaseUrl.trim();
    const cleanModel = model.trim();
    const cleanKey = newApiKey.trim();

    if (!cleanBaseUrl || !cleanModel) {
      onToast(t("请先选择服务商或填写模型信息", "Select a provider or enter model details first"));
      return;
    }
    if (!selectedPreset.keyOptional && !cleanKey && !settings?.hasApiKey) {
      onToast(t("请先粘贴 AI 服务密钥", "Please paste your AI API key first"));
      return;
    }

    setTestResult(null);
    if (!skipTest) {
      setTesting(true);
      try {
        const testRes = await rossyApi.testCoordinatorConnection(projectId, {
          apiBaseUrl: cleanBaseUrl,
          model: cleanModel,
          compatMode,
          ...(cleanKey ? { apiKey: cleanKey } : {}),
        });
        setTestResult({
          ok: testRes.result.ok,
          latencyMs: testRes.result.latencyMs,
          ...(testRes.result.error ? { error: testRes.result.error } : {}),
        });
        if (!testRes.result.ok) {
          return;
        }
      } catch (err) {
        setTestResult({
          ok: false,
          latencyMs: 0,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      } finally {
        setTesting(false);
      }
    }

    setSaving(true);
    try {
      const targetMode: CoordinatorMode = mode === "federated_agents" ? "federated_agents" : "byok_llm";
      const res = await rossyApi.updateCoordinatorSettings(projectId, {
        enabled: true,
        mode: targetMode,
        ...(targetMode === "federated_agents" ? { fallbackPolicy: "cloud_then_rules" as const } : {}),
        llmProvider: providerId === "custom" ? "openai_compatible" : providerId,
        apiBaseUrl: cleanBaseUrl,
        model: cleanModel,
        compatMode,
        ...(cleanKey ? { apiKey: cleanKey } : {}),
      });
      applyLoadedSettings(res.settings);
      setNewApiKey("");
      setEditingAiConfig(false);
      onToast(
        targetMode === "federated_agents"
          ? t("连接正常，云端值班兜底模型已就绪", "Connected cloud on-call fallback model")
          : t("连接正常，云端 AI 值班已开启", "Connected and enabled Cloud On-Call AI"),
      );
      onRefreshSnapshot();
      void loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleTestSavedConnection() {
    if (!isAdmin || testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await rossyApi.testCoordinatorConnection(projectId, {});
      setTestResult({
        ok: res.result.ok,
        latencyMs: res.result.latencyMs,
        ...(res.result.error ? { error: res.result.error } : {}),
      });
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  }

  async function handleClearKey() {
    if (!isAdmin || saving) return;
    setSaving(true);
    try {
      const res = await rossyApi.updateCoordinatorSettings(projectId, {
        clearApiKey: true,
        ...(mode === "byok_llm" ? { mode: "federated_agents" as const } : {}),
      });
      applyLoadedSettings(res.settings);
      setNewApiKey("");
      setEditingAiConfig(false);
      onToast(t("已清除云端密钥，当前将由成员 AI 与规则引擎兜底", "Cleared cloud key"));
      onRefreshSnapshot();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleSavePreferences() {
    if (!isAdmin || saving) return;
    setSaving(true);
    try {
      const res = await rossyApi.updateCoordinatorSettings(projectId, {
        dailyTokenLimit,
        maxProactiveCardsPerDay: maxCardsPerDay,
        quietHours: {
          enabled: quietEnabled,
          start: quietStart,
          end: quietEnd,
        },
      });
      applyLoadedSettings(res.settings);
      onToast(t("已保存打扰频率与预算偏好", "Saved notification & budget preferences"));
      onRefreshSnapshot();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleTriggerPatrol() {
    setPatrolling(true);
    try {
      const res = await rossyApi.triggerCoordinatorManualCheck(projectId, {
        scenario: "blocker_cascade",
      });
      onToast(res.message);
      onRefreshSnapshot();
      void loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setPatrolling(false);
    }
  }

  const statusPill = !enabled
    ? { label: t("已暂停", "Paused"), cls: "bg-sunken text-ink-3" }
    : mode === "federated_agents"
      ? { label: t("成员 AI 协同中", "Team Agents Active"), cls: "bg-done-soft text-done" }
      : mode === "trial_llm"
        ? { label: t("AI 免费体验中", "AI Free Trial"), cls: "bg-accent-soft text-accent" }
        : mode === "byok_llm" && hasSavedAiConnection
          ? { label: t("云端 AI 值班中", "Cloud AI Active"), cls: "bg-done-soft text-done" }
          : { label: t("基础规则模式", "Basic Rules"), cls: "bg-sunken text-ink-2" };

  const showCloudBackupConfig =
    mode === "byok_llm" ||
    (mode === "federated_agents" && fallbackPolicy === "cloud_then_rules");

  const approxDailyChecks = Math.max(10, Math.round(dailyTokenLimit / 1000));
  const budgetSummaryText = isZh
    ? `每天最多 ${maxCardsPerDay} 条提醒 · 夜间免打扰${quietEnabled ? `（${quietStart}-${quietEnd}）` : "未开启"}${mode === "byok_llm" ? ` · 每日 AI 预算约 ${approxDailyChecks} 次` : ""}`
    : `Up to ${maxCardsPerDay} alerts/day · Quiet hours ${quietEnabled ? `${quietStart}-${quietEnd}` : "off"}${mode === "byok_llm" ? ` · ~${approxDailyChecks} AI checks/day` : ""}`;

  const reusableSources = settings?.reusableLlmSources ?? [];

  return (
    <div className="space-y-4">
      {/* Overview Header Card */}
      <div className="rounded-card border border-rule bg-surface p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Compass className="h-4 w-4 text-accent" />
              <h3 className="text-body font-semibold text-ink">
                {t("协作助手", "Collab Assistant")}
              </h3>
              <span className="rounded-tag bg-sunken px-2 py-0.5 text-caption text-ink-2">
                {projectName}
              </span>
              <span className={`rounded-tag px-2 py-0.5 text-caption font-medium ${statusPill.cls}`}>
                {statusPill.label}
              </span>
            </div>
            <p className="text-caption leading-relaxed text-ink-2">
              {t(
                "在后台帮你盯着跨人交接、方案撞车和卡住的任务。只提供提醒与建议，绝不私自替任何人发指令，也不查看任何私密草稿。",
                "Quietly watches for handoff changes, overlapping AI plans, and stalled tasks. Only proposes suggestions for owners to approve, and never reads private drafts.",
              )}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-btn border border-rule bg-paper px-3 py-1.5 text-caption font-medium text-ink">
              <input
                type="checkbox"
                disabled={!isAdmin || saving}
                checked={enabled}
                onChange={(e) => void handleToggleMaster(e.target.checked)}
                className="accent-ink"
              />
              {enabled ? t("已开启", "On") : t("已暂停", "Off")}
            </label>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadAll()}
              className="flex h-8 w-8 items-center justify-center rounded-btn border border-rule bg-paper text-ink-2 hover:text-ink"
              title={t("刷新状态", "Refresh")}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* One-line human status summary */}
        {health && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-btn border border-rule bg-paper px-3 py-2 text-caption text-ink-2">
            <span>
              {health.totalRuns === 0
                ? t(
                    "协作助手已就绪，将在上游文档更新、多人推进冲突或任务卡住时自动提醒。",
                    "Assistant is ready and will watch for doc changes, plan conflicts, and blockers.",
                  )
                : isZh
                  ? `近 14 天共检查 ${health.totalRuns} 次，自动过滤了 ${health.noopRuns} 次无需打扰的小改动 · 今日提醒 ${health.todayCardsUsed} / ${health.maxCardsPerDay} 条${health.acceptanceRate !== null ? ` · 采纳率 ${Math.round(health.acceptanceRate * 100)}%` : ""}`
                  : `${health.totalRuns} checks in 14d (${health.noopRuns} filtered quietly) · Today ${health.todayCardsUsed}/${health.maxCardsPerDay} alerts${health.acceptanceRate !== null ? ` · ${Math.round(health.acceptanceRate * 100)}% accepted` : ""}`}
            </span>
            <span className="inline-flex items-center gap-1 text-ink-3">
              <ShieldCheck className="h-3.5 w-3.5 text-done" />
              {t("仅本人可确认发指令", "Owner consent required")}
            </span>
          </div>
        )}
      </div>

      {/* Section 1: What should it watch for you? */}
      <div className={`space-y-3 rounded-card border border-rule bg-surface p-4 ${!enabled ? "opacity-60" : ""}`}>
        <div>
          <h4 className="text-body font-semibold text-ink">
            {t("1. 让它帮你盯哪些事？", "1. What should it watch for you?")}
          </h4>
          <p className="mt-0.5 text-caption text-ink-3">
            {t("按团队需要随时开关，改动即时生效。", "Toggle any check below; changes take effect right away.")}
          </p>
        </div>

        <div className="space-y-2">
          {SCENARIO_LIST.map((sc) => {
            const checked = enabledScenarios.includes(sc.id);
            return (
              <div
                key={sc.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded-btn border border-rule bg-paper px-3 py-2.5 text-caption"
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    disabled={!isAdmin || saving}
                    checked={checked}
                    onChange={() => void handleToggleScenario(sc.id)}
                    className="mt-0.5 accent-ink"
                  />
                  <div className="min-w-0">
                    <div className="font-medium text-ink">{isZh ? sc.zh : sc.en}</div>
                    <div className="mt-0.5 text-ink-3">{isZh ? sc.descZh : sc.descEn}</div>
                  </div>
                </label>
                {sc.id === "blocker_cascade" && (
                  <button
                    type="button"
                    disabled={patrolling || !enabled}
                    onClick={() => void handleTriggerPatrol()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                  >
                    <Play className="h-3 w-3" />
                    {patrolling ? t("检查中…", "Checking…") : t("立刻检查一次", "Check Now")}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Section 2: How smart should it be? */}
      <div className={`space-y-3.5 rounded-card border border-rule bg-surface p-4 ${!enabled ? "opacity-60" : ""}`}>
        <div>
          <div className="flex items-center gap-1.5">
            <Cpu className="h-4 w-4 text-accent" />
            <h4 className="text-body font-semibold text-ink">
              {t("2. 理解深度", "2. Understanding Depth")}
            </h4>
          </div>
          <p className="mt-0.5 text-caption text-ink-3">
            {t(
              "推荐优先让团队成员自己的 Agent（Codex / Antigravity / Claude）直接基于本地代码协同评估；若成员离线超时，自动按策略交由云端值班模型或基础规则兜底。",
              "Let teammates' own Agents co-coordinate directly with local code context first; if offline or timed out, Rossy automatically cascades to cloud on-call AI or deterministic rules.",
            )}
          </p>
        </div>

        <div
          className={`grid grid-cols-1 gap-2.5 ${
            settings?.trialAvailable ? "sm:grid-cols-4" : "sm:grid-cols-3"
          }`}
        >
          {/* Option 0: Federated User Agents (Recommended Default) */}
          <button
            type="button"
            disabled={!isAdmin || saving}
            onClick={() => void handleSelectMode("federated_agents")}
            className={`rounded-card border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
              mode === "federated_agents"
                ? "border-ink bg-paper"
                : "border-rule bg-surface hover:border-rule-strong"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-caption font-semibold text-ink">
                {t("成员 Agent 联合协同", "Team Agents Co-Coordinate")}
              </span>
              <span className="rounded-tag bg-done-soft px-1.5 py-0.5 text-caption font-medium text-done">
                {t("推荐 · 零额外费用", "Recommended · Free")}
              </span>
            </div>
            <p className="mt-1.5 text-caption leading-relaxed text-ink-3">
              {t(
                "直接复用大家已接入的个人 Agent 读取本地源码做 1 轮背靠背核查；离线或超时自动降级兜底，上线后可就地升级卡片。",
                "Reuses teammates' own MCP Agents to inspect local code in 1 round; auto-falls back if offline and enriches cards in place later.",
              )}
            </p>
          </button>

          {/* Option 1: Basic Rules */}
          <button
            type="button"
            disabled={!isAdmin || saving}
            onClick={() => void handleSelectMode("rules_only")}
            className={`rounded-card border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
              mode === "rules_only"
                ? "border-ink bg-paper"
                : "border-rule bg-surface hover:border-rule-strong"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-caption font-semibold text-ink">
                {t("纯基础规则", "Rules Only")}
              </span>
              <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-caption text-ink-2">
                {t("0 Token", "0 Token")}
              </span>
            </div>
            <p className="mt-1.5 text-caption leading-relaxed text-ink-3">
              {t(
                "不等待 Agent 也不接云端模型，仅靠内置确定性规则发现文件重叠、文档升级和任务卡滞。",
                "Immediate deterministic checks only for file overlaps, doc bumps, and stalled tasks.",
              )}
            </p>
          </button>

          {/* Option 2: Server Free Trial (ONLY shown if server actually configured it!) */}
          {settings?.trialAvailable && (
            <button
              type="button"
              disabled={!isAdmin || saving}
              onClick={() => void handleSelectMode("trial_llm")}
              className={`rounded-card border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                mode === "trial_llm"
                  ? "border-ink bg-paper"
                  : "border-rule bg-surface hover:border-rule-strong"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-caption font-semibold text-ink">
                  {t("云端 AI 免费体验", "Cloud AI Free Trial")}
                </span>
                <span className="rounded-tag bg-accent-soft px-1.5 py-0.5 text-caption font-medium text-accent">
                  {t("一键开启", "1-Click")}
                </span>
              </div>
              <p className="mt-1.5 text-caption leading-relaxed text-ink-3">
                {t(
                  "直接由服务端体验模型值班分析多跳链路简报，每日免费额度用完自动降级基础规则。",
                  "Server-managed trial model analyzes multi-hop chain dossiers directly, falling back to rules after daily cap.",
                )}
              </p>
            </button>
          )}

          {/* Option 3: Dedicated Cloud On-Call AI */}
          <button
            type="button"
            disabled={!isAdmin || saving}
            onClick={() => void handleSelectMode("byok_llm")}
            className={`rounded-card border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
              mode === "byok_llm"
                ? "border-ink bg-paper"
                : "border-rule bg-surface hover:border-rule-strong"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-caption font-semibold text-ink">
                {t("云端独立值班模型", "Dedicated Cloud Model")}
              </span>
              <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-caption text-ink-2">
                {t("实时值班", "Always On")}
              </span>
            </div>
            <p className="mt-1.5 text-caption leading-relaxed text-ink-3">
              {t(
                "不等待成员个人 Agent，每次变动立即由独立轻量模型结合预编译任务链路简报完成研判。",
                "Runs an independent lightweight model immediately on every change using pre-compiled Task Chain Dossiers.",
              )}
            </p>
          </button>
        </div>

        {/* Federated Co-Coordination Fallback Cascade Controls */}
        {mode === "federated_agents" && (
          <div className="space-y-3 rounded-btn border border-rule bg-paper p-3.5 text-caption">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-ink">
                {t("离线与超时兜底策略（L1 -> L2 -> L3 -> L4）", "Offline & Timeout Fallback Cascade")}
              </span>
              {typeof health?.openTicketCount === "number" && health.openTicketCount > 0 && (
                <span className="rounded-tag bg-accent-soft px-2 py-0.5 font-medium text-accent">
                  {isZh
                    ? `当前有 ${health.openTicketCount} 个工单等待成员 AI 复核`
                    : `${health.openTicketCount} open tickets awaiting team Agents`}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <div className="font-medium text-ink-2">
                  {t("1. 等待成员 Agent 响应时长", "1. Agent response wait window")}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {FEDERATED_TIMEOUT_PRESETS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={!isAdmin || saving}
                      onClick={() =>
                        void handleUpdateFederatedFallback({ federatedTimeoutSeconds: opt.value })
                      }
                      className={`rounded-btn border px-2.5 py-1 transition-colors disabled:opacity-50 ${
                        federatedTimeoutSeconds === opt.value
                          ? "border-ink bg-surface font-medium text-ink"
                          : "border-rule bg-paper text-ink-2 hover:border-rule-strong"
                      }`}
                    >
                      {isZh ? opt.zh : opt.en}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="font-medium text-ink-2">
                  {t("2. 全员离线或超时后的兜底方式", "2. Fallback when all Agents are offline")}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={!isAdmin || saving}
                    onClick={() =>
                      void handleUpdateFederatedFallback({ fallbackPolicy: "cloud_then_rules" })
                    }
                    className={`rounded-btn border px-2.5 py-1 transition-colors disabled:opacity-50 ${
                      fallbackPolicy === "cloud_then_rules"
                        ? "border-ink bg-surface font-medium text-ink"
                        : "border-rule bg-paper text-ink-2 hover:border-rule-strong"
                    }`}
                  >
                    {t("优先云端值班模型，否则规则兜底", "Cloud model first, then Rules")}
                  </button>
                  <button
                    type="button"
                    disabled={!isAdmin || saving}
                    onClick={() =>
                      void handleUpdateFederatedFallback({ fallbackPolicy: "rules_only" })
                    }
                    className={`rounded-btn border px-2.5 py-1 transition-colors disabled:opacity-50 ${
                      fallbackPolicy === "rules_only"
                        ? "border-ink bg-surface font-medium text-ink"
                        : "border-rule bg-paper text-ink-2 hover:border-rule-strong"
                    }`}
                  >
                    {t("直接用基础规则兜底（始终 0 费用）", "Rules only (always free)")}
                  </button>
                </div>
              </div>
            </div>

            {fallbackPolicy === "cloud_then_rules" && !hasSavedAiConnection && !editingAiConfig && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-btn border border-rule bg-surface px-3 py-2">
                <span className="text-ink-2">
                  {settings?.trialAvailable
                    ? t(
                        "全员离线时将自动使用服务端免费体验模型接管多跳任务链路；也可绑定团队专属云端模型。",
                        "Server trial AI will take over automatically if everyone is offline, or connect your own backup model.",
                      )
                    : t(
                        "当前未绑定云端值班模型，全员离线时将直接由基础规则兜底；可按需配置一个轻量云端模型用于离线接盘。",
                        "No cloud backup model configured yet — offline checks will fall back directly to Basic Rules unless you connect one below.",
                      )}
                </span>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setEditingAiConfig(true)}
                    className="shrink-0 rounded-btn border border-rule bg-paper px-2.5 py-1 font-medium text-ink hover:border-ink"
                  >
                    {t("配置可选云端值班模型", "Configure Optional Cloud Backup")}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* AI Connection Summary (when already configured and not editing) */}
        {showCloudBackupConfig && hasSavedAiConnection && !editingAiConfig && (
          <div className="space-y-2.5 rounded-btn border border-rule bg-paper p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-caption">
                <CheckCircle2 className="h-4 w-4 text-done" />
                <span className="font-semibold text-ink">
                  {t("已连接 AI 服务：", "Connected AI: ")}
                  {formatProviderName(configuredProviderId, isZh)}
                </span>
                <span className="rounded-tag bg-sunken px-2 py-0.5 font-mono text-ink-2">
                  {settings?.model}
                </span>
                {settings?.apiKeyHint && (
                  <span className="font-mono text-ink-3">{settings.apiKeyHint}</span>
                )}
              </div>
              {isAdmin && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={testing}
                    onClick={() => void handleTestSavedConnection()}
                    className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink-2 hover:text-ink disabled:opacity-50"
                  >
                    <Wifi className="h-3.5 w-3.5" />
                    {testing ? t("检测中…", "Checking…") : t("测试连接", "Test")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingAiConfig(true);
                      setTestResult(null);
                    }}
                    className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink hover:bg-sunken"
                  >
                    {t("更换模型或密钥", "Change")}
                  </button>
                </div>
              )}
            </div>
            {testResult && (
              <div
                className={`inline-flex items-center gap-1.5 text-caption ${
                  testResult.ok ? "text-done" : "text-collide"
                }`}
              >
                {testResult.ok ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {t(
                      `连接正常，可以开始工作（响应 ${(testResult.latencyMs / 1000).toFixed(1)} 秒）`,
                      `Connection looks good (${(testResult.latencyMs / 1000).toFixed(1)}s)`,
                    )}
                  </>
                ) : (
                  <>
                    <XCircle className="h-3.5 w-3.5" />
                    {testResult.error}
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {/* AI Easy Connection Wizard (when unconfigured in byok_llm OR explicitly editing) */}
        {((mode === "byok_llm" && (!hasSavedAiConnection || editingAiConfig)) ||
          (mode === "federated_agents" && fallbackPolicy === "cloud_then_rules" && editingAiConfig)) && (
          <div className="space-y-4 rounded-btn border border-rule bg-paper p-4">
            {!isAdmin ? (
              <p className="text-caption text-ink-3">
                {t(
                  "仅项目管理员可以配置或更换 AI 模型，请联系项目管理员完成连接。",
                  "Only project admins can connect or change the AI model.",
                )}
              </p>
            ) : (
              <>
                {/* Quick Shortcut A: One-click reuse from another project in the same workspace */}
                {reusableSources.length > 0 && (
                  <div className="space-y-2 rounded-btn border border-rule bg-surface p-3">
                    <div className="flex items-center gap-1.5 text-caption font-semibold text-ink">
                      <Copy className="h-3.5 w-3.5 text-accent" />
                      {t(
                        "快速沿用团队其他项目的 AI 配置（免重复填密钥）",
                        "Reuse AI setup from another project (no key needed)",
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {reusableSources.map((src) => (
                        <button
                          key={src.projectId}
                          type="button"
                          disabled={saving}
                          onClick={() => void handleReuseFromProject(src.projectId, src.projectName)}
                          className="inline-flex items-center gap-1.5 rounded-btn border border-rule bg-paper px-3 py-1.5 text-caption font-medium text-ink hover:border-ink disabled:opacity-50"
                        >
                          <GitCommitHorizontal className="h-3.5 w-3.5 text-accent" />
                          {t("沿用", "Use")} {src.projectName}
                          <span className="text-ink-3">
                            ({formatProviderName(src.llmProvider, isZh)} · {src.model})
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Quick Shortcut B: One-Click OpenRouter OAuth PKCE (No manual API key copy!) */}
                <div className="space-y-2.5 rounded-btn border border-rule bg-surface p-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-caption font-semibold text-ink">
                        <Wand2 className="h-3.5 w-3.5 text-accent" />
                        {t(
                          "方式一：一键授权连接，全程不用手动找密钥",
                          "Option 1: 1-Click Connect via OpenRouter (no manual key)",
                        )}
                        <span className="rounded-tag bg-accent-soft px-1.5 py-0.5 text-caption font-medium text-accent">
                          {t("最省心", "Easiest")}
                        </span>
                      </div>
                      <p className="text-caption leading-relaxed text-ink-3">
                        {t(
                          "像用 GitHub 登录一样在 OpenRouter 点一次授权，密钥会自动加密存入 Rossy 服务端，完全不需要复制粘贴。",
                          "Authorize once on OpenRouter just like signing in with GitHub. Your key is stored encrypted on the server automatically.",
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={openRouterModel}
                      onChange={(e) => setOpenRouterModel(e.target.value)}
                      className="rounded-btn border border-rule bg-paper px-2.5 py-1.5 text-caption text-ink focus:border-ink focus:outline-none"
                    >
                      {OPENROUTER_MODEL_CHOICES.map((choice) => (
                        <option key={choice.id} value={choice.id}>
                          {isZh ? choice.zh : choice.en}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={startingOAuth || !canUseOpenRouterOAuth}
                      onClick={() => void handleStartOpenRouterOAuth()}
                      className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3.5 py-1.5 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      {startingOAuth
                        ? t("正在前往 OpenRouter…", "Redirecting to OpenRouter…")
                        : t("一键授权连接 OpenRouter", "Connect with OpenRouter")}
                    </button>
                  </div>
                  {!canUseOpenRouterOAuth && (
                    <p className="text-caption text-ink-3">
                      {t(
                        "当前处于桌面端离线窗口，如需一键授权请在浏览器打开 Rossy 网页版，或直接用下方方式二填入密钥。",
                        "Browser redirect OAuth requires opening Rossy in a web browser, or use Option 2 below.",
                      )}
                    </p>
                  )}
                </div>

                {/* Quick Shortcut C: Domestic / Direct Provider Presets + 30s Key Guide */}
                <div className="space-y-3 rounded-btn border border-rule bg-surface p-3.5">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-1.5 text-caption font-semibold text-ink">
                      <KeyRound className="h-3.5 w-3.5 text-ink-2" />
                      {t(
                        "方式二：选择常用国内/国际 AI 服务，粘贴密钥即可",
                        "Option 2: Pick a provider & paste your API key",
                      )}
                    </div>
                    <p className="text-caption text-ink-3">
                      {t(
                        "选好服务商后会自动配好地址和最省钱的轻量模型，只需要贴入密钥即可。",
                        "Picking a provider pre-fills the endpoint and a fast lightweight model automatically.",
                      )}
                    </p>
                  </div>

                  {/* Provider preset pills */}
                  <div className="flex flex-wrap gap-1.5">
                    {visiblePresets.map((preset) => {
                      const active = providerId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => selectProviderPreset(preset)}
                          className={`inline-flex items-center gap-1.5 rounded-btn border px-2.5 py-1.5 text-caption transition-colors ${
                            active
                              ? "border-ink bg-paper font-semibold text-ink"
                              : "border-rule bg-surface text-ink-2 hover:border-rule-strong hover:text-ink"
                          }`}
                        >
                          <span>{isZh ? preset.nameZh : preset.nameEn}</span>
                          <span className="text-ink-3">· {isZh ? preset.badgeZh : preset.badgeEn}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Local Ollama zero-key detection flow */}
                  {providerId === "ollama" ? (
                    <div className="space-y-2.5 rounded-btn border border-rule bg-paper p-3 text-caption">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-medium text-ink">
                          <Laptop className="h-3.5 w-3.5 text-accent" />
                          {t(
                            "本机免费运行，完全不需要申请密钥",
                            "Runs locally on your computer with no API key required",
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={detectingOllama}
                          onClick={() => void handleDetectOllama(false)}
                          className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-ink hover:bg-sunken disabled:opacity-50"
                        >
                          <RefreshCw className={`h-3 w-3 ${detectingOllama ? "animate-spin" : ""}`} />
                          {detectingOllama
                            ? t("检测中…", "Detecting…")
                            : t("自动检测本机已装模型", "Detect Local Models")}
                        </button>
                      </div>

                      {ollamaResult?.available && ollamaResult.models.length > 0 ? (
                        <div className="space-y-1.5">
                          <div className="text-ink-2">
                            {t("检测到以下模型，点一下直接启用：", "Found local models — click one to activate:")}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {ollamaResult.models.map((m) => (
                              <button
                                key={m}
                                type="button"
                                disabled={saving}
                                onClick={() => void handleActivateOllamaModel(m)}
                                className="rounded-btn border border-rule bg-surface px-2.5 py-1 font-mono text-ink hover:border-ink disabled:opacity-50"
                              >
                                {m}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <p className="text-ink-3">
                          {t(
                            "如果电脑上还没装 Ollama，可先到 ollama.com 安装并下载一个 7B 轻量模型（例如 qwen2.5:7b），再点上方检测即可。",
                            "Install Ollama and pull a lightweight model (e.g. qwen2.5:7b), then click Detect Local Models.",
                          )}
                        </p>
                      )}
                    </div>
                  ) : (
                    <>
                      {/* 30-second beginner key guide */}
                      {selectedPreset.keyUrl && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-btn border border-rule bg-paper px-3 py-2 text-caption">
                          <span className="text-ink-2">
                            {isZh ? selectedPreset.stepsZh : selectedPreset.stepsEn}
                          </span>
                          <a
                            href={selectedPreset.keyUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex shrink-0 items-center gap-1 font-medium text-accent hover:underline"
                          >
                            {t("没有密钥？30 秒去领一个", "Get a key in 30s")}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      )}

                      {/* Single focused API Key input */}
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                          <span className="font-medium text-ink">
                            {t("AI 服务密钥（API Key）", "AI API Key")}
                          </span>
                          {settings?.hasApiKey && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleClearKey()}
                              className="text-collide hover:underline"
                            >
                              {t("清除已保存的密钥", "Clear saved key")}
                            </button>
                          )}
                        </div>
                        <input
                          type="password"
                          value={newApiKey}
                          onChange={(e) => handleKeyInputChange(e.target.value)}
                          placeholder={
                            settings?.hasApiKey
                              ? t(
                                  `已加密保存 ${settings.apiKeyHint}（留空则沿用原密钥）`,
                                  `Saved ${settings.apiKeyHint} (leave blank to keep)`,
                                )
                              : t("粘贴刚刚复制的密钥（例如 sk-...）", "Paste your copied API key here")
                          }
                          className="w-full rounded-btn border border-rule bg-paper px-3 py-2 font-mono text-caption text-ink focus:border-ink focus:outline-none"
                        />
                        <p className="text-caption text-ink-3">
                          {t(
                            "什么是密钥？就像给协作助手办一张 AI 门禁卡，按实际分析次数计费，普通小团队每月通常只需几毛到几块钱；保存后全程加密，永不明文显示。",
                            "Think of an API key as a passcard for your assistant. It pays only for actual checks (usually pennies per month) and is stored encrypted.",
                          )}
                        </p>
                      </div>
                    </>
                  )}

                  {/* Collapsible Advanced Endpoint Settings (hidden by default for beginners) */}
                  <div className="border-t border-rule pt-2.5">
                    <button
                      type="button"
                      onClick={() => setShowAdvancedApi((v) => !v)}
                      className="inline-flex items-center gap-1 text-caption text-ink-3 hover:text-ink"
                    >
                      {showAdvancedApi ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                      {t("高级接口设置（模型名、接口地址、兼容模式）", "Advanced endpoint & model options")}
                      {!showAdvancedApi && model && (
                        <span className="font-mono text-ink-3">· {model}</span>
                      )}
                    </button>

                    {showAdvancedApi && (
                      <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <label className="block space-y-1 text-caption">
                          <span className="font-medium text-ink-2">
                            {t("接口地址（Base URL）", "API Base URL")}
                          </span>
                          <input
                            type="text"
                            value={apiBaseUrl}
                            onChange={(e) => setApiBaseUrl(e.target.value)}
                            placeholder="https://api.openai.com/v1"
                            className="w-full rounded-btn border border-rule bg-paper px-2.5 py-1.5 font-mono text-caption text-ink focus:border-ink focus:outline-none"
                          />
                        </label>
                        <label className="block space-y-1 text-caption">
                          <span className="font-medium text-ink-2">
                            {t("模型名称", "Model Name")}
                          </span>
                          <input
                            type="text"
                            value={model}
                            onChange={(e) => setModel(e.target.value)}
                            placeholder="gpt-4o-mini"
                            className="w-full rounded-btn border border-rule bg-paper px-2.5 py-1.5 font-mono text-caption text-ink focus:border-ink focus:outline-none"
                          />
                        </label>
                        <label className="block space-y-1 text-caption">
                          <span className="font-medium text-ink-2">
                            {t("调用兼容模式", "Compatibility Mode")}
                          </span>
                          <select
                            value={compatMode}
                            onChange={(e) => setCompatMode(e.target.value as CoordinatorCompatMode)}
                            className="w-full rounded-btn border border-rule bg-paper px-2.5 py-1.5 text-caption text-ink focus:border-ink focus:outline-none"
                          >
                            <option value="auto">{t("自动适配（推荐）", "Auto (Recommended)")}</option>
                            <option value="tool_calls">{t("标准工具调用", "Standard Tool Calls")}</option>
                            <option value="json_react">{t("轻量文本兼容模式", "Lightweight Text Fallback")}</option>
                          </select>
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Connection feedback */}
                  {testResult && (
                    <div
                      className={`flex items-center gap-1.5 rounded-btn px-3 py-2 text-caption ${
                        testResult.ok
                          ? "bg-done-soft text-done"
                          : "bg-collide-soft text-collide"
                      }`}
                    >
                      {testResult.ok ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          {t(
                            `连接正常（响应 ${(testResult.latencyMs / 1000).toFixed(1)} 秒）`,
                            `Connected (${(testResult.latencyMs / 1000).toFixed(1)}s)`,
                          )}
                        </>
                      ) : (
                        <>
                          <XCircle className="h-3.5 w-3.5 shrink-0" />
                          <span>{testResult.error}</span>
                        </>
                      )}
                    </div>
                  )}

                  {/* Unified Primary CTA: Verify & Enable in 1 Click */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={saving || testing}
                        onClick={() => void handleVerifyAndActivate(false)}
                        className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-4 py-1.5 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {testing
                          ? t("正在验证连接…", "Verifying…")
                          : saving
                            ? t("保存中…", "Saving…")
                            : t("验证并开启 AI 深度理解", "Verify & Enable AI")}
                      </button>
                      <button
                        type="button"
                        disabled={saving || testing}
                        onClick={() => void handleVerifyAndActivate(true)}
                        className="rounded-btn border border-rule bg-paper px-3 py-1.5 text-caption text-ink-2 hover:text-ink disabled:opacity-50"
                      >
                        {t("直接保存", "Save Without Testing")}
                      </button>
                    </div>
                    {(hasSavedAiConnection || mode === "federated_agents") && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAiConfig(false);
                          setTestResult(null);
                        }}
                        className="text-caption text-ink-3 hover:text-ink"
                      >
                        {t("取消", "Cancel")}
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Section 3: Frequency, Quiet Hours & Budget */}
      <div className="rounded-card border border-rule bg-surface">
        <button
          type="button"
          onClick={() => setShowBudgetSection((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-body font-semibold text-ink">
              {showBudgetSection ? (
                <ChevronDown className="h-4 w-4 text-ink-3" />
              ) : (
                <ChevronRight className="h-4 w-4 text-ink-3" />
              )}
              {t("打扰频率与预算设置", "Notification Limits & Quiet Hours")}
            </div>
            <div className="mt-0.5 pl-5 text-caption text-ink-3">{budgetSummaryText}</div>
          </div>
        </button>

        {showBudgetSection && (
          <div className="space-y-4 border-t border-rule px-4 py-3.5">
            {/* Daily reminder limit */}
            <div className="space-y-1.5 text-caption">
              <div className="font-medium text-ink">
                {t("每天最多发几条主动提醒", "Max proactive reminders per day")}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {CARD_CAP_PRESETS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={!isAdmin}
                    onClick={() => setMaxCardsPerDay(opt.value)}
                    className={`rounded-btn border px-2.5 py-1 transition-colors disabled:opacity-50 ${
                      maxCardsPerDay === opt.value
                        ? "border-ink bg-paper font-medium text-ink"
                        : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                    }`}
                  >
                    {isZh ? opt.zh : opt.en}
                  </button>
                ))}
                <input
                  type="number"
                  min={1}
                  max={30}
                  disabled={!isAdmin}
                  value={maxCardsPerDay}
                  onChange={(e) => setMaxCardsPerDay(Math.max(1, Math.min(30, Number(e.target.value) || 5)))}
                  className="w-16 rounded-btn border border-rule bg-paper px-2 py-1 text-center font-mono text-ink"
                />
              </div>
            </div>

            {/* Quiet hours */}
            <div className="space-y-1.5 text-caption">
              <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-ink">
                <input
                  type="checkbox"
                  disabled={!isAdmin}
                  checked={quietEnabled}
                  onChange={(e) => setQuietEnabled(e.target.checked)}
                  className="accent-ink"
                />
                {t("开启夜间免打扰时段", "Enable quiet hours for scheduled checks")}
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  disabled={!isAdmin || !quietEnabled}
                  value={quietStart}
                  onChange={(e) => setQuietStart(e.target.value)}
                  className="w-20 rounded-btn border border-rule bg-paper px-2 py-1 font-mono text-ink disabled:opacity-50"
                />
                <span className="text-ink-3">-</span>
                <input
                  type="text"
                  disabled={!isAdmin || !quietEnabled}
                  value={quietEnd}
                  onChange={(e) => setQuietEnd(e.target.value)}
                  className="w-20 rounded-btn border border-rule bg-paper px-2 py-1 font-mono text-ink disabled:opacity-50"
                />
                <span className="text-ink-3">
                  {t("此时段内暂停定时进度检查", "Scheduled checks pause during these hours")}
                </span>
              </div>
            </div>

            {/* Daily AI budget — shown whenever cloud model is enabled or configured as fallback */}
            {(mode === "byok_llm" || (mode === "federated_agents" && hasSavedAiConnection)) && (
              <div className="space-y-1.5 text-caption">
                <div className="font-medium text-ink">
                  {t("每日 AI 用量预算", "Daily AI Usage Cap")}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {BUDGET_PRESETS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={!isAdmin}
                      onClick={() => setDailyTokenLimit(opt.value)}
                      className={`rounded-btn border px-2.5 py-1 transition-colors disabled:opacity-50 ${
                        dailyTokenLimit === opt.value
                          ? "border-ink bg-paper font-medium text-ink"
                          : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                      }`}
                    >
                      {isZh ? opt.zh : opt.en}
                    </button>
                  ))}
                </div>
                <p className="text-ink-3">
                  {t(
                    "达到预算上限后会自动切回免费的基础规则模式，绝不会超额扣费。",
                    "Automatically falls back to free Basic Rules once the daily cap is reached.",
                  )}
                </p>
              </div>
            )}

            {isAdmin && (
              <div className="flex justify-end border-t border-rule pt-3">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSavePreferences()}
                  className="rounded-btn bg-ink px-4 py-1.5 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                >
                  {saving ? t("保存中…", "Saving…") : t("保存偏好设置", "Save Preferences")}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Section 4: Recent Activity Log */}
      <div className="rounded-card border border-rule bg-surface">
        <button
          type="button"
          onClick={() => setShowHistorySection((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
        >
          <div className="flex items-center gap-1.5 text-body font-semibold text-ink">
            {showHistorySection ? (
              <ChevronDown className="h-4 w-4 text-ink-3" />
            ) : (
              <ChevronRight className="h-4 w-4 text-ink-3" />
            )}
            {t("最近工作记录", "Recent Assistant Activity")}
          </div>
          <span className="text-caption text-ink-3">
            {recentRuns.length > 0
              ? t(`${recentRuns.length} 条记录`, `${recentRuns.length} items`)
              : t("暂无记录", "None yet")}
          </span>
        </button>

        {showHistorySection && (
          <div className="border-t border-rule px-4 py-3.5">
            {recentRuns.length === 0 ? (
              <div className="rounded-btn border border-rule bg-paper px-3 py-4 text-center text-caption text-ink-3">
                {t(
                  "协作助手还没有运行记录。当文档更新、多人计划变动或点击上方立刻检查一次后，这里会记录每次判断结论。",
                  "No activity yet. Activity will appear here whenever docs update, plans change, or you run a check.",
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {recentRuns.map((run) => {
                  const outcomeMeta = formatOutcomeMeta(run.outcome, isZh);
                  const isExpanded = expandedRunId === run.id;
                  const totalTokens = run.promptTokens + run.completionTokens;
                  return (
                    <div
                      key={run.id}
                      className="rounded-btn border border-rule bg-paper px-3 py-2 text-caption"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-medium text-ink-2">
                            {formatScenarioName(run.scenario, isZh)}
                          </span>
                          <span className={`rounded-tag px-1.5 py-0.5 font-medium ${outcomeMeta.cls}`}>
                            {outcomeMeta.label}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-ink-3">
                          <span>{formatRelativeTime(run.createdAt)}</span>
                          <button
                            type="button"
                            onClick={() => setExpandedRunId(isExpanded ? null : run.id)}
                            className="text-ink-3 hover:text-ink"
                          >
                            {isExpanded ? t("收起详情", "Hide") : t("技术详情", "Details")}
                          </button>
                        </div>
                      </div>
                      <div className="mt-1 text-ink">{run.triggerSummary}</div>
                      {run.outcomeReason && (
                        <div className="mt-0.5 text-ink-3">{run.outcomeReason}</div>
                      )}
                      {isExpanded && (
                        <div className="mt-2 rounded-tag bg-surface px-2.5 py-1.5 font-mono text-ink-3">
                          {run.engine} · {run.steps.length} {t("步", "steps")} ·{" "}
                          {run.durationMs}ms
                          {totalTokens > 0 ? ` · ${totalTokens.toLocaleString()} tokens` : ""}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

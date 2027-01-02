import { createHash, randomUUID } from "node:crypto";
import {
  ALL_COORDINATOR_SCENARIOS,
  canViewNode,
  createDefaultCoordinatorSettings,
  isProjectAdmin,
  isWithinQuietHours,
  mergeVisibilityScopes,
  normalizeArtifactLogicalKey,
  normalizeProjectCollabPolicy,
  type CoordinationAssessment,
  type CoordinationAssessmentVerdict,
  type CoordinationTicket,
  type CoordinationTicketStatus,
  type CoordinatorCompatMode,
  type CoordinatorConflictKind,
  type CoordinatorEvidenceItem,
  type CoordinatorEvidenceSourceKind,
  type CoordinatorFallbackPolicy,
  type CoordinatorHealthMetrics,
  type CoordinatorJob,
  type CoordinatorMode,
  type CoordinatorOllamaDetectResult,
  type CoordinatorProposal,
  type CoordinatorProposalStatus,
  type CoordinatorQuietHours,
  type CoordinatorReusableLlmSource,
  type CoordinatorRun,
  type CoordinatorRunOutcome,
  type CoordinatorScenario,
  type CoordinatorSettings,
  type CoordinatorSourceTier,
  type CoordinatorStatusSummary,
  type CoordinatorVisibilityScope,
  type HandoffDriftRole,
  type Member,
  type NegotiationActionKind,
  type Project,
  type ProjectGroup,
  type SteeringDirective,
  type StructuredContractSpec,
  type ThreadItem,
} from "../../../../packages/protocol/src/index.ts";
import { runBoundedCoordinatorAgentLoop } from "../coordinator/agent-loop.ts";
import { dispatchProjectChatBots } from "../chatBots.ts";
import { buildTaskChainDossier } from "../coordinator/chain-dossier.ts";
import { CoordinatorSecretCipher, maskApiKeyHint } from "../coordinator/crypto.ts";
import {
  buildInPlaceProposalEnrichment,
  evaluateNegotiationRound,
  normalizeStructuredContract,
} from "../coordinator/federated-aggregator.ts";
import {
  normalizeOpenAiBaseUrl,
  testCoordinatorLlmConnection,
  validateCoordinatorLlmBaseUrl,
  type LlmEndpointConfig,
} from "../coordinator/llm-adapter.ts";
import {
  validateCoordinatorProposalDraft,
  type CandidateProposalDraft,
} from "../coordinator/post-validator.ts";
import { wrapUntrustedWorkspaceData } from "../coordinator/prompts.ts";
import {
  evaluateBlockerCascadePatrol,
  evaluateHandoffDriftWakeup,
  evaluateHandoffDriftWakeups,
  evaluatePlanAlignmentWakeup,
} from "../coordinator/rules-engine.ts";
import { createCoordinatorSandboxExecutor } from "../coordinator/sandbox-tools.ts";
import type { RealtimeHub, RealtimeMessage } from "../realtime.ts";
import type { RossyService } from "../service.ts";
import type { RossyStore, StoredCoordinatorSettings, StoredWorkNode } from "../store.ts";
import type { AgentAuthContext } from "./types.ts";

export interface CoordinatorServiceOptions {
  /** Override debounce delay (ms) for deterministic fast tests; defaults to 20s/30s/60s by scenario. */
  debounceMsOverride?: number;
  /** Override federated agent wait timeout (ms) for deterministic fast tests. */
  federatedTimeoutMsOverride?: number;
  /** Disable automatic 30-min patrol timer in tests if desired. */
  disablePeriodicPatrol?: boolean;
  /** Optional custom fetch implementation for unit/eval tests. */
  fetchImpl?: typeof fetch;
  /** Optional explicit secret key for encrypting BYOK keys. */
  secretEncryptionKey?: string;
  /** Allow private/loopback LLM endpoints (e.g. local Ollama). */
  allowPrivateLlmHosts?: boolean;
  /** Optional server-level trial LLM pool (reserved for public beta workspaces). */
  trialLlm?: {
    apiKey: string;
    apiBaseUrl: string;
    model: string;
    dailyTokenLimit: number;
  };
}

const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PATROL_INTERVAL_MS = 30 * 60 * 1000;
const MANUAL_TRIGGER_COOLDOWN_MS = 30_000;

function startOfUtcDayIso(now: Date = new Date()): string {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
  ).toISOString();
}

export class CoordinatorService {
  private readonly host: RossyService;
  private readonly cipher: CoordinatorSecretCipher;
  private readonly debounceMsOverride: number | undefined;
  private readonly federatedTimeoutMsOverride: number | undefined;
  private readonly disablePeriodicPatrol: boolean;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly allowPrivateLlmHosts: boolean;
  private readonly trialLlm:
    | { apiKey: string; apiBaseUrl: string; model: string; dailyTokenLimit: number }
    | undefined;

  private unsubscribeBroadcast: (() => void) | undefined;
  private patrolTimer: ReturnType<typeof setInterval> | undefined;
  private readonly jobTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly ticketTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly activeJobPromises = new Set<Promise<unknown>>();
  private readonly sessionPlanHashes = new Map<string, string>();
  private readonly manualTriggerByProject = new Map<string, number>();

  constructor(host: RossyService, options: CoordinatorServiceOptions = {}) {
    this.host = host;
    this.cipher = new CoordinatorSecretCipher({
      dbDir: host.store.dbDir,
      ...(options.secretEncryptionKey ? { envSecret: options.secretEncryptionKey } : {}),
    });
    this.debounceMsOverride = options.debounceMsOverride;
    this.federatedTimeoutMsOverride = options.federatedTimeoutMsOverride;
    this.disablePeriodicPatrol = Boolean(options.disablePeriodicPatrol);
    this.fetchImpl = options.fetchImpl;

    const envAllowPrivate = process.env.ROSSY_COORDINATOR_ALLOW_PRIVATE_LLM_HOSTS;
    this.allowPrivateLlmHosts =
      options.allowPrivateLlmHosts ??
      (envAllowPrivate !== undefined
        ? envAllowPrivate === "1" || envAllowPrivate.toLowerCase() === "true"
        : !host.publicSignupEnabled);

    if (options.trialLlm?.apiKey.trim()) {
      this.trialLlm = {
        apiKey: options.trialLlm.apiKey.trim(),
        apiBaseUrl: normalizeOpenAiBaseUrl(options.trialLlm.apiBaseUrl || "https://api.openai.com/v1"),
        model: options.trialLlm.model.trim() || "gpt-4o-mini",
        dailyTokenLimit: Math.max(1000, options.trialLlm.dailyTokenLimit || 10_000),
      };
    } else {
      const envTrialKey = (process.env.ROSSY_COORDINATOR_TRIAL_API_KEY ?? "").trim();
      if (envTrialKey) {
        const envTrialLimit = Number(process.env.ROSSY_COORDINATOR_TRIAL_DAILY_TOKENS ?? 10_000);
        this.trialLlm = {
          apiKey: envTrialKey,
          apiBaseUrl: normalizeOpenAiBaseUrl(
            process.env.ROSSY_COORDINATOR_TRIAL_BASE_URL ?? "https://api.openai.com/v1",
          ),
          model: (process.env.ROSSY_COORDINATOR_TRIAL_MODEL ?? "gpt-4o-mini").trim() || "gpt-4o-mini",
          dailyTokenLimit: Number.isFinite(envTrialLimit) && envTrialLimit >= 1000 ? Math.floor(envTrialLimit) : 10_000,
        };
      }
    }
  }

  private get store(): RossyStore {
    return this.host.store;
  }

  private get realtime(): RealtimeHub {
    return this.host.realtime;
  }

  isTrialAvailable(): boolean {
    return Boolean(this.trialLlm);
  }

  start(): void {
    this.unsubscribeBroadcast?.();
    this.unsubscribeBroadcast = this.realtime.onBroadcast((msg) => {
      this.handleBroadcastEvent(msg);
    });
    this.recoverPendingJobs();
    if (!this.disablePeriodicPatrol) {
      this.patrolTimer = setInterval(() => {
        this.runPeriodicPatrolTick();
      }, PATROL_INTERVAL_MS);
      this.patrolTimer.unref?.();
    }
  }

  dispose(): void {
    this.unsubscribeBroadcast?.();
    this.unsubscribeBroadcast = undefined;
    if (this.patrolTimer) {
      clearInterval(this.patrolTimer);
      this.patrolTimer = undefined;
    }
    for (const t of this.jobTimers.values()) {
      clearTimeout(t);
    }
    this.jobTimers.clear();
    for (const t of this.ticketTimers.values()) {
      clearTimeout(t);
    }
    this.ticketTimers.clear();
  }

  /** Wait until all currently executing background coordinator jobs settle (useful for tests). */
  async waitForIdle(): Promise<void> {
    while (this.activeJobPromises.size > 0) {
      await Promise.allSettled(Array.from(this.activeJobPromises));
    }
  }

  getRuntimeFlags(): { allowPrivateLlmHosts: boolean; trialLlmAvailable: boolean } {
    return {
      allowPrivateLlmHosts: this.allowPrivateLlmHosts,
      trialLlmAvailable: Boolean(this.trialLlm),
    };
  }

  // =========================================================================
  // 1. Settings & Connection Test
  // =========================================================================

  private loadOrDefaultStoredSettings(project: Project): StoredCoordinatorSettings {
    const existing = this.store.getCoordinatorSettings(project.id);
    if (existing) return existing;
    const wsId = project.workspaceId ?? "ws_default";
    const def = createDefaultCoordinatorSettings(project.id, wsId);
    return {
      projectId: def.projectId,
      workspaceId: def.workspaceId,
      enabled: def.enabled,
      mode: def.mode,
      fallbackPolicy: def.fallbackPolicy,
      federatedTimeoutSeconds: def.federatedTimeoutSeconds,
      maxNegotiationRounds: def.maxNegotiationRounds ?? 2,
      allowMemberAgentReview: def.allowMemberAgentReview ?? true,
      llmProvider: def.llmProvider,
      apiBaseUrl: def.apiBaseUrl,
      model: def.model,
      compatMode: def.compatMode,
      encryptedApiKey: "",
      apiKeyHint: "",
      enabledScenarios: def.enabledScenarios,
      dailyTokenLimit: def.dailyTokenLimit,
      maxProactiveCardsPerDay: def.maxProactiveCardsPerDay,
      quietHours: def.quietHours,
      updatedByMemberId: "",
      updatedAt: def.updatedAt,
    };
  }

  private listReusableLlmSources(
    currentProject: Project,
    actor: Member | undefined,
  ): CoordinatorReusableLlmSource[] {
    if (!actor || !isProjectAdmin(currentProject, actor)) return [];
    const currentWsId = currentProject.workspaceId ?? "ws_default";
    const projects = this.store.listProjects({ includeArchived: false });
    const sources: CoordinatorReusableLlmSource[] = [];
    for (const proj of projects) {
      if (proj.id === currentProject.id) continue;
      if ((proj.workspaceId ?? "ws_default") !== currentWsId) continue;
      if (!isProjectAdmin(proj, actor)) continue;
      const st = this.store.getCoordinatorSettings(proj.id);
      if (!st || !st.apiBaseUrl || !st.model) continue;
      if (!st.encryptedApiKey && st.llmProvider !== "ollama") continue;
      sources.push({
        projectId: proj.id,
        projectName: proj.name,
        llmProvider: st.llmProvider || "openai_compatible",
        model: st.model,
        apiKeyHint: st.apiKeyHint,
      });
    }
    return sources;
  }

  private toPublicSettings(
    stored: StoredCoordinatorSettings,
    canSeeFullEndpoint: boolean,
    reusableLlmSources?: CoordinatorReusableLlmSource[],
  ): CoordinatorSettings {
    let displayUrl = stored.apiBaseUrl;
    if (!canSeeFullEndpoint && displayUrl) {
      try {
        const u = new URL(displayUrl);
        displayUrl = `${u.origin}/••••`;
      } catch {
        displayUrl = "已配置（仅管理员可见）";
      }
    }
    return {
      projectId: stored.projectId,
      workspaceId: stored.workspaceId,
      enabled: stored.enabled,
      mode: stored.mode,
      fallbackPolicy: stored.fallbackPolicy,
      federatedTimeoutSeconds: stored.federatedTimeoutSeconds,
      maxNegotiationRounds: stored.maxNegotiationRounds,
      allowMemberAgentReview: stored.allowMemberAgentReview,
      llmProvider: stored.llmProvider,
      apiBaseUrl: displayUrl,
      model: stored.model,
      compatMode: stored.compatMode,
      hasApiKey: Boolean(stored.encryptedApiKey),
      apiKeyHint: stored.apiKeyHint,
      enabledScenarios: stored.enabledScenarios,
      dailyTokenLimit: stored.dailyTokenLimit,
      maxProactiveCardsPerDay: stored.maxProactiveCardsPerDay,
      quietHours: stored.quietHours,
      trialAvailable: Boolean(this.trialLlm),
      ...(this.trialLlm ? { trialDailyTokenLimit: this.trialLlm.dailyTokenLimit } : {}),
      allowPrivateLlmHosts: this.allowPrivateLlmHosts,
      ...(reusableLlmSources ? { reusableLlmSources } : {}),
      updatedByMemberId: stored.updatedByMemberId,
      updatedAt: stored.updatedAt,
    };
  }

  getSettings(auth: AgentAuthContext, projectId: string): CoordinatorSettings {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    const isAdmin = Boolean(actor && isProjectAdmin(project, actor));
    const stored = this.loadOrDefaultStoredSettings(project);
    const reusable = isAdmin ? this.listReusableLlmSources(project, actor) : undefined;
    return this.toPublicSettings(stored, isAdmin, reusable);
  }

  updateSettings(
    auth: AgentAuthContext,
    projectId: string,
    input: {
      enabled?: boolean;
      mode?: CoordinatorMode;
      fallbackPolicy?: CoordinatorFallbackPolicy;
      federatedTimeoutSeconds?: number;
      maxNegotiationRounds?: number;
      allowMemberAgentReview?: boolean;
      llmProvider?: string;
      apiBaseUrl?: string;
      model?: string;
      compatMode?: CoordinatorCompatMode;
      apiKey?: string;
      clearApiKey?: boolean;
      copyLlmFromProjectId?: string;
      enabledScenarios?: CoordinatorScenario[];
      dailyTokenLimit?: number;
      maxProactiveCardsPerDay?: number;
      quietHours?: Partial<CoordinatorQuietHours>;
    },
  ): CoordinatorSettings {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可配置协作助手", 403);
    }

    const current = this.loadOrDefaultStoredSettings(project);

    let copiedSource: StoredCoordinatorSettings | null = null;
    if (typeof input.copyLlmFromProjectId === "string" && input.copyLlmFromProjectId.trim()) {
      const sourceId = input.copyLlmFromProjectId.trim();
      if (sourceId === project.id) {
        throw this.host.access.httpError("不能从当前项目自身复制配置", 400);
      }
      const sourceProject = this.store.getProject(sourceId);
      if (
        !sourceProject ||
        (sourceProject.workspaceId ?? "ws_default") !== (project.workspaceId ?? "ws_default")
      ) {
        throw this.host.access.httpError("找不到同工作空间的源项目", 404);
      }
      if (!isProjectAdmin(sourceProject, actor)) {
        throw this.host.access.httpError("仅源项目的管理员可以沿用其 AI 模型配置", 403);
      }
      const sourceSettings = this.store.getCoordinatorSettings(sourceProject.id);
      if (!sourceSettings || !sourceSettings.apiBaseUrl || !sourceSettings.model) {
        throw this.host.access.httpError("源项目尚未配置可用的 AI 模型", 400);
      }
      copiedSource = sourceSettings;
    }

    const nextMode: CoordinatorMode =
      input.mode === "federated_agents" ||
      input.mode === "byok_llm" ||
      input.mode === "trial_llm" ||
      input.mode === "rules_only"
        ? input.mode
        : copiedSource
          ? "byok_llm"
          : current.mode;

    const nextFallbackPolicy: CoordinatorFallbackPolicy =
      input.fallbackPolicy === "rules_only" || input.fallbackPolicy === "cloud_then_rules"
        ? input.fallbackPolicy
        : current.fallbackPolicy;

    const nextFederatedTimeoutSeconds =
      input.federatedTimeoutSeconds !== undefined
        ? Math.max(5, Math.min(900, Math.round(Number(input.federatedTimeoutSeconds) || 120)))
        : current.federatedTimeoutSeconds;

    const nextMaxNegotiationRounds =
      input.maxNegotiationRounds !== undefined
        ? Math.max(1, Math.min(3, Math.round(Number(input.maxNegotiationRounds) || 2)))
        : current.maxNegotiationRounds;

    if (nextMode === "trial_llm" && !this.trialLlm) {
      throw this.host.access.httpError("当前服务端未开启免费体验模式，请选择基础规则模式或接入 AI 模型", 400);
    }

    const nextBaseUrl =
      input.apiBaseUrl !== undefined
        ? normalizeOpenAiBaseUrl(input.apiBaseUrl)
        : copiedSource
          ? copiedSource.apiBaseUrl
          : current.apiBaseUrl;
    const nextModel =
      input.model !== undefined
        ? input.model.trim().slice(0, 120)
        : copiedSource
          ? copiedSource.model
          : current.model;

    if (nextBaseUrl) {
      const urlErr = validateCoordinatorLlmBaseUrl(nextBaseUrl, this.allowPrivateLlmHosts);
      if (urlErr) {
        throw this.host.access.httpError(urlErr, 400);
      }
    }

    let nextEncryptedKey = copiedSource ? copiedSource.encryptedApiKey : current.encryptedApiKey;
    let nextKeyHint = copiedSource ? copiedSource.apiKeyHint : current.apiKeyHint;
    if (input.clearApiKey) {
      nextEncryptedKey = "";
      nextKeyHint = "";
    } else if (typeof input.apiKey === "string" && input.apiKey.trim()) {
      const cleanKey = input.apiKey.trim();
      nextEncryptedKey = this.cipher.encrypt(cleanKey);
      nextKeyHint = maskApiKeyHint(cleanKey);
    }

    if (nextMode === "byok_llm" && (!nextBaseUrl || !nextModel)) {
      throw this.host.access.httpError("开启 AI 深度理解前，请先选择服务商或填写模型信息", 400);
    }

    const nextCompat: CoordinatorCompatMode =
      input.compatMode === "tool_calls" || input.compatMode === "json_react" || input.compatMode === "auto"
        ? input.compatMode
        : copiedSource
          ? copiedSource.compatMode
          : current.compatMode;

    const nextScenarios = Array.isArray(input.enabledScenarios)
      ? Array.from(
          new Set(
            input.enabledScenarios.filter((s): s is CoordinatorScenario =>
              ALL_COORDINATOR_SCENARIOS.includes(s),
            ),
          ),
        )
      : current.enabledScenarios;

    const nextDailyTokens =
      input.dailyTokenLimit !== undefined
        ? Math.max(2000, Math.min(5_000_000, Math.round(Number(input.dailyTokenLimit) || 100_000)))
        : current.dailyTokenLimit;

    const nextMaxCards =
      input.maxProactiveCardsPerDay !== undefined
        ? Math.max(1, Math.min(30, Math.round(Number(input.maxProactiveCardsPerDay) || 5)))
        : current.maxProactiveCardsPerDay;

    const nextQuiet: CoordinatorQuietHours = {
      enabled:
        input.quietHours?.enabled !== undefined
          ? Boolean(input.quietHours.enabled)
          : current.quietHours.enabled,
      start:
        typeof input.quietHours?.start === "string" && /^\d{1,2}:\d{2}$/.test(input.quietHours.start.trim())
          ? input.quietHours.start.trim()
          : current.quietHours.start,
      end:
        typeof input.quietHours?.end === "string" && /^\d{1,2}:\d{2}$/.test(input.quietHours.end.trim())
          ? input.quietHours.end.trim()
          : current.quietHours.end,
      timezone:
        typeof input.quietHours?.timezone === "string" && input.quietHours.timezone.trim()
          ? input.quietHours.timezone.trim().slice(0, 64)
          : current.quietHours.timezone,
    };

    const updated: StoredCoordinatorSettings = {
      ...current,
      workspaceId: project.workspaceId ?? current.workspaceId,
      enabled: input.enabled !== undefined ? Boolean(input.enabled) : current.enabled,
      mode: nextMode,
      fallbackPolicy: nextFallbackPolicy,
      federatedTimeoutSeconds: nextFederatedTimeoutSeconds,
      maxNegotiationRounds: nextMaxNegotiationRounds,
      allowMemberAgentReview:
        typeof input.allowMemberAgentReview === "boolean"
          ? input.allowMemberAgentReview
          : current.allowMemberAgentReview,
      llmProvider:
        typeof input.llmProvider === "string" && input.llmProvider.trim()
          ? input.llmProvider.trim().slice(0, 40)
          : copiedSource
            ? copiedSource.llmProvider
            : current.llmProvider,
      apiBaseUrl: nextBaseUrl,
      model: nextModel,
      compatMode: nextCompat,
      encryptedApiKey: nextEncryptedKey,
      apiKeyHint: nextKeyHint,
      enabledScenarios: nextScenarios,
      dailyTokenLimit: nextDailyTokens,
      maxProactiveCardsPerDay: nextMaxCards,
      quietHours: nextQuiet,
      updatedByMemberId: auth.memberId,
      updatedAt: new Date().toISOString(),
    };

    this.store.upsertCoordinatorSettings(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: updated.workspaceId,
      projectId: project.id,
      data: { reason: "coordinator.settings_updated" },
    });
    return this.toPublicSettings(updated, true, this.listReusableLlmSources(project, actor));
  }

  async testConnection(
    auth: AgentAuthContext,
    projectId: string,
    override?: {
      apiBaseUrl?: string;
      model?: string;
      apiKey?: string;
      compatMode?: CoordinatorCompatMode;
    },
  ): Promise<{
    ok: boolean;
    latencyMs: number;
    supportsToolCalls: boolean;
    resolvedCompatMode: "tool_calls" | "json_react";
    error?: string;
  }> {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员可测试协调员模型连接", 403);
    }

    const stored = this.loadOrDefaultStoredSettings(project);
    const apiBaseUrl = normalizeOpenAiBaseUrl(override?.apiBaseUrl ?? stored.apiBaseUrl);
    const model = (override?.model ?? stored.model).trim();
    const compatMode = override?.compatMode ?? stored.compatMode;
    let apiKey = (override?.apiKey ?? "").trim();
    if (!apiKey && stored.encryptedApiKey) {
      try {
        apiKey = this.cipher.decrypt(stored.encryptedApiKey);
      } catch {
        return {
          ok: false,
          latencyMs: 0,
          supportsToolCalls: false,
          resolvedCompatMode: "json_react",
          error: "已保存的密钥无法解密（请检查 ROSSY_SECRET_ENCRYPTION_KEY 或重新填写 API Key）",
        };
      }
    }

    return testCoordinatorLlmConnection({
      endpoint: { apiBaseUrl, model, apiKey, compatMode },
      allowPrivateHosts: this.allowPrivateLlmHosts,
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
    });
  }

  /**
   * Exchange an OpenRouter OAuth PKCE authorization code for a user-owned API key
   * entirely on the server side so the raw key never touches browser storage or JS memory.
   */
  async exchangeOpenRouterPkce(
    auth: AgentAuthContext,
    projectId: string,
    input: {
      code: string;
      codeVerifier: string;
      model?: string;
      enabled?: boolean;
      mode?: CoordinatorMode;
    },
  ): Promise<{ settings: CoordinatorSettings; keyHint: string }> {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员可完成一键授权连接", 403);
    }

    const cleanCode = (input.code ?? "").trim();
    const cleanVerifier = (input.codeVerifier ?? "").trim();
    if (!cleanCode || !cleanVerifier) {
      throw this.host.access.httpError("缺少 OpenRouter 授权码或安全校验码，请重新发起连接", 400);
    }

    const fetchFn = this.fetchImpl ?? globalThis.fetch;
    let res: Response;
    try {
      res = await fetchFn("https://openrouter.ai/api/v1/auth/keys", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          code: cleanCode,
          code_verifier: cleanVerifier,
          code_challenge_method: "S256",
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw this.host.access.httpError(`无法连接 OpenRouter 授权服务（${msg}），请检查网络后重试`, 502);
    }

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw this.host.access.httpError(
        `OpenRouter 授权换取密钥失败（HTTP ${res.status}）${errBody ? `：${errBody.slice(0, 140)}` : "，授权码可能已过期，请重新点击一键连接"}`,
        502,
      );
    }

    const data = (await res.json().catch(() => null)) as { key?: unknown } | null;
    const rawKey = typeof data?.key === "string" ? data.key.trim() : "";
    if (!rawKey) {
      throw this.host.access.httpError("OpenRouter 未返回有效密钥，请重新授权", 502);
    }

    const current = this.loadOrDefaultStoredSettings(project);
    const chosenModel =
      typeof input.model === "string" && input.model.trim()
        ? input.model.trim().slice(0, 120)
        : current.llmProvider === "openrouter" && current.model
          ? current.model
          : "openai/gpt-4o-mini";
    const keyHint = maskApiKeyHint(rawKey);
    const updated: StoredCoordinatorSettings = {
      ...current,
      workspaceId: project.workspaceId ?? current.workspaceId,
      enabled: input.enabled !== undefined ? Boolean(input.enabled) : true,
      mode: input.mode === "federated_agents" ? "federated_agents" : "byok_llm",
      llmProvider: "openrouter",
      apiBaseUrl: "https://openrouter.ai/api/v1",
      model: chosenModel,
      compatMode: "auto",
      encryptedApiKey: this.cipher.encrypt(rawKey),
      apiKeyHint: keyHint,
      updatedByMemberId: auth.memberId,
      updatedAt: new Date().toISOString(),
    };

    this.store.upsertCoordinatorSettings(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: updated.workspaceId,
      projectId: project.id,
      data: { reason: "coordinator.settings_updated" },
    });
    return {
      settings: this.toPublicSettings(updated, true, this.listReusableLlmSources(project, actor)),
      keyHint,
    };
  }

  /**
   * Detect a locally running Ollama daemon (only when private LLM hosts are permitted).
   */
  async detectLocalOllama(
    auth: AgentAuthContext,
    projectId: string,
  ): Promise<CoordinatorOllamaDetectResult> {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员可检测本机模型", 403);
    }

    const baseUrl = "http://127.0.0.1:11434/v1";
    if (!this.allowPrivateLlmHosts) {
      return { available: false, baseUrl, models: [], reason: "cloud_hosted" };
    }

    const fetchFn = this.fetchImpl ?? globalThis.fetch;
    try {
      const res = await fetchFn("http://127.0.0.1:11434/api/tags", {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) {
        return { available: false, baseUrl, models: [], reason: "unreachable" };
      }
      const data = (await res.json().catch(() => null)) as {
        models?: Array<{ name?: string; model?: string }>;
      } | null;
      const rawNames = (data?.models ?? [])
        .map((m) => (m.name ?? m.model ?? "").trim())
        .filter((name) => Boolean(name) && !/embed|bge-|mxbai|all-minilm/i.test(name));
      const unique = Array.from(new Set(rawNames));
      const priorityScore = (name: string) => {
        const lower = name.toLowerCase();
        if (lower.startsWith("qwen2.5") || lower.startsWith("qwen3")) return 0;
        if (lower.startsWith("deepseek")) return 1;
        if (lower.startsWith("llama3")) return 2;
        if (lower.startsWith("gemma")) return 3;
        if (lower.startsWith("mistral")) return 4;
        return 10;
      };
      unique.sort((a, b) => priorityScore(a) - priorityScore(b) || a.localeCompare(b));
      if (unique.length === 0) {
        return { available: false, baseUrl, models: [], reason: "no_models" };
      }
      return { available: true, baseUrl, models: unique.slice(0, 12), reason: "ok" };
    } catch {
      return { available: false, baseUrl, models: [], reason: "unreachable" };
    }
  }

  // =========================================================================
  // 2. Event Ingestion, Durable Debounced Scheduling & Recovery
  // =========================================================================

  private debounceDelayFor(scenario: CoordinatorScenario): number {
    if (this.debounceMsOverride !== undefined) {
      return Math.max(0, this.debounceMsOverride);
    }
    if (scenario === "handoff_drift") return 20_000;
    if (scenario === "plan_alignment") return 30_000;
    return 60_000;
  }

  private handleBroadcastEvent(msg: RealtimeMessage): void {
    const projectId = msg.projectId;
    if (!projectId) return;

    // 1) Artifact v2+ published -> handoff_drift
    if (msg.event === "snapshot.changed" && msg.data.reason === "artifact.added") {
      const nodeId = typeof msg.data.nodeId === "string" ? msg.data.nodeId : "";
      const artifactId = typeof msg.data.artifactId === "string" ? msg.data.artifactId : "";
      if (!nodeId || !artifactId) return;
      const node = this.store.getNode(nodeId);
      const art = node?.artifactRefs.find((a) => a.id === artifactId);
      if (!node || !art || (art.version ?? 1) < 2) return;
      const logicalKey = normalizeArtifactLogicalKey(art.logicalKey, art.title);
      this.scheduleDebouncedJob({
        projectId,
        scenario: "handoff_drift",
        dedupeKey: `handoff_drift:${projectId}:${nodeId}:${logicalKey}`,
        triggerEvent: "artifact.added",
        payload: { sourceNodeId: nodeId, artifactId },
      });
      return;
    }

    // 1b) Publisher confirmed unknown impact scope -> re-evaluate active review branches for session_steering (R8)
    if (msg.event === "snapshot.changed" && msg.data.reason === "delivery.scope_confirmed") {
      const nodeId = typeof msg.data.nodeId === "string" ? msg.data.nodeId : "";
      const artifactId = typeof msg.data.artifactId === "string" ? msg.data.artifactId : "";
      if (!nodeId || !artifactId) return;
      const node = this.store.getNode(nodeId);
      const art = node?.artifactRefs.find((a) => a.id === artifactId);
      if (!node || !art || (art.version ?? 1) < 2) return;
      const logicalKey = normalizeArtifactLogicalKey(art.logicalKey, art.title);
      this.scheduleDebouncedJob({
        projectId,
        scenario: "handoff_drift",
        dedupeKey: `handoff_drift_steer:${projectId}:${nodeId}:${logicalKey}`,
        triggerEvent: "delivery.scope_confirmed",
        payload: { sourceNodeId: nodeId, artifactId, roleFilter: "session_steering" },
      });
      return;
    }

    // 2) AgentSession updated with new plan/plannedFiles -> plan_alignment
    if (msg.event === "agent_session.updated") {
      const nodeId = typeof msg.data.nodeId === "string" ? msg.data.nodeId : "";
      const sessionId = typeof msg.data.sessionId === "string" ? msg.data.sessionId : "";
      if (!nodeId || !sessionId) return;
      const session = this.store.getAgentSession(sessionId);
      if (!session) return;
      const hasPlanOrFiles =
        Boolean(session.planSummary?.trim()) || session.plannedFiles.length > 0;
      if (!hasPlanOrFiles) return;
      const planHash = createHash("sha256")
        .update(`${session.planSummary ?? ""}||${session.plannedFiles.join(",")}`)
        .digest("hex")
        .slice(0, 16);
      if (this.sessionPlanHashes.get(session.id) === planHash) return;
      this.sessionPlanHashes.set(session.id, planHash);
      this.scheduleDebouncedJob({
        projectId,
        scenario: "plan_alignment",
        dedupeKey: `plan_alignment:${projectId}:${nodeId}`,
        triggerEvent: "agent_session.updated",
        payload: { triggerNodeId: nodeId, triggerMemberId: session.memberId },
      });
      return;
    }

    // 3) Advisory FileLease reserved -> plan_alignment
    if (msg.event === "file_lease.updated" && msg.data.action === "reserved") {
      const nodeId = typeof msg.data.nodeId === "string" ? msg.data.nodeId : "";
      const holderMemberId =
        typeof msg.data.holderMemberId === "string" ? msg.data.holderMemberId : undefined;
      if (!nodeId) return;
      this.scheduleDebouncedJob({
        projectId,
        scenario: "plan_alignment",
        dedupeKey: `plan_alignment:${projectId}:${nodeId}`,
        triggerEvent: "file_lease.reserved",
        payload: {
          triggerNodeId: nodeId,
          ...(holderMemberId ? { triggerMemberId: holderMemberId } : {}),
        },
      });
      return;
    }

    // 4) GitHub PR synced with failing CI / merge conflict -> blocker_cascade
    if (msg.event === "github.pr_synced") {
      this.scheduleDebouncedJob({
        projectId,
        scenario: "blocker_cascade",
        dedupeKey: `blocker_cascade:${projectId}`,
        triggerEvent: "github.pr_synced",
        payload: { manual: false },
      });
    }
  }

  scheduleDebouncedJob(input: {
    projectId: string;
    scenario: CoordinatorScenario;
    dedupeKey: string;
    triggerEvent: string;
    payload: Record<string, unknown>;
    delayMs?: number;
  }): CoordinatorJob | null {
    const project = this.store.getProject(input.projectId);
    if (!project || project.archivedAt) return null;
    const settings = this.loadOrDefaultStoredSettings(project);
    if (!settings.enabled || !settings.enabledScenarios.includes(input.scenario)) {
      return null;
    }

    const delayMs = input.delayMs ?? this.debounceDelayFor(input.scenario);
    const now = new Date();
    const runAt = new Date(now.getTime() + delayMs).toISOString();
    const existing = this.store.findPendingCoordinatorJobByDedupeKey(
      project.id,
      input.dedupeKey,
    );

    const job: CoordinatorJob = existing
      ? {
          ...existing,
          triggerEvent: input.triggerEvent,
          payload: input.payload,
          runAt,
          updatedAt: now.toISOString(),
        }
      : {
          id: `cjob_${randomUUID().slice(0, 10)}`,
          workspaceId: project.workspaceId ?? "ws_default",
          projectId: project.id,
          scenario: input.scenario,
          dedupeKey: input.dedupeKey,
          triggerEvent: input.triggerEvent,
          payload: input.payload,
          runAt,
          status: "pending",
          attempts: 0,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        };

    this.store.upsertCoordinatorJob(job);
    this.armJobTimer(job);
    return job;
  }

  private armJobTimer(job: CoordinatorJob): void {
    const oldTimer = this.jobTimers.get(job.id);
    if (oldTimer) {
      clearTimeout(oldTimer);
    }
    const delayMs = Math.max(0, Date.parse(job.runAt) - Date.now());
    const timer = setTimeout(() => {
      this.jobTimers.delete(job.id);
      const p = this.executeJob(job.id).catch(() => {
        // errors are recorded inside coordinator_jobs & coordinator_runs
      });
      this.activeJobPromises.add(p);
      void p.finally(() => {
        this.activeJobPromises.delete(p);
      });
    }, delayMs);
    timer.unref?.();
    this.jobTimers.set(job.id, timer);
  }

  recoverPendingJobs(): number {
    this.store.expireStaleCoordinatorProposals(new Date().toISOString());
    const pending = this.store.listPendingCoordinatorJobs(200);
    for (const job of pending) {
      if (job.status === "running") {
        // Recover interrupted job from previous crash/restart
        this.store.updateCoordinatorJobStatus(job.id, "pending");
      }
      this.armJobTimer(job);
    }
    const openTickets = this.store.listOpenCoordinationTicketsForRecovery(200);
    for (const ticket of openTickets) {
      this.armTicketDeadlineTimer(ticket);
    }
    return pending.length + openTickets.length;
  }

  private runPeriodicPatrolTick(): void {
    const nowIso = new Date().toISOString();
    this.store.expireStaleCoordinatorProposals(nowIso);
    const projects = this.store.listProjects({ includeArchived: false });
    for (const project of projects) {
      const settings = this.loadOrDefaultStoredSettings(project);
      if (!settings.enabled || !settings.enabledScenarios.includes("blocker_cascade")) {
        continue;
      }
      if (isWithinQuietHours(settings.quietHours)) {
        continue;
      }
      this.scheduleDebouncedJob({
        projectId: project.id,
        scenario: "blocker_cascade",
        dedupeKey: `blocker_cascade:${project.id}`,
        triggerEvent: "periodic_patrol",
        payload: { manual: false },
        delayMs: 1_000,
      });
    }
  }

  // =========================================================================
  // 3. Job Execution: Layer 0 Gate -> Bounded Agent Loop -> Post-Validator
  // =========================================================================

  private resolveLlmRuntime(
    settings: StoredCoordinatorSettings,
    todayProjectTokens: number,
    options: { forFederatedFallback?: boolean } = {},
  ): {
    endpoint?: LlmEndpointConfig;
    engineLabel: string;
    sourceTier: CoordinatorSourceTier;
    fallbackReason?: string;
  } {
    if (options.forFederatedFallback && settings.fallbackPolicy === "rules_only") {
      return {
        engineLabel: "rules_fallback",
        sourceTier: "rules",
        fallbackReason: "成员个人 Agent 响应超时，按项目策略已自动降级为基础规则引擎",
      };
    }

    if (!options.forFederatedFallback && settings.mode === "rules_only") {
      return { engineLabel: "rules", sourceTier: "rules" };
    }

    const tryTrial = (): {
      endpoint?: LlmEndpointConfig;
      engineLabel: string;
      sourceTier: CoordinatorSourceTier;
      fallbackReason?: string;
    } => {
      if (!this.trialLlm) {
        return {
          engineLabel: "rules_fallback",
          sourceTier: "rules",
          fallbackReason: "服务端未启用体验模型池，已自动降级为规则引擎",
        };
      }
      const wsTrialUsed = this.store.sumWorkspaceTrialTokensSince(
        settings.workspaceId,
        startOfUtcDayIso(),
      );
      if (wsTrialUsed >= this.trialLlm.dailyTokenLimit) {
        return {
          engineLabel: "rules_fallback",
          sourceTier: "rules",
          fallbackReason: `工作空间今日体验模型额度已用尽（${wsTrialUsed}/${this.trialLlm.dailyTokenLimit} tokens），已自动降级为规则引擎`,
        };
      }
      return {
        endpoint: {
          apiBaseUrl: this.trialLlm.apiBaseUrl,
          apiKey: this.trialLlm.apiKey,
          model: this.trialLlm.model,
          compatMode: "auto",
        },
        engineLabel: `trial:${this.trialLlm.model}`,
        sourceTier: "trial_llm",
      };
    };

    if (!options.forFederatedFallback && settings.mode === "trial_llm") {
      return tryTrial();
    }

    // BYOK mode (or L3 on-call cloud fallback in federated_agents mode)
    const hasByokEndpoint = Boolean(settings.apiBaseUrl && settings.model);
    if (!hasByokEndpoint) {
      if (options.forFederatedFallback && this.trialLlm) {
        return tryTrial();
      }
      return {
        engineLabel: "rules_fallback",
        sourceTier: "rules",
        fallbackReason: options.forFederatedFallback
          ? "成员个人 Agent 响应超时且未配置云端值班模型，已自动降级为基础规则引擎"
          : "BYOK 模型端点或模型名未填写完整，已降级为规则引擎",
      };
    }
    if (todayProjectTokens >= settings.dailyTokenLimit) {
      return {
        engineLabel: "rules_fallback",
        sourceTier: "rules",
        fallbackReason: `项目今日 Token 预算已达上限（${todayProjectTokens}/${settings.dailyTokenLimit}），已自动熔断并降级为规则引擎`,
      };
    }
    const urlErr = validateCoordinatorLlmBaseUrl(
      settings.apiBaseUrl,
      this.allowPrivateLlmHosts,
    );
    if (urlErr) {
      return {
        engineLabel: "rules_fallback",
        sourceTier: "rules",
        fallbackReason: urlErr,
      };
    }
    let apiKey = "";
    if (settings.encryptedApiKey) {
      try {
        apiKey = this.cipher.decrypt(settings.encryptedApiKey);
      } catch {
        return {
          engineLabel: "rules_fallback",
          sourceTier: "rules",
          fallbackReason: "BYOK 密钥解密失败，已降级为规则引擎",
        };
      }
    }
    return {
      endpoint: {
        apiBaseUrl: settings.apiBaseUrl,
        apiKey,
        model: settings.model,
        compatMode: settings.compatMode,
      },
      engineLabel: `llm:${settings.model}`,
      sourceTier: "cloud_llm",
    };
  }

  private federatedTimeoutMsFor(settings: StoredCoordinatorSettings): number {
    if (this.federatedTimeoutMsOverride !== undefined) {
      return Math.max(10, this.federatedTimeoutMsOverride);
    }
    return Math.max(5, Math.min(900, settings.federatedTimeoutSeconds || 120)) * 1000;
  }

  private resolveVisibilityBroadcastRecipients(
    projectId: string,
    scope: CoordinatorVisibilityScope,
  ): string[] | undefined {
    if (scope.groupVisibility !== "group_only") return undefined;
    const project = this.store.getProject(projectId);
    const groups = this.store.listGroupsForProject(projectId, false);
    const allowedSet = new Set<string>(project?.adminMemberIds ?? []);
    for (const g of groups) {
      if (scope.groupIds.includes(g.id)) {
        for (const mid of g.memberIds) allowedSet.add(mid);
      }
    }
    return Array.from(allowedSet);
  }

  async executeJob(jobId: string): Promise<CoordinatorRun | null> {
    const job = this.store.getCoordinatorJob(jobId);
    if (!job || job.status === "done" || job.status === "skipped") return null;

    const project = this.store.getProject(job.projectId);
    if (!project || project.archivedAt) {
      this.store.updateCoordinatorJobStatus(job.id, "skipped", { lastError: "Project missing/archived" });
      return null;
    }

    const settings = this.loadOrDefaultStoredSettings(project);
    const isManual = Boolean(job.payload.manual);
    if (!settings.enabled || (!isManual && !settings.enabledScenarios.includes(job.scenario))) {
      this.store.updateCoordinatorJobStatus(job.id, "skipped");
      return null;
    }
    if (!isManual && job.scenario === "blocker_cascade" && isWithinQuietHours(settings.quietHours)) {
      this.store.updateCoordinatorJobStatus(job.id, "skipped", { lastError: "Quiet hours" });
      return null;
    }

    this.store.updateCoordinatorJobStatus(job.id, "running", { attempts: job.attempts + 1 });

    try {
      const run =
        job.scenario === "handoff_drift"
          ? await this.runHandoffDriftJob(project, settings, job)
          : job.scenario === "plan_alignment"
            ? await this.runPlanAlignmentJob(project, settings, job)
            : await this.runBlockerCascadeJob(project, settings, job);

      this.store.updateCoordinatorJobStatus(job.id, "done");
      return run;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.store.updateCoordinatorJobStatus(job.id, "failed", { lastError: msg.slice(0, 500) });
      return null;
    }
  }

  private async runHandoffDriftJob(
    project: Project,
    settings: StoredCoordinatorSettings,
    job: CoordinatorJob,
  ): Promise<CoordinatorRun | null> {
    const sourceNodeId = String(job.payload.sourceNodeId ?? "");
    const artifactId = String(job.payload.artifactId ?? "");
    const roleFilter =
      job.payload.roleFilter === "unknown_scope_assist" ||
      job.payload.roleFilter === "session_steering"
        ? job.payload.roleFilter
        : undefined;
    const wakeups = roleFilter
      ? (() => {
          const one = evaluateHandoffDriftWakeup(this.store, project.id, sourceNodeId, artifactId, {
            roleFilter,
          });
          return one ? [one] : [];
        })()
      : evaluateHandoffDriftWakeups(this.store, project.id, sourceNodeId, artifactId);
    if (wakeups.length === 0) return null;

    const workspaceId = project.workspaceId ?? "ws_default";
    const policy = normalizeProjectCollabPolicy(project.collabPolicy);
    let lastRun: CoordinatorRun | null = null;
    const combinedProposalIds: string[] = [];

    for (const wakeup of wakeups) {
      const focusNodeIds = [wakeup.sourceNode.id, ...wakeup.impactedDownstreamNodes.map((n) => n.id)];
      const dossier = buildTaskChainDossier({
        store: this.store,
        projectId: project.id,
        workspaceId,
        focusNodeIds,
        allowedNodeIds: wakeup.allowedNodeIds,
        maxUpHops: policy.dossierMaxHops,
        maxDownHops: policy.dossierMaxHops,
        maxNodes: policy.dossierMaxNodes,
        maxChars: policy.dossierMaxChars,
      });
      const requestedMemberIds = wakeup.requestedMemberIds;
      const scopedDedupeKey =
        wakeups.length > 1 || roleFilter
          ? `${job.dedupeKey}:${wakeup.driftRole}`
          : job.dedupeKey;

      const run = await this.executeAgentOrFallback({
        project,
        settings,
        jobId: job.id,
        dedupeKey: scopedDedupeKey,
        scenario: "handoff_drift",
        triggerSummary: wakeup.triggerSummary,
        initialPrompt: wakeup.initialPrompt,
        chainDossierText: dossier.text,
        allowedNodeIds: wakeup.allowedNodeIds,
        initialTouchedNodes: [wakeup.sourceNode, ...wakeup.impactedDownstreamNodes],
        requestedMemberIds,
        defaultVisibilityScope: wakeup.visibilityScope,
        triggerMeta: {
          sourceNodeId: wakeup.sourceNode.id,
          artifactId: wakeup.nextArtifact.id,
          artifactVersion: wakeup.nextArtifact.version ?? 2,
          logicalKey: wakeup.logicalKey,
          driftRole: wakeup.driftRole,
          ...(wakeup.linkedImpactReviewIds.length > 0
            ? { linkedImpactReviewIds: wakeup.linkedImpactReviewIds }
            : {}),
          ...(wakeup.publisherMemberId ? { publisherMemberId: wakeup.publisherMemberId } : {}),
        },
        ...(wakeup.fallbackDraft ? { fallbackDraft: wakeup.fallbackDraft } : {}),
      });
      if (run) {
        lastRun = run;
        combinedProposalIds.push(...run.proposalIds);
      }
    }

    if (lastRun && combinedProposalIds.length > lastRun.proposalIds.length) {
      return {
        ...lastRun,
        proposalIds: Array.from(new Set(combinedProposalIds)),
      };
    }
    return lastRun;
  }

  private async runPlanAlignmentJob(
    project: Project,
    settings: StoredCoordinatorSettings,
    job: CoordinatorJob,
  ): Promise<CoordinatorRun | null> {
    const triggerNodeId = String(job.payload.triggerNodeId ?? "");
    const triggerMemberId =
      typeof job.payload.triggerMemberId === "string" ? job.payload.triggerMemberId : undefined;
    const wakeup = evaluatePlanAlignmentWakeup(
      this.store,
      project.id,
      triggerNodeId,
      triggerMemberId,
    );
    if (!wakeup) return null;

    const workspaceId = project.workspaceId ?? "ws_default";
    const focusNodeIds = [wakeup.triggerNode.id, ...wakeup.candidatePeerNodes.map((n) => n.id)];
    const canonicalPlanDedupeKey = `plan_alignment:${project.id}:${Array.from(new Set(focusNodeIds)).sort().join("+")}`;
    const policy = normalizeProjectCollabPolicy(project.collabPolicy);
    const dossier = buildTaskChainDossier({
      store: this.store,
      projectId: project.id,
      workspaceId,
      focusNodeIds,
      allowedNodeIds: wakeup.allowedNodeIds,
      maxUpHops: policy.dossierMaxHops,
      maxDownHops: policy.dossierMaxHops,
      maxNodes: policy.dossierMaxNodes,
      maxChars: policy.dossierMaxChars,
    });
    const requestedMemberIds = Array.from(
      new Set([
        ...wakeup.triggerNode.ownerMemberIds,
        ...wakeup.candidatePeerNodes.flatMap((n) => n.ownerMemberIds),
      ]),
    );

    return this.executeAgentOrFallback({
      project,
      settings,
      jobId: job.id,
      dedupeKey: canonicalPlanDedupeKey,
      scenario: "plan_alignment",
      triggerSummary: wakeup.triggerSummary,
      initialPrompt: wakeup.initialPrompt,
      chainDossierText: dossier.text,
      allowedNodeIds: wakeup.allowedNodeIds,
      initialTouchedNodes: [wakeup.triggerNode, ...wakeup.candidatePeerNodes],
      requestedMemberIds,
      defaultVisibilityScope: wakeup.visibilityScope,
      ...(wakeup.fallbackDraft ? { fallbackDraft: wakeup.fallbackDraft } : {}),
    });
  }

  private async runBlockerCascadeJob(
    project: Project,
    settings: StoredCoordinatorSettings,
    job: CoordinatorJob,
  ): Promise<CoordinatorRun> {
    const startedAt = Date.now();
    const candidates = evaluateBlockerCascadePatrol(this.store, project.id);
    const workspaceId = project.workspaceId ?? "ws_default";
    const validMemberIds = new Set(this.store.listMembersForWorkspace(workspaceId).map((m) => m.id));
    const dayStart = startOfUtcDayIso();
    const recentProposals = this.store.listCoordinatorProposals(project.id, { limit: 60 });
    let todayCardsUsed = this.store.countCoordinatorProposalsSince(project.id, dayStart);

    const createdProposalIds: string[] = [];
    const runId = `crun_${randomUUID().slice(0, 10)}`;
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + PROPOSAL_TTL_MS).toISOString();

    for (const cand of candidates) {
      const policy = normalizeProjectCollabPolicy(project.collabPolicy);
      const dossier = buildTaskChainDossier({
        store: this.store,
        projectId: project.id,
        workspaceId,
        focusNodeIds: [cand.rootNode.id, ...cand.impactedNodes.map((n) => n.id)],
        allowedNodeIds: cand.allowedNodeIds,
        maxUpHops: policy.dossierMaxHops,
        maxDownHops: policy.dossierMaxHops,
        maxNodes: policy.dossierMaxNodes,
        maxChars: policy.dossierMaxChars,
      });
      const enrichedDraft: CandidateProposalDraft =
        dossier.redactedHopCount > 0
          ? {
              ...cand.draft,
              rationale: `${cand.draft.rationale}（注：上下游链路途经 ${dossier.redactedHopCount} 个受限小组节点，已按隐私隔离规则仅保留状态与拓扑，建议同步相关小组负责人核查。）`,
            }
          : cand.draft;

      const decision = validateCoordinatorProposalDraft(enrichedDraft, {
        projectId: project.id,
        allowedNodeIds: cand.allowedNodeIds,
        validMemberIds,
        touchedNodes: [cand.rootNode, ...cand.impactedNodes],
        rawToolCorpora: [],
        recentProposals: [...recentProposals],
        todayCardsUsed,
        maxProactiveCardsPerDay: settings.maxProactiveCardsPerDay,
        cooldownHours: 12,
        skipQuoteGrounding: true,
      });
      if (!decision.accepted) continue;

      const proposal = this.persistProposal({
        workspaceId,
        projectId: project.id,
        runId,
        engine: "rules",
        sourceTier: "rules",
        draft: decision.sanitized,
        visibilityScope: decision.visibilityScope,
        createdAt: nowIso,
        expiresAt,
      });
      createdProposalIds.push(proposal.id);
      recentProposals.unshift(proposal);
      todayCardsUsed += 1;
    }

    const run: CoordinatorRun = {
      id: runId,
      workspaceId,
      projectId: project.id,
      jobId: job.id,
      scenario: "blocker_cascade",
      triggerSummary: `DAG 阻塞传导巡检（发现 ${candidates.length} 处根因候选）`,
      engine: "rules",
      outcome: createdProposalIds.length > 0 ? "proposed" : "noop",
      outcomeReason:
        createdProposalIds.length > 0
          ? `生成 ${createdProposalIds.length} 张关键路径阻断卡`
          : candidates.length > 0
            ? "候选阻断均在冷却期或已存在有效卡片"
            : "当前项目无高扇出关键路径阻断",
      steps: [
        {
          step: 1,
          toolName: "dag_blocker_patrol",
          argsSummary: JSON.stringify({ projectId: project.id }),
          outputSummary: `扫描完成：${candidates.length} 处候选，输出 ${createdProposalIds.length} 张卡片`,
          durationMs: Date.now() - startedAt,
          isTerminal: true,
          ok: true,
        },
      ],
      promptTokens: 0,
      completionTokens: 0,
      durationMs: Date.now() - startedAt,
      proposalIds: createdProposalIds,
      visibilityScope:
        candidates.length > 0 && candidates.every((c) => c.visibilityScope.groupVisibility === "group_only")
          ? candidates[0]!.visibilityScope
          : { groupVisibility: "project", groupIds: [] },
      createdAt: nowIso,
    };

    this.store.insertCoordinatorRun(run);
    return run;
  }

  private async executeAgentOrFallback(input: {
    project: Project;
    settings: StoredCoordinatorSettings;
    jobId?: string;
    dedupeKey?: string;
    scenario: CoordinatorScenario;
    triggerSummary: string;
    initialPrompt: string;
    chainDossierText?: string;
    allowedNodeIds: Set<string>;
    initialTouchedNodes: StoredWorkNode[];
    requestedMemberIds?: string[];
    defaultVisibilityScope: CoordinatorVisibilityScope;
    triggerMeta?: {
      sourceNodeId?: string;
      artifactId?: string;
      artifactVersion?: number;
      logicalKey?: string;
      driftRole?: HandoffDriftRole;
      linkedImpactReviewIds?: string[];
      publisherMemberId?: string;
    };
    fallbackDraft?: CandidateProposalDraft;
    /** Set when falling back from an expired federated ticket (skips opening another ticket). */
    bypassFederated?: boolean;
    ticketId?: string;
  }): Promise<CoordinatorRun> {
    const startedAt = Date.now();
    const workspaceId = input.project.workspaceId ?? "ws_default";

    // L1 Primary: Federated User-Agent Co-Coordination
    if (
      !input.bypassFederated &&
      input.settings.mode === "federated_agents" &&
      input.requestedMemberIds &&
      input.requestedMemberIds.length > 0
    ) {
      return this.openFederatedTicket({
        project: input.project,
        settings: input.settings,
        ...(input.jobId ? { jobId: input.jobId } : {}),
        dedupeKey: input.dedupeKey ?? `${input.scenario}:${input.project.id}:${Date.now()}`,
        scenario: input.scenario,
        triggerSummary: input.triggerSummary,
        initialPrompt: input.initialPrompt,
        chainDossierText: input.chainDossierText ?? "",
        allowedNodeIds: Array.from(input.allowedNodeIds),
        involvedNodeIds: input.initialTouchedNodes.map((n) => n.id),
        requestedMemberIds: input.requestedMemberIds,
        visibilityScope: input.defaultVisibilityScope,
        ...(input.triggerMeta ? { triggerMeta: input.triggerMeta } : {}),
        ...(input.fallbackDraft ? { fallbackDraft: input.fallbackDraft } : {}),
      });
    }

    const runId = `crun_${randomUUID().slice(0, 10)}`;
    const dayStart = startOfUtcDayIso();
    const todayTokens = this.store.sumCoordinatorTokensSince(input.project.id, dayStart);
    const todayCardsUsed = this.store.countCoordinatorProposalsSince(input.project.id, dayStart);
    const recentProposals = this.store.listCoordinatorProposals(input.project.id, { limit: 80 });
    const validMemberIds = new Set(
      this.store.listMembersForWorkspace(workspaceId).map((m) => m.id),
    );
    const runtime = this.resolveLlmRuntime(input.settings, todayTokens, {
      forFederatedFallback: Boolean(input.bypassFederated || input.settings.mode === "federated_agents"),
    });

    const finalizeWithFallback = (
      engine: string,
      reason: string,
      promptTokens = 0,
      completionTokens = 0,
      steps: CoordinatorRun["steps"] = [],
    ): CoordinatorRun => {
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + PROPOSAL_TTL_MS).toISOString();
      const createdIds: string[] = [];
      let outcome: CoordinatorRunOutcome = "noop";
      let outcomeReason = reason;
      let scope = input.defaultVisibilityScope;

      if (input.fallbackDraft) {
        const draftWithTicket: CandidateProposalDraft = {
          ...input.fallbackDraft,
          needsLocalVerification: true,
          actionPayload: {
            ...input.fallbackDraft.actionPayload,
            needsLocalVerification: true,
            ...(input.ticketId ? { ticketId: input.ticketId } : {}),
          },
        };
        const val = validateCoordinatorProposalDraft(draftWithTicket, {
          projectId: input.project.id,
          allowedNodeIds: input.allowedNodeIds,
          validMemberIds,
          touchedNodes: input.initialTouchedNodes,
          rawToolCorpora: [],
          recentProposals,
          todayCardsUsed,
          maxProactiveCardsPerDay: input.settings.maxProactiveCardsPerDay,
          skipQuoteGrounding: true,
        });
        if (val.accepted) {
          const prop = this.persistProposal({
            workspaceId,
            projectId: input.project.id,
            runId,
            engine,
            sourceTier: "rules",
            ...(input.ticketId ? { ticketId: input.ticketId } : {}),
            needsLocalVerification: true,
            draft: val.sanitized,
            ...(val.refreshProposalId ? { refreshProposalId: val.refreshProposalId } : {}),
            visibilityScope: val.visibilityScope,
            createdAt: nowIso,
            expiresAt,
          });
          createdIds.push(prop.id);
          scope = val.visibilityScope;
          outcome = engine === "rules" ? "proposed" : "rules_fallback";
          outcomeReason = reason || val.sanitized.title;
        } else {
          outcome = val.outcome;
          outcomeReason = val.reason;
        }
      }

      const run: CoordinatorRun = {
        id: runId,
        workspaceId,
        projectId: input.project.id,
        ...(input.jobId ? { jobId: input.jobId } : {}),
        scenario: input.scenario,
        triggerSummary: input.triggerSummary,
        engine,
        outcome,
        outcomeReason,
        steps,
        promptTokens,
        completionTokens,
        durationMs: Date.now() - startedAt,
        proposalIds: createdIds,
        visibilityScope: scope,
        createdAt: nowIso,
      };
      this.store.insertCoordinatorRun(run);
      return run;
    };

    // L4 Deterministic Rules Engine fallback (Mode 0 / budget circuit breaker / rules_only fallback policy)
    if (!runtime.endpoint) {
      return finalizeWithFallback(
        runtime.engineLabel,
        runtime.fallbackReason ?? "当前为纯规则引擎模式（Mode 0）",
      );
    }

    // L3 Cloud / Local On-Call Model Loop — pre-loaded with 0-token Task Chain Dossier
    const dossierText = input.chainDossierText?.trim() ?? "";
    const promptWithDossier = dossierText
      ? `${input.initialPrompt}\n\n以下是服务端确定性预编译的多跳任务链路简报（已严格执行隐私脱敏，可直接参考并引用其中原文，无需重复扫描整图）：\n${wrapUntrustedWorkspaceData(`chain_dossier:${input.project.id}`, dossierText)}`
      : input.initialPrompt;

    const sandbox = createCoordinatorSandboxExecutor({
      store: this.store,
      projectId: input.project.id,
      workspaceId,
      scenario: input.scenario,
      allowedNodeIds: input.allowedNodeIds,
      ...(input.triggerMeta ? { triggerMeta: input.triggerMeta } : {}),
      ...(dossierText ? { initialCorpora: [dossierText] } : {}),
    });

    try {
      const usingTrial = runtime.sourceTier === "trial_llm" && Boolean(this.trialLlm);
      const remainingRunBudget =
        usingTrial && this.trialLlm
          ? Math.max(
              2000,
              Math.min(
                16_000,
                this.trialLlm.dailyTokenLimit -
                  this.store.sumWorkspaceTrialTokensSince(workspaceId, dayStart),
              ),
            )
          : Math.max(2000, Math.min(16_000, input.settings.dailyTokenLimit - todayTokens));

      const loopRes = await runBoundedCoordinatorAgentLoop({
        scenario: input.scenario,
        initialUserPrompt: promptWithDossier,
        endpoint: runtime.endpoint,
        executor: sandbox.executor,
        maxSteps: 5,
        maxTotalTokens: remainingRunBudget,
        ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
      });

      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + PROPOSAL_TTL_MS).toISOString();
      const touchedNodes =
        sandbox.getTouchedNodes().length > 0
          ? sandbox.getTouchedNodes()
          : input.initialTouchedNodes;

      if (loopRes.abortedReason) {
        const run: CoordinatorRun = {
          id: runId,
          workspaceId,
          projectId: input.project.id,
          ...(input.jobId ? { jobId: input.jobId } : {}),
          scenario: input.scenario,
          triggerSummary: input.triggerSummary,
          engine: runtime.engineLabel,
          outcome: "aborted_budget",
          outcomeReason: loopRes.abortedReason,
          steps: loopRes.steps,
          promptTokens: loopRes.promptTokens,
          completionTokens: loopRes.completionTokens,
          durationMs: loopRes.durationMs,
          proposalIds: [],
          visibilityScope: input.defaultVisibilityScope,
          createdAt: nowIso,
        };
        this.store.insertCoordinatorRun(run);
        return run;
      }

      if (!loopRes.terminal || loopRes.terminal.kind === "noop") {
        const run: CoordinatorRun = {
          id: runId,
          workspaceId,
          projectId: input.project.id,
          ...(input.jobId ? { jobId: input.jobId } : {}),
          scenario: input.scenario,
          triggerSummary: input.triggerSummary,
          engine: runtime.engineLabel,
          outcome: "noop",
          outcomeReason: loopRes.terminal?.reason ?? "无需人类干预",
          steps: loopRes.steps,
          promptTokens: loopRes.promptTokens,
          completionTokens: loopRes.completionTokens,
          durationMs: loopRes.durationMs,
          proposalIds: [],
          visibilityScope: input.defaultVisibilityScope,
          createdAt: nowIso,
        };
        this.store.insertCoordinatorRun(run);
        return run;
      }

      // 6-gate deterministic post-validation (quote grounding, confidence, scope, dedupe, budget)
      const val = validateCoordinatorProposalDraft(loopRes.terminal.draft!, {
        projectId: input.project.id,
        allowedNodeIds: input.allowedNodeIds,
        validMemberIds,
        touchedNodes,
        rawToolCorpora: sandbox.executor.getRawCorpora(),
        recentProposals,
        todayCardsUsed,
        maxProactiveCardsPerDay: input.settings.maxProactiveCardsPerDay,
      });

      if (!val.accepted) {
        const run: CoordinatorRun = {
          id: runId,
          workspaceId,
          projectId: input.project.id,
          ...(input.jobId ? { jobId: input.jobId } : {}),
          scenario: input.scenario,
          triggerSummary: input.triggerSummary,
          engine: runtime.engineLabel,
          outcome: val.outcome,
          outcomeReason: val.reason,
          steps: loopRes.steps,
          promptTokens: loopRes.promptTokens,
          completionTokens: loopRes.completionTokens,
          durationMs: loopRes.durationMs,
          proposalIds: [],
          visibilityScope: input.defaultVisibilityScope,
          createdAt: nowIso,
        };
        this.store.insertCoordinatorRun(run);
        return run;
      }

      const finalDraft: CandidateProposalDraft = input.ticketId
        ? {
            ...val.sanitized,
            actionPayload: {
              ...val.sanitized.actionPayload,
              ticketId: input.ticketId,
            },
          }
        : val.sanitized;

      const proposal = this.persistProposal({
        workspaceId,
        projectId: input.project.id,
        runId,
        engine: runtime.engineLabel,
        sourceTier: runtime.sourceTier,
        ...(input.ticketId ? { ticketId: input.ticketId } : {}),
        ...(finalDraft.needsLocalVerification ? { needsLocalVerification: true } : {}),
        draft: finalDraft,
        ...(val.refreshProposalId ? { refreshProposalId: val.refreshProposalId } : {}),
        visibilityScope: val.visibilityScope,
        createdAt: nowIso,
        expiresAt,
      });

      const run: CoordinatorRun = {
        id: runId,
        workspaceId,
        projectId: input.project.id,
        ...(input.jobId ? { jobId: input.jobId } : {}),
        scenario: input.scenario,
        triggerSummary: input.triggerSummary,
        engine: runtime.engineLabel,
        outcome: "proposed",
        outcomeReason: proposal.title,
        steps: loopRes.steps,
        promptTokens: loopRes.promptTokens,
        completionTokens: loopRes.completionTokens,
        durationMs: loopRes.durationMs,
        proposalIds: [proposal.id],
        visibilityScope: val.visibilityScope,
        createdAt: nowIso,
      };
      this.store.insertCoordinatorRun(run);
      return run;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return finalizeWithFallback(
        "rules_fallback",
        `模型调用异常（${msg.slice(0, 180)}），已自动降级为规则引擎`,
      );
    }
  }

  private persistProposal(input: {
    refreshProposalId?: string;
    workspaceId: string;
    projectId: string;
    runId: string;
    engine: string;
    sourceTier?: CoordinatorSourceTier;
    ticketId?: string;
    needsLocalVerification?: boolean;
    draft: CandidateProposalDraft;
    visibilityScope: CoordinatorVisibilityScope;
    createdAt: string;
    expiresAt: string;
  }): CoordinatorProposal {
    const inferredTier: CoordinatorSourceTier =
      input.sourceTier ??
      (input.engine.startsWith("federated_partial")
        ? "federated_partial"
        : input.engine.startsWith("federated")
          ? "federated_agents"
          : input.engine.startsWith("trial:")
            ? "trial_llm"
            : input.engine.startsWith("llm:")
              ? "cloud_llm"
              : "rules");

    const proposal: CoordinatorProposal = {
      id: `cprop_${randomUUID().slice(0, 10)}`,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      runId: input.runId,
      scenario: input.draft.scenario,
      kind: input.draft.kind,
      severity: input.draft.severity,
      title: input.draft.title,
      rationale: input.draft.rationale,
      confidence: input.draft.confidence,
      engine: input.engine,
      sourceTier: inferredTier,
      ...(input.ticketId ? { ticketId: input.ticketId } : {}),
      ...(input.needsLocalVerification || input.draft.needsLocalVerification
        ? { needsLocalVerification: true }
        : {}),
      targetMemberIds: input.draft.targetMemberIds,
      relatedNodeIds: input.draft.relatedNodeIds,
      groupVisibility: input.visibilityScope.groupVisibility,
      groupIds: input.visibilityScope.groupIds,
      evidence: input.draft.evidence,
      actionPayload: input.draft.actionPayload,
      status: "pending",
      createdEntityIds: [],
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
      expiresAt: input.expiresAt,
    };

    if (input.refreshProposalId) {
      // The current ledger already excludes completed or unaffected branches.
      // Replace the active set in place, keeping the original card and its audit trail.
      const refreshed = this.store.updateCoordinatorProposalEnrichment(input.refreshProposalId, {
        targetMemberIds: proposal.targetMemberIds,
        relatedNodeIds: proposal.relatedNodeIds,
        visibilityScope: input.visibilityScope,
        rationale: proposal.rationale,
        actionPayload: proposal.actionPayload,
        updatedAt: proposal.updatedAt,
      });
      if (!refreshed) throw new Error("待更新的复核建议已不存在");
      const onlyMemberIds = this.resolveVisibilityBroadcastRecipients(input.projectId, input.visibilityScope);
      this.realtime.broadcast({
        event: "coordinator.proposal_updated",
        workspaceId: refreshed.workspaceId,
        projectId: refreshed.projectId,
        ...(onlyMemberIds ? { onlyMemberIds } : {}),
        data: { proposalId: refreshed.id, sourceTier: refreshed.sourceTier },
      });
      return refreshed;
    }
    this.store.insertCoordinatorProposal(proposal);

    const isPublisherScopeAssist =
      proposal.actionPayload.driftRole === "unknown_scope_assist";
    const onlyMemberIds = isPublisherScopeAssist
      ? proposal.targetMemberIds
      : this.resolveVisibilityBroadcastRecipients(input.projectId, {
          groupVisibility: proposal.groupVisibility,
          groupIds: proposal.groupIds,
        });

    this.realtime.broadcast({
      event: "coordinator.proposal_created",
      workspaceId: proposal.workspaceId,
      projectId: proposal.projectId,
      ...(onlyMemberIds ? { onlyMemberIds } : {}),
      data: {
        proposalId: proposal.id,
        scenario: proposal.scenario,
        severity: proposal.severity,
        sourceTier: proposal.sourceTier,
        title: proposal.title,
        targetMemberIds: proposal.targetMemberIds,
        relatedNodeIds: proposal.relatedNodeIds,
      },
    });

    if (proposal.groupVisibility !== "group_only" && !isPublisherScopeAssist) {
      const proj = this.store.getProject(proposal.projectId);
      if (proj) {
        const firstNodeId = proposal.relatedNodeIds[0];
        const linkUrl = this.host.access.buildNodeDeepLink(proj.id, firstNodeId);
        void dispatchProjectChatBots(
          this.store,
          proj.id,
          {
            eventType: "coordinator.proposal_created",
            projectName: proj.name,
            title: "协作助手预警建议",
            headline: proposal.title,
            summary: proposal.rationale.slice(0, 220),
            ...(linkUrl ? { linkUrl } : {}),
          },
          { policy: this.host.access.webhookPolicy() },
        );
      }
    }

    return proposal;
  }

  // =========================================================================
  // 3B. L1 / L2 Federated User-Agent Co-Coordination, Timeout Cascade & In-Place Enrichment
  // =========================================================================

  private openFederatedTicket(input: {
    project: Project;
    settings: StoredCoordinatorSettings;
    jobId?: string;
    dedupeKey: string;
    scenario: CoordinatorScenario;
    triggerSummary: string;
    initialPrompt: string;
    chainDossierText: string;
    allowedNodeIds: string[];
    involvedNodeIds: string[];
    requestedMemberIds: string[];
    visibilityScope: CoordinatorVisibilityScope;
    triggerMeta?: {
      sourceNodeId?: string;
      artifactId?: string;
      artifactVersion?: number;
      logicalKey?: string;
      driftRole?: HandoffDriftRole;
      linkedImpactReviewIds?: string[];
      publisherMemberId?: string;
    };
    fallbackDraft?: CandidateProposalDraft;
  }): CoordinatorRun {
    const workspaceId = input.project.workspaceId ?? "ws_default";
    const now = new Date();
    const nowIso = now.toISOString();
    const timeoutMs = this.federatedTimeoutMsFor(input.settings);
    const deadlineAt = new Date(now.getTime() + timeoutMs).toISOString();
    const runId = `crun_${randomUUID().slice(0, 10)}`;

    const existing = this.store.findOpenCoordinationTicketByDedupeKey(
      input.project.id,
      input.dedupeKey,
    );
    const ticket: CoordinationTicket = existing
      ? {
          ...existing,
          triggerSummary: input.triggerSummary,
          involvedNodeIds: Array.from(new Set([...existing.involvedNodeIds, ...input.involvedNodeIds])),
          requestedMemberIds: Array.from(
            new Set([...existing.requestedMemberIds, ...input.requestedMemberIds]),
          ),
          chainDossierText: input.chainDossierText || existing.chainDossierText,
          contextPayload: {
            ...existing.contextPayload,
            initialPrompt: input.initialPrompt,
            allowedNodeIds: input.allowedNodeIds,
            ...(input.triggerMeta ? { triggerMeta: input.triggerMeta } : {}),
            ...(input.fallbackDraft ? { fallbackDraft: input.fallbackDraft } : {}),
            ...(input.triggerMeta?.sourceNodeId ? { sourceNodeId: input.triggerMeta.sourceNodeId } : {}),
            ...(input.triggerMeta?.artifactId ? { artifactId: input.triggerMeta.artifactId } : {}),
            ...(typeof input.triggerMeta?.artifactVersion === "number"
              ? { artifactVersion: input.triggerMeta.artifactVersion }
              : {}),
            ...(input.triggerMeta?.logicalKey ? { logicalKey: input.triggerMeta.logicalKey } : {}),
          },
          deadlineAt,
          updatedAt: nowIso,
        }
      : {
          id: `ctkt_${randomUUID().slice(0, 10)}`,
          workspaceId,
          projectId: input.project.id,
          scenario: input.scenario,
          dedupeKey: input.dedupeKey,
          triggerSummary: input.triggerSummary,
          involvedNodeIds: Array.from(new Set(input.involvedNodeIds)),
          requestedMemberIds: Array.from(new Set(input.requestedMemberIds)),
          groupVisibility: input.visibilityScope.groupVisibility,
          groupIds: input.visibilityScope.groupIds,
          chainDossierText: input.chainDossierText,
          contextPayload: {
            initialPrompt: input.initialPrompt,
            allowedNodeIds: input.allowedNodeIds,
            ...(input.triggerMeta ? { triggerMeta: input.triggerMeta } : {}),
            ...(input.fallbackDraft ? { fallbackDraft: input.fallbackDraft } : {}),
            ...(input.triggerMeta?.sourceNodeId ? { sourceNodeId: input.triggerMeta.sourceNodeId } : {}),
            ...(input.triggerMeta?.artifactId ? { artifactId: input.triggerMeta.artifactId } : {}),
            ...(typeof input.triggerMeta?.artifactVersion === "number"
              ? { artifactVersion: input.triggerMeta.artifactVersion }
              : {}),
            ...(input.triggerMeta?.logicalKey ? { logicalKey: input.triggerMeta.logicalKey } : {}),
          },
          round: 1,
          maxRounds: Math.max(1, Math.min(3, input.settings.maxNegotiationRounds ?? 2)),
          assessments: [],
          status: "open",
          runId,
          deadlineAt,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

    this.store.upsertCoordinationTicket(ticket);
    this.armTicketDeadlineTimer(ticket);

    const onlyMemberIds = this.resolveVisibilityBroadcastRecipients(input.project.id, {
      groupVisibility: ticket.groupVisibility,
      groupIds: ticket.groupIds,
    });
    this.realtime.broadcast({
      event: "coordinator.ticket_opened",
      workspaceId: ticket.workspaceId,
      projectId: ticket.projectId,
      ...(onlyMemberIds ? { onlyMemberIds } : {}),
      data: {
        ticketId: ticket.id,
        scenario: ticket.scenario,
        requestedMemberIds: ticket.requestedMemberIds,
        involvedNodeIds: ticket.involvedNodeIds,
        deadlineAt: ticket.deadlineAt,
      },
    });

    const run: CoordinatorRun = {
      id: runId,
      workspaceId,
      projectId: input.project.id,
      ...(input.jobId ? { jobId: input.jobId } : {}),
      scenario: input.scenario,
      triggerSummary: input.triggerSummary,
      engine: "federated_agents",
      outcome: "awaiting_agents",
      outcomeReason: `已向 ${ticket.requestedMemberIds.length} 位涉事成员的个人 Agent 发出协同评估工单（${ticket.id}），等待响应（超时后自动兜底）`,
      steps: [
        {
          step: 1,
          toolName: "open_federated_ticket",
          argsSummary: JSON.stringify({
            ticketId: ticket.id,
            requestedMembers: ticket.requestedMemberIds.length,
          }),
          outputSummary: `已生成多跳链路简报并分发至 ${ticket.requestedMemberIds.length} 位成员 Agent`,
          durationMs: 1,
          isTerminal: true,
          ok: true,
        },
      ],
      promptTokens: 0,
      completionTokens: 0,
      durationMs: 1,
      proposalIds: [],
      visibilityScope: input.visibilityScope,
      createdAt: nowIso,
    };
    this.store.insertCoordinatorRun(run);
    return run;
  }

  private armTicketDeadlineTimer(ticket: CoordinationTicket): void {
    const oldTimer = this.ticketTimers.get(ticket.id);
    if (oldTimer) {
      clearTimeout(oldTimer);
    }
    const delayMs = Math.max(0, Date.parse(ticket.deadlineAt) - Date.now());
    const timer = setTimeout(() => {
      this.ticketTimers.delete(ticket.id);
      const p = this.handleTicketDeadline(ticket.id).catch(() => {
        // non-fatal background deadline handler
      });
      this.activeJobPromises.add(p);
      void p.finally(() => {
        this.activeJobPromises.delete(p);
      });
    }, delayMs);
    timer.unref?.();
    this.ticketTimers.set(ticket.id, timer);
  }

  private clearTicketDeadlineTimer(ticketId: string): void {
    const oldTimer = this.ticketTimers.get(ticketId);
    if (oldTimer) {
      clearTimeout(oldTimer);
      this.ticketTimers.delete(ticketId);
    }
  }

  async handleTicketDeadline(ticketId: string): Promise<{
    ticket: CoordinationTicket;
    run?: CoordinatorRun;
    proposal?: CoordinatorProposal;
  } | null> {
    const ticket = this.store.getCoordinationTicket(ticketId);
    if (!ticket || ticket.status !== "open") return null;

    const project = this.store.getProject(ticket.projectId);
    if (!project || project.archivedAt) {
      const expired: CoordinationTicket = {
        ...ticket,
        status: "expired",
        updatedAt: new Date().toISOString(),
      };
      this.store.upsertCoordinationTicket(expired);
      return { ticket: expired };
    }

    // If this ticket was opened for manual in-place review of an existing pending proposal,
    // timing out simply marks the review ticket expired without duplicating the proposal.
    if (ticket.proposalId) {
      const expired: CoordinationTicket = {
        ...ticket,
        status: "expired",
        updatedAt: new Date().toISOString(),
      };
      this.store.upsertCoordinationTicket(expired);
      return { ticket: expired };
    }

    // Case 2A: Partial Response — at least one teammate's Agent replied before deadline -> L2 Partial Convergence
    if (ticket.assessments.length > 0) {
      return this.convergeFederatedTicket(ticket, { partialTimeout: true });
    }

    // Case 2B: Zero Responses — all user Agents offline/timed out -> L3 Cloud On-Call Model -> L4 Rules Engine
    const settings = this.loadOrDefaultStoredSettings(project);
    const allowedNodeIds = new Set<string>(
      Array.isArray(ticket.contextPayload.allowedNodeIds)
        ? ticket.contextPayload.allowedNodeIds.map(String)
        : this.store.listNodes(project.id).map((n) => n.id),
    );
    const initialTouchedNodes = ticket.involvedNodeIds
      .map((id) => this.store.getNode(id))
      .filter((n): n is StoredWorkNode => Boolean(n));
    const initialPrompt =
      typeof ticket.contextPayload.initialPrompt === "string"
        ? ticket.contextPayload.initialPrompt
        : ticket.triggerSummary;
    const triggerMeta =
      ticket.contextPayload.triggerMeta && typeof ticket.contextPayload.triggerMeta === "object"
        ? (ticket.contextPayload.triggerMeta as {
            sourceNodeId?: string;
            artifactId?: string;
            artifactVersion?: number;
            logicalKey?: string;
          })
        : undefined;
    const fallbackDraft =
      ticket.contextPayload.fallbackDraft && typeof ticket.contextPayload.fallbackDraft === "object"
        ? (ticket.contextPayload.fallbackDraft as CandidateProposalDraft)
        : undefined;

    const run = await this.executeAgentOrFallback({
      project,
      settings,
      scenario: ticket.scenario,
      triggerSummary: `${ticket.triggerSummary}（用户 Agent 超时未响应，自动触发兜底）`,
      initialPrompt,
      chainDossierText: ticket.chainDossierText,
      allowedNodeIds,
      initialTouchedNodes,
      defaultVisibilityScope: {
        groupVisibility: ticket.groupVisibility,
        groupIds: ticket.groupIds,
      },
      ...(triggerMeta ? { triggerMeta } : {}),
      ...(fallbackDraft ? { fallbackDraft } : {}),
      bypassFederated: true,
      ticketId: ticket.id,
    });

    const createdProposalId = run.proposalIds[0];
    const usedCloud = run.engine.startsWith("llm:") || run.engine.startsWith("trial:");
    const nextStatus: CoordinationTicketStatus = usedCloud ? "fallback_cloud" : "fallback_rules";
    const updatedTicket: CoordinationTicket = {
      ...ticket,
      status: nextStatus,
      runId: run.id,
      ...(createdProposalId ? { proposalId: createdProposalId } : {}),
      updatedAt: new Date().toISOString(),
    };
    this.store.upsertCoordinationTicket(updatedTicket);

    const proposal = createdProposalId
      ? this.store.getCoordinatorProposal(createdProposalId)
      : undefined;
    return { ticket: updatedTicket, run, ...(proposal ? { proposal } : {}) };
  }

  private convergeFederatedTicket(
    ticket: CoordinationTicket,
    options: { partialTimeout: boolean },
  ): {
    ticket: CoordinationTicket;
    run: CoordinatorRun;
    proposal?: CoordinatorProposal;
    advancedToRound?: number;
  } {
    this.clearTicketDeadlineTimer(ticket.id);
    const startedAt = Date.now();
    const project = this.store.getProject(ticket.projectId);
    const workspaceId = ticket.workspaceId;
    const allNodes = this.store.listNodes(ticket.projectId);
    const nodesById = new Map<string, StoredWorkNode>(allNodes.map((n) => [n.id, n]));
    const members = this.store.listMembersForWorkspace(workspaceId);
    const memberNameById = new Map(members.map((m) => [m.id, m.displayName]));
    const validMemberIds = new Set(members.map((m) => m.id));

    const roundDecision = evaluateNegotiationRound({
      ticket,
      nodesById,
      memberNameById,
      partialTimeout: options.partialTimeout,
    });

    const nowIso = new Date().toISOString();
    const runId = `crun_${randomUUID().slice(0, 10)}`;
    const scope: CoordinatorVisibilityScope = {
      groupVisibility: ticket.groupVisibility,
      groupIds: ticket.groupIds,
    };

    // Case 1: Advance to Next Bounded Negotiation Round (R1 -> R2 or R2 -> R3)
    if (roundDecision.action === "advance_round") {
      const settings = project ? this.loadOrDefaultStoredSettings(project) : null;
      const nextRoundTimeoutMs =
        this.federatedTimeoutMsOverride !== undefined
          ? this.federatedTimeoutMsOverride
          : Math.min(this.federatedTimeoutMsFor(settings ?? ({ federatedTimeoutSeconds: 90 } as StoredCoordinatorSettings)), 90_000);
      const nextDeadlineAt = new Date(Date.now() + nextRoundTimeoutMs).toISOString();
      const updatedTicket: CoordinationTicket = {
        ...ticket,
        round: roundDecision.nextRound,
        roundBriefText: roundDecision.roundBriefText,
        roundHistory: [...(ticket.roundHistory ?? []), roundDecision.archivedRound],
        seenContractHashes: roundDecision.seenContractHashes,
        assessments: [],
        status: "open",
        runId,
        deadlineAt: nextDeadlineAt,
        updatedAt: nowIso,
      };
      this.store.upsertCoordinationTicket(updatedTicket);
      this.armTicketDeadlineTimer(updatedTicket);

      const onlyMemberIds = this.resolveVisibilityBroadcastRecipients(ticket.projectId, scope);
      this.realtime.broadcast({
        event: "coordinator.round_advanced",
        workspaceId: updatedTicket.workspaceId,
        projectId: updatedTicket.projectId,
        ...(onlyMemberIds ? { onlyMemberIds } : {}),
        data: {
          ticketId: updatedTicket.id,
          scenario: updatedTicket.scenario,
          round: updatedTicket.round,
          maxRounds: updatedTicket.maxRounds,
          requestedMemberIds: updatedTicket.requestedMemberIds,
          involvedNodeIds: updatedTicket.involvedNodeIds,
          roundBriefText: updatedTicket.roundBriefText,
          deadlineAt: updatedTicket.deadlineAt,
        },
      });

      const run: CoordinatorRun = {
        id: runId,
        workspaceId,
        projectId: ticket.projectId,
        scenario: ticket.scenario,
        triggerSummary: ticket.triggerSummary,
        engine: `federated_negotiation_r${ticket.round}`,
        outcome: "awaiting_agents",
        outcomeReason: roundDecision.reason,
        steps: [
          {
            step: 1,
            toolName: "negotiation_advance_round",
            argsSummary: JSON.stringify({
              ticketId: ticket.id,
              fromRound: ticket.round,
              toRound: roundDecision.nextRound,
              maxRounds: ticket.maxRounds,
            }),
            outputSummary: roundDecision.reason,
            durationMs: Math.max(1, Date.now() - startedAt),
            isTerminal: true,
            ok: true,
          },
        ],
        promptTokens: 0,
        completionTokens: 0,
        durationMs: Math.max(1, Date.now() - startedAt),
        proposalIds: [],
        visibilityScope: scope,
        createdAt: nowIso,
      };
      this.store.insertCoordinatorRun(run);
      return { ticket: updatedTicket, run, advancedToRound: roundDecision.nextRound };
    }

    const converged = roundDecision.result;
    const nextHistory = roundDecision.archivedRound
      ? [...(ticket.roundHistory ?? []), roundDecision.archivedRound]
      : ticket.roundHistory;

    if (converged.outcome === "noop" || !converged.draft) {
      const updatedTicket: CoordinationTicket = {
        ...ticket,
        ...(nextHistory ? { roundHistory: nextHistory } : {}),
        status: "converged_noop",
        runId,
        updatedAt: nowIso,
      };
      this.store.upsertCoordinationTicket(updatedTicket);

      const run: CoordinatorRun = {
        id: runId,
        workspaceId,
        projectId: ticket.projectId,
        scenario: ticket.scenario,
        triggerSummary: ticket.triggerSummary,
        engine: converged.engine,
        outcome: "noop",
        outcomeReason: converged.reason,
        steps: [
          {
            step: 1,
            toolName: "federated_convergence",
            argsSummary: JSON.stringify({
              ticketId: ticket.id,
              round: ticket.round,
              responses: ticket.assessments.length,
              partialTimeout: options.partialTimeout,
            }),
            outputSummary: `各方个人 Agent 复核一致：${converged.reason.slice(0, 100)}`,
            durationMs: Math.max(1, Date.now() - startedAt),
            isTerminal: true,
            ok: true,
          },
        ],
        promptTokens: 0,
        completionTokens: 0,
        durationMs: Math.max(1, Date.now() - startedAt),
        proposalIds: [],
        visibilityScope: scope,
        createdAt: nowIso,
      };
      this.store.insertCoordinatorRun(run);
      return { ticket: updatedTicket, run };
    }

    const allowedNodeIds = new Set<string>(
      Array.isArray(ticket.contextPayload.allowedNodeIds)
        ? ticket.contextPayload.allowedNodeIds.map(String)
        : allNodes.map((n) => n.id),
    );
    const touchedNodes = ticket.involvedNodeIds
      .map((id) => nodesById.get(id))
      .filter((n): n is StoredWorkNode => Boolean(n));
    const settings = project ? this.loadOrDefaultStoredSettings(project) : null;
    const dayStart = startOfUtcDayIso();
    const todayCardsUsed = this.store.countCoordinatorProposalsSince(ticket.projectId, dayStart);
    const recentProposals = this.store.listCoordinatorProposals(ticket.projectId, { limit: 80 });

    const val = validateCoordinatorProposalDraft(converged.draft, {
      projectId: ticket.projectId,
      allowedNodeIds,
      validMemberIds,
      touchedNodes,
      rawToolCorpora: [],
      recentProposals,
      todayCardsUsed,
      maxProactiveCardsPerDay: settings?.maxProactiveCardsPerDay ?? 5,
      // Federated user Agents inspect local source code not present in server tool corpora;
      // confidence, entity validity, group_only scope, dedupe & attention budget still strictly apply.
      skipQuoteGrounding: true,
    });

    if (!val.accepted) {
      const updatedTicket: CoordinationTicket = {
        ...ticket,
        ...(nextHistory ? { roundHistory: nextHistory } : {}),
        status: "converged_noop",
        runId,
        updatedAt: nowIso,
      };
      this.store.upsertCoordinationTicket(updatedTicket);
      const run: CoordinatorRun = {
        id: runId,
        workspaceId,
        projectId: ticket.projectId,
        scenario: ticket.scenario,
        triggerSummary: ticket.triggerSummary,
        engine: converged.engine,
        outcome: val.outcome,
        outcomeReason: val.reason,
        steps: [
          {
            step: 1,
            toolName: "federated_convergence",
            argsSummary: JSON.stringify({ ticketId: ticket.id, responses: ticket.assessments.length }),
            outputSummary: val.reason,
            durationMs: Math.max(1, Date.now() - startedAt),
            isTerminal: true,
            ok: true,
          },
        ],
        promptTokens: 0,
        completionTokens: 0,
        durationMs: Math.max(1, Date.now() - startedAt),
        proposalIds: [],
        visibilityScope: scope,
        createdAt: nowIso,
      };
      this.store.insertCoordinatorRun(run);
      return { ticket: updatedTicket, run };
    }

    const expiresAt = new Date(Date.now() + PROPOSAL_TTL_MS).toISOString();
    const proposal = this.persistProposal({
      workspaceId,
      projectId: ticket.projectId,
      runId,
      engine: converged.engine,
      sourceTier: converged.sourceTier,
      ticketId: ticket.id,
      ...(options.partialTimeout ? { needsLocalVerification: true } : {}),
      draft: val.sanitized,
      ...(val.refreshProposalId ? { refreshProposalId: val.refreshProposalId } : {}),
      visibilityScope: val.visibilityScope,
      createdAt: nowIso,
      expiresAt,
    });

    const finalTicketStatus: CoordinationTicketStatus =
      roundDecision.action === "converge_consensus"
        ? "converged_consensus"
        : roundDecision.action === "escalate_matrix"
          ? "escalated_matrix"
          : "converged_proposed";

    const updatedTicket: CoordinationTicket = {
      ...ticket,
      ...(nextHistory ? { roundHistory: nextHistory } : {}),
      status: finalTicketStatus,
      proposalId: proposal.id,
      runId,
      updatedAt: nowIso,
    };
    this.store.upsertCoordinationTicket(updatedTicket);

    const run: CoordinatorRun = {
      id: runId,
      workspaceId,
      projectId: ticket.projectId,
      scenario: ticket.scenario,
      triggerSummary: ticket.triggerSummary,
      engine: converged.engine,
      outcome: "proposed",
      outcomeReason: proposal.title,
      steps: [
        {
          step: 1,
          toolName:
            roundDecision.action === "converge_consensus"
              ? "negotiation_consensus"
              : roundDecision.action === "escalate_matrix"
                ? "negotiation_decision_matrix"
                : "federated_convergence",
          argsSummary: JSON.stringify({
            ticketId: ticket.id,
            round: ticket.round,
            responses: ticket.assessments.length,
          }),
          outputSummary:
            roundDecision.action === "converge_consensus"
              ? `第 ${ticket.round} 轮达成多方联合共识，生成签字卡`
              : roundDecision.action === "escalate_matrix"
                ? `第 ${ticket.round} 轮收敛为方案对比决策矩阵，交由人工拍板`
                : `汇聚 ${ticket.assessments.length} 位成员 Agent 评估，生成联合提案`,
          durationMs: Math.max(1, Date.now() - startedAt),
          isTerminal: true,
          ok: true,
        },
      ],
      promptTokens: 0,
      completionTokens: 0,
      durationMs: Math.max(1, Date.now() - startedAt),
      proposalIds: [proposal.id],
      visibilityScope: val.visibilityScope,
      createdAt: nowIso,
    };
    this.store.insertCoordinatorRun(run);
    return { ticket: updatedTicket, run, proposal };
  }

  private sanitizeTicketForViewer(ticket: CoordinationTicket): CoordinationTicket {
    // Strip internal fallbackDraft blob from API/MCP payloads to keep payloads crisp
    const cleanContext: Record<string, unknown> = {};
    for (const key of ["sourceNodeId", "artifactId", "artifactVersion", "logicalKey"]) {
      if (ticket.contextPayload[key] !== undefined) {
        cleanContext[key] = ticket.contextPayload[key];
      }
    }
    return {
      ...ticket,
      contextPayload: cleanContext,
    };
  }

  listCoordinationTickets(
    auth: AgentAuthContext,
    projectId: string,
    options: { statuses?: CoordinationTicketStatus[]; onlyMine?: boolean; limit?: number } = {},
  ): CoordinationTicket[] {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const callerAgent = auth.agentId ? this.store.getAgent(auth.agentId) : undefined;
    if (callerAgent && callerAgent.federatedReviewEnabled === false && options.onlyMine) {
      return [];
    }
    const viewer = this.store.getMember(auth.memberId);
    const groups = this.store.listGroupsForProject(project.id, false);

    const raw = this.store.listCoordinationTicketsForProject(project.id, {
      ...(options.statuses ? { statuses: options.statuses } : {}),
      limit: options.limit ?? 40,
    });

    return raw
      .filter((t) => {
        if (
          !this.canViewerSeeVisibilityScope(
            { groupVisibility: t.groupVisibility, groupIds: t.groupIds },
            project,
            groups,
            viewer,
          )
        ) {
          return false;
        }
        if (options.onlyMine) {
          const isRequested = t.requestedMemberIds.includes(auth.memberId);
          const alreadyAssessed = t.assessments.some((a) => a.memberId === auth.memberId);
          return isRequested && !alreadyAssessed;
        }
        return true;
      })
      .map((t) => this.sanitizeTicketForViewer(t));
  }

  /**
   * Surfaces open coordination tickets awaiting this member's Agent inside `rossy_get_my_inbox`
   * and the universal Hook endpoint (`GET /api/v1/mcp/agent-dispatches/pending`).
   */
  listPendingTicketsForMemberHook(
    auth: AgentAuthContext,
    projectId?: string,
  ): Array<{
    ticketId: string;
    projectId: string;
    projectName: string;
    scenario: CoordinatorScenario;
    triggerSummary: string;
    involvedNodeIds: string[];
    proposalId?: string;
    round: number;
    maxRounds: number;
    roundBriefText?: string;
    deadlineAt: string;
    chainDossierText: string;
  }> {
    const agent = auth.agentId ? this.store.getAgent(auth.agentId) : undefined;
    if (agent && agent.federatedReviewEnabled === false) {
      return [];
    }
    const allowedProjects =
      agent && agent.allowedProjectIds.length > 0 ? new Set(agent.allowedProjectIds) : null;
    const viewer = this.store.getMember(auth.memberId);
    const openTickets = this.store.listOpenCoordinationTicketsForMember(auth.memberId, {
      ...(projectId ? { projectId } : {}),
      limit: 8,
    });

    const out: Array<{
      ticketId: string;
      projectId: string;
      projectName: string;
      scenario: CoordinatorScenario;
      triggerSummary: string;
      involvedNodeIds: string[];
      proposalId?: string;
      round: number;
      maxRounds: number;
      roundBriefText?: string;
      deadlineAt: string;
      chainDossierText: string;
    }> = [];

    for (const t of openTickets) {
      if (allowedProjects && !allowedProjects.has(t.projectId)) continue;
      const project = this.store.getProject(t.projectId);
      if (!project || project.archivedAt) continue;
      const groups = this.store.listGroupsForProject(project.id, false);
      if (
        !this.canViewerSeeVisibilityScope(
          { groupVisibility: t.groupVisibility, groupIds: t.groupIds },
          project,
          groups,
          viewer,
        )
      ) {
        continue;
      }
      out.push({
        ticketId: t.id,
        projectId: t.projectId,
        projectName: project.name,
        scenario: t.scenario,
        triggerSummary: t.triggerSummary,
        involvedNodeIds: t.involvedNodeIds,
        ...(t.proposalId ? { proposalId: t.proposalId } : {}),
        round: t.round ?? 1,
        maxRounds: t.maxRounds ?? 2,
        ...(t.roundBriefText ? { roundBriefText: t.roundBriefText } : {}),
        deadlineAt: t.deadlineAt,
        chainDossierText: t.chainDossierText.slice(0, 1800),
      });
    }
    return out;
  }

  /**
   * Phase 3: Multi-device atomic lease so two desktop apps logged in as the same member
   * never spawn duplicate local read-only CLI evaluations for the same ticket/round.
   */
  claimLocalEvalForTicket(
    auth: AgentAuthContext,
    ticketId: string,
    input: { deviceId: string; leaseSeconds?: number },
  ): { granted: boolean; holderDeviceId: string; expiresAt: string; ticket: CoordinationTicket } {
    const ticket = this.store.getCoordinationTicket(ticketId);
    if (!ticket) {
      throw this.host.access.httpError(`协同评估工单不存在：${ticketId}`, 404);
    }
    const project = this.host.access.assertCanAccessProject(auth, ticket.projectId);
    const viewer = this.store.getMember(auth.memberId);
    const groups = this.store.listGroupsForProject(project.id, false);
    if (
      !this.canViewerSeeVisibilityScope(
        { groupVisibility: ticket.groupVisibility, groupIds: ticket.groupIds },
        project,
        groups,
        viewer,
      )
    ) {
      throw this.host.access.httpError("无权认领该私密小组的协同评估工单", 403);
    }
    if (ticket.status !== "open") {
      throw this.host.access.httpError(`工单当前状态为 ${ticket.status}，无需本地评估`, 409);
    }
    if (!ticket.requestedMemberIds.includes(auth.memberId)) {
      throw this.host.access.httpError("该工单未要求你参与评估", 403);
    }
    if (ticket.assessments.some((a) => a.memberId === auth.memberId)) {
      throw this.host.access.httpError("本轮你已提交过评估结论", 409);
    }
    const deviceId = String(input.deviceId ?? "").trim().slice(0, 80);
    if (!deviceId) {
      throw this.host.access.httpError("缺少 deviceId", 400);
    }
    const entityKey = `ticket:${ticket.id}:r${ticket.round ?? 1}:m:${auth.memberId}`;
    const claim = this.store.claimLocalEvalLease({
      entityKey,
      memberId: auth.memberId,
      deviceId,
      leaseSeconds: input.leaseSeconds ?? 90,
    });
    return {
      ...claim,
      ticket: this.sanitizeTicketForViewer(ticket),
    };
  }

  releaseLocalEvalForTicket(
    auth: AgentAuthContext,
    ticketId: string,
    input: { deviceId?: string } = {},
  ): { released: boolean } {
    const ticket = this.store.getCoordinationTicket(ticketId);
    if (!ticket) return { released: false };
    const entityKey = `ticket:${ticket.id}:r${ticket.round ?? 1}:m:${auth.memberId}`;
    const released = this.store.releaseLocalEvalLease(entityKey, auth.memberId, input.deviceId);
    return { released };
  }

  submitCoordinationAssessment(
    auth: AgentAuthContext,
    ticketId: string,
    input: {
      verdict: CoordinationAssessmentVerdict;
      confidence: number;
      summary: string;
      conflictKind?: CoordinatorConflictKind;
      evidence?: Array<{
        sourceKind?: CoordinatorEvidenceSourceKind;
        sourceId?: string;
        label?: string;
        quote: string;
      }>;
      suggestedSteeringBody?: string;
      suggestedTargetNodeId?: string;
      suggestedPriority?: "normal" | "urgent";
      suggestedCommentBody?: string;
      localFilesInspected?: string[];
      negotiationAction?: NegotiationActionKind;
      hardConstraints?: string[];
      flexibilities?: string[];
      proposedContract?: StructuredContractSpec;
      acceptedContractHash?: string;
    },
  ): {
    status:
      | "recorded_awaiting_peers"
      | "advanced_to_next_round"
      | "converged_noop"
      | "converged_proposed"
      | "converged_consensus"
      | "escalated_matrix"
      | "enriched_in_place";
    ticket: CoordinationTicket;
    proposal?: CoordinatorProposal;
    pendingMemberIds: string[];
  } {
    const ticket = this.store.getCoordinationTicket(ticketId);
    if (!ticket) {
      throw this.host.access.httpError(`协同评估工单不存在：${ticketId}`, 404);
    }
    const project = this.host.access.assertCanAccessProject(auth, ticket.projectId);
    const viewer = this.store.getMember(auth.memberId);
    const groups = this.store.listGroupsForProject(project.id, false);
    if (
      !this.canViewerSeeVisibilityScope(
        { groupVisibility: ticket.groupVisibility, groupIds: ticket.groupIds },
        project,
        groups,
        viewer,
      )
    ) {
      throw this.host.access.httpError("权限不足：无权参与该私密小组的协同评估工单", 403);
    }

    const allowedVerdicts: CoordinationAssessmentVerdict[] = [
      "aligned",
      "conflict",
      "impacted",
      "needs_human",
      "abstain",
    ];
    if (!allowedVerdicts.includes(input.verdict)) {
      throw this.host.access.httpError("无效的评估结论 verdict", 400);
    }
    const summary = String(input.summary ?? "").trim().slice(0, 800);
    if (summary.length < 4) {
      throw this.host.access.httpError("请填写至少 4 个字符的评估结论 summary", 400);
    }

    const agent = auth.agentId ? this.store.getAgent(auth.agentId) : undefined;
    const agentId = agent?.id ?? auth.agentId ?? `member_${auth.memberId}`;
    const agentName = agent?.name ?? `${viewer?.displayName ?? auth.memberId} Agent`;
    const nowIso = new Date().toISOString();

    const allowedKinds: CoordinatorEvidenceSourceKind[] = [
      "artifact_diff",
      "plan_summary",
      "file_lease",
      "thread",
      "lore",
      "dag_blocker",
      "local_code",
      "contract_snapshot",
    ];
    const cleanEvidence: CoordinatorEvidenceItem[] = (input.evidence ?? [])
      .filter((e) => typeof e?.quote === "string" && e.quote.trim().length > 0)
      .slice(0, 6)
      .map((e) => ({
        sourceKind: allowedKinds.includes(e.sourceKind as CoordinatorEvidenceSourceKind)
          ? (e.sourceKind as CoordinatorEvidenceSourceKind)
          : "local_code",
        sourceId: String(e.sourceId ?? agentId).trim().slice(0, 120) || agentId,
        ...(e.label ? { label: String(e.label).trim().slice(0, 120) } : {}),
        quote: e.quote.trim().slice(0, 400),
      }));

    const allowedNegotiationActions: NegotiationActionKind[] = [
      "position",
      "accept_counter",
      "counter_propose",
      "split_scope",
      "deadlock_escalate",
    ];
    const negotiationAction: NegotiationActionKind | undefined =
      input.negotiationAction && allowedNegotiationActions.includes(input.negotiationAction)
        ? input.negotiationAction
        : undefined;
    // Mathematical halting guarantee for Round 3 (Final Vote Only): reject new counter-proposals!
    if ((ticket.round ?? 1) >= 3 && negotiationAction === "counter_propose") {
      throw this.host.access.httpError(
        "第 3 轮为最终表决轮，仅允许返回 accept_counter 或 deadlock_escalate，禁止再提出新方案",
        400,
      );
    }
    const normalizedContract = normalizeStructuredContract(input.proposedContract);
    const cleanHardConstraints = Array.isArray(input.hardConstraints)
      ? input.hardConstraints.map((s) => String(s).trim().slice(0, 220)).filter(Boolean).slice(0, 8)
      : undefined;
    const cleanFlexibilities = Array.isArray(input.flexibilities)
      ? input.flexibilities.map((s) => String(s).trim().slice(0, 220)).filter(Boolean).slice(0, 8)
      : undefined;
    const cleanAcceptedHash =
      typeof input.acceptedContractHash === "string" && input.acceptedContractHash.trim()
        ? input.acceptedContractHash.trim().slice(0, 40)
        : undefined;

    const assessment: CoordinationAssessment = {
      memberId: auth.memberId,
      ...(viewer?.displayName ? { memberName: viewer.displayName } : {}),
      agentId,
      agentName,
      verdict: input.verdict,
      confidence: Math.max(0, Math.min(1, Number(input.confidence ?? 0.85) || 0.85)),
      summary,
      ...(input.conflictKind ? { conflictKind: input.conflictKind } : {}),
      evidence: cleanEvidence,
      ...(typeof input.suggestedSteeringBody === "string" && input.suggestedSteeringBody.trim()
        ? { suggestedSteeringBody: input.suggestedSteeringBody.trim().slice(0, 1000) }
        : {}),
      ...(typeof input.suggestedTargetNodeId === "string" && input.suggestedTargetNodeId.trim()
        ? { suggestedTargetNodeId: input.suggestedTargetNodeId.trim() }
        : {}),
      ...(input.suggestedPriority === "urgent" || input.suggestedPriority === "normal"
        ? { suggestedPriority: input.suggestedPriority }
        : {}),
      ...(typeof input.suggestedCommentBody === "string" && input.suggestedCommentBody.trim()
        ? { suggestedCommentBody: input.suggestedCommentBody.trim().slice(0, 1000) }
        : {}),
      ...(Array.isArray(input.localFilesInspected) && input.localFilesInspected.length > 0
        ? {
            localFilesInspected: input.localFilesInspected
              .map((f) => String(f).trim())
              .filter(Boolean)
              .slice(0, 12),
          }
        : {}),
      round: ticket.round ?? 1,
      ...(negotiationAction ? { negotiationAction } : {}),
      ...(cleanHardConstraints && cleanHardConstraints.length > 0
        ? { hardConstraints: cleanHardConstraints }
        : {}),
      ...(cleanFlexibilities && cleanFlexibilities.length > 0
        ? { flexibilities: cleanFlexibilities }
        : {}),
      ...(normalizedContract ? { proposedContract: normalizedContract } : {}),
      ...(cleanAcceptedHash ? { acceptedContractHash: cleanAcceptedHash } : {}),
      submittedAt: nowIso,
    };

    const nextAssessments = [
      ...ticket.assessments.filter((a) => a.memberId !== auth.memberId),
      assessment,
    ];
    const updatedTicket: CoordinationTicket = {
      ...ticket,
      assessments: nextAssessments,
      updatedAt: nowIso,
    };

    // Path B: In-Place Enrichment on an existing pending proposal (late arrival OR manual "让我的 Agent 深度复核")
    if (updatedTicket.proposalId) {
      const existingProposal = this.store.getCoordinatorProposal(updatedTicket.proposalId);
      if (existingProposal && existingProposal.status === "pending") {
        this.clearTicketDeadlineTimer(updatedTicket.id);
        const allNodes = this.store.listNodes(project.id);
        const nodesById = new Map<string, StoredWorkNode>(allNodes.map((n) => [n.id, n]));
        const members = this.store.listMembersForWorkspace(ticket.workspaceId);
        const memberNameById = new Map(members.map((m) => [m.id, m.displayName]));

        const patch = buildInPlaceProposalEnrichment({
          existing: existingProposal,
          ticket: updatedTicket,
          assessment,
          nodesById,
          memberNameById,
        });

        const enrichedProposal =
          this.store.updateCoordinatorProposalEnrichment(existingProposal.id, {
            ...patch,
            updatedAt: nowIso,
          }) ?? existingProposal;

        const closedTicket: CoordinationTicket = {
          ...updatedTicket,
          status: "converged_proposed",
          updatedAt: nowIso,
        };
        this.store.upsertCoordinationTicket(closedTicket);

        this.store.insertCoordinatorRun({
          id: `crun_${randomUUID().slice(0, 10)}`,
          workspaceId: ticket.workspaceId,
          projectId: ticket.projectId,
          scenario: ticket.scenario,
          triggerSummary: `${ticket.triggerSummary}（本地 Agent 就地深度复核升级）`,
          engine: patch.engine,
          outcome: "proposed",
          outcomeReason: `${agentName} 已基于本地代码就地更新原建议卡片（零重复发卡）`,
          steps: [
            {
              step: 1,
              toolName: "federated_in_place_enrichment",
              argsSummary: JSON.stringify({
                ticketId: ticket.id,
                proposalId: existingProposal.id,
                verdict: assessment.verdict,
              }),
              outputSummary: `${agentName} 完成复核并就地升级卡片`,
              durationMs: 1,
              isTerminal: true,
              ok: true,
            },
          ],
          promptTokens: 0,
          completionTokens: 0,
          durationMs: 1,
          proposalIds: [enrichedProposal.id],
          visibilityScope: {
            groupVisibility: enrichedProposal.groupVisibility,
            groupIds: enrichedProposal.groupIds,
          },
          createdAt: nowIso,
        });

        const onlyMemberIds = this.resolveVisibilityBroadcastRecipients(project.id, {
          groupVisibility: enrichedProposal.groupVisibility,
          groupIds: enrichedProposal.groupIds,
        });
        this.realtime.broadcast({
          event: "coordinator.proposal_updated",
          workspaceId: enrichedProposal.workspaceId,
          projectId: enrichedProposal.projectId,
          ...(onlyMemberIds ? { onlyMemberIds } : {}),
          data: {
            proposalId: enrichedProposal.id,
            ticketId: closedTicket.id,
            sourceTier: enrichedProposal.sourceTier,
            enrichedByAgentName: agentName,
          },
        });

        return {
          status: "enriched_in_place",
          ticket: this.sanitizeTicketForViewer(closedTicket),
          proposal: enrichedProposal,
          pendingMemberIds: [],
        };
      }
    }

    if (ticket.status !== "open") {
      this.store.upsertCoordinationTicket(updatedTicket);
      return {
        status: "recorded_awaiting_peers",
        ticket: this.sanitizeTicketForViewer(updatedTicket),
        pendingMemberIds: [],
      };
    }

    // Path A: Ticket is `open` — check if all requested members have now replied
    this.store.upsertCoordinationTicket(updatedTicket);
    const pendingMemberIds = updatedTicket.requestedMemberIds.filter(
      (mid) => !nextAssessments.some((a) => a.memberId === mid),
    );

    if (pendingMemberIds.length === 0) {
      const converged = this.convergeFederatedTicket(updatedTicket, { partialTimeout: false });
      if (converged.advancedToRound) {
        return {
          status: "advanced_to_next_round",
          ticket: this.sanitizeTicketForViewer(converged.ticket),
          pendingMemberIds: converged.ticket.requestedMemberIds,
        };
      }
      const finalStatus =
        converged.ticket.status === "converged_consensus"
          ? "converged_consensus"
          : converged.ticket.status === "escalated_matrix"
            ? "escalated_matrix"
            : converged.proposal
              ? "converged_proposed"
              : "converged_noop";
      return {
        status: finalStatus,
        ticket: this.sanitizeTicketForViewer(converged.ticket),
        ...(converged.proposal ? { proposal: converged.proposal } : {}),
        pendingMemberIds: [],
      };
    }

    return {
      status: "recorded_awaiting_peers",
      ticket: this.sanitizeTicketForViewer(updatedTicket),
      pendingMemberIds,
    };
  }

  /**
   * 1-Click human action ("让我的 Agent 深度复核") on any pending Rules / Cloud / Partial proposal:
   * opens or re-opens a linked CoordinationTicket targeting the caller's own Agent so it can verify
   * local code and enrich the existing proposal card IN-PLACE without spawning duplicates.
   */
  requestAgentReviewForProposal(
    auth: AgentAuthContext,
    proposalId: string,
  ): { ticket: CoordinationTicket; proposal: CoordinatorProposal } {
    const proposal = this.store.getCoordinatorProposal(proposalId);
    if (!proposal) {
      throw this.host.access.httpError("协调建议不存在", 404);
    }
    const project = this.host.access.assertCanAccessProject(auth, proposal.projectId);
    const viewer = this.store.getMember(auth.memberId);
    const groups = this.store.listGroupsForProject(project.id, false);
    if (
      !this.canViewerSeeVisibilityScope(
        { groupVisibility: proposal.groupVisibility, groupIds: proposal.groupIds },
        project,
        groups,
        viewer,
      )
    ) {
      throw this.host.access.httpError("权限不足：无权查看该私密小组的协调建议", 403);
    }
    if (proposal.status !== "pending") {
      throw this.host.access.httpError(`该协调建议已处理（当前状态：${proposal.status}）`, 409);
    }

    const settings = this.loadOrDefaultStoredSettings(project);
    if (!settings.allowMemberAgentReview && !isProjectAdmin(project, viewer)) {
      throw this.host.access.httpError("当前项目仅允许项目管理员触发 AI 深度复核", 403);
    }

    const allNodes = this.store.listNodes(project.id);
    const allowedNodeIds = new Set<string>(
      allNodes
        .filter((n) => canViewNode({ node: n, project, groups, ...(viewer ? { viewer } : {}) }))
        .map((n) => n.id),
    );
    const policy = normalizeProjectCollabPolicy(project.collabPolicy);
    const dossier = buildTaskChainDossier({
      store: this.store,
      projectId: project.id,
      workspaceId: proposal.workspaceId,
      focusNodeIds: proposal.relatedNodeIds,
      allowedNodeIds,
      maxUpHops: policy.dossierMaxHops,
      maxDownHops: policy.dossierMaxHops,
      maxNodes: policy.dossierMaxNodes,
      maxChars: policy.dossierMaxChars,
    });

    const existingTicket =
      (proposal.ticketId ? this.store.getCoordinationTicket(proposal.ticketId) : undefined) ??
      this.store.findCoordinationTicketByProposalId(proposal.id);

    const now = new Date();
    const nowIso = now.toISOString();
    const deadlineAt = new Date(
      now.getTime() + Math.max(this.federatedTimeoutMsFor(settings), 300_000),
    ).toISOString();

    const ticket: CoordinationTicket = existingTicket
      ? {
          ...existingTicket,
          status: "open",
          proposalId: proposal.id,
          requestedMemberIds: Array.from(
            new Set([...existingTicket.requestedMemberIds, auth.memberId]),
          ),
          // Allow caller's Agent to re-assess freshly
          assessments: existingTicket.assessments.filter((a) => a.memberId !== auth.memberId),
          chainDossierText: dossier.text || existingTicket.chainDossierText,
          deadlineAt,
          updatedAt: nowIso,
        }
      : {
          id: `ctkt_${randomUUID().slice(0, 10)}`,
          workspaceId: proposal.workspaceId,
          projectId: proposal.projectId,
          scenario: proposal.scenario,
          dedupeKey: `manual_review:${proposal.id}`,
          triggerSummary: `人工请求本地 Agent 深度复核：“${proposal.title}”`,
          involvedNodeIds: proposal.relatedNodeIds,
          requestedMemberIds: [auth.memberId],
          groupVisibility: proposal.groupVisibility,
          groupIds: proposal.groupIds,
          chainDossierText: dossier.text,
          contextPayload: {
            allowedNodeIds: Array.from(allowedNodeIds),
            ...(proposal.actionPayload.sourceNodeId
              ? { sourceNodeId: proposal.actionPayload.sourceNodeId }
              : {}),
            ...(proposal.actionPayload.artifactId
              ? { artifactId: proposal.actionPayload.artifactId }
              : {}),
            ...(typeof proposal.actionPayload.artifactVersion === "number"
              ? { artifactVersion: proposal.actionPayload.artifactVersion }
              : {}),
            ...(proposal.actionPayload.logicalKey
              ? { logicalKey: proposal.actionPayload.logicalKey }
              : {}),
          },
          round: 1,
          maxRounds: 1,
          assessments: [],
          status: "open",
          proposalId: proposal.id,
          runId: proposal.runId,
          deadlineAt,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

    this.store.upsertCoordinationTicket(ticket);
    this.armTicketDeadlineTimer(ticket);

    const updatedProposal =
      this.store.updateCoordinatorProposalEnrichment(proposal.id, {
        ticketId: ticket.id,
        updatedAt: nowIso,
      }) ?? proposal;

    this.realtime.broadcast({
      event: "coordinator.ticket_opened",
      workspaceId: ticket.workspaceId,
      projectId: ticket.projectId,
      onlyMemberIds: [auth.memberId],
      data: {
        ticketId: ticket.id,
        proposalId: proposal.id,
        scenario: ticket.scenario,
        requestedMemberIds: ticket.requestedMemberIds,
        involvedNodeIds: ticket.involvedNodeIds,
        deadlineAt: ticket.deadlineAt,
      },
    });

    return {
      ticket: this.sanitizeTicketForViewer(ticket),
      proposal: updatedProposal,
    };
  }

  /**
   * Project admin action: immediately converge an open coordination ticket using existing
   * assessments (L2 partial convergence) or trigger L3/L4 fallback if zero assessments arrived.
   */
  async forceConvergeTicket(
    auth: AgentAuthContext,
    ticketId: string,
  ): Promise<{
    ticket: CoordinationTicket;
    run?: CoordinatorRun;
    proposal?: CoordinatorProposal;
  }> {
    const ticket = this.store.getCoordinationTicket(ticketId);
    if (!ticket) {
      throw this.host.access.httpError(`协同评估工单不存在：${ticketId}`, 404);
    }
    const project = this.host.access.assertCanAccessProject(auth, ticket.projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可手动提前收敛工单", 403);
    }
    if (ticket.status !== "open") {
      throw this.host.access.httpError(`工单已结束（当前状态：${ticket.status}）`, 409);
    }
    const timer = this.ticketTimers.get(ticket.id);
    if (timer) {
      clearTimeout(timer);
      this.ticketTimers.delete(ticket.id);
    }
    const res = await this.handleTicketDeadline(ticket.id);
    if (!res) {
      throw this.host.access.httpError("工单已由其他请求处理完成", 409);
    }
    return {
      ticket: this.sanitizeTicketForViewer(res.ticket),
      ...(res.run ? { run: res.run } : {}),
      ...(res.proposal ? { proposal: res.proposal } : {}),
    };
  }

  // =========================================================================
  // 4. Manual On-Demand Trigger (for Demo, Debugging & Immediate Patrol)
  // =========================================================================

  async triggerManualCheck(
    auth: AgentAuthContext,
    projectId: string,
    input: {
      scenario?: CoordinatorScenario;
      nodeId?: string;
      artifactId?: string;
      bypassRateLimit?: boolean;
    } = {},
  ): Promise<{ run: CoordinatorRun | null; message: string }> {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const nowMs = Date.now();
    const last = this.manualTriggerByProject.get(project.id) ?? 0;
    if (!input.bypassRateLimit && nowMs - last < MANUAL_TRIGGER_COOLDOWN_MS) {
      const waitSec = Math.ceil((MANUAL_TRIGGER_COOLDOWN_MS - (nowMs - last)) / 1000);
      throw this.host.access.httpError(`手动巡检冷却中，请 ${waitSec} 秒后再试`, 429);
    }
    this.manualTriggerByProject.set(project.id, nowMs);

    const scenario: CoordinatorScenario = input.scenario ?? "blocker_cascade";
    if (input.nodeId) {
      this.host.access.assertCanAccessNode(auth, input.nodeId);
    }

    const job: CoordinatorJob = {
      id: `cjob_${randomUUID().slice(0, 10)}`,
      workspaceId: project.workspaceId ?? "ws_default",
      projectId: project.id,
      scenario,
      dedupeKey: `manual:${scenario}:${project.id}:${nowMs}`,
      triggerEvent: "manual_trigger",
      payload: {
        manual: true,
        ...(scenario === "handoff_drift"
          ? { sourceNodeId: input.nodeId ?? "", artifactId: input.artifactId ?? "" }
          : scenario === "plan_alignment"
            ? { triggerNodeId: input.nodeId ?? "", triggerMemberId: auth.memberId }
            : {}),
      },
      runAt: new Date(nowMs).toISOString(),
      status: "pending",
      attempts: 0,
      createdAt: new Date(nowMs).toISOString(),
      updatedAt: new Date(nowMs).toISOString(),
    };
    this.store.upsertCoordinatorJob(job);
    const run = await this.executeJob(job.id);
    if (!run) {
      return {
        run: null,
        message: "目前没有需要检查的新改动",
      };
    }
    return {
      run,
      message:
        run.proposalIds.length > 0
          ? `检查完成，生成 ${run.proposalIds.length} 条协作提醒`
          : `检查完成：${run.outcomeReason || "当前一切顺畅，无需打扰大家"}`,
    };
  }

  // =========================================================================
  // 5. Strict Consent-First Proposal Resolution
  // =========================================================================

  private canViewerSeeVisibilityScope(
    scope: CoordinatorVisibilityScope,
    project: Project,
    groups: ProjectGroup[],
    viewer?: Member,
  ): boolean {
    if (!viewer) return scope.groupVisibility !== "group_only";
    if (scope.groupVisibility !== "group_only") return true;
    if (isProjectAdmin(project, viewer)) return true;
    if (scope.groupIds.length === 0) return false;
    return groups.some(
      (g) => scope.groupIds.includes(g.id) && g.memberIds.includes(viewer.id),
    );
  }

  resolveProposal(
    auth: AgentAuthContext,
    proposalId: string,
    input: {
      decision: "accept" | "edit_and_accept" | "dismiss";
      /** Consent-First: explicit steering bodies to push to the caller's OWN nodes/agents. */
      applySteerings?: Array<{
        targetNodeId: string;
        targetMemberId?: string;
        targetAgentId?: string;
        body: string;
        priority?: "normal" | "urgent";
      }>;
      /** Optional public alignment comment (allowed for upstream/peers/admins without touching others' Agents). */
      postComment?: boolean;
      commentNodeId?: string;
      commentBody?: string;
      note?: string;
      /** Phase 2: selected optionId when resolving a `negotiation_decision_matrix` proposal. */
      chosenOptionId?: string;
      /** Phase 2: when true on consensus/decision, also persist agreed contract to Project Team Lore. */
      saveConsensusToLore?: boolean;
    },
  ): {
    proposal: CoordinatorProposal;
    createdSteerings: SteeringDirective[];
    createdComment?: ThreadItem;
    createdLoreId?: string;
  } {
    const proposal = this.store.getCoordinatorProposal(proposalId);
    if (!proposal) {
      throw this.host.access.httpError("协调建议不存在", 404);
    }
    const project = this.host.access.assertCanAccessProject(auth, proposal.projectId);
    const viewer = this.store.getMember(auth.memberId);
    const groups = this.store.listGroupsForProject(project.id, false);
    if (
      !this.canViewerSeeVisibilityScope(
        { groupVisibility: proposal.groupVisibility, groupIds: proposal.groupIds },
        project,
        groups,
        viewer,
      )
    ) {
      throw this.host.access.httpError("权限不足：无权查看该私密小组的协调建议", 403);
    }

    if (proposal.status !== "pending") {
      throw this.host.access.httpError(`该协调建议已处理（当前状态：${proposal.status}）`, 409);
    }

    const isPublisherScopeAssist =
      proposal.actionPayload.driftRole === "unknown_scope_assist";
    const isAdmin = Boolean(viewer && isProjectAdmin(project, viewer));
    const isTarget = proposal.targetMemberIds.includes(auth.memberId);
    const ownsRelatedNode = proposal.relatedNodeIds.some((nid) =>
      this.store.getNode(nid)?.ownerMemberIds.includes(auth.memberId),
    );
    if (isPublisherScopeAssist) {
      if (!isTarget) {
        throw this.host.access.httpError("仅该版本的发布人可查看或处理此影响范围建议", 403);
      }
    } else if (!isAdmin && !isTarget && !ownsRelatedNode) {
      throw this.host.access.httpError("仅涉事节点负责人、目标成员或项目管理员可处理此协调建议", 403);
    }

    const nowIso = new Date().toISOString();
    const noteClean = input.note?.trim().slice(0, 400);

    if (input.decision === "dismiss") {
      this.store.updateCoordinatorProposalResolution(proposal.id, {
        status: "dismissed",
        resolvedByMemberId: auth.memberId,
        ...(noteClean ? { resolvedActionNote: noteClean } : {}),
        updatedAt: nowIso,
      });
      const updated = this.store.getCoordinatorProposal(proposal.id) ?? {
        ...proposal,
        status: "dismissed" as const,
        resolvedByMemberId: auth.memberId,
        updatedAt: nowIso,
      };
      this.realtime.broadcast({
        event: "coordinator.proposal_resolved",
        workspaceId: proposal.workspaceId,
        projectId: proposal.projectId,
        ...(isPublisherScopeAssist ? { onlyMemberIds: proposal.targetMemberIds } : {}),
        data: { proposalId: proposal.id, status: updated.status },
      });
      return { proposal: updated, createdSteerings: [] };
    }

    const createdSteerings: SteeringDirective[] = [];
    let createdComment: ThreadItem | undefined;
    let createdLoreId: string | undefined;
    const createdEntityIds: string[] = [];

    // Phase 2: Decision Matrix Option Selection (still strictly enforces Consent-First!)
    const chosenOption =
      input.chosenOptionId && Array.isArray(proposal.actionPayload.decisionOptions)
        ? proposal.actionPayload.decisionOptions.find((o) => o.optionId === input.chosenOptionId)
        : undefined;
    if (input.chosenOptionId && !chosenOption) {
      throw this.host.access.httpError(`无效的决策方案选项：${input.chosenOptionId}`, 400);
    }

    const effectiveSourceTargets = chosenOption
      ? chosenOption.steeringTargets
      : (proposal.actionPayload.steeringTargets ?? []);

    // Determine steering items to push (for chosenOption, only auto-select caller's own owned targets;
    // teammates' nodes receive a public decision alignment comment so Consent-First is NEVER violated)
    const requestedSteerings =
      input.applySteerings !== undefined
        ? input.applySteerings
        : !input.postComment
          ? effectiveSourceTargets
              .filter((t) => {
                if (t.targetMemberId !== auth.memberId) return false;
                const n = this.store.getNode(t.targetNodeId);
                return Boolean(n?.ownerMemberIds.includes(auth.memberId));
              })
              .map((t) => ({
                targetNodeId: t.targetNodeId,
                targetMemberId: t.targetMemberId,
                ...(t.targetAgentId ? { targetAgentId: t.targetAgentId } : {}),
                body: t.suggestedSteeringBody,
                priority: t.priority,
              }))
          : [];

    // STRICT CONSENT-FIRST GUARD:
    // Nobody (not even upstream or project admin) may push a SteeringDirective directly
    // into ANOTHER member's personal Agent. Only the target member themselves may authorize it.
    for (const s of requestedSteerings) {
      const targetNode = this.store.getNode(s.targetNodeId);
      if (!targetNode || targetNode.projectId !== project.id) {
        throw this.host.access.httpError(`目标节点不存在或不属于当前项目（${s.targetNodeId}）`, 400);
      }
      const effectiveTargetMemberId = s.targetMemberId?.trim() || auth.memberId;
      if (effectiveTargetMemberId !== auth.memberId) {
        throw this.host.access.httpError(
          "基于本人同意优先（Consent-First）原则，仅目标节点负责人本人可将纠偏指令推送给其个人 Agent；如需提醒队友，请改用“发公开评论对齐”。",
          403,
        );
      }
      if (!targetNode.ownerMemberIds.includes(auth.memberId)) {
        throw this.host.access.httpError(
          "仅目标节点负责人本人可通过此提案向该节点的个人 Agent 发送纠偏指令；非负责人请使用“发公开评论对齐”。",
          403,
        );
      }
    }

    // If caller attempted accept without owning any target node and without postComment/chosenOption, fail clearly
    if (
      requestedSteerings.length === 0 &&
      !input.postComment &&
      !chosenOption &&
      (proposal.actionPayload.steeringTargets?.length ?? 0) > 0
    ) {
      throw this.host.access.httpError(
        "基于本人同意优先（Consent-First）原则，该建议面向队友的个人 Agent，需由对方本人确认推送；你可以改用“发公开评论对齐”提醒对方。",
        403,
      );
    }

    for (const s of requestedSteerings) {
      const matchedTemplate = (proposal.actionPayload.steeringTargets ?? []).find(
        (t) => t.targetNodeId === s.targetNodeId && t.targetMemberId === auth.memberId,
      );
      const quote =
        matchedTemplate?.quote ??
        proposal.evidence[0]?.quote;
      const directive = this.host.intel.createSteeringDirective({
        auth,
        nodeId: s.targetNodeId,
        targetMemberId: auth.memberId,
        ...(s.targetAgentId ? { targetAgentId: s.targetAgentId } : {}),
        priority: s.priority ?? matchedTemplate?.priority ?? "normal",
        body: s.body,
        ...(matchedTemplate?.artifactId ?? proposal.actionPayload.artifactId
          ? { artifactId: matchedTemplate?.artifactId ?? proposal.actionPayload.artifactId }
          : {}),
        ...(typeof (matchedTemplate?.artifactVersion ?? proposal.actionPayload.artifactVersion) === "number"
          ? {
              artifactVersion:
                matchedTemplate?.artifactVersion ?? proposal.actionPayload.artifactVersion,
            }
          : {}),
        ...(quote ? { quote } : {}),
      });
      createdSteerings.push(directive);
      createdEntityIds.push(directive.id);
    }

    if (input.postComment || chosenOption) {
      const targetNodeId =
        input.commentNodeId?.trim() ||
        proposal.actionPayload.suggestedCommentNodeId ||
        proposal.relatedNodeIds[0];
      if (!targetNodeId || !proposal.relatedNodeIds.includes(targetNodeId)) {
        throw this.host.access.httpError("评论目标节点不在当前提案关联节点内", 400);
      }
      this.host.access.assertCanAccessNode(auth, targetNodeId);
      const body = chosenOption
        ? `【多轮协商拍板】已决定采用 ${chosenOption.label}：${chosenOption.summary}${noteClean ? `\n备注：${noteClean}` : ""}`
        : (input.commentBody ?? proposal.actionPayload.suggestedCommentBody ?? "").trim() ||
          `【协调对齐】${proposal.title}\n${proposal.rationale}`;
      createdComment = this.host.collab.addComment({
        nodeId: targetNodeId,
        authorMemberId: auth.memberId,
        body,
      });
      createdEntityIds.push(createdComment.id);
    }

    // Optional Phase 2 Consensus -> Team Lore persistence
    if (input.saveConsensusToLore) {
      const loreTitle =
        chosenOption?.contract?.title
          ? `协商拍板：${chosenOption.contract.title}`
          : proposal.actionPayload.suggestedLoreTitle ?? proposal.title;
      const loreBody = chosenOption?.contract
        ? `${chosenOption.contract.items.join("；")}${chosenOption.contract.compatibilityNote ? `（兼容：${chosenOption.contract.compatibilityNote}）` : ""}`
        : proposal.actionPayload.suggestedLoreBody ?? proposal.rationale;
      try {
        const lore = this.host.intel.createProjectLore({
          auth,
          projectId: project.id,
          title: loreTitle.slice(0, 120),
          body: loreBody.slice(0, 800),
          category: "decision",
          ...(proposal.relatedNodeIds[0] ? { sourceNodeId: proposal.relatedNodeIds[0] } : {}),
          pinned: true,
        });
        createdLoreId = lore.id;
        createdEntityIds.push(lore.id);
      } catch {
        // Non-fatal if lore creation fails
      }
    }

    const nextStatus: CoordinatorProposalStatus =
      input.decision === "edit_and_accept" ? "edited_and_accepted" : "accepted";

    this.store.updateCoordinatorProposalResolution(proposal.id, {
      status: nextStatus,
      resolvedByMemberId: auth.memberId,
      ...(noteClean || chosenOption
        ? {
            resolvedActionNote: [
              chosenOption ? `已采用 ${chosenOption.label}` : "",
              noteClean ?? "",
            ]
              .filter(Boolean)
              .join("；"),
          }
        : {}),
      createdEntityIds,
      updatedAt: nowIso,
    });

    const updated = this.store.getCoordinatorProposal(proposal.id) ?? {
      ...proposal,
      status: nextStatus,
      resolvedByMemberId: auth.memberId,
      createdEntityIds,
      updatedAt: nowIso,
    };

    this.realtime.broadcast({
      event: "coordinator.proposal_resolved",
      workspaceId: proposal.workspaceId,
      projectId: proposal.projectId,
      data: {
        proposalId: proposal.id,
        status: updated.status,
        ...(chosenOption ? { chosenOptionId: chosenOption.optionId } : {}),
        createdEntityIds,
      },
    });

    return {
      proposal: updated,
      createdSteerings,
      ...(createdComment ? { createdComment } : {}),
      ...(createdLoreId ? { createdLoreId } : {}),
    };
  }

  // =========================================================================
  // 6. Visibility-Safe Queries, Snapshot Summary & Health Metrics
  // =========================================================================

  listProposals(
    projectId: string,
    viewerMemberId?: string,
    options: {
      statuses?: CoordinatorProposalStatus[];
      nodeId?: string;
      limit?: number;
    } = {},
  ): CoordinatorProposal[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    this.store.expireStaleCoordinatorProposals(new Date().toISOString());

    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    const groups = this.store.listGroupsForProject(projectId, false);
    const visibleNodeIds = new Set(
      this.store
        .listNodes(projectId)
        .filter((n) => canViewNode({ node: n, project, groups, ...(viewer ? { viewer } : {}) }))
        .map((n) => n.id),
    );

    const list = this.store.listCoordinatorProposals(projectId, {
      ...(options.statuses ? { statuses: options.statuses } : {}),
      limit: options.limit ?? 80,
    });

    return list
      .filter((p) => {
        if (
          !this.canViewerSeeVisibilityScope(
            { groupVisibility: p.groupVisibility, groupIds: p.groupIds },
            project,
            groups,
            viewer,
          )
        ) {
          return false;
        }
        // R4: publisher-only unknown_scope_assist proposals are strictly restricted to targetMemberIds.
        if (
          viewerMemberId &&
          p.actionPayload.driftRole === "unknown_scope_assist" &&
          !p.targetMemberIds.includes(viewerMemberId)
        ) {
          return false;
        }
        if (options.nodeId && !p.relatedNodeIds.includes(options.nodeId)) {
          return false;
        }
        return true;
      })
      .map((p) => ({
        ...p,
        relatedNodeIds: p.relatedNodeIds.filter((id) => visibleNodeIds.has(id)),
      }));
  }

  listRuns(
    projectId: string,
    viewerMemberId?: string,
    limit = 30,
  ): CoordinatorRun[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    const groups = this.store.listGroupsForProject(projectId, false);
    return this.store
      .listCoordinatorRuns(projectId, { limit: Math.min(100, Math.max(1, limit)) })
      .filter((r) => this.canViewerSeeVisibilityScope(r.visibilityScope, project, groups, viewer));
  }

  getStatusSummary(projectId: string, viewerMemberId?: string): CoordinatorStatusSummary {
    const project = this.store.getProject(projectId);
    if (!project) {
      return {
        enabled: false,
        mode: "rules_only",
        configuredLlm: false,
        trialAvailable: Boolean(this.trialLlm),
        todayCardsUsed: 0,
        maxCardsPerDay: 5,
        todayTokensUsed: 0,
        dailyTokenLimit: 100_000,
        pendingProposalCount: 0,
        recentNoopCount: 0,
        recentProposalCount: 0,
        acceptanceRate: null,
      };
    }

    const settings = this.loadOrDefaultStoredSettings(project);
    const dayStart = startOfUtcDayIso();
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const visibleProposals = this.listProposals(projectId, viewerMemberId, { limit: 120 });
    const pendingProposalCount = visibleProposals.filter((p) => p.status === "pending").length;

    const recentProposals = visibleProposals.filter((p) => p.createdAt >= sevenDaysAgo);
    let accepted = 0;
    let dismissed = 0;
    for (const p of recentProposals) {
      if (p.status === "accepted" || p.status === "edited_and_accepted") accepted++;
      else if (p.status === "dismissed") dismissed++;
    }
    const resolved = accepted + dismissed;

    const recentRuns = this.listRuns(projectId, viewerMemberId, 100).filter(
      (r) => r.createdAt >= sevenDaysAgo,
    );
    const recentNoopCount = recentRuns.filter(
      (r) => r.outcome === "noop" || r.outcome === "noop_low_confidence",
    ).length;

    const configuredLlm =
      Boolean(settings.apiBaseUrl && settings.model) ||
      ((settings.mode === "trial_llm" ||
        (settings.mode === "federated_agents" && settings.fallbackPolicy === "cloud_then_rules")) &&
        Boolean(this.trialLlm));
    const openTicketCount = this.store
      .listCoordinationTicketsForProject(projectId, { statuses: ["open"], limit: 50 })
      .filter((t) =>
        this.canViewerSeeVisibilityScope(
          { groupVisibility: t.groupVisibility, groupIds: t.groupIds },
          project,
          this.store.listGroupsForProject(projectId, false),
          viewerMemberId ? this.store.getMember(viewerMemberId) : undefined,
        ),
      ).length;

    const effectiveTokenLimit =
      settings.mode === "trial_llm" && this.trialLlm
        ? this.trialLlm.dailyTokenLimit
        : settings.dailyTokenLimit;
    const todayTokensUsed =
      settings.mode === "trial_llm" && this.trialLlm
        ? this.store.sumWorkspaceTrialTokensSince(settings.workspaceId, dayStart)
        : this.store.sumCoordinatorTokensSince(projectId, dayStart);

    return {
      enabled: settings.enabled,
      mode: settings.mode,
      configuredLlm,
      trialAvailable: Boolean(this.trialLlm),
      todayCardsUsed: this.store.countCoordinatorProposalsSince(projectId, dayStart),
      maxCardsPerDay: settings.maxProactiveCardsPerDay,
      todayTokensUsed,
      dailyTokenLimit: effectiveTokenLimit,
      pendingProposalCount,
      openTicketCount,
      recentNoopCount,
      recentProposalCount: recentProposals.length,
      acceptanceRate: resolved > 0 ? Math.round((accepted / resolved) * 1000) / 1000 : null,
    };
  }

  getHealthMetrics(
    auth: AgentAuthContext,
    projectId: string,
    windowDays = 14,
  ): CoordinatorHealthMetrics {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const settings = this.loadOrDefaultStoredSettings(project);
    const days = Math.max(1, Math.min(90, Math.round(Number(windowDays) || 14)));
    const sinceIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const dayStart = startOfUtcDayIso();

    const runs = this.listRuns(projectId, auth.memberId, 200).filter(
      (r) => r.createdAt >= sinceIso,
    );
    const proposals = this.listProposals(projectId, auth.memberId, { limit: 200 }).filter(
      (p) => p.createdAt >= sinceIso,
    );
    const openTicketCount = this.listCoordinationTickets(auth, projectId, {
      statuses: ["open"],
      limit: 50,
    }).length;

    let federatedRuns = 0;
    let noopRuns = 0;
    let proposedRuns = 0;
    let guardrailRejectedRuns = 0;
    let rulesFallbackRuns = 0;
    let errorRuns = 0;
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;

    for (const r of runs) {
      totalPromptTokens += r.promptTokens;
      totalCompletionTokens += r.completionTokens;
      if (r.engine.startsWith("federated")) federatedRuns++;
      if (r.outcome === "noop" || r.outcome === "noop_low_confidence") noopRuns++;
      else if (r.outcome === "proposed") proposedRuns++;
      else if (r.outcome === "guardrail_rejected") guardrailRejectedRuns++;
      else if (r.outcome === "rules_fallback") rulesFallbackRuns++;
      else if (r.outcome === "error" || r.outcome === "aborted_budget") errorRuns++;
    }

    let pendingProposals = 0;
    let acceptedProposals = 0;
    let editedProposals = 0;
    let dismissedProposals = 0;
    for (const p of proposals) {
      if (p.status === "pending") pendingProposals++;
      else if (p.status === "accepted") acceptedProposals++;
      else if (p.status === "edited_and_accepted") editedProposals++;
      else if (p.status === "dismissed") dismissedProposals++;
    }

    const resolved = acceptedProposals + editedProposals + dismissedProposals;
    const effectiveTokenLimit =
      settings.mode === "trial_llm" && this.trialLlm
        ? this.trialLlm.dailyTokenLimit
        : settings.dailyTokenLimit;
    const todayTokensUsed =
      settings.mode === "trial_llm" && this.trialLlm
        ? this.store.sumWorkspaceTrialTokensSince(settings.workspaceId, dayStart)
        : this.store.sumCoordinatorTokensSince(projectId, dayStart);

    return {
      projectId,
      windowDays: days,
      totalRuns: runs.length,
      federatedRuns,
      openTicketCount,
      noopRuns,
      proposedRuns,
      guardrailRejectedRuns,
      rulesFallbackRuns,
      errorRuns,
      noopRate: runs.length > 0 ? Math.round((noopRuns / runs.length) * 1000) / 1000 : null,
      totalProposals: proposals.length,
      pendingProposals,
      acceptedProposals,
      editedProposals,
      dismissedProposals,
      acceptanceRate:
        resolved > 0
          ? Math.round(((acceptedProposals + editedProposals) / resolved) * 1000) / 1000
          : null,
      totalPromptTokens,
      totalCompletionTokens,
      todayTokensUsed,
      dailyTokenLimit: effectiveTokenLimit,
      todayCardsUsed: this.store.countCoordinatorProposalsSince(projectId, dayStart),
      maxCardsPerDay: settings.maxProactiveCardsPerDay,
    };
  }
}

import type { AuthenticatedUser, DeviceSettingsV2, SavedAccountProfile } from "./types";

const PROFILES_KEY = "rossy_saved_profiles_v1";
const ACTIVE_PROFILE_KEY = "rossy_active_profile_id_v1";
const SERVER_URL_KEY = "rossy_server_url";
const DEVICE_SETTINGS_KEY = "rossy_device_settings_v2";
const KEYCHAIN_PLACEHOLDER = "__keychain__";

/**
 * F12 + B-12 fix: In Tauri desktop runtime on macOS, session tokens are kept in macOS Keychain
 * (`dev.rossy.desktop`) and hydrated into `keychainTokenCache`. Only profiles that are
 * *confirmed* saved in Keychain (`keychainBackedIds`) are written with `__keychain__` in
 * `localStorage`, so non-macOS fallbacks never get clobbered on subsequent `saveProfiles` calls.
 */
const keychainTokenCache = new Map<string, string>();
const keychainBackedIds = new Set<string>();

function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function keychainKeyForProfile(profileId: string): string {
  // Deterministic safe key containing only [A-Za-z0-9_.-:]
  let hash = 2166136261;
  for (let i = 0; i < profileId.length; i += 1) {
    hash ^= profileId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `session_${(hash >>> 0).toString(16)}`;
}

async function invokeKeychain<T>(cmd: string, args: Record<string, unknown>): Promise<T | null> {
  if (!isTauriEnv()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<T>(cmd, args);
  } catch {
    return null;
  }
}

function readRawProfiles(): SavedAccountProfile[] {
  try {
    const raw = localStorage.getItem(PROFILES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedAccountProfile[]) : [];
  } catch {
    return [];
  }
}

/**
 * Call once before React renders (main.tsx): loads Keychain-backed tokens into memory and
 * transparently migrates any pre-F12 plaintext tokens out of localStorage into macOS Keychain.
 */
export async function hydrateKeychainTokens(): Promise<void> {
  if (!isTauriEnv()) return;
  const profiles = readRawProfiles();
  if (profiles.length === 0) return;

  let migrated = false;
  const nextProfiles: SavedAccountProfile[] = [];

  for (const p of profiles) {
    const kKey = keychainKeyForProfile(p.id);
    if (p.sessionToken && p.sessionToken !== KEYCHAIN_PLACEHOLDER) {
      // Legacy plaintext token in localStorage -> migrate into macOS Keychain.
      keychainTokenCache.set(p.id, p.sessionToken);
      const saved = await invokeKeychain<boolean>("save_secret_token", {
        key: kKey,
        value: p.sessionToken,
      });
      if (saved) {
        keychainBackedIds.add(p.id);
        nextProfiles.push({ ...p, sessionToken: KEYCHAIN_PLACEHOLDER });
        migrated = true;
      } else {
        nextProfiles.push(p);
      }
    } else if (p.sessionToken === KEYCHAIN_PLACEHOLDER) {
      const token = await invokeKeychain<string | null>("load_secret_token", { key: kKey });
      if (token) {
        keychainBackedIds.add(p.id);
        keychainTokenCache.set(p.id, token);
      }
      nextProfiles.push(p);
    } else {
      nextProfiles.push(p);
    }
  }

  if (migrated) {
    localStorage.setItem(PROFILES_KEY, JSON.stringify(nextProfiles));
  }

  // Migrate legacy plaintext Tier-1 API key out of localStorage into macOS Keychain.
  const legacyKey = localStorage.getItem("rossy_tier1_api_key")?.trim();
  if (legacyKey) {
    const saved = await invokeKeychain<boolean>("save_secret_token", {
      key: "tier1_api_key",
      value: legacyKey,
    });
    if (saved) {
      localStorage.removeItem("rossy_tier1_api_key");
      const ds = loadDeviceSettings();
      saveDeviceSettings({ ...ds, tier1HasKeychainKey: true });
    }
  }
}

export function getConfiguredDefaultServerUrl(): string | null {
  try {
    const configured = (
      (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_DEFAULT_SERVER_URL ?? ""
    )
      .trim()
      .replace(/\/$/, "");
    if (configured.startsWith("http://") || configured.startsWith("https://")) {
      return configured;
    }
  } catch {
    // Non-Vite runtime (e.g. Node unit tests)
  }
  return null;
}

export function isLocalServerUrl(url: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(url.trim().replace(/\/$/, ""));
}

export function detectDefaultServerUrl(): string {
  const configured = getConfiguredDefaultServerUrl();
  if (typeof window === "undefined") return configured ?? "http://127.0.0.1:4310";
  const saved = localStorage.getItem(SERVER_URL_KEY);
  if (saved) return saved.replace(/\/$/, "");
  const isTauri = "__TAURI_INTERNALS__" in window;
  const origin = window.location.origin;
  // When opened via Sync Server's built-in Web Companion, automatically point to current origin!
  if (
    !isTauri &&
    origin.startsWith("http") &&
    !origin.includes(":5173") &&
    !origin.includes(":1420")
  ) {
    return origin.replace(/\/$/, "");
  }
  return configured ?? "http://127.0.0.1:4310";
}

export function listSavedProfiles(): SavedAccountProfile[] {
  return readRawProfiles().map((p) => {
    if (p.sessionToken === KEYCHAIN_PLACEHOLDER) {
      return { ...p, sessionToken: keychainTokenCache.get(p.id) ?? "" };
    }
    return p;
  });
}

function saveProfiles(profiles: SavedAccountProfile[]): void {
  const sanitized = profiles.map((p) => {
    if (
      isTauriEnv() &&
      keychainBackedIds.has(p.id) &&
      p.sessionToken &&
      p.sessionToken !== KEYCHAIN_PLACEHOLDER
    ) {
      keychainTokenCache.set(p.id, p.sessionToken);
      return { ...p, sessionToken: KEYCHAIN_PLACEHOLDER };
    }
    return p;
  });
  localStorage.setItem(PROFILES_KEY, JSON.stringify(sanitized));
}

/**
 * Consume `?profile=<id>` exactly once at startup: persist it as this tab's active
 * profile (sessionStorage) and strip it from the URL. Afterwards the query string no
 * longer overrides account switches made inside the UI.
 */
export function consumeProfileQueryParam(): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    const queryProfile = url.searchParams.get("profile");
    if (!queryProfile) return;
    sessionStorage.setItem(ACTIVE_PROFILE_KEY, queryProfile);
    url.searchParams.delete("profile");
    window.history.replaceState(window.history.state, "", url.toString());
  } catch {
    // ignore malformed URLs / unavailable storage
  }
}

export function getActiveProfileId(): string | null {
  if (typeof window !== "undefined") {
    const tabProfile = sessionStorage.getItem(ACTIVE_PROFILE_KEY);
    if (tabProfile) return tabProfile;
  }
  return localStorage.getItem(ACTIVE_PROFILE_KEY);
}

export function setActiveProfileId(profileId: string | null): void {
  if (profileId) {
    sessionStorage.setItem(ACTIVE_PROFILE_KEY, profileId);
    localStorage.setItem(ACTIVE_PROFILE_KEY, profileId);
  } else {
    sessionStorage.removeItem(ACTIVE_PROFILE_KEY);
    localStorage.removeItem(ACTIVE_PROFILE_KEY);
  }
}

export function isProfileSessionValid(
  profile: SavedAccountProfile | null | undefined,
): boolean {
  return Boolean(profile && !profile.expired && profile.sessionToken.trim());
}

export function getActiveProfile(): SavedAccountProfile | null {
  const profiles = listSavedProfiles();
  if (profiles.length === 0) return null;
  const activeId = getActiveProfileId();
  if (activeId) {
    const matched = profiles.find((p) => p.id === activeId);
    if (matched) return matched;
  }
  return profiles[0] ?? null;
}

export function upsertSavedProfile(
  serverUrl: string,
  user: AuthenticatedUser,
  sessionToken: string,
): SavedAccountProfile {
  const cleanUrl = serverUrl.replace(/\/$/, "");
  const id = `${cleanUrl}::${user.workspace.id}::${user.member.id}`;
  const profile: SavedAccountProfile = {
    id,
    serverUrl: cleanUrl,
    workspaceId: user.workspace.id,
    workspaceName: user.workspace.name,
    memberId: user.member.id,
    email: user.member.email ?? `${user.member.id}@rossy.local`,
    displayName: user.member.displayName,
    workspaceRole: user.member.workspaceRole ?? "member",
    ...(user.member.githubLogin ? { githubLogin: user.member.githubLogin } : {}),
    sessionToken,
    expired: false,
    authMode: user.authMode,
    addedAt: new Date().toISOString(),
  };
  const normalizedEmail = (user.member.email ?? "").trim().toLowerCase();
  const existing = listSavedProfiles().filter(
    (p) =>
      p.id !== id &&
      !(
        p.expired &&
        p.serverUrl === cleanUrl &&
        normalizedEmail &&
        p.email.trim().toLowerCase() === normalizedEmail
      ),
  );
  // Save plaintext first until Keychain confirms persistence (B-12: avoids losing token on non-macOS).
  saveProfiles([profile, ...existing]);
  if (isTauriEnv()) {
    keychainTokenCache.set(id, sessionToken);
    void invokeKeychain<boolean>("save_secret_token", {
      key: keychainKeyForProfile(id),
      value: sessionToken,
    }).then((ok) => {
      if (ok) {
        keychainBackedIds.add(id);
        saveProfiles(listSavedProfiles());
      }
    });
  }
  setActiveProfileId(id);
  localStorage.setItem(SERVER_URL_KEY, cleanUrl);
  return profile;
}

export function markProfileExpired(profileId: string, expired = true): SavedAccountProfile[] {
  const profiles = listSavedProfiles().map((p) =>
    p.id === profileId ? { ...p, expired, ...(expired ? { sessionToken: "" } : {}) } : p,
  );
  if (expired) {
    keychainTokenCache.delete(profileId);
    keychainBackedIds.delete(profileId);
    if (isTauriEnv()) {
      void invokeKeychain<boolean>("delete_secret_token", {
        key: keychainKeyForProfile(profileId),
      });
    }
  }
  saveProfiles(profiles);
  return listSavedProfiles();
}

export async function saveSecretValue(key: string, value: string): Promise<boolean> {
  if (!isTauriEnv()) return false;
  const ok = await invokeKeychain<boolean>("save_secret_token", { key, value });
  return Boolean(ok);
}

export async function loadSecretValue(key: string): Promise<string | null> {
  if (!isTauriEnv()) return null;
  return invokeKeychain<string | null>("load_secret_token", { key });
}

export async function deleteSecretValue(key: string): Promise<boolean> {
  if (!isTauriEnv()) return false;
  const ok = await invokeKeychain<boolean>("delete_secret_token", { key });
  return Boolean(ok);
}

export const DEFAULT_DEVICE_SETTINGS: DeviceSettingsV2 = {
  version: 2,
  repoPath: "",
  repoPathsByProject: {},
  autoWatchEnabled: false,
  autoWatchTargetNodeId: "",
  autoWatchIntervalSec: 12,
  tier1Enabled: true,
  tier1ApiBase: "",
  tier1Model: "gpt-4o-mini",
  tier1HasKeychainKey: false,
  preferredRunner: "auto",
  customRunnerPaths: {},
  preferredReviewAgentId: "",
  canvasInputMode: "auto",
  themeMode: "light",
  uiDensity: "comfortable",
  defaultCanvasLayout: "free",
  defaultUnmatchedDisplay: "dim",
  canvasOverlays: {
    showLeases: true,
    showPresence: true,
    showCoordinatorBadges: true,
  },
  presencePrivacy: "full",
  sidebarVisible: true,
  sidebarPinned: false,
  proactiveResponder: {
    enabled: false,
    runner: "auto",
    timeoutSeconds: 60,
    maxRunsPerHour: 10,
    autoVoteTriage: true,
    autoEvalTickets: true,
    respectDnd: true,
    activeCodexThreadId: "",
  },
  notifications: {
    desktopEnabled: true,
    requests: true,
    elicitations: true,
    drafts: true,
    conflicts: true,
    handoffs: true,
    annotations: true,
    coordinatorProposals: true,
    coordinationTickets: true,
    planReviews: true,
    agentErrors: true,
    leaseConflicts: true,
    steering: true,
    soundMode: "subtle",
    allowUrgentBypassDnd: true,
    mutedProjectIds: [],
    dndEnabled: false,
    dndStart: "22:00",
    dndEnd: "09:00",
  },
};

export function loadDeviceSettings(): DeviceSettingsV2 {
  if (typeof window === "undefined") return { ...DEFAULT_DEVICE_SETTINGS };
  try {
    const raw = localStorage.getItem(DEVICE_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DeviceSettingsV2>;
      return {
        ...DEFAULT_DEVICE_SETTINGS,
        ...parsed,
        version: 2,
        repoPathsByProject: {
          ...(DEFAULT_DEVICE_SETTINGS.repoPathsByProject ?? {}),
          ...(parsed.repoPathsByProject ?? {}),
        },
        customRunnerPaths: {
          ...(DEFAULT_DEVICE_SETTINGS.customRunnerPaths ?? {}),
          ...(parsed.customRunnerPaths ?? {}),
        },
        canvasOverlays: {
          showLeases: parsed.canvasOverlays?.showLeases ?? true,
          showPresence: parsed.canvasOverlays?.showPresence ?? true,
          showCoordinatorBadges: parsed.canvasOverlays?.showCoordinatorBadges ?? true,
        },
        proactiveResponder: {
          ...DEFAULT_DEVICE_SETTINGS.proactiveResponder!,
          ...(parsed.proactiveResponder ?? {}),
        },
        notifications: {
          ...DEFAULT_DEVICE_SETTINGS.notifications,
          ...(parsed.notifications ?? {}),
          mutedProjectIds: Array.isArray(parsed.notifications?.mutedProjectIds)
            ? parsed.notifications.mutedProjectIds
            : [],
        },
      };
    }
  } catch {
    // fall through to migration
  }

  // One-time migration from legacy fragmented localStorage keys
  let legacyRepoPath = localStorage.getItem("rossy_last_repo_path") ?? "";
  let legacyAutoWatchEnabled = false;
  let legacyAutoWatchTargetNodeId = "";
  try {
    const aw = localStorage.getItem("rossy_auto_watch_v1");
    if (aw) {
      const parsed = JSON.parse(aw) as {
        enabled?: boolean;
        repoPath?: string;
        targetNodeId?: string;
      };
      legacyAutoWatchEnabled = Boolean(parsed.enabled);
      if (parsed.repoPath) legacyRepoPath = parsed.repoPath;
      if (parsed.targetNodeId) legacyAutoWatchTargetNodeId = parsed.targetNodeId;
    }
  } catch {
    // ignore malformed legacy state
  }

  const migrated: DeviceSettingsV2 = {
    ...DEFAULT_DEVICE_SETTINGS,
    repoPath: legacyRepoPath,
    autoWatchEnabled: legacyAutoWatchEnabled,
    autoWatchTargetNodeId: legacyAutoWatchTargetNodeId,
    tier1Enabled: localStorage.getItem("rossy_tier1_enabled") !== "false",
    tier1ApiBase: localStorage.getItem("rossy_tier1_api_base") ?? "",
    tier1Model: localStorage.getItem("rossy_tier1_model") || "gpt-4o-mini",
  };
  saveDeviceSettings(migrated);
  return migrated;
}

export function saveDeviceSettings(next: DeviceSettingsV2): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(DEVICE_SETTINGS_KEY, JSON.stringify({ ...next, version: 2 }));
  } catch {
    // ignore quota errors
  }
}

export function updateProfileMemberMetadata(
  profileId: string,
  patch: Partial<
    Pick<SavedAccountProfile, "displayName" | "workspaceName" | "workspaceRole" | "githubLogin">
  >,
): void {
  const profiles = listSavedProfiles().map((p) =>
    p.id === profileId ? { ...p, ...patch } : p,
  );
  saveProfiles(profiles);
}

/**
 * Re-point an existing profile at a new server address (e.g. LAN IP vs localhost for the
 * same Sync Server). The profile id is kept stable so the active-profile pointer survives.
 */
export function updateProfileServerUrl(profileId: string, serverUrl: string): void {
  const cleanUrl = serverUrl.replace(/\/$/, "");
  const profiles = listSavedProfiles().map((p) =>
    p.id === profileId ? { ...p, serverUrl: cleanUrl } : p,
  );
  saveProfiles(profiles);
  localStorage.setItem(SERVER_URL_KEY, cleanUrl);
}

export function removeSavedProfile(profileId: string): SavedAccountProfile | null {
  keychainTokenCache.delete(profileId);
  if (isTauriEnv()) {
    void invokeKeychain<boolean>("delete_secret_token", {
      key: keychainKeyForProfile(profileId),
    });
  }
  const remaining = listSavedProfiles().filter((p) => p.id !== profileId);
  saveProfiles(remaining);
  const next = remaining[0] ?? null;
  setActiveProfileId(next?.id ?? null);
  if (next) {
    localStorage.setItem(SERVER_URL_KEY, next.serverUrl);
  }
  return next;
}

/**
 * Parses either a plain invite code (`INV-XXXX-XXXX`) or a deep link
 * (`rossy://join?server=https://rossy.team.com&code=INV-XXXX-XXXX` or `https://.../join?code=...`).
 */
export function parseInviteInput(raw: string): { serverUrl?: string; inviteCode: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { inviteCode: "" };
  try {
    if (trimmed.startsWith("rossy://") || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      const parsed = new URL(trimmed);
      const code = parsed.searchParams.get("code") ?? parsed.searchParams.get("invite") ?? "";
      const serverParam = parsed.searchParams.get("server");
      const serverUrl =
        serverParam?.trim() ||
        (trimmed.startsWith("http") ? parsed.origin : undefined);
      return {
        ...(serverUrl ? { serverUrl: serverUrl.replace(/\/$/, "") } : {}),
        inviteCode: code.trim() || trimmed,
      };
    }
  } catch {
    // treat as plain code
  }
  return { inviteCode: trimmed };
}

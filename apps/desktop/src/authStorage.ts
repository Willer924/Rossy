import type { AuthenticatedUser, SavedAccountProfile } from "./types";

const PROFILES_KEY = "rossy_saved_profiles_v1";
const ACTIVE_PROFILE_KEY = "rossy_active_profile_id_v1";
const SERVER_URL_KEY = "rossy_server_url";

export function detectDefaultServerUrl(): string {
  if (typeof window === "undefined") return "http://127.0.0.1:4310";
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
  return "http://127.0.0.1:4310";
}

export function listSavedProfiles(): SavedAccountProfile[] {
  try {
    const raw = localStorage.getItem(PROFILES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedAccountProfile[]) : [];
  } catch {
    return [];
  }
}

function saveProfiles(profiles: SavedAccountProfile[]): void {
  localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles));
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
    authMode: user.authMode,
    addedAt: new Date().toISOString(),
  };
  const existing = listSavedProfiles().filter((p) => p.id !== id);
  saveProfiles([profile, ...existing]);
  setActiveProfileId(id);
  localStorage.setItem(SERVER_URL_KEY, cleanUrl);
  return profile;
}

export function updateProfileMemberMetadata(
  profileId: string,
  patch: Partial<Pick<SavedAccountProfile, "displayName" | "workspaceRole" | "githubLogin">>,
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

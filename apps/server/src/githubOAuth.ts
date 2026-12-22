import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { AuthenticatedUser, Project } from "../../../packages/protocol/src/index.ts";
import { normalizeLocale, type RossyLocale } from "./email.ts";

export interface GitHubOAuthProfile {
  githubId: string;
  login: string;
  name: string;
  email: string;
  emailVerified: boolean;
}

export interface GitHubOAuthClient {
  isConfigured(): boolean;
  getConfiguredCallbackUrl?(): string | undefined;
  buildAuthorizeUrl(state: string, redirectUri: string): string;
  exchangeCodeForProfile(code: string, redirectUri: string): Promise<GitHubOAuthProfile>;
}

export interface GitHubOAuthStatePayload {
  nonce: string;
  inviteCode?: string;
  locale: RossyLocale;
  returnOrigin: string;
  redirectUri: string;
  exp: number;
}

export interface PendingGitHubExchange {
  sessionToken: string;
  user: AuthenticatedUser;
  isNewUser: boolean;
  project?: Project;
  expiresAt: number;
}

export function resolveSafeReturnOrigin(
  rawReturnOrigin: string | null | undefined,
  allowedOrigins: string[],
): { ok: true; origin: string } | { ok: false; error: string } {
  const normalizedAllowed: string[] = [];
  for (const raw of allowedOrigins) {
    if (!raw) continue;
    try {
      const u = new URL(raw.trim());
      if ((u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password) {
        if (!normalizedAllowed.includes(u.origin)) {
          normalizedAllowed.push(u.origin);
        }
      }
    } catch {
      // ignore invalid entries
    }
  }

  const trimmed = typeof rawReturnOrigin === "string" ? rawReturnOrigin.trim() : "";
  if (!trimmed) {
    const fallback = normalizedAllowed[0];
    if (!fallback) {
      return { ok: false, error: "Unable to determine safe returnOrigin" };
    }
    return { ok: true, origin: fallback };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid returnOrigin URL" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Unsupported returnOrigin protocol" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Credentials are not allowed in returnOrigin" };
  }

  const isLoopback =
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]");

  if (isLoopback || normalizedAllowed.includes(parsed.origin)) {
    return { ok: true, origin: parsed.origin };
  }

  return { ok: false, error: "Disallowed returnOrigin (open redirect blocked)" };
}

export class GitHubHttpOAuthClient implements GitHubOAuthClient {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly callbackUrl?: string;

  constructor(options?: { clientId?: string; clientSecret?: string; callbackUrl?: string }) {
    this.clientId = (options?.clientId ?? process.env.ROSSY_GITHUB_CLIENT_ID ?? "").trim();
    this.clientSecret = (
      options?.clientSecret ??
      process.env.ROSSY_GITHUB_CLIENT_SECRET ??
      ""
    ).trim();
    const cb = (options?.callbackUrl ?? process.env.ROSSY_GITHUB_CALLBACK_URL ?? "").trim();
    if (cb) {
      this.callbackUrl = cb;
    }
  }

  isConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  getConfiguredCallbackUrl(): string | undefined {
    return this.callbackUrl;
  }

  buildAuthorizeUrl(state: string, redirectUri: string): string {
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      scope: "read:user user:email",
      state,
    });
    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  async exchangeCodeForProfile(code: string, redirectUri: string): Promise<GitHubOAuthProfile> {
    if (!this.isConfigured()) {
      throw new Error("GitHub OAuth is not configured");
    }
    const cleanCode = code.trim();
    if (!cleanCode) {
      throw new Error("Missing GitHub authorization code");
    }

    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": "Rossy-Sync-Server",
      },
      body: JSON.stringify({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        code: cleanCode,
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const tokenData = (await tokenRes.json().catch(() => ({}))) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };

    if (!tokenRes.ok || !tokenData.access_token) {
      const detail = tokenData.error_description || tokenData.error || `HTTP ${tokenRes.status}`;
      throw new Error(`GitHub OAuth token exchange failed: ${detail}`);
    }

    const apiHeaders = {
      authorization: `Bearer ${tokenData.access_token}`,
      accept: "application/vnd.github+json",
      "user-agent": "Rossy-Sync-Server",
      "x-github-api-version": "2022-11-28",
    };

    const userRes = await fetch("https://api.github.com/user", {
      headers: apiHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    if (!userRes.ok) {
      throw new Error(`GitHub user profile request failed: HTTP ${userRes.status}`);
    }
    const userData = (await userRes.json()) as {
      id?: number | string;
      login?: string;
      name?: string | null;
      email?: string | null;
    };

    const githubId = userData.id !== undefined && userData.id !== null ? String(userData.id).trim() : "";
    const login = (userData.login ?? "").trim();
    if (!githubId || !login) {
      throw new Error("GitHub user profile missing id or login");
    }
    const name = (userData.name ?? "").trim() || login;

    let email = "";
    let emailVerified = false;
    try {
      const emailsRes = await fetch("https://api.github.com/user/emails", {
        headers: apiHeaders,
        signal: AbortSignal.timeout(10_000),
      });
      if (emailsRes.ok) {
        const emails = (await emailsRes.json()) as Array<{
          email?: string;
          primary?: boolean;
          verified?: boolean;
        }>;
        if (Array.isArray(emails)) {
          const verifiedPrimary = emails.find(
            (e) => e.verified === true && e.primary === true && typeof e.email === "string" && e.email.trim(),
          );
          const firstVerified = emails.find(
            (e) => e.verified === true && typeof e.email === "string" && e.email.trim(),
          );
          const picked = verifiedPrimary ?? firstVerified;
          if (picked?.email) {
            email = picked.email.trim().toLowerCase();
            emailVerified = true;
          }
        }
      }
    } catch {
      // Fall back to GitHub noreply email below.
    }

    if (!email) {
      email = `${githubId}+${login}@users.noreply.github.com`.toLowerCase();
      emailVerified = false;
    }

    return {
      githubId,
      login,
      name,
      email,
      emailVerified,
    };
  }
}

export class GitHubOAuthSessionManager {
  private readonly secret: string;
  private readonly pendingNonces = new Map<string, number>();
  private readonly exchangeCodes = new Map<string, PendingGitHubExchange>();

  constructor(secret?: string) {
    this.secret = (secret ?? "").trim() || randomBytes(32).toString("hex");
  }

  private sign(payloadB64: string): string {
    return createHmac("sha256", this.secret)
      .update(`rossy-gh-oauth-state-v1:${payloadB64}`)
      .digest("base64url");
  }

  private pruneExpired(nowMs = Date.now()): void {
    for (const [nonce, exp] of this.pendingNonces) {
      if (exp <= nowMs) this.pendingNonces.delete(nonce);
    }
    for (const [code, entry] of this.exchangeCodes) {
      if (entry.expiresAt <= nowMs) this.exchangeCodes.delete(code);
    }
  }

  createState(
    input: {
      inviteCode?: string;
      locale?: string;
      returnOrigin: string;
      redirectUri: string;
    },
    ttlMs = 10 * 60 * 1000,
    nowMs = Date.now(),
  ): string {
    this.pruneExpired(nowMs);
    const nonce = randomBytes(16).toString("hex");
    const exp = nowMs + ttlMs;
    const payload: GitHubOAuthStatePayload = {
      nonce,
      ...(input.inviteCode?.trim() ? { inviteCode: input.inviteCode.trim() } : {}),
      locale: normalizeLocale(input.locale),
      returnOrigin: input.returnOrigin,
      redirectUri: input.redirectUri,
      exp,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const signature = this.sign(payloadB64);
    this.pendingNonces.set(nonce, exp);
    return `${payloadB64}.${signature}`;
  }

  verifyAndConsumeState(
    rawState: string | null | undefined,
    nowMs = Date.now(),
  ): { ok: true; payload: GitHubOAuthStatePayload } | { ok: false; reason: string } {
    this.pruneExpired(nowMs);
    if (!rawState || typeof rawState !== "string") {
      return { ok: false, reason: "missing_state" };
    }
    const dotIdx = rawState.indexOf(".");
    if (dotIdx <= 0 || dotIdx !== rawState.lastIndexOf(".")) {
      return { ok: false, reason: "malformed_state" };
    }
    const payloadB64 = rawState.slice(0, dotIdx);
    const providedSig = rawState.slice(dotIdx + 1);
    const expectedSig = this.sign(payloadB64);

    const actualBuf = Buffer.from(providedSig, "utf8");
    const expectedBuf = Buffer.from(expectedSig, "utf8");
    if (actualBuf.length === 0 || actualBuf.length !== expectedBuf.length) {
      return { ok: false, reason: "bad_signature" };
    }
    if (!timingSafeEqual(actualBuf, expectedBuf)) {
      return { ok: false, reason: "bad_signature" };
    }

    let parsed: Partial<GitHubOAuthStatePayload>;
    try {
      parsed = JSON.parse(
        Buffer.from(payloadB64, "base64url").toString("utf8"),
      ) as Partial<GitHubOAuthStatePayload>;
    } catch {
      return { ok: false, reason: "invalid_payload" };
    }

    if (
      typeof parsed.nonce !== "string" ||
      !parsed.nonce ||
      typeof parsed.returnOrigin !== "string" ||
      !parsed.returnOrigin ||
      typeof parsed.redirectUri !== "string" ||
      !parsed.redirectUri ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp)
    ) {
      return { ok: false, reason: "incomplete_payload" };
    }

    if (parsed.exp <= nowMs) {
      this.pendingNonces.delete(parsed.nonce);
      return { ok: false, reason: "expired_state" };
    }

    if (!this.pendingNonces.has(parsed.nonce)) {
      return { ok: false, reason: "replayed_or_unknown_state" };
    }
    this.pendingNonces.delete(parsed.nonce);

    return {
      ok: true,
      payload: {
        nonce: parsed.nonce,
        ...(typeof parsed.inviteCode === "string" && parsed.inviteCode.trim()
          ? { inviteCode: parsed.inviteCode.trim() }
          : {}),
        locale: normalizeLocale(parsed.locale),
        returnOrigin: parsed.returnOrigin,
        redirectUri: parsed.redirectUri,
        exp: parsed.exp,
      },
    };
  }

  createExchangeCode(
    entry: Omit<PendingGitHubExchange, "expiresAt">,
    ttlMs = 60_000,
    nowMs = Date.now(),
  ): string {
    this.pruneExpired(nowMs);
    const code = `ghx_${randomBytes(24).toString("base64url")}`;
    this.exchangeCodes.set(code, {
      ...entry,
      expiresAt: nowMs + ttlMs,
    });
    return code;
  }

  consumeExchangeCode(code: string, nowMs = Date.now()): PendingGitHubExchange | undefined {
    this.pruneExpired(nowMs);
    const trimmed = code.trim();
    if (!trimmed) return undefined;
    const found = this.exchangeCodes.get(trimmed);
    if (!found) return undefined;
    this.exchangeCodes.delete(trimmed);
    if (found.expiresAt <= nowMs) return undefined;
    return found;
  }
}

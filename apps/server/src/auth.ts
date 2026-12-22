import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  scrypt,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

const SCRYPT_KEYLEN = 64;

function scryptAsync(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEYLEN, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export function hashPassword(password: string): string {
  const normalized = password.trim();
  if (normalized.length < 6) {
    throw new Error("密码长度至少为 6 位");
  }
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(normalized, salt, SCRYPT_KEYLEN).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actual = scryptSync(password.trim(), salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(expectedHex, "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

/** Non-blocking scrypt hash (runs on Node libuv threadpool so concurrent auth never stalls SSE/HTTP). */
export async function hashPasswordAsync(password: string): Promise<string> {
  const normalized = password.trim();
  if (normalized.length < 6) {
    throw new Error("密码长度至少为 6 位");
  }
  const salt = randomBytes(16).toString("hex");
  const derived = (await scryptAsync(normalized, salt)).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

/** Non-blocking scrypt verification compatible with hashes created by `hashPassword` / `hashPasswordAsync`. */
export async function verifyPasswordAsync(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actual = await scryptAsync(password.trim(), salt);
  const expected = Buffer.from(expectedHex, "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function hashSessionToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

export function hashAgentToken(rawToken: string): string {
  return createHash("sha256").update(`rossy-agent-tok-v1:${rawToken}`).digest("hex");
}

export function generateNumericOtpCode(digits = 6): string {
  const max = 10 ** digits;
  return randomInt(0, max).toString().padStart(digits, "0");
}

export function hashVerificationCode(email: string, purpose: string, code: string): string {
  return createHash("sha256")
    .update(`rossy-otp-v1:${normalizeEmail(email)}:${purpose}:${code.trim()}`)
    .digest("hex");
}

export function verifyVerificationCodeHash(
  email: string,
  purpose: string,
  code: string,
  expectedHash: string,
): boolean {
  const actual = Buffer.from(hashVerificationCode(email, purpose, code), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  if (actual.length === 0 || actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export interface AuthChallenge {
  challengeId: string;
  salt: string;
  difficulty: number;
  expiresAt: string;
  signature: string;
}

export interface AuthChallengeProof extends AuthChallenge {
  nonce: string;
}

export function hasLeadingZeroBits(digest: Buffer, bits: number): boolean {
  if (bits <= 0) return true;
  const fullBytes = Math.floor(bits / 8);
  const remBits = bits % 8;
  for (let i = 0; i < fullBytes; i++) {
    if (digest[i] !== 0) return false;
  }
  if (remBits > 0) {
    const mask = (0xff << (8 - remBits)) & 0xff;
    if (((digest[fullBytes] ?? 0xff) & mask) !== 0) return false;
  }
  return true;
}

export function signAuthChallenge(
  secret: string,
  payload: Omit<AuthChallenge, "signature">,
): string {
  return createHmac("sha256", secret)
    .update(
      `rossy-challenge-v1:${payload.challengeId}:${payload.salt}:${payload.difficulty}:${payload.expiresAt}`,
    )
    .digest("hex");
}

export function createSignedAuthChallenge(
  secret: string,
  difficulty: number,
  ttlMs = 5 * 60 * 1000,
): AuthChallenge {
  const challengeId = `chg_${randomBytes(12).toString("hex")}`;
  const salt = randomBytes(12).toString("hex");
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  const payload = { challengeId, salt, difficulty, expiresAt };
  return {
    ...payload,
    signature: signAuthChallenge(secret, payload),
  };
}

export function verifyAuthChallengeProof(
  secret: string,
  proof: Partial<AuthChallengeProof> | undefined | null,
  minDifficulty: number,
  nowMs = Date.now(),
): { ok: true; challengeId: string; expiresAtMs: number } | { ok: false; reason: string } {
  if (
    !proof ||
    typeof proof.challengeId !== "string" ||
    typeof proof.salt !== "string" ||
    typeof proof.difficulty !== "number" ||
    typeof proof.expiresAt !== "string" ||
    typeof proof.signature !== "string" ||
    typeof proof.nonce !== "string"
  ) {
    return { ok: false, reason: "missing_fields" };
  }
  if (proof.difficulty < minDifficulty || proof.difficulty > 24) {
    return { ok: false, reason: "invalid_difficulty" };
  }
  const expiresAtMs = Date.parse(proof.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    return { ok: false, reason: "expired" };
  }
  const expectedSigHex = signAuthChallenge(secret, {
    challengeId: proof.challengeId,
    salt: proof.salt,
    difficulty: proof.difficulty,
    expiresAt: proof.expiresAt,
  });
  const actualBuf = Buffer.from(proof.signature, "hex");
  const expectedBuf = Buffer.from(expectedSigHex, "hex");
  if (actualBuf.length === 0 || actualBuf.length !== expectedBuf.length) {
    return { ok: false, reason: "bad_signature" };
  }
  if (!timingSafeEqual(actualBuf, expectedBuf)) {
    return { ok: false, reason: "bad_signature" };
  }
  const digest = createHash("sha256")
    .update(`${proof.challengeId}:${proof.salt}:${proof.nonce}`)
    .digest();
  if (!hasLeadingZeroBits(digest, proof.difficulty)) {
    return { ok: false, reason: "invalid_proof" };
  }
  return { ok: true, challengeId: proof.challengeId, expiresAtMs };
}

export function generateUserSessionToken(): { rawToken: string; tokenHash: string } {
  const rawToken = `rsy_usr_${randomBytes(24).toString("base64url")}`;
  return { rawToken, tokenHash: hashSessionToken(rawToken) };
}

const INVITE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export function generateInviteCode(): string {
  const bytes = randomBytes(8);
  let raw = "";
  for (let i = 0; i < 8; i++) {
    raw += INVITE_ALPHABET[bytes[i]! % INVITE_ALPHABET.length];
  }
  return `INV-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;

  constructor(options: { maxAttempts?: number; windowMs?: number } = {}) {
    this.maxAttempts = options.maxAttempts ?? 25;
    this.windowMs = options.windowMs ?? 5 * 60 * 1000;
  }

  /** Number of tracked keys (exposed for tests / diagnostics). */
  get size(): number {
    return this.hits.size;
  }

  /** S19: drop keys whose timestamps have all fallen out of the window so the map cannot grow forever. */
  prune(now: number = Date.now()): void {
    const cutoff = now - this.windowMs;
    for (const [key, stamps] of this.hits) {
      const live = stamps.filter((ts) => ts >= cutoff);
      if (live.length === 0) this.hits.delete(key);
      else if (live.length !== stamps.length) this.hits.set(key, live);
    }
    this.lastPruneAt = now;
  }

  private lastPruneAt = Date.now();

  checkAndRecord(key: string): void {
    const now = Date.now();
    if (now - this.lastPruneAt >= this.windowMs || this.hits.size > 10_000) {
      this.prune(now);
    }
    const cutoff = now - this.windowMs;
    const prev = (this.hits.get(key) ?? []).filter((ts) => ts >= cutoff);
    if (prev.length >= this.maxAttempts) {
      const err = new Error("请求过于频繁，请稍后再试") as Error & { statusCode?: number };
      err.statusCode = 429;
      throw err;
    }
    prev.push(now);
    this.hits.set(key, prev);
  }
}

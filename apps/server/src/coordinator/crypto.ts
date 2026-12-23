import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CIPHER_PREFIX = "enc:v1:";
const KEY_SALT = "rossy-coordinator-secret-v1";

/**
 * Resolves a stable 32-byte AES-256-GCM key for encrypting BYOK coordinator API keys at rest.
 * Priority:
 * 1. Explicit env var `ROSSY_SECRET_ENCRYPTION_KEY` (recommended for strict cloud deployments)
 * 2. Local persisted key file `<dbDir>/.rossy-secret.key` (chmod 0600) for single-team self-hosting
 * 3. Ephemeral in-memory key (for `:memory:` SQLite tests)
 */
export class CoordinatorSecretCipher {
  private readonly key: Buffer;
  readonly keySource: "env" | "file" | "ephemeral";

  constructor(options: { dbDir?: string | null; envSecret?: string } = {}) {
    const rawEnv = (options.envSecret ?? process.env.ROSSY_SECRET_ENCRYPTION_KEY ?? "").trim();
    if (rawEnv.length > 0) {
      this.key = scryptSync(rawEnv, KEY_SALT, 32);
      this.keySource = "env";
      return;
    }

    if (options.dbDir && existsSync(options.dbDir)) {
      const keyFile = join(options.dbDir, ".rossy-secret.key");
      try {
        if (existsSync(keyFile)) {
          const persisted = readFileSync(keyFile, "utf8").trim();
          if (persisted.length >= 16) {
            this.key = scryptSync(persisted, KEY_SALT, 32);
            this.keySource = "file";
            return;
          }
        } else {
          const generated = randomBytes(32).toString("hex");
          writeFileSync(keyFile, `${generated}\n`, { mode: 0o600 });
          try {
            chmodSync(keyFile, 0o600);
          } catch {
            // ignore chmod errors on platforms like Windows
          }
          this.key = scryptSync(generated, KEY_SALT, 32);
          this.keySource = "file";
          return;
        }
      } catch {
        // fallback to ephemeral key if filesystem is read-only
      }
    }

    this.key = randomBytes(32);
    this.keySource = "ephemeral";
  }

  encrypt(plaintext: string): string {
    const clean = plaintext.trim();
    if (!clean) return "";
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${CIPHER_PREFIX}${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
  }

  decrypt(ciphertext: string): string {
    const clean = ciphertext.trim();
    if (!clean) return "";
    if (!clean.startsWith(CIPHER_PREFIX)) {
      // Never silently accept unexpected unencrypted strings unless empty
      throw new Error("无效的密文格式");
    }
    const rest = clean.slice(CIPHER_PREFIX.length);
    const parts = rest.split(":");
    if (parts.length !== 3) {
      throw new Error("密文段数损坏");
    }
    const [ivHex, tagHex, dataHex] = parts;
    if (!ivHex || !tagHex || !dataHex) {
      throw new Error("密文字段缺失");
    }
    const iv = Buffer.from(ivHex, "hex");
    const authTag = Buffer.from(tagHex, "hex");
    const data = Buffer.from(dataHex, "hex");
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString("utf8");
  }
}

/**
 * Produces a non-sensitive display hint (e.g. `sk-••••a9f2`) for UI settings without exposing the key.
 */
export function maskApiKeyHint(rawKey: string): string {
  const clean = rawKey.trim();
  if (!clean) return "";
  if (clean.length <= 8) {
    return "••••••";
  }
  const prefix = clean.slice(0, Math.min(4, clean.length - 4));
  const suffix = clean.slice(-4);
  return `${prefix}••••${suffix}`;
}

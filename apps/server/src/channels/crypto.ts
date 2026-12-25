import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Validates a Unix timestamp in seconds (used by Feishu and WeCom callbacks) against
 * a replay window (default ±300 seconds / 5 minutes).
 */
export function verifyTimestampFreshnessSeconds(
  timestampSec: string,
  maxSkewSeconds = 300,
  nowMs: number = Date.now(),
): boolean {
  if (!timestampSec || !/^\d+$/.test(timestampSec.trim())) return false;
  const tsMs = Number(timestampSec.trim()) * 1000;
  if (!Number.isFinite(tsMs)) return false;
  return Math.abs(nowMs - tsMs) <= maxSkewSeconds * 1000;
}

// =============================================================================
// Feishu / Lark Open Platform Crypto
// =============================================================================

export function computeFeishuSignature(
  timestamp: string,
  nonce: string,
  encryptKey: string,
  rawBody: string,
): string {
  return createHash("sha256")
    .update(`${timestamp}${nonce}${encryptKey}${rawBody}`, "utf8")
    .digest("hex");
}

export function verifyFeishuSignature(
  timestamp: string,
  nonce: string,
  encryptKey: string,
  rawBody: string,
  remoteSignatureHex: string,
): boolean {
  if (!timestamp || !nonce || !encryptKey || !remoteSignatureHex) return false;
  const expected = computeFeishuSignature(timestamp, nonce, encryptKey, rawBody);
  return safeEqualStrings(expected.toLowerCase(), remoteSignatureHex.trim().toLowerCase());
}

export function encryptFeishuPayload(
  plaintext: string,
  encryptKey: string,
  ivOverride?: Buffer,
): string {
  const key = createHash("sha256").update(encryptKey, "utf8").digest();
  const iv = ivOverride ?? randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, encrypted]).toString("base64");
}

export function decryptFeishuPayload(encryptBase64: string, encryptKey: string): string {
  const key = createHash("sha256").update(encryptKey, "utf8").digest();
  const raw = Buffer.from(encryptBase64.trim(), "base64");
  if (raw.length <= 16) {
    throw new Error("飞书密文长度无效");
  }
  const iv = raw.subarray(0, 16);
  const ciphertext = raw.subarray(16);
  const decipher = createDecipheriv("aes-256-cbc", key, iv);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}

// =============================================================================
// DingTalk Enterprise Robot Callback Crypto (HMAC-SHA256 + 1h Replay Window)
// =============================================================================

export function computeDingTalkCallbackSignature(
  timestampMs: string,
  appSecret: string,
): string {
  const stringToSign = `${timestampMs}\n${appSecret}`;
  return createHmac("sha256", appSecret).update(stringToSign, "utf8").digest("base64");
}

export function verifyDingTalkCallbackSignature(
  timestampMs: string,
  remoteSignBase64: string,
  appSecret: string,
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string } {
  if (!timestampMs || !remoteSignBase64 || !appSecret) {
    return { ok: false, reason: "缺少钉钉签名头 timestamp / sign 或应用密钥" };
  }
  const ts = Number(timestampMs);
  if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > 3600 * 1000) {
    return { ok: false, reason: "钉钉回调时间戳已超过 1 小时有效期" };
  }
  const expected = computeDingTalkCallbackSignature(timestampMs, appSecret);
  if (!safeEqualStrings(expected, remoteSignBase64.trim())) {
    return { ok: false, reason: "钉钉回调 HMAC-SHA256 签名校验未通过" };
  }
  return { ok: true };
}

// =============================================================================
// WeCom (企业微信) WXBizMsgCrypt Pure Node 24 Implementation
// NOTE: WeCom uses 32-byte block PKCS#7 padding (NOT standard 16-byte AES padding).
// =============================================================================

const WECOM_BLOCK_SIZE = 32;

export function pkcs7Pad32(input: Buffer): Buffer {
  let padLen = WECOM_BLOCK_SIZE - (input.length % WECOM_BLOCK_SIZE);
  if (padLen === 0) padLen = WECOM_BLOCK_SIZE;
  const pad = Buffer.alloc(padLen, padLen);
  return Buffer.concat([input, pad]);
}

export function pkcs7Unpad32(input: Buffer): Buffer {
  if (input.length === 0) {
    throw new Error("企业微信解密数据为空");
  }
  const padLen = input[input.length - 1]!;
  if (padLen < 1 || padLen > WECOM_BLOCK_SIZE || padLen > input.length) {
    throw new Error(`企业微信 PKCS#7 填充字节无效 (${padLen})`);
  }
  for (let i = input.length - padLen; i < input.length; i += 1) {
    if (input[i] !== padLen) {
      throw new Error("企业微信 PKCS#7 填充校验失败");
    }
  }
  return input.subarray(0, input.length - padLen);
}

export function computeWeComMsgSignature(
  token: string,
  timestamp: string,
  nonce: string,
  encrypt: string,
): string {
  const joined = [token, timestamp, nonce, encrypt].sort().join("");
  return createHash("sha1").update(joined, "utf8").digest("hex");
}

export function verifyWeComMsgSignature(
  token: string,
  timestamp: string,
  nonce: string,
  encrypt: string,
  remoteSignature: string,
): boolean {
  if (!token || !timestamp || !nonce || !encrypt || !remoteSignature) return false;
  const expected = computeWeComMsgSignature(token, timestamp, nonce, encrypt);
  return safeEqualStrings(expected.toLowerCase(), remoteSignature.trim().toLowerCase());
}

function decodeWeComAesKey(encodingAesKey: string): Buffer {
  const clean = encodingAesKey.trim();
  const key = Buffer.from(clean.endsWith("=") ? clean : `${clean}=`, "base64");
  if (key.length !== 32) {
    throw new Error("企业微信 EncodingAESKey 长度必须为 43 位 Base64（解码 32 字节）");
  }
  return key;
}

export function encryptWeComPayload(
  plaintext: string,
  encodingAesKey: string,
  corpId: string,
  random16Override?: Buffer,
): string {
  const key = decodeWeComAesKey(encodingAesKey);
  const iv = key.subarray(0, 16);
  const prefix = random16Override ?? randomBytes(16);
  const msgBuf = Buffer.from(plaintext, "utf8");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(msgBuf.length, 0);
  const corpBuf = Buffer.from(corpId, "utf8");
  const padded = pkcs7Pad32(Buffer.concat([prefix, lenBuf, msgBuf, corpBuf]));
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString("base64");
}

export function decryptWeComPayload(
  encryptBase64: string,
  encodingAesKey: string,
  expectedCorpId?: string,
): { message: string; receiveId: string } {
  const key = decodeWeComAesKey(encodingAesKey);
  const iv = key.subarray(0, 16);
  const ciphertext = Buffer.from(encryptBase64.trim(), "base64");
  if (ciphertext.length === 0 || ciphertext.length % 16 !== 0) {
    throw new Error("企业微信密文块长度无效");
  }
  const decipher = createDecipheriv("aes-256-cbc", key, iv);
  decipher.setAutoPadding(false);
  const raw = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const unpadded = pkcs7Unpad32(raw);
  if (unpadded.length < 20) {
    throw new Error("企业微信解密包头不完整");
  }
  const msgLen = unpadded.readUInt32BE(16);
  if (20 + msgLen > unpadded.length) {
    throw new Error("企业微信消息长度字段越界");
  }
  const message = unpadded.subarray(20, 20 + msgLen).toString("utf8");
  const receiveId = unpadded.subarray(20 + msgLen).toString("utf8");
  if (expectedCorpId && receiveId && receiveId !== expectedCorpId) {
    throw new Error(`企业微信 CorpID 校验失败（期望 ${expectedCorpId}，收到 ${receiveId}）`);
  }
  return { message, receiveId };
}

/**
 * Lightweight, zero-dependency top-level XML child parser for WeCom `<xml>...</xml>` envelopes.
 * Parses ONLY direct child tags of `<xml>` while skipping `<![CDATA[...]]>` interiors, so
 * user text inside `<Content><![CDATA[<Event>...</Event>]]></Content>` can never spoof tags.
 */
export function parseWeComTopLevelXml(xml: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const openRoot = /<xml\b[^>]*>/i.exec(xml);
  const start = openRoot ? openRoot.index + openRoot[0].length : 0;
  const closeRootIdx = xml.toLowerCase().lastIndexOf("</xml>");
  const body = closeRootIdx >= start ? xml.slice(start, closeRootIdx) : xml.slice(start);

  let pos = 0;
  while (pos < body.length) {
    const lt = body.indexOf("<", pos);
    if (lt < 0) break;
    // Skip XML comments or processing instructions
    if (body.startsWith("<!--", lt)) {
      const endComment = body.indexOf("-->", lt + 4);
      pos = endComment < 0 ? body.length : endComment + 3;
      continue;
    }
    const gt = body.indexOf(">", lt + 1);
    if (gt < 0) break;
    const rawOpen = body.slice(lt + 1, gt).trim();
    if (!rawOpen || rawOpen.startsWith("/") || rawOpen.startsWith("?") || rawOpen.startsWith("!")) {
      pos = gt + 1;
      continue;
    }
    const selfClosing = rawOpen.endsWith("/");
    const tagName = rawOpen.replace(/\/$/, "").split(/\s+/)[0] ?? "";
    if (!/^[a-zA-Z0-9_:-]+$/.test(tagName)) {
      pos = gt + 1;
      continue;
    }
    if (selfClosing) {
      fields[tagName.toLowerCase()] = "";
      pos = gt + 1;
      continue;
    }

    const contentStart = gt + 1;
    // Check if value starts with CDATA (allowing surrounding whitespace)
    let cursor = contentStart;
    while (cursor < body.length && /\s/.test(body[cursor]!)) cursor += 1;
    let value: string;
    let afterValue: number;
    if (body.startsWith("<![CDATA[", cursor)) {
      const cdataEnd = body.indexOf("]]>", cursor + 9);
      if (cdataEnd < 0) break;
      value = body.slice(cursor + 9, cdataEnd);
      afterValue = cdataEnd + 3;
    } else {
      const closeTagRe = new RegExp(`</${tagName}\\s*>`, "i");
      const rest = body.slice(contentStart);
      const closeMatch = closeTagRe.exec(rest);
      if (!closeMatch) {
        pos = contentStart;
        continue;
      }
      value = rest.slice(0, closeMatch.index).trim();
      afterValue = contentStart + closeMatch.index;
    }

    const closeTagRe = new RegExp(`^\\s*</${tagName}\\s*>`, "i");
    const closeMatch = closeTagRe.exec(body.slice(afterValue));
    if (!closeMatch) {
      pos = afterValue;
      continue;
    }
    const key = tagName.toLowerCase();
    if (!(key in fields)) {
      fields[key] = value;
    }
    pos = afterValue + closeMatch[0].length;
  }
  return fields;
}

/**
 * Extracts a direct child tag from a WeCom `<xml>...</xml>` envelope without matching
 * spoofed tags nested inside `<Content><![CDATA[...]]></Content>`.
 */
export function extractXmlField(xml: string, tagName: string): string | undefined {
  const fields = parseWeComTopLevelXml(xml);
  return fields[tagName.toLowerCase()];
}

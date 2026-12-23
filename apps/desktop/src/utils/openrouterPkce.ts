// Pure-browser OpenRouter OAuth PKCE (S256) helpers.
// Keeps the temporary code_verifier client-side and hands the authorization code
// straight to Rossy Sync Server so the resulting API key never touches browser storage.

const STORAGE_KEY = "rossy_openrouter_pkce_v1";
const SESSION_TTL_MS = 15 * 60 * 1000;

export interface PendingOpenRouterPkce {
  codeVerifier: string;
  projectId: string;
  model: string;
  mode?: "federated_agents" | "byok_llm";
  createdAt: number;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

// Minimal standards-compliant SHA-256 fallback for non-HTTPS LAN origins
// where WebCrypto `crypto.subtle` may not be exposed by the browser.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Fallback(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((val, idx) => {
    outView.setUint32(idx * 4, val, false);
  });
  return out;
}

async function computeS256Challenge(codeVerifier: string): Promise<string> {
  const bytes = new TextEncoder().encode(codeVerifier);
  if (typeof crypto !== "undefined" && crypto.subtle?.digest) {
    try {
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      return bytesToBase64Url(new Uint8Array(digest));
    } catch {
      // Fall through to pure-JS SHA-256
    }
  }
  return bytesToBase64Url(sha256Fallback(bytes));
}

export function canUseOpenRouterBrowserOAuth(): boolean {
  if (typeof window === "undefined") return false;
  return window.location.protocol === "https:" || window.location.protocol === "http:";
}

export async function startOpenRouterPkceRedirect(params: {
  projectId: string;
  model: string;
  mode?: "federated_agents" | "byok_llm";
}): Promise<string> {
  const randomBytes = new Uint8Array(48);
  crypto.getRandomValues(randomBytes);
  const codeVerifier = bytesToBase64Url(randomBytes);
  const codeChallenge = await computeS256Challenge(codeVerifier);

  const pending: PendingOpenRouterPkce = {
    codeVerifier,
    projectId: params.projectId,
    model: params.model.trim() || "openai/gpt-4o-mini",
    ...(params.mode ? { mode: params.mode } : {}),
    createdAt: Date.now(),
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch {
    // ignore storage errors
  }

  // Keep callback_url free of existing query params so OpenRouter appends ?code=... cleanly.
  const callbackUrl = `${window.location.origin}${window.location.pathname}`;
  const authUrl = new URL("https://openrouter.ai/auth");
  authUrl.searchParams.set("callback_url", callbackUrl);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  return authUrl.toString();
}

export function readPendingOpenRouterPkce(): PendingOpenRouterPkce | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingOpenRouterPkce>;
    if (
      typeof parsed.codeVerifier !== "string" ||
      !parsed.codeVerifier ||
      typeof parsed.projectId !== "string" ||
      !parsed.projectId ||
      typeof parsed.createdAt !== "number"
    ) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    if (Date.now() - parsed.createdAt > SESSION_TTL_MS) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return {
      codeVerifier: parsed.codeVerifier,
      projectId: parsed.projectId,
      model: typeof parsed.model === "string" && parsed.model ? parsed.model : "openai/gpt-4o-mini",
      ...(parsed.mode === "federated_agents" || parsed.mode === "byok_llm"
        ? { mode: parsed.mode }
        : {}),
      createdAt: parsed.createdAt,
    };
  } catch {
    return null;
  }
}

export function clearPendingOpenRouterPkce(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

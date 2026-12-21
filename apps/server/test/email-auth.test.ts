import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { hasLeadingZeroBits, type AuthChallenge } from "../src/auth.ts";
import type { EmailSender, EmailVerificationPayload } from "../src/email.ts";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

class MemoryEmailSender implements EmailSender {
  readonly sent: EmailVerificationPayload[] = [];
  shouldFail = false;

  isConfigured(): boolean {
    return true;
  }

  async sendVerificationCode(input: EmailVerificationPayload) {
    if (this.shouldFail) {
      return { ok: false, provider: "custom" as const, error: "mock smtp failure" };
    }
    this.sent.push(input);
    return { ok: true, provider: "custom" as const, messageId: `msg_${this.sent.length}` };
  }
}

async function startEmailAuthServer(opts: {
  emailSender?: EmailSender;
  emailVerificationEnabled?: boolean;
  turnstileVerifier?: (token: string, remoteIp?: string) => Promise<boolean>;
  antiAbuseChallengeEnabled?: boolean;
  antiAbuseChallengeDifficulty?: number;
  disableRateLimit?: boolean;
} = {}) {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    publicSignupEnabled: true,
    ...(opts.emailSender ? { emailSender: opts.emailSender } : {}),
    ...(opts.emailVerificationEnabled !== undefined
      ? { emailVerificationEnabled: opts.emailVerificationEnabled }
      : {}),
    ...(opts.turnstileVerifier ? { turnstileVerifier: opts.turnstileVerifier } : {}),
    ...(opts.antiAbuseChallengeEnabled !== undefined
      ? { antiAbuseChallengeEnabled: opts.antiAbuseChallengeEnabled }
      : {}),
    ...(opts.antiAbuseChallengeDifficulty !== undefined
      ? { antiAbuseChallengeDifficulty: opts.antiAbuseChallengeDifficulty }
      : {}),
  });
  const server = createRossyHttpServer(service, {
    disableRateLimit: opts.disableRateLimit ?? true,
    webDistDir: null,
    trustProxy: true,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    store,
    service,
    close: async () => {
      service.dispose();
      realtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

test("Email OTP signup, cooldown, 5-attempt lockout, Turnstile guard, password reset session revocation & change-password", async () => {
  const mailer = new MemoryEmailSender();
  const srv = await startEmailAuthServer({
    emailSender: mailer,
    emailVerificationEnabled: true,
    turnstileVerifier: async (token) => token === "valid-turnstile-token",
  });

  try {
    // 1. /auth/status advertises emailVerificationRequired, passwordResetEnabled & turnstileSiteKey
    const status = (await (await fetch(`${srv.baseUrl}/api/v1/auth/status`)).json()) as {
      emailVerificationRequired: boolean;
      passwordResetEnabled: boolean;
      turnstileSiteKey?: string;
    };
    assert.equal(status.emailVerificationRequired, true);
    assert.equal(status.passwordResetEnabled, true);
    assert.ok(status.turnstileSiteKey);

    // 2. Register without code is rejected (400)
    const noCodeRes = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        displayName: "林晨",
        email: "linchen@example.com",
        password: "oldpassword123",
      }),
    });
    assert.equal(noCodeRes.status, 400);

    // 3. send-code with bad Turnstile token is rejected (400)
    const badTs = await fetch(`${srv.baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "linchen@example.com",
        purpose: "register",
        turnstileToken: "bad-token",
      }),
    });
    assert.equal(badTs.status, 400);
    assert.equal(mailer.sent.length, 0);

    // 4. send-code with valid Turnstile sends 6-digit OTP & enforces 60s cooldown
    const send1 = await fetch(`${srv.baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "linchen@example.com",
        purpose: "register",
        turnstileToken: "valid-turnstile-token",
      }),
    });
    assert.equal(send1.status, 200);
    assert.equal(mailer.sent.length, 1);
    const registerCode = mailer.sent[0]!.code;
    assert.match(registerCode, /^\d{6}$/);

    const sendTooFast = await fetch(`${srv.baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "linchen@example.com",
        purpose: "register",
        turnstileToken: "valid-turnstile-token",
      }),
    });
    assert.equal(sendTooFast.status, 429);

    // 5. Wrong OTP increments attempts persistently; 5 wrong tries lock out with 429
    const wrongCode = registerCode === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          displayName: "林晨",
          email: "linchen@example.com",
          password: "oldpassword123",
          verificationCode: wrongCode,
        }),
      });
      assert.equal(r.status, 400);
    }
    const fifthWrong = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        displayName: "林晨",
        email: "linchen@example.com",
        password: "oldpassword123",
        verificationCode: wrongCode,
      }),
    });
    assert.equal(fifthWrong.status, 429);

    // Even the correct code is now invalidated after 5 failed attempts
    const lockedOut = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        displayName: "林晨",
        email: "linchen@example.com",
        password: "oldpassword123",
        verificationCode: registerCode,
      }),
    });
    assert.equal(lockedOut.status, 429);

    // Backdate created_at so we can request a fresh code in this test
    srv.store.db
      .prepare("UPDATE email_verification_codes SET created_at = '2026-01-01T00:00:00.000Z'")
      .run();

    const send2 = await fetch(`${srv.baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "linchen@example.com",
        purpose: "register",
        turnstileToken: "valid-turnstile-token",
      }),
    });
    assert.equal(send2.status, 200);
    const freshRegisterCode = mailer.sent[1]!.code;

    // 6. Register succeeds with fresh OTP (even without explicit displayName -> defaults cleanly from email)
    const regOk = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "linchen@example.com",
        password: "oldpassword123",
        verificationCode: freshRegisterCode,
        seedStarterNodes: false,
      }),
    });
    assert.equal(regOk.status, 201);
    const regBody = (await regOk.json()) as {
      sessionToken: string;
      user: { member: { displayName: string } };
    };
    assert.equal(regBody.user.member.displayName, "linchen");
    const session1 = regBody.sessionToken;

    // Create a second active session (e.g. another device)
    const login2 = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "linchen@example.com",
        password: "oldpassword123",
      }),
    });
    assert.equal(login2.status, 200);
    const session2 = ((await login2.json()) as { sessionToken: string }).sessionToken;

    // 7. Authenticated change-password revokes OTHER sessions while keeping current session alive
    const chgRes = await fetch(`${srv.baseUrl}/api/v1/auth/change-password`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${session1}`,
      },
      body: JSON.stringify({
        currentPassword: "oldpassword123",
        newPassword: "midpassword456",
      }),
    });
    assert.equal(chgRes.status, 200);
    const chgBody = (await chgRes.json()) as { ok: boolean; revokedOtherSessions: number };
    assert.equal(chgBody.revokedOtherSessions, 1);

    // session1 still works; session2 is revoked (401)
    assert.equal(
      (await fetch(`${srv.baseUrl}/api/v1/auth/me`, { headers: { authorization: `Bearer ${session1}` } })).status,
      200,
    );
    assert.equal(
      (await fetch(`${srv.baseUrl}/api/v1/auth/me`, { headers: { authorization: `Bearer ${session2}` } })).status,
      401,
    );

    // 8. Forgot password anti-enumeration: unknown email still returns 200 without sending email
    const beforeCount = mailer.sent.length;
    const unknownReset = await fetch(`${srv.baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "nonexistent@example.com",
        purpose: "reset_password",
        turnstileToken: "valid-turnstile-token",
      }),
    });
    assert.equal(unknownReset.status, 200);
    assert.equal(mailer.sent.length, beforeCount);

    // 9. Reset password for registered email revokes ALL sessions (including session1)
    const sendReset = await fetch(`${srv.baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "linchen@example.com",
        purpose: "reset_password",
        turnstileToken: "valid-turnstile-token",
      }),
    });
    assert.equal(sendReset.status, 200);
    const resetCode = mailer.sent[mailer.sent.length - 1]!.code;

    const resetRes = await fetch(`${srv.baseUrl}/api/v1/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "linchen@example.com",
        code: resetCode,
        newPassword: "brandnewpassword789",
      }),
    });
    assert.equal(resetRes.status, 200);
    const resetBody = (await resetRes.json()) as { ok: boolean; revokedSessions: number };
    assert.equal(resetBody.revokedSessions, 1);

    // Old session1 is now 401; old password fails; new password logs in cleanly
    assert.equal(
      (await fetch(`${srv.baseUrl}/api/v1/auth/me`, { headers: { authorization: `Bearer ${session1}` } })).status,
      401,
    );
    const oldLogin = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "linchen@example.com", password: "midpassword456" }),
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "linchen@example.com", password: "brandnewpassword789" }),
    });
    assert.equal(newLogin.status, 200);
  } finally {
    await srv.close();
  }
});

test("Self-hosted invisible anti-abuse challenge blocks missing/invalid/replayed proofs and tripped honeypot", async () => {
  const mailer = new MemoryEmailSender();
  const srv = await startEmailAuthServer({
    emailSender: mailer,
    emailVerificationEnabled: true,
    antiAbuseChallengeEnabled: true,
    antiAbuseChallengeDifficulty: 10,
  });
  try {
    // 1. /auth/status advertises antiAbuseChallengeRequired=true without external Turnstile key
    const statusRes = await fetch(`${srv.baseUrl}/api/v1/auth/status`);
    assert.equal(statusRes.status, 200);
    const status = (await statusRes.json()) as {
      antiAbuseChallengeRequired: boolean;
      turnstileSiteKey?: string;
    };
    assert.equal(status.antiAbuseChallengeRequired, true);
    assert.equal(status.turnstileSiteKey, undefined);

    // 2. Missing challenge proof is rejected (400)
    const missingProof = await fetch(`${srv.baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "vpnuser@example.com", purpose: "register" }),
    });
    assert.equal(missingProof.status, 400);

    // 3. Fetch challenge and solve locally
    const chgRes = await fetch(`${srv.baseUrl}/api/v1/auth/challenge`);
    assert.equal(chgRes.status, 200);
    const { challenge } = (await chgRes.json()) as { challenge: AuthChallenge };
    let nonce = 0;
    while (true) {
      const digest = createHash("sha256")
        .update(`${challenge.challengeId}:${challenge.salt}:${nonce}`)
        .digest();
      if (hasLeadingZeroBits(digest, challenge.difficulty)) break;
      nonce++;
    }
    const validProof = { ...challenge, nonce: String(nonce) };

    // 4. Tampered signature fails (400)
    const badSig = await fetch(`${srv.baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "vpnuser@example.com",
        purpose: "register",
        challengeProof: { ...validProof, signature: "0".repeat(64) },
      }),
    });
    assert.equal(badSig.status, 400);

    // 5. Tripped honeypot fails (400) without consuming challenge or sending email
    const botTrap = await fetch(`${srv.baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "vpnuser@example.com",
        purpose: "register",
        challengeProof: validProof,
        honeypot: "https://spam-bot.invalid",
      }),
    });
    assert.equal(botTrap.status, 400);
    assert.equal(mailer.sent.length, 0);

    // 6. Valid proof succeeds (200) and sends OTP
    const okRes = await fetch(`${srv.baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "vpnuser@example.com",
        purpose: "register",
        challengeProof: validProof,
      }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(mailer.sent.length, 1);

    // 7. Replaying the exact same proof for another email is rejected (400)
    const replayRes = await fetch(`${srv.baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "another@example.com",
        purpose: "register",
        challengeProof: validProof,
      }),
    });
    assert.equal(replayRes.status, 400);
    assert.equal(mailer.sent.length, 1);
  } finally {
    await srv.close();
  }
});

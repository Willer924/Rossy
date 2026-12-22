import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { PassThrough } from "node:stream";
import test from "node:test";
import { requiredScopeForRestRoute } from "../../../packages/protocol/src/permissions.ts";
import {
  buildAdminAlertEmailContent,
  buildVerificationEmailContent,
  normalizeLocale,
  type AdminAlertEmailPayload,
  type EmailSender,
  type EmailVerificationPayload,
} from "../src/email.ts";
import {
  resolveSafeReturnOrigin,
  type GitHubOAuthClient,
  type GitHubOAuthProfile,
} from "../src/githubOAuth.ts";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

class MemoryEmailSender implements EmailSender {
  readonly sent: EmailVerificationPayload[] = [];
  readonly adminAlerts: AdminAlertEmailPayload[] = [];
  shouldFail = false;

  isConfigured(): boolean {
    return true;
  }

  async sendVerificationCode(input: EmailVerificationPayload) {
    if (this.shouldFail) {
      return { ok: false, provider: "resend" as const, error: "mock failure" };
    }
    this.sent.push(input);
    return { ok: true, provider: "resend" as const, messageId: `msg_${this.sent.length}` };
  }

  async sendAdminAlert(input: AdminAlertEmailPayload) {
    if (this.shouldFail) {
      return { ok: false, provider: "resend" as const, error: "mock admin alert failure" };
    }
    this.adminAlerts.push(input);
    return { ok: true, provider: "resend" as const, messageId: `alert_${this.adminAlerts.length}` };
  }
}

class MockGitHubOAuthClient implements GitHubOAuthClient {
  configured = true;
  callbackUrl?: string;
  private readonly profilesByCode = new Map<string, GitHubOAuthProfile>();
  readonly exchangedCalls: Array<{ code: string; redirectUri: string }> = [];

  registerCode(code: string, profile: GitHubOAuthProfile): void {
    this.profilesByCode.set(code, profile);
  }

  isConfigured(): boolean {
    return this.configured;
  }

  getConfiguredCallbackUrl(): string | undefined {
    return this.callbackUrl;
  }

  buildAuthorizeUrl(state: string, redirectUri: string): string {
    const params = new URLSearchParams({
      client_id: "mock_gh_client_id",
      redirect_uri: redirectUri,
      scope: "read:user user:email",
      state,
    });
    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  async exchangeCodeForProfile(code: string, redirectUri: string): Promise<GitHubOAuthProfile> {
    this.exchangedCalls.push({ code, redirectUri });
    const profile = this.profilesByCode.get(code);
    if (!profile) {
      throw new Error(`Unknown mock GitHub code: ${code}`);
    }
    return profile;
  }
}

interface HttpResult {
  status: number;
  headers: Record<string, string>;
  text: string;
  json<T = Record<string, unknown>>(): T;
}

/**
 * Invokes `createRossyHttpServer`'s real HTTP request listener directly in-process
 * without binding TCP ports so every route, header, body parser, and status code
 * executes reliably in both sandboxed and full network environments.
 */
async function requestServer(
  server: Server,
  input: {
    method?: string;
    path: string;
    headers?: Record<string, string>;
    body?: unknown;
  },
): Promise<HttpResult> {
  const method = (input.method ?? "GET").toUpperCase();
  const rawBody =
    input.body === undefined
      ? ""
      : typeof input.body === "string"
        ? input.body
        : JSON.stringify(input.body);
  const headers: Record<string, string> = {
    host: "getrossy.me",
    "x-forwarded-proto": "https",
  };
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    headers[k.toLowerCase()] = v;
  }
  if (rawBody && !headers["content-type"]) {
    headers["content-type"] = "application/json";
  }
  if (rawBody) {
    headers["content-length"] = String(Buffer.byteLength(rawBody, "utf8"));
  }

  const reqStream = new PassThrough();
  const req = Object.assign(reqStream, {
    method,
    url: input.path,
    headers,
    socket: { remoteAddress: "127.0.0.1" },
  }) as unknown as IncomingMessage;

  const resHeaders: Record<string, string> = {};
  const chunks: Buffer[] = [];
  const resEmitter = new EventEmitter();
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const res = Object.assign(resEmitter, {
    statusCode: 200,
    headersSent: false,
    socket: { end: () => {} },
    setHeader(name: string, value: string | number | string[]) {
      resHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
    },
    getHeader(name: string) {
      return resHeaders[name.toLowerCase()];
    },
    write(chunk: Buffer | string) {
      this.headersSent = true;
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    end(chunk?: Buffer | string) {
      this.headersSent = true;
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      resEmitter.emit("finish");
      resolveDone();
    },
  }) as unknown as ServerResponse;

  server.emit("request", req, res);
  if (rawBody) {
    reqStream.end(Buffer.from(rawBody, "utf8"));
  } else {
    reqStream.end();
  }
  await done;

  const text = Buffer.concat(chunks).toString("utf8");
  return {
    status: res.statusCode,
    headers: resHeaders,
    text,
    json<T = Record<string, unknown>>(): T {
      return JSON.parse(text) as T;
    },
  };
}

function createTestRig(opts: {
  publicSignupEnabled?: boolean;
  emailVerificationEnabled?: boolean;
  emailSender?: EmailSender;
  githubOAuthClient?: GitHubOAuthClient;
  maxTotalWorkspaces?: number;
  resendDailyLimit?: number;
  resendAlertThreshold?: number;
  adminAlertWebhookUrl?: string;
  adminAlertEmail?: string;
  adminAlertWebhookSender?: (url: string, payload: Record<string, unknown>) => Promise<void>;
} = {}) {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    publicSignupEnabled: opts.publicSignupEnabled ?? true,
    emailVerificationEnabled: opts.emailVerificationEnabled ?? false,
    ...(opts.emailSender ? { emailSender: opts.emailSender } : {}),
    ...(opts.githubOAuthClient ? { githubOAuthClient: opts.githubOAuthClient } : {}),
    ...(opts.maxTotalWorkspaces !== undefined ? { maxTotalWorkspaces: opts.maxTotalWorkspaces } : {}),
    ...(opts.resendDailyLimit !== undefined ? { resendDailyLimit: opts.resendDailyLimit } : {}),
    ...(opts.resendAlertThreshold !== undefined
      ? { resendAlertThreshold: opts.resendAlertThreshold }
      : {}),
    ...(opts.adminAlertWebhookUrl ? { adminAlertWebhookUrl: opts.adminAlertWebhookUrl } : {}),
    ...(opts.adminAlertEmail ? { adminAlertEmail: opts.adminAlertEmail } : {}),
    ...(opts.adminAlertWebhookSender ? { adminAlertWebhookSender: opts.adminAlertWebhookSender } : {}),
  });
  const server = createRossyHttpServer(service, {
    disableRateLimit: true,
    webDistDir: null,
    trustProxy: true,
  });
  return {
    store,
    realtime,
    service,
    server,
    close: () => {
      service.dispose();
      realtime.close();
      store.close();
    },
  };
}

test("Bilingual email content renders native English when locale=en and preserves Chinese default", async () => {
  assert.equal(normalizeLocale("en"), "en");
  assert.equal(normalizeLocale("en-US"), "en");
  assert.equal(normalizeLocale("EN_GB"), "en");
  assert.equal(normalizeLocale("zh-CN"), "zh");
  assert.equal(normalizeLocale(undefined), "zh");

  const enRegister = buildVerificationEmailContent({
    to: "alice@example.com",
    code: "482910",
    purpose: "register",
    expiresInMinutes: 10,
    publicUrl: "https://getrossy.me",
    locale: "en",
  });
  assert.equal(enRegister.subject, "[Rossy] Verification code: 482910");
  assert.ok(enRegister.html.includes('<html lang="en">'));
  assert.ok(enRegister.html.includes("482910"));
  assert.ok(enRegister.text.includes("Verification code: 482910"));

  const enReset = buildVerificationEmailContent({
    to: "alice@example.com",
    code: "739201",
    purpose: "reset_password",
    expiresInMinutes: 10,
    locale: "en",
  });
  assert.equal(enReset.subject, "[Rossy] Password reset code: 739201");
  assert.ok(enReset.html.includes('<html lang="en">'));
  assert.ok(enReset.html.includes("Reset your Rossy password"));

  const zhDefault = buildVerificationEmailContent({
    to: "bob@example.com",
    code: "123456",
    purpose: "register",
    expiresInMinutes: 10,
  });
  assert.equal(zhDefault.subject, "【Rossy】注册验证码：123456");
  assert.ok(zhDefault.html.includes('<html lang="zh-CN">'));

  const zhReset = buildVerificationEmailContent({
    to: "bob@example.com",
    code: "654321",
    purpose: "reset_password",
    expiresInMinutes: 10,
    locale: "zh",
  });
  assert.equal(zhReset.subject, "【Rossy】重置密码验证码：654321");
  assert.ok(zhReset.html.includes('<html lang="zh-CN">'));

  // HTTP POST /api/v1/auth/send-code forwards normalized locale to emailSender
  const mailer = new MemoryEmailSender();
  const rig = createTestRig({ emailSender: mailer, emailVerificationEnabled: true });
  try {
    const res = await requestServer(rig.server, {
      method: "POST",
      path: "/api/v1/auth/send-code",
      body: {
        email: "english-user@example.com",
        purpose: "register",
        locale: "en-US",
      },
    });
    assert.equal(res.status, 200);
    assert.equal(mailer.sent.length, 1);
    assert.equal(mailer.sent[0]?.locale, "en");
  } finally {
    rig.close();
  }
});

test("English starter workspace registration and English simulated handoff drill", async () => {
  const rig = createTestRig();
  try {
    // 1. Register with locale="en-US"
    const regEn = await requestServer(rig.server, {
      method: "POST",
      path: "/api/v1/auth/register",
      body: {
        displayName: "Jordan",
        email: "jordan@example.com",
        password: "password1234",
        locale: "en-US",
      },
    });
    assert.equal(regEn.status, 201);
    const enData = regEn.json<{
      sessionToken: string;
      user: { workspace: { name: string }; member: { id: string } };
      project: { id: string; name: string };
    }>();
    assert.equal(enData.user.workspace.name, "Jordan's Workspace");
    assert.equal(enData.project.name, "Quickstart Project");

    const enSnapRes = await requestServer(rig.server, {
      method: "GET",
      path: `/api/v1/projects/${enData.project.id}/snapshot`,
      headers: { authorization: `Bearer ${enData.sessionToken}` },
    });
    assert.equal(enSnapRes.status, 200);
    const enSnap = enSnapRes.json<{ nodes: Array<{ title: string }> }>();
    assert.deepEqual(
      enSnap.nodes.map((n) => n.title),
      [
        "Connect Your Personal AI",
        "Try Zero-Copy Handoff",
        "Invite Your First Teammate",
      ],
    );

    // 2. Trigger English simulated handoff
    const simEnRes = await requestServer(rig.server, {
      method: "POST",
      path: `/api/v1/projects/${enData.project.id}/simulate-handoff`,
      headers: { authorization: `Bearer ${enData.sessionToken}` },
      body: { locale: "en" },
    });
    assert.equal(simEnRes.status, 201);
    const simEn = simEnRes.json<{
      upstreamNodeId: string;
      demoMemberId: string;
      changeSetId?: string;
    }>();

    const afterSimSnapRes = await requestServer(rig.server, {
      method: "GET",
      path: `/api/v1/projects/${enData.project.id}/snapshot`,
      headers: { authorization: `Bearer ${enData.sessionToken}` },
    });
    const afterSimSnap = afterSimSnapRes.json<{
      members: Array<{ id: string; displayName: string }>;
      nodes: Array<{ id: string; artifactRefs: Array<{ title: string }> }>;
      pendingGraphChangeSets: Array<{
        id: string;
        ops: Array<{ op: string; title?: string }>;
      }>;
    }>();

    const demoMember = afterSimSnap.members.find((m) => m.id === simEn.demoMemberId);
    assert.equal(demoMember?.displayName, "Alex (Demo Teammate)");
    const upstreamNode = afterSimSnap.nodes.find((n) => n.id === simEn.upstreamNodeId);
    assert.ok(
      upstreamNode?.artifactRefs.some((a) => a.title === "Checkout API Handoff Spec (Demo)"),
    );
    const cs = afterSimSnap.pendingGraphChangeSets.find((c) => c.id === simEn.changeSetId);
    assert.ok(
      cs?.ops.some((op) => op.op === "add_node" && op.title === "Integrate Checkout Webhook (Demo)"),
    );

    // 3. Default (zh) registration still creates Chinese workspace & starter project
    const regZh = await requestServer(rig.server, {
      method: "POST",
      path: "/api/v1/auth/register",
      body: {
        displayName: "林晨",
        email: "linchen@example.com",
        password: "password1234",
      },
    });
    assert.equal(regZh.status, 201);
    const zhData = regZh.json<{
      user: { workspace: { name: string } };
      project: { name: string };
    }>();
    assert.equal(zhData.user.workspace.name, "林晨 的空间");
    assert.equal(zhData.project.name, "快速上手项目");
  } finally {
    rig.close();
  }
});

test("GitHub OAuth: signup, email linking, invite join, state & exchange replay protection, and open-redirect guard", async () => {
  // Permission table verification
  assert.equal(requiredScopeForRestRoute("GET", "/api/v1/auth/github/start"), null);
  assert.equal(requiredScopeForRestRoute("GET", "/api/v1/auth/github/callback"), null);
  assert.equal(requiredScopeForRestRoute("POST", "/api/v1/auth/github/exchange"), null);
  assert.equal(requiredScopeForRestRoute("GET", "/api/v1/admin/metrics"), "human_only");

  // Direct returnOrigin unit checks
  assert.equal(
    resolveSafeReturnOrigin("https://evil.com", ["https://getrossy.me"]).ok,
    false,
  );
  assert.equal(
    resolveSafeReturnOrigin("https://getrossy.me.evil.com", ["https://getrossy.me"]).ok,
    false,
  );
  assert.equal(
    resolveSafeReturnOrigin("https://getrossy.me@evil.com", ["https://getrossy.me"]).ok,
    false,
  );
  assert.equal(
    resolveSafeReturnOrigin("javascript:alert(1)", ["https://getrossy.me"]).ok,
    false,
  );
  assert.deepEqual(
    resolveSafeReturnOrigin("http://127.0.0.1:5173/foo", ["https://getrossy.me"]),
    { ok: true, origin: "http://127.0.0.1:5173" },
  );
  assert.deepEqual(
    resolveSafeReturnOrigin("https://getrossy.me/?lang=en", ["https://getrossy.me"]),
    { ok: true, origin: "https://getrossy.me" },
  );

  // 0. Unconfigured GitHub OAuth returns githubOAuthEnabled=false & 503 on /start
  const unconfGh = new MockGitHubOAuthClient();
  unconfGh.configured = false;
  const unconfRig = createTestRig({ githubOAuthClient: unconfGh });
  try {
    const st = (await requestServer(unconfRig.server, { path: "/api/v1/auth/status" })).json<{
      githubOAuthEnabled: boolean;
    }>();
    assert.equal(st.githubOAuthEnabled, false);
    const start503 = await requestServer(unconfRig.server, {
      path: "/api/v1/auth/github/start",
    });
    assert.equal(start503.status, 503);
  } finally {
    unconfRig.close();
  }

  // Configured GitHub OAuth + email verification enabled (verifies ZERO emails sent on GitHub signup!)
  const mailer = new MemoryEmailSender();
  const gh = new MockGitHubOAuthClient();
  const rig = createTestRig({
    emailSender: mailer,
    emailVerificationEnabled: true,
    githubOAuthClient: gh,
    maxTotalWorkspaces: 2,
  });

  try {
    const statusRes = await requestServer(rig.server, { path: "/api/v1/auth/status" });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json<{ githubOAuthEnabled: boolean }>().githubOAuthEnabled, true);

    // 1. Open-redirect attempts rejected with 400
    for (const badOrigin of [
      "https://evil.example.com",
      "https://getrossy.me.evil.com",
      "https://getrossy.me@evil.com",
      "javascript:alert(1)",
    ]) {
      const blocked = await requestServer(rig.server, {
        path: `/api/v1/auth/github/start?returnOrigin=${encodeURIComponent(badOrigin)}`,
      });
      assert.equal(blocked.status, 400, `Expected 400 for ${badOrigin}`);
    }

    // 2. New workspace signup via GitHub OAuth (locale=en, loopback returnOrigin, ZERO Resend emails!)
    gh.registerCode("gh_code_new_en", {
      githubId: "900101",
      login: "octocat-dev",
      name: "Octo Dev",
      email: "octo@example.com",
      emailVerified: true,
    });

    const start1 = await requestServer(rig.server, {
      path: "/api/v1/auth/github/start?locale=en&returnOrigin=http%3A%2F%2F127.0.0.1%3A5173",
    });
    assert.equal(start1.status, 302);
    const authorizeUrl1 = new URL(start1.headers.location!);
    assert.equal(authorizeUrl1.origin, "https://github.com");
    const state1 = authorizeUrl1.searchParams.get("state")!;
    assert.ok(state1.includes("."));

    const cb1 = await requestServer(rig.server, {
      path: `/api/v1/auth/github/callback?code=gh_code_new_en&state=${encodeURIComponent(state1)}`,
    });
    assert.equal(cb1.status, 302);
    const loc1 = cb1.headers.location!;
    assert.ok(loc1.startsWith("http://127.0.0.1:5173/#github_auth="));
    // Raw session token MUST NEVER appear in redirect URL
    assert.equal(loc1.includes("rsy_usr_"), false);
    const exchangeCode1 = decodeURIComponent(loc1.split("#github_auth=")[1]!);

    // Replaying the exact same OAuth state is rejected
    const replayStateCb = await requestServer(rig.server, {
      path: `/api/v1/auth/github/callback?code=gh_code_new_en&state=${encodeURIComponent(state1)}`,
    });
    assert.equal(replayStateCb.status, 302);
    assert.ok(replayStateCb.headers.location!.includes("#github_auth_error="));

    // Tampered state is rejected
    const badStateCb = await requestServer(rig.server, {
      path: `/api/v1/auth/github/callback?code=gh_code_new_en&state=${encodeURIComponent(state1 + "tamper")}`,
    });
    assert.equal(badStateCb.status, 302);
    assert.ok(badStateCb.headers.location!.includes("#github_auth_error="));

    // Exchange single-use code -> receives sessionToken & English starter workspace
    const ex1 = await requestServer(rig.server, {
      method: "POST",
      path: "/api/v1/auth/github/exchange",
      body: { code: exchangeCode1 },
    });
    assert.equal(ex1.status, 200);
    const ex1Data = ex1.json<{
      sessionToken: string;
      isNewUser: boolean;
      user: {
        member: { id: string; githubLogin?: string };
        workspace: { id: string; name: string };
      };
      project?: { id: string; name: string };
    }>();
    assert.equal(ex1Data.isNewUser, true);
    assert.ok(ex1Data.sessionToken.startsWith("rsy_usr_"));
    assert.equal(ex1Data.user.member.githubLogin, "octocat-dev");
    assert.equal(ex1Data.user.workspace.name, "Octo Dev's Workspace");
    assert.equal(ex1Data.project?.name, "Quickstart Project");
    assert.equal(mailer.sent.length, 0, "GitHub OAuth signup must use zero email quota");
    assert.equal(
      rig.store.getUserAccountByGithubId("900101")?.memberId,
      ex1Data.user.member.id,
    );

    // Replaying exchangeCode1 is rejected with 400
    const ex1Replay = await requestServer(rig.server, {
      method: "POST",
      path: "/api/v1/auth/github/exchange",
      body: { code: exchangeCode1 },
    });
    assert.equal(ex1Replay.status, 400);

    // Returning login with same githubId returns isNewUser=false & same member/workspace
    gh.registerCode("gh_code_return", {
      githubId: "900101",
      login: "octocat-renamed",
      name: "Octo Dev",
      email: "octo@example.com",
      emailVerified: true,
    });
    const startRet = await requestServer(rig.server, { path: "/api/v1/auth/github/start" });
    const stateRet = new URL(startRet.headers.location!).searchParams.get("state")!;
    const cbRet = await requestServer(rig.server, {
      path: `/api/v1/auth/github/callback?code=gh_code_return&state=${encodeURIComponent(stateRet)}`,
    });
    const codeRet = decodeURIComponent(cbRet.headers.location!.split("#github_auth=")[1]!);
    const exRet = (
      await requestServer(rig.server, {
        method: "POST",
        path: "/api/v1/auth/github/exchange",
        body: { code: codeRet },
      })
    ).json<{ isNewUser: boolean; user: { member: { id: string; githubLogin?: string }; workspace: { id: string } } }>();
    assert.equal(exRet.isNewUser, false);
    assert.equal(exRet.user.member.id, ex1Data.user.member.id);
    assert.equal(exRet.user.workspace.id, ex1Data.user.workspace.id);
    assert.equal(exRet.user.member.githubLogin, "octocat-renamed");

    // 3. Existing email account linking via verified GitHub email
    const existingReg = rig.service.registerPublicWorkspace({
      displayName: "Existing Alice",
      email: "alice-existing@example.com",
      password: "password1234",
      skipEmailVerification: true,
    });
    assert.equal(existingReg.user.member.githubLogin, undefined);

    gh.registerCode("gh_code_link_alice", {
      githubId: "900202",
      login: "alice-gh",
      name: "Alice GH",
      email: "alice-existing@example.com",
      emailVerified: true,
    });
    const startLink = await requestServer(rig.server, { path: "/api/v1/auth/github/start" });
    const stateLink = new URL(startLink.headers.location!).searchParams.get("state")!;
    const cbLink = await requestServer(rig.server, {
      path: `/api/v1/auth/github/callback?code=gh_code_link_alice&state=${encodeURIComponent(stateLink)}`,
    });
    const codeLink = decodeURIComponent(cbLink.headers.location!.split("#github_auth=")[1]!);
    const exLink = (
      await requestServer(rig.server, {
        method: "POST",
        path: "/api/v1/auth/github/exchange",
        body: { code: codeLink },
      })
    ).json<{
      isNewUser: boolean;
      user: { member: { id: string; githubLogin?: string }; workspace: { id: string } };
    }>();
    assert.equal(exLink.isNewUser, false);
    assert.equal(exLink.user.member.id, existingReg.user.member.id);
    assert.equal(exLink.user.workspace.id, existingReg.user.workspace.id);
    assert.equal(exLink.user.member.githubLogin, "alice-gh");
    assert.equal(
      rig.store.getUserAccountByGithubId("900202")?.memberId,
      existingReg.user.member.id,
    );

    // 4. Invite join via GitHub OAuth joins existing workspace (even though maxTotalWorkspaces=2 is now full!)
    const invRes = await requestServer(rig.server, {
      method: "POST",
      path: "/api/v1/workspace/invites",
      headers: { authorization: `Bearer ${ex1Data.sessionToken}` },
      body: { role: "member", projectIds: [ex1Data.project!.id], maxUses: 3 },
    });
    assert.equal(invRes.status, 201);
    const inviteCode = invRes.json<{ invite: { code: string } }>().invite.code;

    gh.registerCode("gh_code_invitee", {
      githubId: "900303",
      login: "teammate-bob",
      name: "Bob Teammate",
      email: "bob-gh@example.com",
      emailVerified: true,
    });
    const startInv = await requestServer(rig.server, {
      path: `/api/v1/auth/github/start?inviteCode=${encodeURIComponent(inviteCode)}&locale=en`,
    });
    const stateInv = new URL(startInv.headers.location!).searchParams.get("state")!;
    const cbInv = await requestServer(rig.server, {
      path: `/api/v1/auth/github/callback?code=gh_code_invitee&state=${encodeURIComponent(stateInv)}`,
    });
    const codeInv = decodeURIComponent(cbInv.headers.location!.split("#github_auth=")[1]!);
    const exInv = (
      await requestServer(rig.server, {
        method: "POST",
        path: "/api/v1/auth/github/exchange",
        body: { code: codeInv },
      })
    ).json<{
      isNewUser: boolean;
      user: { member: { id: string; githubLogin?: string }; workspace: { id: string } };
    }>();
    assert.equal(exInv.isNewUser, true);
    assert.equal(exInv.user.workspace.id, ex1Data.user.workspace.id);
    assert.equal(exInv.user.member.githubLogin, "teammate-bob");
    assert.equal(rig.store.getInvite(inviteCode)?.usedCount, 1);

    // 5. New workspace signup respects maxTotalWorkspaces cap (redirects cleanly with #github_auth_error)
    gh.registerCode("gh_code_over_cap", {
      githubId: "900404",
      login: "overcap-user",
      name: "Over Cap",
      email: "overcap@example.com",
      emailVerified: true,
    });
    const startCap = await requestServer(rig.server, { path: "/api/v1/auth/github/start" });
    const stateCap = new URL(startCap.headers.location!).searchParams.get("state")!;
    const cbCap = await requestServer(rig.server, {
      path: `/api/v1/auth/github/callback?code=gh_code_over_cap&state=${encodeURIComponent(stateCap)}`,
    });
    assert.equal(cbCap.status, 302);
    assert.ok(cbCap.headers.location!.includes("#github_auth_error="));
    assert.equal(rig.store.countWorkspaces(), 2);
  } finally {
    rig.close();
  }
});

test("Admin metrics endpoint enforces 404/401/200 auth, reports accurate funnel metrics, and fires Resend quota alert once per UTC day", async () => {
  const prevToken = process.env.ROSSY_ADMIN_METRICS_TOKEN;
  delete process.env.ROSSY_ADMIN_METRICS_TOKEN;

  const mailer = new MemoryEmailSender();
  const webhookCalls: Array<{ url: string; payload: Record<string, unknown> }> = [];
  const rig = createTestRig({
    emailSender: mailer,
    emailVerificationEnabled: true,
    resendDailyLimit: 5,
    resendAlertThreshold: 3,
    adminAlertWebhookUrl: "https://hooks.example.test/rossy-alert",
    adminAlertWebhookSender: async (url, payload) => {
      webhookCalls.push({ url, payload });
    },
  });

  try {
    // 1. Unconfigured ROSSY_ADMIN_METRICS_TOKEN -> 404
    const res404 = await requestServer(rig.server, { path: "/api/v1/admin/metrics" });
    assert.equal(res404.status, 404);

    // 2. Configured token -> missing/wrong Bearer returns 401
    process.env.ROSSY_ADMIN_METRICS_TOKEN = "super-secret-admin-metrics-token-123";
    const resNoAuth = await requestServer(rig.server, { path: "/api/v1/admin/metrics" });
    assert.equal(resNoAuth.status, 401);
    const resBadAuth = await requestServer(rig.server, {
      path: "/api/v1/admin/metrics",
      headers: { authorization: "Bearer wrong-token" },
    });
    assert.equal(resBadAuth.status, 401);

    // 3. Populate realistic multi-workspace funnel state:
    // Workspace 1: Alice signs up via GitHub, connects Codex (with heartbeat), completes handoff, invites Bob, creates formal project
    const ghAlice = await rig.service.loginOrRegisterWithGithub({
      githubId: "7001",
      login: "alice-dev",
      name: "Alice",
      email: "alice@team.test",
      emailVerified: true,
      locale: "en",
    });
    const ws1ProjectId = ghAlice.project!.id;
    const aliceToken = ghAlice.sessionToken;

    // Register Codex agent and trigger a genuine authenticated heartbeat
    const codexAgent = rig.service.registerAgent({
      name: "Alice Codex",
      ownerMemberId: ghAlice.user.member.id,
      kind: "codex",
      transport: "mcp_http",
    });
    const heartbeatRes = await requestServer(rig.server, {
      method: "GET",
      path: "/api/v1/projects",
      headers: { authorization: `Bearer ${codexAgent.token}` },
    });
    assert.equal(heartbeatRes.status, 200);

    // Run simulated handoff (also creates virtual m_sim_* member, which must NOT inflate teammate count!),
    // approve dispatch, and consume it via Codex agent
    const sim = rig.service.simulateTeammateHandoff(
      { memberId: ghAlice.user.member.id, principalKind: "user_session" },
      ws1ProjectId,
      { locale: "en" },
    );
    assert.ok(sim.dispatchId);
    const approveRes = await requestServer(rig.server, {
      method: "POST",
      path: `/api/v1/agent-dispatches/${encodeURIComponent(sim.dispatchId!)}/approve`,
      headers: { authorization: `Bearer ${aliceToken}` },
      body: {},
    });
    assert.equal(approveRes.status, 200);

    const consumeRes = await requestServer(rig.server, {
      method: "POST",
      path: "/api/v1/mcp/agent-dispatches/consume",
      headers: { authorization: `Bearer ${codexAgent.token}` },
      body: { dispatchIds: [sim.dispatchId!] },
    });
    assert.equal(consumeRes.status, 200);

    // Invite a real 2nd teammate (Bob) to Workspace 1
    const inv = rig.service.createWorkspaceInvite(ghAlice.user.member.id, {
      role: "member",
      projectIds: [ws1ProjectId],
    });
    await rig.service.joinWithInviteAsync({
      inviteCode: inv.code,
      email: "bob@team.test",
      password: "password1234",
      displayName: "Bob",
    });

    // Graduate to a formal project in Workspace 1
    const formalRes = await requestServer(rig.server, {
      method: "POST",
      path: "/api/v1/projects",
      headers: { authorization: `Bearer ${aliceToken}` },
      body: { name: "Checkout Platform", description: "Production service", defaultTrack: "engineering" },
    });
    assert.equal(formalRes.status, 201);

    // Workspace 2: Charlie signs up (starter only, registers Antigravity without heartbeat yet)
    const charlie = rig.service.registerPublicWorkspace({
      displayName: "Charlie",
      email: "charlie@team.test",
      password: "password1234",
      skipEmailVerification: true,
    });
    rig.service.registerAgent({
      name: "Charlie Antigravity",
      ownerMemberId: charlie.user.member.id,
      kind: "antigravity",
      transport: "mcp_http",
    });

    // 4. Send verification emails to test Resend quota guard & once-per-UTC-day deduped alert
    for (let i = 1; i <= 4; i++) {
      const sendRes = await requestServer(rig.server, {
        method: "POST",
        path: "/api/v1/auth/send-code",
        body: {
          email: `quota-user-${i}@example.com`,
          purpose: "register",
          locale: "en",
        },
      });
      assert.equal(sendRes.status, 200);
      if (i < 3) {
        assert.equal(webhookCalls.length, 0, "Alert must not fire before threshold");
      } else {
        assert.equal(webhookCalls.length, 1, "Alert must fire exactly once per UTC day");
      }
    }
    assert.equal(webhookCalls[0]?.url, "https://hooks.example.test/rossy-alert");
    assert.ok(String(webhookCalls[0]?.payload.text).includes("[Rossy Quota Alert]"));

    // Verify email_send_logs stores zero PII (table has no email column)
    const logCols = rig.store.db
      .prepare("PRAGMA table_info(email_send_logs)")
      .all() as Array<{ name: string }>;
    assert.equal(
      logCols.some((c) => c.name.includes("email")),
      false,
    );

    // 5. Fetch GET /api/v1/admin/metrics with valid Bearer token
    const metricsRes = await requestServer(rig.server, {
      path: "/api/v1/admin/metrics",
      headers: { authorization: "Bearer super-secret-admin-metrics-token-123" },
    });
    assert.equal(metricsRes.status, 200);
    const metrics = metricsRes.json<{
      generatedAt: string;
      overview: {
        totalWorkspaces: number;
        totalUsers: number;
        totalProjects: number;
        activeProjects: number;
        githubLinkedUsers: number;
        signupsLast24h: number;
        signupsLast7d: number;
      };
      funnel: {
        workspacesCreated: number;
        workspacesWithConnectedAgent: number;
        workspacesWithCompletedHandoff: number;
        workspacesWithSecondTeammate: number;
        workspacesWithFormalProject: number;
      };
      agentsByKind: {
        total: Record<string, number>;
        activeLast24h: Record<string, number>;
      };
      emailQuota: {
        sentTodayUtc: number;
        dailyLimit: number;
        alertThreshold: number;
        utilizationPercent: number;
        alertTriggeredToday: boolean;
        sentLast7d: number;
      };
      recentWorkspaces: Array<{
        workspaceId: string;
        name: string;
        createdAt: string;
        memberCount: number;
        agentKinds: string[];
        hasFormalProject: boolean;
      }>;
    }>();

    assert.ok(metrics.generatedAt);
    assert.equal(metrics.overview.totalWorkspaces, 2);
    assert.equal(metrics.overview.totalUsers, 3);
    assert.equal(metrics.overview.totalProjects, 3);
    assert.equal(metrics.overview.activeProjects, 3);
    assert.equal(metrics.overview.githubLinkedUsers, 1);
    assert.equal(metrics.overview.signupsLast24h, 3);
    assert.equal(metrics.overview.signupsLast7d, 3);

    assert.equal(metrics.funnel.workspacesCreated, 2);
    assert.equal(metrics.funnel.workspacesWithConnectedAgent, 1);
    assert.equal(metrics.funnel.workspacesWithCompletedHandoff, 1);
    assert.equal(metrics.funnel.workspacesWithSecondTeammate, 1);
    assert.equal(metrics.funnel.workspacesWithFormalProject, 1);

    assert.equal(metrics.agentsByKind.total.codex, 1);
    assert.equal(metrics.agentsByKind.total.antigravity, 1);
    assert.equal(metrics.agentsByKind.activeLast24h.codex, 1);
    assert.equal(metrics.agentsByKind.activeLast24h.antigravity, undefined);

    assert.equal(metrics.emailQuota.sentTodayUtc, 4);
    assert.equal(metrics.emailQuota.dailyLimit, 5);
    assert.equal(metrics.emailQuota.alertThreshold, 3);
    assert.equal(metrics.emailQuota.utilizationPercent, 80);
    assert.equal(metrics.emailQuota.alertTriggeredToday, true);
    assert.equal(metrics.emailQuota.sentLast7d, 4);

    assert.equal(metrics.recentWorkspaces.length, 2);
    const serialized = JSON.stringify(metrics);
    assert.equal(serialized.includes("password"), false);
    assert.equal(serialized.includes("rsy_usr_"), false);
    assert.equal(serialized.includes("rossy_tok_"), false);
    assert.equal(serialized.includes("alice@team.test"), false);
    assert.equal(serialized.includes("charlie@team.test"), false);
  } finally {
    if (prevToken === undefined) {
      delete process.env.ROSSY_ADMIN_METRICS_TOKEN;
    } else {
      process.env.ROSSY_ADMIN_METRICS_TOKEN = prevToken;
    }
    rig.close();
  }
});

test("Admin metrics include 14-day daily workspace series, funnel conversion rates, agent client shares, and dual-channel Feishu + Email quota alerts with test-alert endpoint", async () => {
  const prevToken = process.env.ROSSY_ADMIN_METRICS_TOKEN;
  const emailSender = new MemoryEmailSender();
  const webhookCalls: Array<{ url: string; payload: Record<string, unknown> }> = [];
  const rig = createTestRig({
    publicSignupEnabled: true,
    emailVerificationEnabled: false,
    emailSender,
    resendDailyLimit: 10,
    resendAlertThreshold: 2,
    adminAlertWebhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test-hook",
    adminAlertEmail: "ops@getrossy.me",
    adminAlertWebhookSender: async (url, payload) => {
      webhookCalls.push({ url, payload });
    },
  });

  try {
    process.env.ROSSY_ADMIN_METRICS_TOKEN = "metrics-token-dual-channel-xyz";
    assert.equal(requiredScopeForRestRoute("POST", "/api/v1/admin/metrics/test-alert"), "human_only");
    assert.equal(
      requiredScopeForRestRoute("POST", "/api/v1/projects/proj_1/weekly-report/push"),
      "human_only",
    );

    const alertHtml = buildAdminAlertEmailContent({
      to: "ops@getrossy.me",
      subject: "[Rossy] Quota Warning",
      headline: "Resend 80% warning",
      bodyText: "Sent 80/100 today",
    });
    assert.ok(alertHtml.html.includes("Resend 80% warning"));
    assert.ok(alertHtml.text.includes("/?admin=metrics"));

    const ws1 = await requestServer(rig.server, {
      method: "POST",
      path: "/api/v1/auth/register",
      body: { email: "founder1@demo.test", password: "password123", displayName: "Founder1" },
    });
    assert.equal(ws1.status, 201);
    const token1 = ws1.json<{ sessionToken: string }>();

    const ws2 = await requestServer(rig.server, {
      method: "POST",
      path: "/api/v1/auth/register",
      body: { email: "founder2@demo.test", password: "password123", displayName: "Founder2" },
    });
    assert.equal(ws2.status, 201);
    const token2 = ws2.json<{ sessionToken: string }>();

    for (const [tok, kind, name] of [
      [token1.sessionToken, "antigravity", "AGY-1"],
      [token1.sessionToken, "codex", "Codex-1"],
      [token2.sessionToken, "antigravity", "AGY-2"],
    ] as const) {
      const reg = await requestServer(rig.server, {
        method: "POST",
        path: "/api/v1/agents",
        headers: { authorization: `Bearer ${tok}` },
        body: { kind, name },
      });
      assert.equal(reg.status, 201);
    }

    for (let i = 1; i <= 3; i++) {
      const r = await requestServer(rig.server, {
        method: "POST",
        path: "/api/v1/auth/send-code",
        body: { email: `alert-user-${i}@demo.test`, purpose: "register", locale: "en" },
      });
      assert.equal(r.status, 200);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.equal(webhookCalls.length, 1, "Feishu webhook fires once per UTC day");
    assert.equal(webhookCalls[0]?.payload.msg_type, "text");
    assert.ok(
      typeof (webhookCalls[0]?.payload.content as { text?: string })?.text === "string" &&
        (webhookCalls[0]?.payload.content as { text: string }).text.includes("[Rossy Quota Alert]"),
    );
    assert.equal(emailSender.adminAlerts.length, 1, "Admin email alert fires once without recursion");
    assert.equal(emailSender.adminAlerts[0]?.to, "ops@getrossy.me");

    const metricsRes = await requestServer(rig.server, {
      path: "/api/v1/admin/metrics",
      headers: { authorization: "Bearer metrics-token-dual-channel-xyz" },
    });
    assert.equal(metricsRes.status, 200);
    const metrics = metricsRes.json<{
      overview: { workspacesCreatedLast24h: number; workspacesCreatedLast7d: number };
      dailyNewWorkspaces: Array<{ date: string; workspaces: number; signups: number }>;
      funnel: {
        rates: {
          connectedAgentPercent: number;
          completedHandoffPercent: number;
          secondTeammatePercent: number;
          formalProjectPercent: number;
        };
      };
      agentsByKind: { totalAgents: number; shares: Record<string, number> };
      emailQuota: { alertChannels: { webhookConfigured: boolean; emailConfigured: boolean } };
    }>();

    assert.equal(metrics.overview.workspacesCreatedLast24h, 2);
    assert.equal(metrics.overview.workspacesCreatedLast7d, 2);
    assert.equal(metrics.dailyNewWorkspaces.length, 14);
    assert.equal(metrics.dailyNewWorkspaces[13]?.workspaces, 2);
    assert.equal(metrics.agentsByKind.totalAgents, 3);
    assert.equal(metrics.agentsByKind.shares.antigravity, 66.7);
    assert.equal(metrics.agentsByKind.shares.codex, 33.3);
    assert.equal(metrics.emailQuota.alertChannels.webhookConfigured, true);
    assert.equal(metrics.emailQuota.alertChannels.emailConfigured, true);
    assert.equal(typeof metrics.funnel.rates.connectedAgentPercent, "number");

    const unauthTest = await requestServer(rig.server, {
      method: "POST",
      path: "/api/v1/admin/metrics/test-alert",
    });
    assert.equal(unauthTest.status, 401);

    const testAlertRes = await requestServer(rig.server, {
      method: "POST",
      path: "/api/v1/admin/metrics/test-alert",
      headers: { authorization: "Bearer metrics-token-dual-channel-xyz" },
    });
    assert.equal(testAlertRes.status, 200);
    const testBody = testAlertRes.json<{
      ok: boolean;
      channels: { webhook: { configured: boolean; ok: boolean }; email: { configured: boolean; ok: boolean } };
    }>();
    assert.equal(testBody.ok, true);
    assert.equal(testBody.channels.webhook.ok, true);
    assert.equal(testBody.channels.email.ok, true);
    assert.equal(webhookCalls.length, 2);
    assert.equal(emailSender.adminAlerts.length, 2);
  } finally {
    if (prevToken === undefined) {
      delete process.env.ROSSY_ADMIN_METRICS_TOKEN;
    } else {
      process.env.ROSSY_ADMIN_METRICS_TOKEN = prevToken;
    }
    rig.close();
  }
});

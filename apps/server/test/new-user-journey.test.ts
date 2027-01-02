import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { AcceptanceBrief, ThreadItem } from "../../../packages/protocol/src/index.ts";
import type { ProjectSnapshot } from "../src/services/types.ts";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

interface Session {
  sessionToken: string;
  user: { member: { id: string }; workspace: { id: string } };
}

// Exercise the public HTTP contract, including the identity and request fields
// actually seen by the desktop client. Only email transport is simulated.
test("New workspace: verified signup, two joins, co-delivery, sign-off, competing retests and re-login", async t => {
  const store = new RossyStore(":memory:");
  const hub = new RealtimeHub();
  const mailbox: string[] = [];
  const service = new RossyService(store, hub, {
    authMode: "strict",
    publicSignupEnabled: true,
    emailVerificationEnabled: true,
    emailSender: {
      isConfigured: () => true,
      async sendVerificationCode(message) {
        mailbox.push(message.code);
        return { ok: true, provider: "custom", messageId: "local" };
      },
    },
    coordinatorOptions: { disablePeriodicPatrol: true },
  });
  const server = createRossyHttpServer(service, { webDistDir: null });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    service.dispose();
    hub.close();
    await new Promise<void>(r => server.close(() => r()));
    store.close();
  });
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/v1/";
  async function api<T = unknown>(
    path: string, who: Session | null, body?: object, status = 200,
  ): Promise<T> {
    const result = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        "content-type": "application/json",
        ...(who ? { authorization: "Bearer " + who.sessionToken } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(result.status, status, path.split("?")[0] + " returned HTTP " + result.status);
    return await result.json() as T;
  }

  const email = "lead@journey.example.test";
  const password = "local-test-password";
  await api("auth/send-code", null, { email, purpose: "register" });
  assert.equal(mailbox.length, 1);
  const lead = await api<Session & { project: { id: string } }>("auth/register", null, {
    email, password, displayName: "Lead", verificationCode: mailbox[0], seedStarterNodes: true,
  }, 201);
  const snapshot = (who: Session, projectId: string) =>
    api<ProjectSnapshot>("projects/" + projectId + "/snapshot", who);
  assert.equal((await snapshot(lead, lead.project.id)).nodes.length, 3);
  const { invite } = await api<{ invite: { code: string } }>("workspace/invites", lead, {
    role: "member", maxUses: 2, expiresInHours: 1,
  }, 201);
  await api("auth/invite-preview?code=" + encodeURIComponent(invite.code), null);
  const join = (name: string) => api<Session>("auth/join", null, {
    email: name + "@journey.example.test", displayName: name, password, inviteCode: invite.code,
  }, 201);
  const dev = await join("dev");
  const reviewer = await join("reviewer");
  for (const peer of [dev, reviewer]) assert.equal(peer.user.workspace.id, lead.user.workspace.id);
  const ids = [lead, dev, reviewer].map(s => s.user.member.id);
  const { project } = await api<{ project: { id: string } }>("projects", lead, {
    name: "Launch", memberIds: ids,
  }, 201);
  const { node } = await api<{ node: { id: string } }>("nodes", lead, {
    projectId: project.id, title: "Invite expiry", track: "engineering",
    ownerMemberIds: [ids[0]], primaryOwnerMemberId: ids[0],
  }, 201);
  const nodePath = "nodes/" + node.id;
  const current = async (member: Session) =>
    (await snapshot(member, project.id)).nodes.find(n => n.id === node.id)!;
  const request = async (target: Session, fields: object) => {
    const { item } = await api<{ item: ThreadItem }>(nodePath + "/requests", lead, {
      body: "Verify invitation expiry", targetMemberIds: [target.user.member.id], ...fields,
    }, 201);
    return item.request!;
  };
  const batch = { intent: "handoff", handoffMode: "add_co_owner", handoffBatchId: "same-click" };
  const a = await request(dev, batch);
  const b = await request(reviewer, batch);
  assert.equal(a.handoffBatchId, batch.handoffBatchId);
  assert.deepEqual((await current(dev)).ownerMemberIds, [ids[0]]);
  const accept = (who: Session, id: string, status = 200) =>
    api("requests/" + id + "/handoff-response", who, { decision: "accept" }, status);
  await accept(dev, b.requestId, 403);
  await Promise.all([accept(dev, a.requestId), accept(reviewer, b.requestId)]);
  await accept(dev, a.requestId, 409);
  const shared = await current(reviewer);
  assert.equal(shared.primaryOwnerMemberId, ids[0]);
  assert.deepEqual(new Set(shared.ownerMemberIds), new Set(ids));

  const ask = await request(dev, { intent: "ask" });
  await api("requests/" + ask.requestId + "/resolve", dev, { replyBody: "Implemented" });
  const business = await request(reviewer, { intent: "accept" });
  assert.equal(business.requiresBusinessAcceptance, true);
  await api("requests/" + business.requestId + "/resolve", reviewer, { replyBody: "Seen" }, 409);
  const { brief } = await api<{ brief: AcceptanceBrief }>(nodePath + "/acceptance-briefs", lead, {
    businessRequestId: business.requestId, reviewerMemberIds: [ids[2]],
    checklist: [{ title: "Expired links cannot be used" }], sendImmediately: true,
  }, 201);
  const root = "acceptance-briefs/";
  const approve = async (b: AcceptanceBrief) => {
    const path = root + b.id;
    await api(path + "/items/" + b.checklist[0]!.id, reviewer, { status: "passed", note: "Checked" });
    await api(path + "/decision", reviewer, { decision: "accept" });
  };
  await approve(brief);
  const retest = () => fetch(base + root + brief.id + "/retest", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + lead.sessionToken },
    body: JSON.stringify({ target: "v2", itemIds: [brief.checklist[0]!.id] }),
  });
  const results = await Promise.all([retest(), retest()]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  const draft = (await results.find(r => r.status === 201)!.json() as { brief: AcceptanceBrief }).brief;
  assert.equal(draft.businessRequestId, business.requestId);
  assert.equal(draft.version, brief.version + 1);
  await api(root + draft.id + "/send", lead, {});
  await approve(draft);
  await api("auth/logout", lead, {});
  await api("auth/me", lead, undefined, 401);
  const again = await api<Session>("auth/login", null, { email, password });
  const persisted = await snapshot(again, project.id);
  const requests = persisted.threadItems.filter(i => i.kind === "request").map(i => i.request!);
  assert.equal(requests.length, 4);
  assert.ok(requests.every(r => r.status === "resolved"));
  assert.equal(requests.filter(r => r.handoffDecision === "accepted").length, 2);
  assert.deepEqual(persisted.acceptanceBriefs?.map(b => b.status), ["accepted", "accepted"]);
});

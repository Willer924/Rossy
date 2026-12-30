import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { requiredScopeForRestRoute } from "../../../packages/protocol/src/index.ts";
function team(t: TestContext) {
  const store = new RossyStore(":memory:");
  const service = new RossyService(store, new RealtimeHub(), {
    authMode: "strict", bootstrapToken: "test", coordinatorOptions: { disablePeriodicPatrol: true },
  });
  t.after(() => service.dispose());
  const owner = service.bootstrapWorkspace({ bootstrapToken: "test", workspaceName: "Case",
    displayName: "Lin", email: "lin@example.test", password: "test-password", initialProjectName: "Invitation" });
  const invite = service.createWorkspaceInvite(owner.user.member.id, { role: "member", maxUses: 3, expiresInHours: 1 });
  const join = (name: string) => ({ memberId: service.joinWithInvite({ inviteCode: invite.code,
    displayName: name, email: name + "@example.test", password: "test-password" }).user.member.id,
    principalKind: "user_session" as const });
  const a = { memberId: owner.user.member.id, principalKind: "user_session" as const }, b = join("Bob"), c = join("Chen");
  const projectId = owner.project.id;
  const make = (title: string, memberId: string, deps: string[] = []) => service.createNode({
    projectId, title, ownerMemberIds: [memberId], track: "engineering", dependsOn: deps, forceCreate: true });
  const source = make("Rules", a.memberId);
  const api = make("API", b.memberId, [source.id]);
  const mail = make("Mail", c.memberId, [source.id]);
  const guest = make("Guest", c.memberId, [source.id]);
  const pub = (nodeId: string, user = a, name = "policy") => service.addNodeArtifact({
    nodeId, mode: "text", title: name, content: "Do not resend", logicalKey: name, uploadedByMemberId: user.memberId }).artifact;
  const agent = (name: string, readonly = false) => {
    const ag = service.registerAgent({ name, kind: "codex", transport: "mcp_http", reuseExisting: false,
      ownerMemberId: b.memberId, ...(readonly ? { scopes: ["read"] } : {}) });
    return { agentId: ag.id, memberId: b.memberId, principalKind: "agent_token" as const };
  };
  return { store, service, delivery: service.delivery, a, b, c, source, api, mail, guest, pub, agent, projectId };
}

test("rule-level preview is read-only, versioned, scoped and creates one review per output", t => {
  const { a, b, c, source, api, mail, guest, delivery, pub, store, service, projectId } = team(t);
  const base = pub(source.id);
  const [time, permission] = delivery.setRules(a, source.id, base.id, [{label:"Time"}, {label:"Guest"}]);
  const result = pub(api.id, b);
  const link = (nodeId: string, outputId: string, ruleId?: string) =>
    delivery.link(nodeId === api.id ? b : c, nodeId, { sourceNodeId: source.id, outputId, artifactId: base.id, ruleIds: ruleId ? [ruleId] : [] });
  link(api.id, result.id, time!.id);
  const letter = pub(mail.id, c);
  link(mail.id, letter.id);
  link(guest.id, pub(guest.id, c).id, permission!.id);
  const selection = { baseId: base.id, changedRuleIds: [time!.id] };
  const pre = delivery.preview(a, source.id, selection);
  assert.deepEqual(pre.rows.map(r => r.decision).sort(), ["keep","review","unknown"]);
  assert.equal(store.listImpactReviews(projectId).length, 0);
  assert.throws(() => delivery.preview(b, source.id, selection));
  link(mail.id, letter.id, time!.id);
  assert.throws(() => delivery.prepare(a, source.id, {...selection, revision: pre.revision}), /重新预览/);
  const preview = delivery.preview(a, source.id, selection);
  assert.deepEqual(preview.rows.filter(r => r.decision === "review").map(r=>r.title).sort(), ["API","Mail"]);
  assert.equal(delivery.preview(a, source.id, {baseId:base.id, changedRuleIds:[permission!.id]}).rows.filter(r=>r.decision==="review").length,1);
  assert.ok(delivery.preview(a, source.id, {baseId:base.id, changedRuleIds:[], formattingOnly:true}).rows.every(r=>r.decision==="keep"));
  const publication = delivery.prepare(a, source.id, { ...selection, revision:preview.revision });
  const next = service.handoff.addNodeArtifact({nodeId:source.id,mode:"text",content:"72 hours", title:"policy",
    logicalKey:"policy", uploadedByMemberId:a.memberId, publication}).artifact;
  assert.equal(next.version,2);
  assert.throws(() => delivery.prepare(a,source.id,{...selection,revision:preview.revision}));
  const requests = store.listAgentDispatches({projectId, artifactId: next.id});
  assert.deepEqual(requests.map(d=>d.nodeId).sort(),[api.id,mail.id].sort());
  const row = store.listImpactReviews(projectId).find(r=>r.nodeId===api.id)!;
  assert.throws(() => delivery.resolve(c,projectId,row.id,{action:"unaffected",note:"test"}));
  const newResult = pub(api.id,b);
  delivery.resolve(b,projectId,row.id,{action:"adopted",resultId:newResult.id});
  assert.equal(store.listDeliveryReferences(projectId).find(r=>r.outputId===newResult.id)?.artifactId,next.id);
  assert.throws(() => delivery.resolve(b,projectId,row.id,{action:"adopted",resultId:newResult.id}));
});

test("one agent grant is checked on poll, direct read, receipt, cancellation and stale approval", t => {
  const { a,b,c,source,service,store,pub,agent }=team(t);
  const doc=pub(source.id);
  const x=agent("Read",true), y=agent("Write");
  const hand=service.handoff;
  const d=store.listAgentDispatches({recipientMemberId:b.memberId,artifactId:doc.id})[0]!;
  assert.throws(()=>hand.approveAgentDispatch(c,d.id));
  assert.throws(()=>hand.approveAgentDispatch(b,d.id,{agentId:y.agentId,purpose:"analysis"}));
  hand.approveAgentDispatch(b,d.id,{agentId:x.agentId,purpose:"analysis"});
  assert.equal(hand.getPendingAgentDispatchesForMcp(y).approvedItems.length,0);
  assert.throws(()=>hand.readArtifactForMcp(y,{artifactId:doc.id}));
  assert.deepEqual(hand.consumeAgentDispatchesForMcp(y,{dispatchIds:[d.id]}).consumedIds,[]);
  hand.dismissAgentDispatch(b,d.id);
  assert.throws(()=>hand.approveAgentDispatch(b,d.id));
  assert.equal(hand.getPendingAgentDispatchesForMcp(x).approvedItems.length,0);
  const again=hand.approveArtifactForAgent(b,source.id,doc.id,undefined,{agentId:x.agentId,purpose:"analysis"});
  assert.equal(hand.getPendingAgentDispatchesForMcp(x).approvedItems.length,1);
  assert.throws(()=>hand.dismissAgentDispatch(b,again.dispatch.id));
  assert.deepEqual(hand.consumeAgentDispatchesForMcp(x,{dispatchIds:[again.dispatch.id]}).consumedIds,[again.dispatch.id]);
  pub(source.id,a);
  assert.throws(()=>hand.approveAgentDispatch(b,again.dispatch.id));
});

test("personal continuation requires checked external result and is delivered once to the selected client", t => {
  const { b,c,api,agent,service,delivery,pub,source } = team(t);
  const x=agent("Start"),y=agent("Finish");
  const {session}=service.intel.upsertAgentSession({auth:x,nodeId:api.id,state:"error",currentStep:"file saved"});
  const view=delivery.continuation(b,session.id);
  assert.throws(()=>delivery.continuation(c,session.id));
  assert.throws(()=>delivery.continuation(x,session.id));
  const draft={revision:view.revision, status:"delegated",lastConfirmed:"local file saved",note:"verify result",externalResult:"unknown",targetAgentId:y.agentId,versionsChecked:true};
  assert.throws(()=>delivery.continuation(b,session.id,draft));
  const saved=delivery.continuation(b,session.id,{...draft,status:"saved"});
  const submit={...draft,externalResult:"verified",savedAt:saved.record!.savedAt};
  pub(source.id);
  assert.throws(()=>delivery.continuation(b,session.id,submit),/刷新/);
  submit.revision=delivery.continuation(b,session.id).revision;
  const ready=delivery.continuation(b,session.id,submit);
  assert.throws(()=>delivery.continuation(b,session.id,submit));
  assert.equal(delivery.takeContinuations(x).length,0);
  assert.equal(delivery.takeContinuations(y).length,1);
  assert.equal(delivery.takeContinuations(y).length,0);
  assert.equal(delivery.confirmContinuation(x,ready.record!.directiveId!),false);
  assert.equal(delivery.confirmContinuation(y,ready.record!.directiveId!),true);
  assert.ok(delivery.continuation(b,session.id).record?.receivedAt);
  assert.equal(requiredScopeForRestRoute("GET","/api/v1/agent-sessions/a/continuation"),"human_only");
});

test("business gate requires checked items, retests retain only evidenced results and reject stale decisions", t=>{
  const {a,b,c,service,api,store}=team(t);
  const ac=service.acceptance;
  const req=service.createRequest({nodeId:api.id,authorMemberId:b.memberId,body:"check",targetMemberIds:[a.memberId],requiresBusinessAcceptance:true,autoScheduleTriage:false});
  const businessRequestId=req.request!.requestId;
  service.graph.setRequestStatus(businessRequestId,"resolved",undefined,a.memberId);
  assert.notEqual(store.findRequestThreadItem(businessRequestId)?.request?.status,"resolved");
  const v1=ac.createAcceptanceBrief(b,api.id,{businessRequestId,reviewerMemberIds:[c.memberId],checklist:[{title:"time"},{title:"permission"}],sendImmediately:true});
  const [first,second]=v1.checklist;
  assert.throws(()=>ac.decideAcceptanceBrief(c,v1.id,{decision:"accept"}));
  ac.updateCheckItem(c,v1.id,first!.id,{status:"passed",verification:{target:"build-42"}});
  ac.updateCheckItem(c,v1.id,second!.id,{status:"failed",note:"role mismatch"});
  assert.throws(()=>ac.decideAcceptanceBrief(c,v1.id,{decision:"accept"}));
  ac.decideAcceptanceBrief(c,v1.id,{decision:"request_changes",failedItemIds:[second!.id]});
  const draft=ac.createRetest(b,v1.id,{itemIds:[second!.id],target:"build-43"});
  assert.equal(draft.checklist[0]?.previous?.status,"failed");
  assert.equal(draft.checklist[1]?.previous?.carried,true);
  assert.equal(draft.checklist[1]?.verification?.target,"build-42");
  assert.throws(()=>ac.createRetest(b,v1.id,{itemIds:[second!.id],target:"build-43"}));
  ac.sendAcceptanceBrief(b,draft.id);
  ac.updateCheckItem(c,draft.id,second!.id,{status:"passed"});
  ac.decideAcceptanceBrief(c,draft.id,{decision:"accept"});
  assert.equal(store.findRequestThreadItem(businessRequestId)?.request?.status,"resolved");
  assert.equal(store.getAcceptanceBrief(draft.id)?.decisionMode,"verified");
});

test("multiple personal agents require a selection and preserve two receipts for one revision", t => {
  const {b,service,store,agent,source,pub,projectId}=team(t);
  const doc=pub(source.id);
  const one=agent("One",true),two=agent("Two");
  const hand=service.handoff;
  const dsp=store.listAgentDispatches({recipientMemberId:b.memberId,artifactId:doc.id})[0]!;
  assert.throws(()=>hand.approveAgentDispatch(b,dsp.id),/选择/);
  hand.approveAgentDispatch(b,dsp.id,{agentId:one.agentId,purpose:"analysis"});
  const view=hand.snapshotForCaller(projectId,two);
  assert.equal(view.agentDispatches.some(d=>d.id===dsp.id),false);
  assert.equal(view.nodes.find(n=>n.id===source.id)!.artifactRefs[0]!.previewText,undefined);
  assert.match(hand.snapshotForCaller(projectId,b).nodes.find(n=>n.id===source.id)!.artifactRefs[0]!.previewText!, /resend/);
  assert.throws(()=>hand.readArtifactContent(two,doc.id));
  assert.match(hand.readArtifactContent(one,doc.id).buffer.toString(),/resend/);
  assert.throws(()=>hand.dismissAgentDispatch(b,dsp.id));
  hand.readArtifactForMcp(one,{artifactId:doc.id});
  hand.approveArtifactForAgent(b,source.id,doc.id,undefined,{agentId:two.agentId,purpose:"collaboration"});
  hand.readArtifactForMcp(two,{artifactId:doc.id});
  hand.readArtifactForMcp(two,{artifactId:doc.id});
  const latest=store.getNode(source.id)!.artifactRefs[0]!;
  assert.deepEqual(latest.agentReads?.[b.memberId]?.map(x=>x.agentId),[one.agentId,two.agentId]);
  assert.equal(latest.agentReadBy?.[b.memberId]?.agentId,two.agentId);
});

test("unknown impact is private, subsequent corrections dispatch once and formatting preserves open work",t=>{
  const {a,b,c,source,service,delivery,api,mail,guest,pub,store,projectId}=team(t);
  const base=pub(source.id);
  const [duration,role]=delivery.setRules(a,source.id,base.id,[{label:"Duration"},{label:"Role"}]);
  const result=pub(api.id,b);
  const unrelated=pub(api.id,b,"separate");
  delivery.link(b,api.id,{outputId:result.id,sourceNodeId:source.id,artifactId:base.id,ruleIds:[role!.id]});
  const selection={baseId:base.id,changedRuleIds:[duration!.id]};
  const preview=delivery.preview(a,source.id,selection);
  assert.equal(preview.rows.find(r=>r.outputId===unrelated.id)?.decision,"unknown");
  assert.equal(preview.rows.find(r=>r.outputId===result.id)?.decision,"keep");
  const publish=(content:string,publication:ReturnType<typeof delivery.prepare>)=>
    service.handoff.addNodeArtifact({nodeId:source.id,mode:"text",content,title:"policy",logicalKey:"policy",
      uploadedByMemberId:a.memberId,publication}).artifact;
  const next=publish("72 hours",delivery.prepare(a,source.id,{...selection,revision:preview.revision}));
  assert.equal(store.listAgentDispatches({artifactId:next.id}).length,0);
  assert.equal(service.getProjectSnapshot(projectId,c.memberId).impactReviews?.some(r=>r.decision==="unknown"),false);
  const pending=store.listImpactReviews(projectId).filter(r=>r.decision==="unknown");
  const first=pending.find(r=>r.nodeId===mail.id)!;
  const another=pending.find(r=>r.nodeId===guest.id)!;
  const confirm={action:"review",note:"Same rule used here"};
  assert.throws(()=>delivery.resolve(c,projectId,first.id,confirm));
  delivery.resolve(a,projectId,first.id,confirm);
  delivery.resolve(a,projectId,another.id,confirm);
  const sent=store.listAgentDispatches({artifactId:next.id});
  assert.deepEqual(sent.map(d=>d.recipientMemberId),[c.memberId]);
  const format={baseId:next.id,changedRuleIds:[],formattingOnly:true};
  const plan=delivery.prepare(a,source.id,{...format,revision:delivery.preview(a,source.id,format).revision});
  assert.throws(()=>publish("24 hours",plan),/排版/);
  const formatted=publish("**72 hours**",plan);
  assert.equal(store.listAgentDispatches({artifactId:formatted.id}).length,0);
  const preserved=store.listImpactReviews(projectId).find(r=>r.id===first.id)!;
  assert.equal(preserved.artifactId,formatted.id);
  assert.equal(preserved.resolution,undefined);
  const resultRow=delivery.resolve(c,projectId,first.id,{action:"unaffected",note:"Verified"});
  assert.equal(resultRow.resolution,"unaffected");
});
function readyForReview(t: TestContext) {
  const setup = team(t);
  const { a, b, c, delivery, source, api, mail, projectId, service, pub, store } = setup;
  const base = pub(source.id);
  const rule = delivery.setRules(a, source.id, base.id, [{ label: "Time" }])[0]!;
  const result = pub(api.id, b);
  const letter = pub(mail.id, c);
  for (const [author, node, output] of [[b, api, result], [c, mail, letter]] as const) {
    delivery.link(author, node.id, { sourceNodeId: source.id, outputId: output.id, artifactId: base.id, ruleIds: [rule.id] });
  }
  const selection = { baseId: base.id, changedRuleIds: [rule.id] };
  const { revision } = delivery.preview(a, source.id, selection);
  const publication = delivery.prepare(a, source.id, { ...selection, revision });
  const next = service.handoff.addNodeArtifact({ nodeId: source.id, mode: "text", content: "72 hours",
    title: "policy", logicalKey: "policy", uploadedByMemberId: a.memberId, publication }).artifact;
  const dispatch = store.listAgentDispatches({ projectId, artifactId: next.id, recipientMemberId: b.memberId })[0]!;
  return { ...setup, base, result, next, dispatch };
}

test("both dependency removal paths retire only the affected references, reviews and pending grants", t => {
  const { service, store, projectId, source, api, mail, b, agent, dispatch } = readyForReview(t);
  const receiver = agent("Read", true);
  service.handoff.approveAgentDispatch(b, dispatch.id, { agentId: receiver.agentId, purpose: "analysis" });
  service.removeNodeDependency(api.id, source.id);
  assert.deepEqual(store.listDeliveryReferences(projectId).map(r => r.nodeId), [mail.id]);
  assert.ok(store.listImpactReviews(projectId).every(r => r.nodeId !== api.id));
  assert.equal(store.getAgentDispatch(dispatch.id)?.status, "dismissed");
  assert.equal(service.handoff.getPendingAgentDispatchesForMcp(receiver).approvedItems.length, 0);
  assert.throws(() => service.handoff.approveAgentDispatch(b, dispatch.id));
  service.updateNode(mail.id, { dependsOn: [] });
  assert.equal(store.listDeliveryReferences(projectId).length, 0);
  assert.ok(store.listImpactReviews(projectId).every(r => r.nodeId !== mail.id));
});

test("removing an output, a cited revision and the active revision leaves no actionable orphan", t => {
  const { service, store, projectId, source, api, mail, base, result, next, dispatch } = readyForReview(t);
  service.removeNodeArtifact(api.id, result.id);
  assert.deepEqual(store.listDeliveryReferences(projectId).map(r => r.nodeId), [mail.id]);
  assert.ok(store.listImpactReviews(projectId).every(r => r.outputId !== result.id));
  service.removeNodeArtifact(source.id, base.id);
  assert.equal(store.listDeliveryReferences(projectId).length, 0);
  assert.ok(store.listImpactReviews(projectId).some(r => r.nodeId === mail.id && r.artifactId === next.id));
  service.removeNodeArtifact(source.id, next.id);
  assert.equal(store.listImpactReviews(projectId).length, 0);
  assert.equal(store.getAgentDispatch(dispatch.id)?.status, "dismissed");
});

test("undoing a node deletion keeps prior work but never reactivates unattended delivery", t => {
  const { a, b, service, store, projectId, api, agent, delivery, dispatch } = readyForReview(t);
  const receiver = agent("Finish");
  const { session } = service.intel.upsertAgentSession({ auth: receiver, nodeId: api.id, state: "error", currentStep: "draft" });
  service.handoff.approveAgentDispatch(b, dispatch.id, { agentId: receiver.agentId, purpose: "collaboration" });
  delivery.continuation(b, session.id, { revision: delivery.continuation(b, session.id).revision, status: "delegated",
    lastConfirmed: "saved", note: "verify work", externalResult: "none", targetAgentId: receiver.agentId, versionsChecked: true });
  service.deleteNode(a, api.id);
  service.restoreNode(a, api.id);
  assert.equal(store.getAgentDispatch(dispatch.id)?.status, "dismissed");
  assert.equal(delivery.takeContinuations(receiver).length, 0);
  assert.equal(delivery.continuation(b, session.id).record?.note, "verify work");
  assert.ok(store.listDeliveryReferences(projectId).some(r => r.nodeId === api.id));
});
test("successful retest resolves only the automatic repair chain, including its pending Agent handoffs", t => {
  const { a, b, c, api, store, service, agent } = team(t);
  const ac = service.acceptance;
  const other = service.createRequest({ nodeId: api.id, authorMemberId: a.memberId, body: "unrelated issue",
    targetMemberIds: [b.memberId], blocking: true, autoScheduleTriage: false });
  const worker = agent("Fix");
  let brief = ac.createAcceptanceBrief(b, api.id, { reviewerMemberIds: [c.memberId],
    checklist: [{ title: "Expired invitation" }], sendImmediately: true });
  const repairIds: string[] = [];
  for (const target of ["2.1", "2.2"]) {
    const firstId = brief.checklist[0]!.id;
    const rejected = ac.decideAcceptanceBrief(c, brief.id, { decision: "request_changes", failedItemIds: [firstId] });
    assert.ok(rejected.followUpRequestId);
    repairIds.push(rejected.followUpRequestId);
    service.handoff.approveRequestForAgent(b, rejected.followUpRequestId, { agentId: worker.agentId, purpose: "collaboration" });
    brief = ac.createRetest(b, brief.id, { itemIds: [firstId], target });
    ac.sendAcceptanceBrief(b, brief.id);
  }
  for (const id of repairIds) assert.notEqual(store.findRequestThreadItem(id)?.request?.status, "resolved");
  assert.throws(() => ac.decideAcceptanceBrief(c, brief.id, { decision: "accept" }));
  ac.updateCheckItem(c, brief.id, brief.checklist[0]!.id, { status: "passed" });
  ac.decideAcceptanceBrief(c, brief.id, { decision: "accept" });
  for (const id of repairIds) {
    assert.equal(store.findRequestThreadItem(id)?.request?.status, "resolved");
    assert.equal(store.listAgentDispatches({ requestId: id })[0]?.status, "dismissed");
    assert.throws(() => service.handoff.approveRequestForAgent(b, id));
  }
  assert.notEqual(store.findRequestThreadItem(other.request!.requestId)?.request?.status, "resolved");
  assert.equal(store.listAgentDispatches({ requestId: other.request!.requestId })[0]?.status, "awaiting_consent");
  assert.equal(service.handoff.getPendingAgentDispatchesForMcp(worker).approvedItems.length, 0);
});
test("replacing a checklist locks old cards in both directions without invalidating another business request", t => {
  const { b, c, service, store, projectId, api } = team(t);
  const ac = service.acceptance;
  const request = (body: string) => service.createRequest({ nodeId: api.id, authorMemberId: b.memberId,
    targetMemberIds: [b.memberId], body, requiresBusinessAcceptance: true, autoScheduleTriage: false }).request!.requestId;
  const first = request("Time"), second = request("Roles");
  const make = (businessRequestId: string, sendImmediately: boolean) => ac.createAcceptanceBrief(b, api.id, {
    businessRequestId, reviewerMemberIds: [c.memberId], checklist: [{ title: "Check" }], sendImmediately });
  const old = make(first, true);
  const other = make(second, true);
  const unused = make(first, false);
  const draft = make(first, false);
  assert.ok(!store.getAcceptanceBrief(old.id)?.superseded);
  ac.sendAcceptanceBrief(b, draft.id);
  assert.equal(service.getProjectSnapshot(projectId, c.memberId).acceptanceBriefs?.find(x => x.id === old.id)?.superseded, true);
  assert.throws(() => ac.sendAcceptanceBrief(b, unused.id), /仅供查阅/);
  assert.throws(() => ac.updateCheckItem(c, old.id, old.checklist[0]!.id, { status: "passed" }), /仅供查阅/);
  assert.throws(() => ac.decideAcceptanceBrief(c, old.id, { decision: "accept" }), /仅供查阅/);
  assert.throws(() => ac.decideAcceptanceBrief(c, old.id, { decision: "request_changes" }), /仅供查阅/);
  ac.updateCheckItem(c, other.id, other.checklist[0]!.id, { status: "passed" });
  ac.decideAcceptanceBrief(c, other.id, { decision: "accept" });
  assert.equal(store.findRequestThreadItem(second)?.request?.status, "resolved");
  assert.notEqual(store.findRequestThreadItem(first)?.request?.status, "resolved");
});

test("a merged PR and a public completion reply do not release dependencies before explicit business checks", t => {
  const { a, b, c, api, source, store, service, projectId, agent } = team(t);
  const worker = agent("Builder");
  const req = service.createRequest({ nodeId: source.id, authorMemberId: a.memberId, targetMemberIds: [a.memberId],
    body: "Check expiration", requiresBusinessAcceptance: true, blocking: true, autoScheduleTriage: false });
  const requestId = req.request!.requestId;
  const now = new Date().toISOString();
  const pr = { repo: "case/test", number: 31, title: "Invitation", url: "https://example.test/pull/31",
    state: "MERGED" as const, ciStatus: "passing" as const };
  store.insertThreadItem({ nodeId: source.id, kind: "reply", visibility: "public", authorMemberId: a.memberId,
    id: "ti_done", approvedByOwner: true, body: "Submitted", chainDepth: 0, idempotencyKey: "done",
    reply: { marksNodeComplete: true, completionPercent: 100, evidence: [], inReplyToRequestId: requestId }, createdAt: now });
  store.upsertWorktree({ agentId: worker.agentId, ownerMemberId: b.memberId, nodeId: source.id, repoName: "test",
    branch: "invite", worktreePath: "/test", changedFiles: [], testStatus: "passing", githubPr: pr, updatedAt: now });
  const state = (id: string) => service.getProjectSnapshot(projectId, a.memberId).nodes.find(n => n.id === id)!.derivedState;
  assert.deepEqual(state(source.id).openRequestIds, [requestId]);
  assert.equal(state(source.id).businessAcceptance, "merged");
  assert.ok(state(api.id).unmetDependencyIds.includes(source.id));
  assert.throws(() => service.setManualStatusOverride(source.id, a.memberId, "completed"), /逐项验收/);
  const ac = service.acceptance;
  const draft = ac.autoDraftOnPrMerged({ node: source, ownerMemberId: a.memberId, pr })!;
  assert.equal(draft.businessRequestId, requestId);
  ac.sendAcceptanceBrief(a, draft.id, { reviewerMemberIds: [c.memberId] });
  assert.throws(() => ac.decideAcceptanceBrief(c, draft.id, { decision: "accept" }));
  for (const item of draft.checklist) ac.updateCheckItem(c, draft.id, item.id, { status: "passed" });
  ac.decideAcceptanceBrief(c, draft.id, { decision: "accept" });
  assert.equal(state(source.id).status, "completed");
  assert.equal(state(source.id).businessAcceptance, undefined);
  assert.equal(state(api.id).unmetDependencyIds.includes(source.id), false);
});


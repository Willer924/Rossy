import { createHash, randomUUID } from "node:crypto";
import {
  canReceiveGrant, canViewNode, canViewProject, isProjectAdmin, normalizeArtifactLogicalKey, resolveNodeAccountability,
  type ArtifactRef, type DeliveryReference, type DeliveryRule, type ImpactPreview,
  type ImpactPublication, type ImpactRow, type ImpactSelection, type ImpactReview, type SessionContinuation, type ContinuationView,
} from "../../../../packages/protocol/src/index.ts";
import type { RossyService } from "../service.ts";
import type { StoredWorkNode } from "../store.ts";
import type { AgentAuthContext } from "./types.ts";

export { normalizeArtifactLogicalKey };

const active = (a: ArtifactRef) => a.status !== "superseded" && a.status !== "draft" && a.role !== "working_draft";
const docKey = (a: ArtifactRef) => normalizeArtifactLogicalKey(a.logicalKey, a.title);
const revisionOf = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const ids = (value: unknown) => Array.isArray(value) && value.every(x => typeof x === "string")
  ? [...new Set<string>(value)].sort() : null;
const short = (x: unknown, limit: number) => typeof x === "string" ? x.trim().slice(0, limit) : "";
export type Publication = ImpactPreview & { changedRuleIds: string[]; actor: string; rows: (ImpactRow & { note?: string })[] };

export class DeliveryService {
  private readonly host: RossyService;
  constructor(host: RossyService) { this.host = host; }
  private get db() { return this.host.store; }
  private reject(reason: string, status = 400): never { throw this.host.access.httpError(reason, status); }
  private human(auth: AgentAuthContext) {
    if (auth.agentId || auth.principalKind === "agent_token") this.reject("请由本人确认此次操作", 403);
  }
  private editor(auth: AgentAuthContext, nodeId: string, artifactId?: string) {
    this.human(auth);
    const node = this.host.access.assertCanAccessNode(auth, nodeId);
    const project = this.db.getProject(node.projectId)!;
    const member = this.db.getMember(auth.memberId)!;
    if (!node.ownerMemberIds.includes(auth.memberId) && !isProjectAdmin(project, member) &&
      !node.artifactRefs.some(a => a.id === artifactId && a.uploadedByMemberId === auth.memberId)) {
      this.reject("仅节点负责人或成果提交人可以确认", 403);
    }
    return node;
  }
  private notify(projectId: string, memberId?: string) {
    this.host.realtime.broadcast({ event: "snapshot.changed", projectId,
      ...(memberId ? { onlyMemberIds: [memberId] } : {}), data: { reason: "delivery.updated" } });
  }
  private artifact(node: StoredWorkNode, id: string) {
    const found = node.artifactRefs.find(a => a.id === id && active(a));
    if (!found) return this.reject("成果已变更，请重新选择当前版本", 409);
    return found;
  }
  private legacyRawKeysFor(source: StoredWorkNode, normKey: string): string[] {
    const rawKeys = new Set<string>();
    for (const a of source.artifactRefs) {
      if (docKey(a) !== normKey) continue;
      const raw = a.logicalKey ?? a.title;
      if (raw && raw !== normKey) rawKeys.add(raw);
      if (a.title && a.title !== normKey) rawKeys.add(a.title);
      if (a.logicalKey && a.logicalKey !== normKey) rawKeys.add(a.logicalKey);
    }
    return [...rawKeys];
  }

  // Labels describe the scope. Renaming preserves identity. Removing a rule invalidates its references.
  setRules(auth: AgentAuthContext, nodeId: string, artifactId: string, input: unknown) {
    const node = this.editor(auth, nodeId, artifactId);
    const artifact = this.artifact(node, artifactId);
    if (!Array.isArray(input) || input.length > 24) this.reject("每份文档最多设置 24 条关键规则");
    const rules: DeliveryRule[] = input.map(item => {
      const label = short(item?.label, 100);
      if (!label) this.reject("请输入规则名称");
      if (item.id && !artifact.rules?.some(r => r.id === item.id)) this.reject("原规则已变更，请刷新", 409);
      return { id: item.id || "rule_" + randomUUID(), label };
    });
    if (new Set(rules.map(r => r.label)).size !== rules.length || new Set(rules.map(r => r.id)).size !== rules.length)
      this.reject("请合并重复的规则");
    this.db.upsertNode({ ...node, updatedAt: new Date().toISOString(),
      artifactRefs: node.artifactRefs.map(a => a.id === artifactId ? { ...a, rules } : a) });
    this.notify(node.projectId);
    return rules;
  }

  link(auth: AgentAuthContext, nodeId: string, input: Record<string, unknown>) {
    const outputId = short(input.outputId, 160);
    const node = this.editor(auth, nodeId, outputId);
    this.artifact(node, outputId);
    const source = this.host.access.assertCanAccessNode(auth, short(input.sourceNodeId, 160));
    if (source.projectId !== node.projectId || !node.dependsOn.includes(source.id)) this.reject("请选择直接上游的成果");
    const artifact = source.artifactRefs.find(a => a.id === input.artifactId && a.role !== "working_draft" && a.status !== "draft");
    if (!artifact) return this.reject("引用来源不可用", 409);
    const ruleIds = ids(input.ruleIds ?? []);
    if (!ruleIds || ruleIds.some(id => !artifact.rules?.some(r => r.id === id))) this.reject("引用的规则已变更，请刷新", 409);
    const ref: DeliveryReference = { projectId: node.projectId, sourceNodeId: source.id,
      nodeId, outputId, artifactId: artifact.id, ruleIds, confirmedBy: auth.memberId, confirmedAt: new Date().toISOString() };
    const key = docKey(artifact);
    const legacyKeys = this.legacyRawKeysFor(source, key);
    this.db.transaction(() => {
      for (const legacyKey of legacyKeys) {
        this.db.setDeliveryReference(legacyKey, ref, true);
      }
      this.db.setDeliveryReference(key, ref, input.remove === true);
    });
    this.notify(node.projectId);
    return ref;
  }

  preview(auth: AgentAuthContext, nodeId: string, input: ImpactSelection): ImpactPreview {
    const node = this.editor(auth, nodeId, input?.baseId);
    const base = this.artifact(node, input?.baseId);
    const changed = ids(input.changedRuleIds);
    if (!changed || (input.formattingOnly === true) === (changed.length > 0) ||
        changed.some(id => !base.rules?.some(r => r.id === id))) this.reject("请选择变更的规则，或确认仅修改排版");
    const project = this.db.getProject(node.projectId)!;
    const viewer = this.db.getMember(auth.memberId)!;
    const groups = this.db.listGroupsForProject(project.id);
    const versions = new Map(node.artifactRefs.filter(a => docKey(a) === docKey(base)).map(a => [a.id, a]));
    const refs = this.db.listDeliveryReferences(project.id).filter(r =>
      r.sourceNodeId === node.id && versions.has(r.artifactId));
    const rows: ImpactRow[] = [];
    const history = this.db.listImpactReviews(project.id).filter(r => versions.has(r.artifactId));
    const canSee = (n: StoredWorkNode, person = viewer) => canViewNode({ node: n, project, groups, viewer: person });
    for (const target of this.db.listNodes(project.id)) {
      if (!target.dependsOn.includes(node.id) || !canSee(target)) continue;
      const members = resolveNodeAccountability(target).deliveryOwnerIds.filter(id => {
        const m = this.db.getMember(id);
        return m && canViewProject(project, m) && canSee(node, m) && canSee(target, m);
      }).sort();
      const current = target.artifactRefs.filter(a => active(a) &&
        (a.role !== "reference" || refs.some(ref => ref.outputId === a.id)));
      const links = refs.filter(r => r.nodeId === target.id && current.some(a => a.id === r.outputId));
      // A single known reference is not evidence for the other outputs on this branch.
      for (const output of current.length ? current : [undefined]) {
        const link = links
          .filter(r => r.outputId === output?.id)
          .sort(
            (x, y) =>
              (versions.get(y.artifactId)?.version ?? 1) - (versions.get(x.artifactId)?.version ?? 1) ||
              y.confirmedAt.localeCompare(x.confirmedAt),
          )[0];
        const cited = link && versions.get(link.artifactId);
        const ruleIds = link?.ruleIds ?? [];
        const old = cited?.version ?? 1;
        const delta = (base.version ?? 1) - old;
        const traceable = !!link && !!ruleIds.length && ruleIds.every(id => base.rules?.some(r => r.id === id));
        // An unexamined change in an earlier revision makes absence of overlap inconclusive.
        const covered = delta === 0 || (link && new Set(history.filter(r => r.outputId === link.outputId &&
          (r.decision === "keep" || r.resolution === "unaffected") && (versions.get(r.artifactId)?.version ?? 1) > old)
          .map(r => r.artifactId)).size === delta);
        const hit = ruleIds.some(id => changed.includes(id));
        const decision = input.formattingOnly === true ? "keep" : hit && members.length ? "review"
          : !traceable || !covered || !members.length ? "unknown" : "keep";
        rows.push({ nodeId: target.id, title: target.title, memberIds: members, ruleIds,
          ...(output ? {outputId: output.id} : {}), ...(link ? { citedVersion: old } : {}),
          decision, reason: decision === "unknown" ? "unknown" : hit ? "rule" : "unchanged" });
      }
    }
    const revision = revisionOf([auth.memberId, node.id, base.id, base.version, base.rules, changed, input.formattingOnly === true, rows]);
    return { baseId: base.id, version: base.version ?? 1, rows, revision };
  }

  prepare(auth: AgentAuthContext, nodeId: string, plan: ImpactPublication): Publication {
    const preview = this.preview(auth, nodeId, plan);
    if (preview.revision !== plan.revision) this.reject("版本、引用或接收人已变化，请重新预览", 409);
    if (plan.overrides !== undefined && !Array.isArray(plan.overrides)) this.reject("无效的确认范围");
    const changes = plan.overrides ?? [];
    const rows = preview.rows.map(row => {
      const match = changes.find(x => x?.nodeId === row.nodeId && x.outputId === row.outputId);
      if (!match) return row;
      const note = short(match.note, 320);
      if (!note || !["review", "keep"].includes(match.decision) ||
        (match.decision === "review" && (!row.memberIds.length || plan.formattingOnly))) this.reject("请填写修改范围的依据并检查接收人");
      return { ...row, decision: match.decision, reason: "confirmed" as const, note };
    });
    if (rows.filter(r => r.reason === "confirmed").length !== changes.length) this.reject("复核范围已变更", 409);
    return { ...preview, rows, changedRuleIds: ids(plan.changedRuleIds)!, actor: auth.memberId };
  }

  // Called within the same SQLite transaction as the new artifact.
  // Decision 2A: when a rule-bearing / previously-referenced document gets published without a manual preview
  // (e.g. via MCP or Feishu cloud-doc sync), automatically continue the rule ledger with publisher-owned
  // `unknown` ImpactReviews so lineage never silently breaks and downstream is not blindly spammed.
  published(source: StoredWorkNode, artifact: ArtifactRef, plan?: Publication): { autoScopedUnknown: boolean; continuedCount: number } {
    if (!active(artifact)) return { autoScopedUnknown: false, continuedCount: 0 };
    const preserved = new Set<string>();
    const normKey = docKey(artifact);
    const priorArtifacts = source.artifactRefs.filter(a => a.id !== artifact.id && docKey(a) === normKey);
    const priorIds = new Set(priorArtifacts.map(a => a.id));
    if (priorIds.size) {
      this.db.dismissArtifactDispatches(source.projectId, [...priorIds], artifact.updatedAt);
      // Always retire prior pending handoff_drift Steward proposals & debounced jobs for this logicalKey.
      this.db.supersedeHandoffDriftProposals(source.projectId, source.id, normKey, artifact.id, artifact.updatedAt);
      for (const review of this.db.listImpactReviews(source.projectId)) {
        if (!priorIds.has(review.artifactId) || review.resolution || review.decision === "keep") continue;
        const matched = plan?.rows.find(row => row.nodeId === review.nodeId && row.outputId === review.outputId);
        if (plan && !plan.changedRuleIds.length && matched) {
          // Rebase the existing open review, without creating a second action, dispatch, or authorization.
          preserved.add(JSON.stringify([review.nodeId, review.outputId]));
          this.db.saveImpactReview({ ...review, artifactId:artifact.id });
        } else this.db.saveImpactReview({
          ...review, resolution: "superseded", resolvedAt: artifact.updatedAt });
      }
    }
    if (plan) {
      for (const row of plan.rows) {
        if (preserved.has(JSON.stringify([row.nodeId,row.outputId]))) continue;
        this.db.saveImpactReview({
          id: "rev_" + randomUUID(), projectId: source.projectId, nodeId: row.nodeId, sourceNodeId: source.id,
          artifactId: artifact.id, previousId: plan.baseId, ...(row.outputId ? { outputId: row.outputId } : {}),
          changedRuleIds: plan.changedRuleIds, decision: row.decision, reason: row.reason, ...(row.note ? { note: row.note } : {}),
          createdBy: plan.actor, createdAt: artifact.updatedAt,
        });
      }
      return { autoScopedUnknown: false, continuedCount: 0 };
    }

    // Decision 2A: non-preview v2+ publication of a document that has rules or existing DeliveryReferences.
    if (!priorIds.size) return { autoScopedUnknown: false, continuedCount: 0 };
    const latestPrior = [...priorArtifacts].sort((x, y) => (y.version ?? 1) - (x.version ?? 1))[0];
    if (!latestPrior) return { autoScopedUnknown: false, continuedCount: 0 };
    const existingRefs = this.db
      .listDeliveryReferences(source.projectId)
      .filter(r => r.sourceNodeId === source.id && priorIds.has(r.artifactId));
    const hasRules = Boolean((artifact.rules && artifact.rules.length > 0) || (latestPrior.rules && latestPrior.rules.length > 0));
    if (!hasRules && existingRefs.length === 0) {
      return { autoScopedUnknown: false, continuedCount: 0 };
    }

    const project = this.db.getProject(source.projectId);
    const publisherId =
      artifact.uploadedByMemberId ||
      resolveNodeAccountability(source).primaryOwnerId ||
      source.ownerMemberIds[0] ||
      "";
    const publisher = publisherId ? this.db.getMember(publisherId) : undefined;
    if (!project || !publisher) return { autoScopedUnknown: false, continuedCount: 0 };
    const groups = this.db.listGroupsForProject(project.id);
    const canSee = (n: StoredWorkNode) => canViewNode({ node: n, project, groups, viewer: publisher });

    let continuedCount = 0;
    for (const target of this.db.listNodes(project.id)) {
      if (!target.dependsOn.includes(source.id) || !canSee(target)) continue;
      const currentOutputs = target.artifactRefs.filter(a => active(a) &&
        (a.role !== "reference" || existingRefs.some(ref => ref.outputId === a.id)));
      for (const output of currentOutputs.length ? currentOutputs : [undefined]) {
        this.db.saveImpactReview({
          id: "rev_" + randomUUID(),
          projectId: source.projectId,
          nodeId: target.id,
          sourceNodeId: source.id,
          artifactId: artifact.id,
          previousId: latestPrior.id,
          ...(output ? { outputId: output.id } : {}),
          changedRuleIds: [],
          decision: "unknown",
          reason: "unknown",
          createdBy: publisherId,
          createdAt: artifact.updatedAt,
        });
        continuedCount += 1;
      }
    }
    return { autoScopedUnknown: continuedCount > 0, continuedCount };
  }

  resolve(auth: AgentAuthContext, projectId: string, id: string, input: Record<string, unknown>) {
    this.human(auth);
    this.host.access.assertCanAccessProject(auth, projectId);
    const row = this.db.listImpactReviews(projectId).find(r => r.id === id);
    if (!row) return this.reject("复核记录不存在", 404);
    const source = this.host.access.assertCanAccessNode(auth, row.sourceNodeId);
    const target = this.host.access.assertCanAccessNode(auth, row.nodeId);
    const art = this.artifact(source, row.artifactId);
    if (!target.dependsOn.includes(source.id) || row.resolution || row.decision === "keep") this.reject("事项已变化，请刷新", 409);
    const note = short(input.note, 320);
    let next: ImpactReview;
    if (row.decision === "unknown") {
      if (row.createdBy !== auth.memberId) this.reject("由发布人确认未知范围", 403);
      this.editor(auth, source.id, art.id);
      if (!note || (input.action !== "keep" && input.action !== "review")) this.reject("请说明确认依据");
      if (input.action === "review" && !target.ownerMemberIds.length) this.reject("请先指定下游负责人");
      if (input.action === "review") this.host.handoff.requestReview(source, target, art);
      next = { ...row, reason: "confirmed", decision: input.action, note };
    } else {
      this.editor(auth, target.id, row.outputId);
      if (input.action === "unaffected" && note) {
        next = { ...row, resolvedBy: auth.memberId, resolvedAt: new Date().toISOString(), resolution: "unaffected", note };
      } else if (input.action === "adopted") {
        const resultId = short(input.resultId, 160);
        const old = this.db.listDeliveryReferences(projectId)
          .filter(r => r.outputId === row.outputId && r.sourceNodeId === source.id &&
            source.artifactRefs.some(a => a.id === r.artifactId && docKey(a) === docKey(art)))
          .sort((x, y) => y.confirmedAt.localeCompare(x.confirmedAt))[0];
        this.link(auth, target.id, { outputId: resultId, sourceNodeId: source.id, artifactId: art.id,
          ruleIds: input.ruleIds ?? old?.ruleIds ?? [] });
        next = { ...row, resolvedBy: auth.memberId, resolvedAt: new Date().toISOString(), resolution: "adopted", resultId };
      } else return this.reject("请选择交付版本或填写无需修改的依据");
    }
    this.db.saveImpactReview(next);
    // Bidirectional Steward sync: auto-resolve linked Steward proposals when scope or downstream reviews finish.
    if (row.decision === "unknown") {
      const remainingUnknown = this.db
        .listImpactReviews(projectId)
        .some(r => r.artifactId === row.artifactId && !r.resolution && r.decision === "unknown");
      if (!remainingUnknown) {
        this.db.autoResolveHandoffProposalsForReview(projectId, row.artifactId, {
          scopeResolved: true,
          resolvedMemberId: auth.memberId,
        });
      }
      // R8: re-evaluate active downstream review branches for session steering after scope confirmation.
      this.host.realtime.broadcast({
        event: "snapshot.changed",
        projectId,
        data: {
          reason: "delivery.scope_confirmed",
          nodeId: source.id,
          artifactId: row.artifactId,
        },
      });
    } else if (next.resolution === "adopted" || next.resolution === "unaffected") {
      this.db.autoResolveHandoffProposalsForReview(projectId, row.artifactId, {
        resolvedNodeId: target.id,
        resolvedMemberId: auth.memberId,
        resolvedImpactReviewId: row.id,
      });
    }
    this.notify(projectId);
    return next;
  }

  private sessionContext(auth: AgentAuthContext, sessionId: string) {
    const session = this.db.getAgentSession(sessionId);
    if (!session || session.memberId !== auth.memberId) return this.reject("此会话无法访问", 403);
    const node = this.host.access.assertCanAccessNode(auth, session.nodeId);
    const project = this.db.getProject(node.projectId)!;
    const viewer = this.db.getMember(auth.memberId)!;
    const groups = this.db.listGroupsForProject(node.projectId);
    const versions = [node, ...node.dependsOn.flatMap(id => {
      const upstream = this.db.getNode(id);
      return upstream && upstream.projectId === node.projectId && canViewNode({ node: upstream, viewer, project, groups })
        ? [upstream] : [];
    })].flatMap(n => n.artifactRefs.filter(active).map(a => ({ id: a.id, title: a.title, version: a.version ?? 1 })));
    const revision = revisionOf([session.id, session.startedAt, session.state, session.currentStep, node.ownerMemberIds, versions]);
    const record = this.db.getSessionContinuation(sessionId, auth.memberId);
    return { session, node, revision, versions, record };
  }

  continuationState(item: SessionContinuation) {
    const {status,savedAt,releasedAt,receivedAt} = item;
    const {revision, node} = this.sessionContext({memberId:item.memberId,principalKind:"user_session"},item.sessionId);
    const agent = item.targetAgentId ? this.db.getAgent(item.targetAgentId) : undefined;
    const unavailable = status === "delegated" && !releasedAt && (!agent ||
      !canReceiveGrant(agent,item.memberId,node.projectId,"collaboration"));
    return {status,savedAt,releasedAt,receivedAt,obsolete:item.revision !== revision || unavailable};
  }

  continuation(auth: AgentAuthContext, sessionId: string, input?: Record<string, unknown>): ContinuationView {
    this.human(auth);
    const { session, node, revision, versions, record } = this.sessionContext(auth, sessionId);
    if (!input) return { revision, versions, ...(record ? { record } : {}) };
    if (revision !== input.revision || (input.savedAt ?? null) !== (record?.savedAt ?? null)) {
      this.reject("交接记录或成果版本已变化，请刷新后重新核对", 409);
    }
    const status = input.status;
    const externalResult = input.externalResult;
    if (status !== "saved" && status !== "manual" && status !== "delegated") this.reject("请选择接续方式");
    if (externalResult !== "unknown" && externalResult !== "verified" && externalResult !== "none") this.reject("请先核对外部操作结果");
    if (status !== "saved" && (input.versionsChecked !== true || externalResult === "unknown")) {
      this.reject("请先确认成果版本及外部结果，未知时只能保存说明", 409);
    }
    const lastConfirmed = short(input.lastConfirmed, 300);
    const note = short(input.note, 1200);
    if (!lastConfirmed || !note) this.reject("请填写最后成功步骤和剩余事项");
    if (record?.releasedAt && session.startedAt <= record.releasedAt && record.revision === revision) {
      this.reject("已向客户端交付接续说明，请先核对执行情况，避免重复操作", 409);
    }
    const agent = status === "delegated" ? this.db.getAgent(short(input.targetAgentId, 160)) : undefined;
    if (status === "delegated" && (!agent || !canReceiveGrant(agent, auth.memberId, node.projectId, "collaboration"))) {
      this.reject("请选择本人有项目访问权限的 Agent", 403);
    }
    const item: SessionContinuation = {
      sessionId, nodeId: node.id, memberId: auth.memberId, revision, status, note, lastConfirmed, externalResult,
      ...(agent ? { targetAgentId: agent.id, directiveId: "resume_" + randomUUID() } : {}),
      savedAt: new Date(Math.max(Date.now(), Date.parse(record?.savedAt ?? "") + 1 || 0)).toISOString(),
    };
    this.db.saveSessionContinuation(node.projectId, item);
    this.notify(node.projectId, auth.memberId);
    return { revision, versions, record: item };
  }

  // One private delivery attempt. A missing receipt must not cause a second external action.
  takeContinuations(auth: AgentAuthContext, projectId?: string) {
    const agent = auth.agentId && this.db.getAgent(auth.agentId);
    if (!agent) return [];
    return this.db.listMemberContinuations(auth.memberId).flatMap(item => {
      if (item.status !== "delegated" || item.releasedAt || item.targetAgentId !== agent.id) return [];
      let current;
      try { current = this.sessionContext(auth, item.sessionId); } catch { return []; }
      const { node, revision } = current;
      if ((projectId && node.projectId !== projectId) || revision !== item.revision ||
        !canReceiveGrant(agent, auth.memberId, node.projectId, "collaboration")) return [];
      this.db.saveSessionContinuation(node.projectId, { ...item, releasedAt: new Date().toISOString() });
      this.notify(node.projectId, auth.memberId);
      return [{ dispatchId: item.directiveId, projectId: node.projectId, targetKind: "continuation",
        nodeId: node.id, nodeTitle: node.title, sourceNodeId: node.id, sourceNodeTitle: node.title, senderName: "本人",
        title: "任务接续", summary: item.lastConfirmed,
        requestBody: ["已确认步骤：" + item.lastConfirmed, "剩余事项：" + item.note,
          "开始前请重新核实版本和外部记录。不得重做已执行的外部操作，有疑问先由本人确认。"].join("\n") }];
    });
  }

  confirmContinuation(auth: AgentAuthContext, id: string): boolean {
    const item = this.db.listMemberContinuations(auth.memberId).find(r => r.directiveId === id);
    if (!auth.agentId || item?.targetAgentId !== auth.agentId || !item.releasedAt || item.receivedAt) return false;
    const { node } = this.sessionContext(auth, item.sessionId);
    this.db.saveSessionContinuation(node.projectId, { ...item, receivedAt: new Date().toISOString() });
    this.notify(node.projectId, auth.memberId);
    return true;
  }
}

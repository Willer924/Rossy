import { normalizeArtifactLogicalKey, type Publication } from "./delivery.service.ts";
import { canReceiveGrant, type DispatchGrant } from "../../../../packages/protocol/src/delivery.ts";
import { randomUUID } from "node:crypto";
import { CURRENT_ROSSY_PLUGIN_VERSION, agentHasScope, canViewNode, canViewProject, evaluateAgentAccess, isRossyPluginOutdated, resolveNodeAccountability, type AgentDispatchItem, type ArtifactProvider, type ArtifactRef, type ArtifactRole, type Member, type SimulateHandoffResult, type ThreadItem } from "../../../../packages/protocol/src/index.ts";
import { normalizeLocale, type RossyLocale } from "../email.ts";
import type { RealtimeHub } from "../realtime.ts";
import type { RossyStore, StoredWorkNode } from "../store.ts";
import { dispatchProjectChatBots } from "../chatBots.ts";
import { dispatchAgentWebhooks } from "../webhooks.ts";
import type { EnrichedWorkNode, ProjectSnapshot, AgentAuthContext } from "./types.ts";
import type { RossyService } from "../service.ts";

export class HandoffService {
  private readonly host: RossyService;

  constructor(host: RossyService) {
    this.host = host;
  }

  private get store(): RossyStore {
    return this.host.store;
  }

  private get realtime(): RealtimeHub {
    return this.host.realtime;
  }


  private detectArtifactProvider(uri: string): ArtifactProvider {
    try {
      const host = new URL(uri).hostname.toLowerCase();
      if (host.includes("feishu.cn") || host.includes("larksuite.com") || host.includes("larkoffice.com")) {
        return "feishu";
      }
      if (host.includes("notion.so") || host.includes("notion.site")) return "notion";
      if (host.includes("docs.google.com") || host.includes("drive.google.com")) return "gdocs";
      if (host.includes("figma.com")) return "figma";
      if (host.includes("yuque.com")) return "yuque";
      return "web";
    } catch {
      return "local";
    }
  }


  private inferArtifactKindFromExt(ext: string, provider: ArtifactProvider): ArtifactRef["kind"] {
    if (provider === "figma") return "design";
    const lower = ext.toLowerCase();
    if (lower === ".csv") return "sheet";
    if (lower === ".md" || lower === ".txt" || lower === ".pdf" || lower === ".json") return "doc";
    if (lower === ".png" || lower === ".jpg" || lower === ".jpeg" || lower === ".webp") return "design";
    return "file";
  }


  /**
   * P1 Non-Dev Deliverables: attaches a cloud doc URL or an uploaded file (<= 10MB, safe MIME
   * whitelist) to a node. File bytes live on disk outside SQLite; access is guarded per-node.
   */
  private normalizeArtifactLogicalKey(raw?: string, fallback?: string): string {
    return normalizeArtifactLogicalKey(raw, fallback);
  }


  private deriveArtifactSummary(text: string): string {
    const lines = text
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("```") && !/^[-=_]{3,}$/.test(l));
    const meaningful = lines
      .map((l) => l.replace(/^#+\s*/, "").replace(/^[-*]\s+/, "").trim())
      .filter(Boolean);
    const joined = meaningful.slice(0, 2).join("；");
    return joined.length > 180 ? `${joined.slice(0, 179)}…` : joined;
  }


  private isTextReadableArtifact(art: ArtifactRef): boolean {
    if (art.previewText !== undefined) return true;
    if (!art.uri.startsWith("/api/v1/artifacts/")) return false;
    return Boolean(
      art.mimeType?.startsWith("text/") ||
        art.mimeType?.includes("json") ||
        /\.(md|txt|csv|json)$/i.test(art.title),
    );
  }


  formatHandoffArtifactDigest(
    art: ArtifactRef,
    sourceNode: { id: string; title: string },
    viewerMemberId?: string,
    priorRevisions?: ArtifactRef[],
  ) {
    const ackRecord = viewerMemberId ? art.acknowledgedBy?.[viewerMemberId] : undefined;
    let priorAckVersion: number | null = null;
    if (viewerMemberId && priorRevisions) {
      for (const prev of priorRevisions) {
        const rec = prev.acknowledgedBy?.[viewerMemberId];
        if (rec && (priorAckVersion === null || rec.version > priorAckVersion)) {
          priorAckVersion = rec.version;
        }
      }
    }
    return {
      artifactId: art.id,
      sourceNodeId: sourceNode.id,
      sourceNodeTitle: sourceNode.title,
      title: art.title,
      kind: art.kind,
      role: art.role ?? "handoff",
      status: art.status ?? "delivered",
      version: art.version ?? 1,
      logicalKey: art.logicalKey ?? art.title,
      provider: art.provider ?? "local",
      uri: art.uri,
      summary: art.summary ?? "",
      uploadedByMemberId: art.uploadedByMemberId ?? null,
      uploadedByAgentId: art.uploadedByAgentId ?? null,
      readableViaMcp: this.isTextReadableArtifact(art),
      acknowledgedByViewer: Boolean(ackRecord),
      priorAcknowledgedVersion: priorAckVersion,
      agentReadByViewer: viewerMemberId ? (art.agentReadBy?.[viewerMemberId] ?? null) : null,
      updatedAt: art.updatedAt,
    };
  }


  collectUpstreamHandoffArtifacts(
    snap: ProjectSnapshot,
    node: EnrichedWorkNode,
    viewerMemberId?: string,
  ) {
    const nodeById = new Map(snap.nodes.map((n) => [n.id, n]));
    const out: Array<ReturnType<HandoffService["formatHandoffArtifactDigest"]>> = [];
    for (const depId of node.dependsOn) {
      const upstream = nodeById.get(depId);
      if (!upstream) continue;
      const byKey = new Map<string, ArtifactRef[]>();
      for (const art of upstream.artifactRefs) {
        if (art.role === "working_draft" || art.status === "draft") continue;
        const key = this.normalizeArtifactLogicalKey(art.logicalKey, art.title);
        const list = byKey.get(key) ?? [];
        list.push(art);
        byKey.set(key, list);
      }
      for (const [, revisions] of byKey) {
        const active = revisions.filter((a) => a.status !== "superseded");
        const latest = (active.length > 0 ? active : revisions).sort(
          (a, b) => (b.version ?? 1) - (a.version ?? 1) || b.updatedAt.localeCompare(a.updatedAt),
        )[0];
        if (!latest) continue;
        out.push(
          this.formatHandoffArtifactDigest(
            latest,
            { id: upstream.id, title: upstream.title },
            viewerMemberId,
            revisions.filter((r) => r.id !== latest.id),
          ),
        );
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }


  addNodeArtifact(input: {
    nodeId: string;
    mode: "link" | "file" | "markdown" | "text";
    title: string;
    uri?: string;
    fileName?: string;
    mimeType?: string;
    contentBase64?: string;
    content?: string;
    role?: ArtifactRole;
    logicalKey?: string;
    summary?: string;
    contractHighlights?: string[];
    handoffToMemberIds?: string[];
    uploadedByMemberId: string;
    uploadedByAgentId?: string;
    providerOverride?: ArtifactProvider;
    sourceUrl?: string;
    externalDocToken?: string;
    externalRevision?: string;
    lastSyncedAt?: string;
    publication?: Publication;
  }): { node: StoredWorkNode; artifact: ArtifactRef } {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw this.host.access.httpError(`Node not found: ${input.nodeId}`, 404);
    const now = new Date().toISOString();
    const artifactId = `art_${randomUUID().slice(0, 10)}`;
    const role: ArtifactRole = input.role ?? "handoff";
    const summaryClean = input.summary?.trim() ? input.summary.trim().slice(0, 500) : undefined;
    const contractHighlightsClean = Array.isArray(input.contractHighlights)
      ? Array.from(
          new Set(
            input.contractHighlights
              .map((c) => String(c ?? "").trim().slice(0, 240))
              .filter(Boolean),
          ),
        ).slice(0, 12)
      : [];
    const projectForWs = this.store.getProject(node.projectId);
    const wsId = projectForWs?.workspaceId ?? "ws_default";
    const wsMemberIds = new Set(this.store.listMembersForWorkspace(wsId).map((m) => m.id));
    const plan = input.publication;
    const base = plan ? node.artifactRefs.find(a => a.id === plan.baseId) : undefined;
    const baseKey = base ? this.normalizeArtifactLogicalKey(base.logicalKey, base.title) : undefined;
    if (plan && (!base || base.status === "superseded" || plan.actor !== input.uploadedByMemberId ||
        input.uploadedByAgentId || role === "working_draft" ||
        (input.logicalKey !== undefined && input.logicalKey.trim() !== "" &&
          this.normalizeArtifactLogicalKey(input.logicalKey) !== baseKey))) {
      throw this.host.access.httpError("发布对象与预览不一致，请重新预览", 409);
    }
    if (plan && base && !plan.changedRuleIds.length) {
      // An explicit formatting-only change may alter Markdown presentation, never digits, links or text.
      const plain = (value: string) => value.normalize("NFC").replace(/^#{1,6}[ \t]+/gm, "")
        .replace(/\*\*|__|[\s]/g, "");
      const previous = this.store.getArtifactBlob(base.id)?.buffer.toString("utf8") ?? base.previewText;
      if (input.mode === "link" ? input.uri?.trim() !== base.uri :
          (input.mode !== "text" && input.mode !== "markdown") || !previous || plain(previous) !== plain(input.content ?? "")) {
        throw this.host.access.httpError("内容或链接有变化，不能仅按排版发布。请标明受影响的规则",409);
      }
    }
    const validTargets = plan ? [] : Array.isArray(input.handoffToMemberIds)
      ? Array.from(new Set(input.handoffToMemberIds.filter((id) => wsMemberIds.has(id))))
      : [];

    const resolveVersionAndSupersede = (
      existingRefs: ArtifactRef[],
      logicalKey: string,
    ): { nextRefs: ArtifactRef[]; nextVersion: number } => {
      if (plan && logicalKey !== baseKey) throw this.host.access.httpError("来源版本已变更", 409);
      let maxVersion = 0;
      const nextRefs = existingRefs.map((a) => {
        const existingKey = this.normalizeArtifactLogicalKey(a.logicalKey, a.title);
        if (existingKey === logicalKey) {
          const v = a.version ?? 1;
          if (v > maxVersion) maxVersion = v;
          if (a.status !== "superseded") {
            return { ...a, logicalKey: existingKey, version: v, status: "superseded" as const };
          }
        }
        return a;
      });
      return { nextRefs, nextVersion: maxVersion + 1 };
    };

    if (input.mode === "link") {
      const rawUri = (input.uri ?? "").trim();
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUri);
      } catch {
        throw this.host.access.httpError("文档链接格式无效，请输入完整的 http(s) 地址", 400);
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw this.host.access.httpError("仅支持 http 或 https 文档链接", 400);
      }
      const provider = this.detectArtifactProvider(rawUri);
      const title = input.title.trim() || parsedUrl.hostname;
      const linkFallbackKey =
        plan &&
        base &&
        baseKey &&
        !input.logicalKey?.trim() &&
        (this.normalizeArtifactLogicalKey(title) === baseKey ||
          this.normalizeArtifactLogicalKey(title) === this.normalizeArtifactLogicalKey(base.title))
          ? baseKey
          : title;
      const logicalKey = this.normalizeArtifactLogicalKey(input.logicalKey, linkFallbackKey);
      const { nextRefs, nextVersion } = resolveVersionAndSupersede(node.artifactRefs, logicalKey);
      const artifact: ArtifactRef = {
        id: artifactId,
        kind: provider === "figma" ? "design" : "url",
        title,
        uri: rawUri,
        provider,
        role,
        status: "delivered",
        logicalKey,
        version: nextVersion,
        ...(plan ? { impactScoped: true } : {}),
        rules:
          node.artifactRefs.find(
            (a) =>
              this.normalizeArtifactLogicalKey(a.logicalKey, a.title) === logicalKey &&
              a.status !== "superseded",
          )?.rules ?? [],
        ...(summaryClean ? { summary: summaryClean } : {}),
        ...(contractHighlightsClean.length > 0 ? { contractHighlights: contractHighlightsClean } : {}),
        ...(validTargets.length > 0 ? { handoffToMemberIds: validTargets } : {}),
        uploadedByMemberId: input.uploadedByMemberId,
        ...(input.uploadedByAgentId ? { uploadedByAgentId: input.uploadedByAgentId } : {}),
        updatedAt: now,
      };
      const updated: StoredWorkNode = {
        ...node,
        artifactRefs: [...nextRefs, artifact],
        updatedAt: now,
      };
      let finalNode = updated;
      let finalArtifact = artifact;
      let autoScopedUnknown = false;
      this.store.transaction(() => {
        this.store.upsertNode(updated);
        const pubRes = this.host.delivery.published(updated, artifact, plan);
        if (pubRes.autoScopedUnknown && !plan) {
          autoScopedUnknown = true;
          finalArtifact = { ...artifact, impactScoped: true };
          finalNode = {
            ...updated,
            artifactRefs: [...nextRefs, finalArtifact],
          };
          this.store.upsertNode(finalNode);
        }
      });
      this.enqueueArtifactHandoffDispatches(finalNode, finalArtifact, plan ?? (autoScopedUnknown ? { rows: [] } : undefined));
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "artifact.added", nodeId: node.id, artifactId },
      });
      return { node: finalNode, artifact: finalArtifact };
    }

    // Uploaded binary / text / markdown deliverable (strict whitelist; HTML/SVG/JS forbidden against XSS)
    const ALLOWED_EXT_MIME: Record<string, string> = {
      ".md": "text/markdown; charset=utf-8",
      ".txt": "text/plain; charset=utf-8",
      ".csv": "text/csv; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".pdf": "application/pdf",
    };

    let rawName = (input.fileName ?? input.title ?? "").trim();
    if (input.mode === "markdown") {
      if (!rawName) rawName = "handoff.md";
      if (!/\.(md|txt|json|csv)$/i.test(rawName)) rawName = `${rawName}.md`;
    } else if (input.mode === "text") {
      if (!rawName) rawName = "handoff.txt";
      if (!/\.(md|txt|json|csv)$/i.test(rawName)) rawName = `${rawName}.txt`;
    } else if (!rawName) {
      rawName = "deliverable.txt";
    }

    const safeFileName = rawName.replace(/[/\\?%*:|"<>]/g, "_").slice(0, 120) || "deliverable.txt";
    const dotIdx = safeFileName.lastIndexOf(".");
    const ext = dotIdx >= 0 ? safeFileName.slice(dotIdx).toLowerCase() : "";
    const canonicalMime = ALLOWED_EXT_MIME[ext];
    if (!canonicalMime) {
      throw this.host.access.httpError(
        "暂支持上传 .md / .txt / .csv / .json / .png / .jpg / .webp / .pdf 交付物（复杂在线文档请直接贴云文档链接）",
        400,
      );
    }

    let buffer: Buffer;
    if (input.mode === "markdown" || input.mode === "text") {
      const textBody = input.content ?? "";
      if (!textBody.trim()) {
        throw this.host.access.httpError("文档正文不能为空", 400);
      }
      buffer = Buffer.from(textBody, "utf8");
    } else {
      const base64 = (input.contentBase64 ?? "").trim();
      if (!base64) {
        throw this.host.access.httpError("文件内容不能为空", 400);
      }
      buffer = Buffer.from(base64, "base64");
    }

    const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;
    if (buffer.length === 0 || buffer.length > MAX_ARTIFACT_BYTES) {
      throw this.host.access.httpError("单个交付物文件需小于 10 MB", 413);
    }

    let previewText: string | undefined;
    let derivedSummary: string | undefined = summaryClean;
    if (ext === ".md" || ext === ".txt" || ext === ".csv" || ext === ".json") {
      const utf8 = buffer.toString("utf8");
      previewText = utf8.slice(0, 16000);
      if (!derivedSummary) {
        const autoSum = this.deriveArtifactSummary(utf8);
        if (autoSum) derivedSummary = autoSum;
      }
    }

    const title = input.title.trim() || safeFileName;
    const fileFallbackKey =
      plan &&
      base &&
      baseKey &&
      !input.logicalKey?.trim() &&
      (this.normalizeArtifactLogicalKey(title) === baseKey ||
        this.normalizeArtifactLogicalKey(title) === this.normalizeArtifactLogicalKey(base.title))
        ? baseKey
        : safeFileName;
    const logicalKey = this.normalizeArtifactLogicalKey(input.logicalKey, fileFallbackKey);
    const { nextRefs, nextVersion } = resolveVersionAndSupersede(node.artifactRefs, logicalKey);

    const effectiveProvider: ArtifactProvider = input.providerOverride ?? "local";
    const artifact: ArtifactRef = {
      id: artifactId,
      kind: this.inferArtifactKindFromExt(ext, effectiveProvider),
      title,
      uri: `/api/v1/artifacts/${artifactId}/content`,
      mimeType: canonicalMime,
      sizeBytes: buffer.length,
      provider: effectiveProvider,
      role,
      status: "delivered",
      logicalKey,
      version: nextVersion,
      ...(plan ? { impactScoped: true } : {}),
      rules:
        node.artifactRefs.find(
          (a) =>
            this.normalizeArtifactLogicalKey(a.logicalKey, a.title) === logicalKey &&
            a.status !== "superseded",
        )?.rules ?? [],
      ...(derivedSummary ? { summary: derivedSummary } : {}),
      ...(contractHighlightsClean.length > 0 ? { contractHighlights: contractHighlightsClean } : {}),
      ...(validTargets.length > 0 ? { handoffToMemberIds: validTargets } : {}),
      uploadedByMemberId: input.uploadedByMemberId,
      ...(input.uploadedByAgentId ? { uploadedByAgentId: input.uploadedByAgentId } : {}),
      ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
      ...(input.externalDocToken ? { externalDocToken: input.externalDocToken } : {}),
      ...(input.externalRevision ? { externalRevision: input.externalRevision } : {}),
      ...(input.lastSyncedAt ? { lastSyncedAt: input.lastSyncedAt } : {}),
      ...(previewText !== undefined ? { previewText } : {}),
      updatedAt: now,
    };

    this.host.access.enforceUploadQuota(wsId, buffer.length);

    let finalArtifact = artifact;
    let autoScopedUnknown = false;
    const updated = this.store.transaction(() => {
      this.store.saveArtifactBlob(
        {
          artifactId,
          nodeId: node.id,
          projectId: node.projectId,
          fileName: safeFileName,
          mimeType: canonicalMime,
          sizeBytes: buffer.length,
          uploadedByMemberId: input.uploadedByMemberId,
          createdAt: now,
        },
        ext,
        buffer,
      );
      let nextNode: StoredWorkNode = {
        ...node,
        artifactRefs: [...nextRefs, artifact],
        updatedAt: now,
      };
      this.store.upsertNode(nextNode);
      const pubRes = this.host.delivery.published(nextNode, artifact, plan);
      if (pubRes.autoScopedUnknown && !plan) {
        autoScopedUnknown = true;
        finalArtifact = { ...artifact, impactScoped: true };
        nextNode = {
          ...nextNode,
          artifactRefs: [...nextRefs, finalArtifact],
        };
        this.store.upsertNode(nextNode);
      }
      return nextNode;
    });

    this.enqueueArtifactHandoffDispatches(updated, finalArtifact, plan ?? (autoScopedUnknown ? { rows: [] } : undefined));
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "artifact.added", nodeId: node.id, artifactId },
    });
    return { node: updated, artifact: finalArtifact };
  }


  // Scope corrections use the same visibility checks and in-app dispatch path as initial publication.
  requestReview(source: StoredWorkNode, target: StoredWorkNode, artifact: ArtifactRef) {
    const project = this.store.getProject(source.projectId)!;
    const groups = this.store.listGroupsForProject(source.projectId);
    const memberIds = resolveNodeAccountability(target).deliveryOwnerIds.filter(id => {
      const viewer = this.store.getMember(id);
      return viewer && canViewProject(project, viewer) && canViewNode({node:source,project,groups,viewer}) &&
        canViewNode({node:target,project,groups,viewer});
    });
    if (!memberIds.length) throw this.host.access.httpError("下游负责人需要有权查看此次交付", 409);
    const existing = new Set(this.store.listAgentDispatches({projectId:project.id,artifactId:artifact.id,limit:10000})
      .map(d => d.recipientMemberId));
    const receivers = memberIds.filter(id => !existing.has(id));
    if (receivers.length) this.enqueueArtifactHandoffDispatches(source,artifact,{rows:[{
      nodeId:target.id,title:target.title,memberIds:receivers,ruleIds:[],reason:"confirmed",decision:"review",
    }]});
  }

  private enqueueArtifactHandoffDispatches(sourceNode: StoredWorkNode, artifact: ArtifactRef, plan?: Pick<Publication,"rows">): void {
    if (artifact.role === "working_draft" || artifact.status === "draft") return;
    const senderId = artifact.uploadedByMemberId ?? "";
    const project = this.store.getProject(sourceNode.projectId);
    const groups = this.store.listGroupsForProject(sourceNode.projectId);
    const allNodes = this.store.listNodes(sourceNode.projectId);
    const downstreamNodes = allNodes.filter((n) => n.dependsOn.includes(sourceNode.id));

    // Map recipientMemberId -> preferred targetNodeId
    const recipientTargets = new Map<string, string>();
    for (const dn of downstreamNodes) {
      const owners = plan ? plan.rows.filter(r => r.nodeId === dn.id && r.decision === "review").flatMap(r => r.memberIds)
        : [...resolveNodeAccountability(dn).deliveryOwnerIds, ...(dn.pendingOwnerMemberIds ?? [])];
      for (const memberId of owners) {
        if (!memberId || memberId === senderId) continue;
        if (!recipientTargets.has(memberId)) {
          recipientTargets.set(memberId, dn.id);
        }
      }
    }
    for (const explicitMemberId of plan ? [] : artifact.handoffToMemberIds ?? []) {
      if (!explicitMemberId || explicitMemberId === senderId) continue;
      if (!recipientTargets.has(explicitMemberId)) {
        const ownedDownstream = downstreamNodes.find((dn) =>
          dn.ownerMemberIds.includes(explicitMemberId),
        );
        recipientTargets.set(explicitMemberId, ownedDownstream?.id ?? sourceNode.id);
      }
    }
    if (recipientTargets.size === 0) return;

    const now = new Date().toISOString();
    const logicalKey = this.normalizeArtifactLogicalKey(artifact.logicalKey, artifact.title);
    const created: AgentDispatchItem[] = [];

    for (const [recipientId, targetNodeId] of recipientTargets) {
      const recipientMember = this.store.getMember(recipientId);
      if (!recipientMember || (project && !canViewProject(project,recipientMember))) continue;
      // Enforce group_only visibility so private group artifacts never leak dispatches to non-members.
      if (project && !canViewNode({ node: sourceNode, project, groups, viewer: recipientMember })) continue;
      const targetNode = allNodes.find((n) => n.id === targetNodeId);
      if (project && targetNode && !canViewNode({ node: targetNode, project, groups, viewer: recipientMember })) {
        continue;
      }

      // Supersede older pending dispatches for the same logicalKey when a new revision arrives.
      const priorForMember = this.store.listAgentDispatches({
        projectId: sourceNode.projectId,
        recipientMemberId: recipientId,
        statuses: ["awaiting_consent", "approved_for_agent"],
      });
      for (const prev of priorForMember) {
        if (prev.targetKind !== "artifact" || prev.sourceNodeId !== sourceNode.id) continue;
        const prevArt = sourceNode.artifactRefs.find((a) => a.id === prev.artifactId);
        const prevKey = prevArt
          ? this.normalizeArtifactLogicalKey(prevArt.logicalKey, prevArt.title)
          : this.normalizeArtifactLogicalKey(undefined, prev.title);
        if (prevKey === logicalKey && prev.artifactId !== artifact.id) {
          this.store.upsertAgentDispatch({
            ...prev,
            status: "dismissed",
            updatedAt: now,
          });
        }
      }

      const dispatch: AgentDispatchItem = {
        id: `dsp_${randomUUID().slice(0, 10)}`,
        projectId: sourceNode.projectId,
        targetKind: "artifact",
        nodeId: targetNodeId,
        sourceNodeId: sourceNode.id,
        artifactId: artifact.id,
        artifactVersion: artifact.version ?? 1,
        recipientMemberId: recipientId,
        senderMemberId: senderId || "system",
        ...(artifact.uploadedByAgentId ? { senderAgentId: artifact.uploadedByAgentId } : {}),
        title: artifact.title,
        summary: artifact.summary ?? `来自前置节点 ${sourceNode.title} 的交接文档（v${artifact.version ?? 1}）`,
        status: "awaiting_consent",
        createdAt: now,
        updatedAt: now,
      };
      this.store.upsertAgentDispatch(dispatch);
      created.push(dispatch);
    }

    if (created.length === 0) return;

    this.realtime.broadcast({
      event: "artifact.handoff_delivered",
      projectId: sourceNode.projectId,
      ...(plan ? { onlyMemberIds: created.map(d => d.recipientMemberId) } : {}),
      data: {
        nodeId: sourceNode.id,
        sourceNodeTitle: sourceNode.title,
        artifactId: artifact.id,
        title: artifact.title,
        version: artifact.version ?? 1,
        summary: artifact.summary ?? "",
        senderMemberId: senderId,
        recipientMemberIds: created.map((c) => c.recipientMemberId),
        dispatchIds: created.map((c) => c.id),
      },
    });

    // Scoped changes are in-app only. Project-wide webhooks and chat would bypass the audience preview.
    if (plan) return;
    void dispatchAgentWebhooks(
      this.store,
      this.host.access.webhookRecipients(sourceNode.projectId, sourceNode.id),
      {
        eventId: `evt_${randomUUID().slice(0, 8)}`,
        type: "artifact.handoff_delivered",
        projectId: sourceNode.projectId,
        nodeId: sourceNode.id,
        occurredAt: now,
        payload: {
          artifactId: artifact.id,
          title: artifact.title,
          version: artifact.version ?? 1,
          summary: artifact.summary ?? "",
          senderMemberId: senderId,
          recipientMemberIds: created.map((c) => c.recipientMemberId),
          dispatchIds: created.map((c) => c.id),
        },
      },
    );

    if (!sourceNode.id.startsWith("node_sim_") && sourceNode.groupVisibility !== "group_only") {
      const senderName = this.store.getMember(senderId)?.displayName ?? senderId;
      const recipientNames = created
        .map((c) => this.store.getMember(c.recipientMemberId)?.displayName ?? c.recipientMemberId)
        .join("、");
      const firstTargetNodeId = created[0]?.nodeId ?? sourceNode.id;
      const linkUrl = this.host.access.buildNodeDeepLink(sourceNode.projectId, firstTargetNodeId);
      void dispatchProjectChatBots(
        this.store,
        sourceNode.projectId,
        {
          eventType: "artifact.handoff_delivered",
          projectName: project?.name ?? sourceNode.projectId,
          title: "收到新 AI 交接文档",
          headline: `${artifact.title} (v${artifact.version ?? 1}) → 交接给 ${recipientNames}`,
          summary:
            artifact.summary ||
            `来自上游节点 ${sourceNode.title}，前往 Rossy 点击“同意并推给 Agent”即可让个人 Agent 零复制直读。`,
          actorName: senderName,
          nodeTitle: sourceNode.title,
          ...(linkUrl ? { linkUrl } : {}),
        },
        { policy: this.host.access.webhookPolicy() },
      );
    }
  }


  enqueueRequestDispatches(node: StoredWorkNode, item: ThreadItem): AgentDispatchItem[] {
    const req = item.request;
    if (!req || req.targetMemberIds.length === 0) return [];
    const project = this.store.getProject(node.projectId);
    const groups = this.store.listGroupsForProject(node.projectId);
    const now = new Date().toISOString();
    const created: AgentDispatchItem[] = [];

    for (const recipientId of req.targetMemberIds) {
      if (!recipientId || recipientId === item.authorMemberId) continue;
      const recipientMember = this.store.getMember(recipientId);
      if (!recipientMember) continue;
      if (project && !canViewNode({ node, project, groups, viewer: recipientMember })) continue;

      const dispatch: AgentDispatchItem = {
        id: `dsp_${randomUUID().slice(0, 10)}`,
        projectId: node.projectId,
        targetKind: "request",
        nodeId: node.id,
        sourceNodeId: node.id,
        requestId: req.requestId,
        recipientMemberId: recipientId,
        senderMemberId: item.authorMemberId,
        ...(item.authorAgentId ? { senderAgentId: item.authorAgentId } : {}),
        title: node.title,
        summary: item.body.replace(/\s+/g, " ").trim().slice(0, 220),
        status: "awaiting_consent",
        createdAt: now,
        updatedAt: now,
      };
      this.store.upsertAgentDispatch(dispatch);
      created.push(dispatch);
    }
    return created;
  }


  private recordArtifactAgentRead(
    nodeId: string,
    artifactId: string,
    memberId: string,
    agentId: string,
    agentName: string,
    autoAck = false,
  ): void {
    const node = this.store.getNode(nodeId);
    if (!node) return;
    const now = new Date().toISOString();
    let changed = false;
    const nextRefs = node.artifactRefs.map((a) => {
      if (a.id !== artifactId) return a;
      changed = true;
      const nextAck =
        autoAck && !a.acknowledgedBy?.[memberId]
          ? {
              ...(a.acknowledgedBy ?? {}),
              [memberId]: { version: a.version ?? 1, acknowledgedAt: now },
            }
          : a.acknowledgedBy;
      const receipt = { version:a.version ?? 1, agentId, agentName, readAt:now };
      const previous = a.agentReadBy?.[memberId];
      const history = a.agentReads?.[memberId] ?? (previous ? [previous] : []);
      return {
        ...a,
        ...(nextAck ? { acknowledgedBy: nextAck } : {}),
        agentReadBy: { ...a.agentReadBy, [memberId]: receipt },
        agentReads: { ...a.agentReads, [memberId]: [...history.filter(r => r.agentId !== agentId), receipt] },
      };
    });
    if (changed) {
      this.store.upsertNode({ ...node, artifactRefs: nextRefs, updatedAt: now });
    }

    const matchingDispatches = this.store.listAgentDispatches({
      recipientMemberId: memberId,
      artifactId,
      statuses: ["awaiting_consent", "approved_for_agent"],
    });
    for (const d of matchingDispatches) {
      if (d.status !== "approved_for_agent" || !this.canDeliver(d, agentId)) continue;
      this.store.upsertAgentDispatch({
        ...d,
        status: "consumed_by_agent",
        approvedAt: d.approvedAt ?? now,
        consumedAt: now,
        consumedByAgentId: agentId,
        consumedByAgentName: agentName,
        updatedAt: now,
      });
    }

    if (changed || matchingDispatches.length > 0) {
      this.realtime.broadcast({
        event: "agent_dispatch.updated",
        projectId: node.projectId,
        data: {
          reason: "artifact.read_by_agent",
          nodeId,
          artifactId,
          memberId,
          agentId,
          agentName,
        },
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "artifact.read_by_agent", nodeId, artifactId, memberId },
      });
    }
  }


  private grantFor(auth: AgentAuthContext, projectId: string, input?: unknown): DispatchGrant {
    if (auth.principalKind === "agent_token" || auth.agentId) {
      throw this.host.access.httpError("仅本人可以授权个人 Agent", 403);
    }
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const raw = (input ?? {}) as Partial<DispatchGrant>;
    const purpose = raw.purpose ?? "collaboration";
    if (typeof raw !== "object" || Array.isArray(raw) ||
      !["collaboration", "analysis", "private_draft"].includes(purpose)) {
      throw this.host.access.httpError("请选择有效的授权用途", 400);
    }
    const choices = this.store.listAgentsForWorkspace(project.workspaceId ?? "ws_default")
      .filter(agent => canReceiveGrant(agent, auth.memberId, project.id, purpose));
    if (raw.agentId !== undefined) {
      if (!choices.some(agent => agent.id === raw.agentId)) {
        throw this.host.access.httpError("所选 Agent 无法在此项目满足授权范围，请更换或人工处理", 403);
      }
      return { agentId: raw.agentId, purpose };
    }
    if (purpose !== "collaboration" || choices.length > 1) {
      throw this.host.access.httpError("请在 Rossy 中选择接收此次交接的个人 Agent", 409);
    }
    // Older IM clients omit the grant. Never silently select among multiple personal Agents.
    if (!choices.length) throw this.host.access.httpError("暂无可接收此次交接的个人 Agent，请由本人处理", 409);
    return { agentId: choices[0]!.id, purpose };
  }

  private canDeliver(d: AgentDispatchItem, agentId?: string): boolean {
    if (d.grant?.agentId && d.grant.agentId !== agentId) return false;
    if (!agentId) return !d.grant?.agentId && (!d.grant || d.grant.purpose === "collaboration");
    const agent = this.store.getAgent(agentId);
    return !!agent && canReceiveGrant(agent, d.recipientMemberId, d.projectId, d.grant?.purpose ?? "collaboration");
  }

  // Content is delivered only through the consent-checked read endpoint or the selected Hook.
  // Never let an embedded preview bypass that check via a node resource, snapshot, or search.
  projectNodesForAgent(nodes: EnrichedWorkNode[]): EnrichedWorkNode[] {
    return nodes.map(node => ({
      ...node,
      artifactRefs: node.artifactRefs.map(({ previewText: _preview, ...meta }) => meta),
    }));
  }

  snapshotForCaller(projectId: string, auth: AgentAuthContext): ProjectSnapshot {
    const snapshot = this.host.snapshot.getProjectSnapshot(projectId, auth.memberId);
    if (!(auth.agentId || auth.principalKind === "agent_token")) return snapshot;
    const agent = auth.agentId ? this.store.getAgent(auth.agentId) : undefined;
    return {
      ...snapshot,
      nodes: this.projectNodesForAgent(snapshot.nodes),
      ownerDrafts: agent && agentHasScope(agent, "owner_private") ? snapshot.ownerDrafts : [],
      agentDispatches: (snapshot.agentDispatches ?? []).filter(d => this.canDeliver(d, auth.agentId)),
    };
  }

  private currentSource(auth: AgentAuthContext, d: AgentDispatchItem) {
    const source = this.host.access.assertCanAccessNode(auth, d.sourceNodeId);
    const target = this.host.access.assertCanAccessNode(auth, d.nodeId);
    const art = source.artifactRefs.find(a => a.id === d.artifactId);
    if (d.targetKind === "request") {
      const item = d.requestId && this.store.getThreadItemByRequestId(d.requestId);
      if (!item || !item.request || item.nodeId !== source.id || item.request.status === "resolved") {
        throw this.host.access.httpError("请求已结束或不可用，请刷新后查看", 409);
      }
    }
    if (target.projectId !== source.projectId || d.projectId !== source.projectId ||
      (d.targetKind === "artifact" && (!art || art.status === "superseded" ||
        (d.artifactVersion !== undefined && (art.version ?? 1) !== d.artifactVersion)))) {
      throw this.host.access.httpError("交接已变更，请刷新后查看当前版本", 409);
    }
    return art;
  }

  approveAgentDispatch(
    auth: AgentAuthContext,
    dispatchId: string,
    input?: unknown,
  ): { dispatch: AgentDispatchItem; artifact?: ArtifactRef } {
    const dispatch = this.store.getAgentDispatch(dispatchId);
    if (!dispatch) throw this.host.access.httpError("交接记录不存在", 404);
    if (dispatch.recipientMemberId !== auth.memberId || auth.agentId || auth.principalKind === "agent_token") {
      throw this.host.access.httpError("仅接收人本人可以授权", 403);
    }
    const artifact = this.currentSource(auth, dispatch);
    if (dispatch.status === "dismissed") throw this.host.access.httpError("这次授权已关闭，请重新发起", 409);
    if (dispatch.status !== "awaiting_consent") {
      if (input && JSON.stringify(this.grantFor(auth, dispatch.projectId, input)) !== JSON.stringify(dispatch.grant)) {
        throw this.host.access.httpError("已有授权，请先核实或撤销原授权", 409);
      }
      return { dispatch, ...(artifact ? { artifact } : {}) };
    }
    const grant = this.grantFor(auth, dispatch.projectId, input);
    const now = new Date().toISOString();
    const updated: AgentDispatchItem = {
      ...dispatch, grant, status: "approved_for_agent", approvedAt: now, updatedAt: now,
    };
    this.store.upsertAgentDispatch(updated);

    this.realtime.broadcast({
      event: "agent_dispatch.updated",
      projectId: updated.projectId,
      data: {
        dispatchId: updated.id,
        status: updated.status,
        recipientMemberId: updated.recipientMemberId,
        targetKind: updated.targetKind,
        nodeId: updated.nodeId,
        ...(updated.artifactId ? { artifactId: updated.artifactId } : {}),
        ...(updated.requestId ? { requestId: updated.requestId } : {}),
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: updated.projectId,
      data: { reason: "agent_dispatch.approved", dispatchId: updated.id },
    });

    return { dispatch: updated, ...(artifact ? { artifact } : {}) };
  }


  dismissAgentDispatch(auth: AgentAuthContext, dispatchId: string): { dispatch: AgentDispatchItem } {
    const dispatch = this.store.getAgentDispatch(dispatchId);
    if (!dispatch) throw this.host.access.httpError(`Dispatch not found: ${dispatchId}`, 404);
    if (dispatch.recipientMemberId !== auth.memberId) {
      throw this.host.access.httpError("权限不足：仅收件成员本人可忽略该交接提醒", 403);
    }
    if (auth.agentId || auth.principalKind === "agent_token") throw this.host.access.httpError("仅接收人可撤销授权", 403);
    if (dispatch.status === "dismissed") return { dispatch };
    if (dispatch.releasedAt || dispatch.status === "consumed_by_agent") {
      throw this.host.access.httpError("已向客户端提供内容，无法撤回已发出的副本", 409);
    }
    const now = new Date().toISOString();
    const updated: AgentDispatchItem = {
      ...dispatch,
      status: "dismissed",
      updatedAt: now,
    };
    this.store.upsertAgentDispatch(updated);
    this.realtime.broadcast({
      event: "agent_dispatch.updated",
      projectId: updated.projectId,
      data: { dispatchId: updated.id, status: updated.status, recipientMemberId: updated.recipientMemberId },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: updated.projectId,
      data: { reason: "agent_dispatch.dismissed", dispatchId: updated.id },
    });
    return { dispatch: updated };
  }


  approveArtifactForAgent(
    auth: AgentAuthContext,
    sourceNodeId: string,
    artifactId: string,
    targetNodeId?: string,
    grantInput?: unknown,
  ): { dispatch: AgentDispatchItem; artifact: ArtifactRef } {
    this.host.access.assertCanAccessNode(auth, sourceNodeId);
    if (targetNodeId && targetNodeId !== sourceNodeId) {
      const target = this.host.access.assertCanAccessNode(auth, targetNodeId);
      if (target.projectId !== this.store.getNode(sourceNodeId)?.projectId) throw this.host.access.httpError("节点不属于同一项目", 400);
    }
    const sourceNode = this.store.getNode(sourceNodeId);
    if (!sourceNode) throw this.host.access.httpError(`Node not found: ${sourceNodeId}`, 404);
    const artifact = sourceNode.artifactRefs.find((a) => a.id === artifactId);
    if (!artifact) throw this.host.access.httpError(`Artifact not found: ${artifactId}`, 404);

    if (artifact.status === "superseded") throw this.host.access.httpError("请授权当前有效版本", 409);
    if (artifact.role === "working_draft" || artifact.status === "draft") {
      const isDraftAuthor = artifact.uploadedByMemberId
        ? artifact.uploadedByMemberId === auth.memberId
        : sourceNode.ownerMemberIds.includes(auth.memberId);
      if (!isDraftAuthor) {
        throw this.host.access.httpError("该文档仍为他人工作草稿，仅作者本人可访问", 403, "draft_access_denied");
      }
    }
    const existing = this.store.listAgentDispatches({
      recipientMemberId: auth.memberId,
      artifactId,
      statuses: ["awaiting_consent", "approved_for_agent"],
    })[0];
    if (existing) {
      const res = this.approveAgentDispatch(auth, existing.id, grantInput);
      return { dispatch: res.dispatch, artifact: res.artifact ?? artifact };
    }

    const now = new Date().toISOString();
    const dispatch: AgentDispatchItem = {
      id: `dsp_${randomUUID().slice(0, 10)}`,
      projectId: sourceNode.projectId,
      targetKind: "artifact",
      nodeId: targetNodeId || sourceNode.id,
      sourceNodeId: sourceNode.id,
      artifactId: artifact.id,
      artifactVersion: artifact.version ?? 1,
      recipientMemberId: auth.memberId,
      senderMemberId: artifact.uploadedByMemberId ?? auth.memberId,
      ...(artifact.uploadedByAgentId ? { senderAgentId: artifact.uploadedByAgentId } : {}),
      title: artifact.title,
      summary: artifact.summary ?? `来自前置节点 ${sourceNode.title} 的交接文档（v${artifact.version ?? 1}）`,
      grant: this.grantFor(auth, sourceNode.projectId, grantInput),
      status: "approved_for_agent",
      approvedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.store.upsertAgentDispatch(dispatch);
    this.realtime.broadcast({
      event: "agent_dispatch.updated",
      projectId: sourceNode.projectId,
      data: {
        dispatchId: dispatch.id,
        status: dispatch.status,
        recipientMemberId: dispatch.recipientMemberId,
        targetKind: "artifact",
        nodeId: dispatch.nodeId,
        artifactId: artifact.id,
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: sourceNode.projectId,
      data: { reason: "agent_dispatch.approved", dispatchId: dispatch.id },
    });
    return { dispatch, artifact };
  }


  approveRequestForAgent(
    auth: AgentAuthContext,
    requestId: string,
    grantInput?: unknown,
  ): { dispatch: AgentDispatchItem } {
    const reqItem = this.store.getThreadItemByRequestId(requestId);
    if (!reqItem || reqItem.kind !== "request" || !reqItem.request) {
      throw this.host.access.httpError(`Request not found: ${requestId}`, 404);
    }
    this.host.access.assertCanAccessNode(auth, reqItem.nodeId);
    if (reqItem.request.status === "resolved") {
      throw this.host.access.httpError("请求已解决，无需授权", 409);
    }
    const node = this.store.getNode(reqItem.nodeId);
    if (!node) throw this.host.access.httpError(`Node not found: ${reqItem.nodeId}`, 404);

    const existing = this.store.listAgentDispatches({
      recipientMemberId: auth.memberId,
      requestId,
      statuses: ["awaiting_consent", "approved_for_agent"],
    })[0];
    if (existing) {
      return this.approveAgentDispatch(auth, existing.id, grantInput);
    }

    const now = new Date().toISOString();
    const dispatch: AgentDispatchItem = {
      id: `dsp_${randomUUID().slice(0, 10)}`,
      projectId: node.projectId,
      targetKind: "request",
      nodeId: node.id,
      sourceNodeId: node.id,
      requestId,
      grant: this.grantFor(auth, node.projectId, grantInput),
      recipientMemberId: auth.memberId,
      senderMemberId: reqItem.authorMemberId,
      ...(reqItem.authorAgentId ? { senderAgentId: reqItem.authorAgentId } : {}),
      title: node.title,
      summary: reqItem.body.replace(/\s+/g, " ").trim().slice(0, 220),
      status: "approved_for_agent",
      approvedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.store.upsertAgentDispatch(dispatch);
    this.realtime.broadcast({
      event: "agent_dispatch.updated",
      projectId: node.projectId,
      data: {
        dispatchId: dispatch.id,
        status: dispatch.status,
        recipientMemberId: dispatch.recipientMemberId,
        targetKind: "request",
        nodeId: node.id,
        requestId,
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "agent_dispatch.approved", dispatchId: dispatch.id },
    });
    return { dispatch };
  }


  getPendingAgentDispatchesForMcp(
    auth: AgentAuthContext,
    opts: { projectId?: string; maxContentChars?: number; peek?: boolean } = {},
  ) {
    const peek = opts.peek === true;
    const agent = auth.agentId ? this.store.getAgent(auth.agentId) : undefined;
    if (agent) {
      const verdict = evaluateAgentAccess({
        agent,
        requiredScope: "read",
        ...(opts.projectId ? { projectId: opts.projectId } : {}),
      });
      if (!verdict.allowed) {
        throw this.host.access.httpError(verdict.reason, verdict.httpStatus);
      }
    }

    const viewerMember = this.store.getMember(auth.memberId);
    const maxChars = Math.max(1000, Math.min(24000, opts.maxContentChars ?? 16000));
    const allowedProjects =
      agent && agent.allowedProjectIds.length > 0 ? new Set(agent.allowedProjectIds) : null;

    const rawDispatches = this.store.listAgentDispatches({
      recipientMemberId: auth.memberId,
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      statuses: ["approved_for_agent", "awaiting_consent"],
      limit: 50,
    });

    const projectCache = new Map<string, ReturnType<RossyStore["getProject"]>>();
    const groupsCache = new Map<string, ReturnType<RossyStore["listGroupsForProject"]>>();
    const memberName = (id: string) => this.store.getMember(id)?.displayName ?? id;

    const approvedItems: Array<Record<string, unknown>> = [];
    const awaitingConsentItems: Array<Record<string, unknown>> = [];

    for (const d of rawDispatches) {
      if (!this.canDeliver(d, auth.agentId)) continue;
      if (allowedProjects && !allowedProjects.has(d.projectId)) continue;
      let proj = projectCache.get(d.projectId);
      if (proj === undefined) {
        proj = this.store.getProject(d.projectId);
        projectCache.set(d.projectId, proj);
      }
      if (!proj) continue;
      if (viewerMember && !canViewProject(proj, viewerMember)) continue;

      let groups = groupsCache.get(d.projectId);
      if (!groups) {
        groups = this.store.listGroupsForProject(d.projectId);
        groupsCache.set(d.projectId, groups);
      }

      const sourceNode = this.store.getNode(d.sourceNodeId);
      const targetNode = this.store.getNode(d.nodeId);
      if (!sourceNode || !targetNode) continue;
      const requestItem = d.requestId ? this.store.getThreadItemByRequestId(d.requestId) : undefined;
      if (d.targetKind === "request" && (!requestItem?.request || requestItem.nodeId !== sourceNode.id ||
          requestItem.request.status === "resolved")) continue;
      if (viewerMember) {
        if (!canViewNode({ node: sourceNode, project: proj, groups, viewer: viewerMember })) continue;
        if (!canViewNode({ node: targetNode, project: proj, groups, viewer: viewerMember })) continue;
      }

      const targetAccountability = resolveNodeAccountability(targetNode);
      const base = {
        dispatchId: d.id,
        projectId: d.projectId,
        projectName: proj.name,
        targetKind: d.targetKind,
        status: d.status,
        nodeId: targetNode.id,
        nodeTitle: targetNode.title,
        ...(targetAccountability.primaryOwnerId
          ? { nodePrimaryOwnerName: memberName(targetAccountability.primaryOwnerId) }
          : {}),
        sourceNodeId: sourceNode.id,
        sourceNodeTitle: sourceNode.title,
        senderMemberId: d.senderMemberId,
        senderName: memberName(d.senderMemberId),
        title: d.title,
        summary: d.summary,
        ...(d.artifactId ? { artifactId: d.artifactId } : {}),
        ...(d.artifactVersion ? { artifactVersion: d.artifactVersion } : {}),
        ...(d.requestId ? { requestId: d.requestId } : {}),
        ...(requestItem?.request?.intent ? { requestIntent: requestItem.request.intent } : {}),
        ...(requestItem?.request?.handoffMode
          ? { handoffMode: requestItem.request.handoffMode }
          : {}),
        ...(requestItem?.request?.handoffDecision
          ? { handoffDecision: requestItem.request.handoffDecision }
          : {}),
        createdAt: d.createdAt,
        approvedAt: d.approvedAt ?? null,
        purpose: d.grant?.purpose ?? "collaboration",
      };

      if (d.status === "awaiting_consent") {
        // STRICT CONSENT BOUNDARY: never expose full document/request body before User B consents!
        awaitingConsentItems.push(base);
        continue;
      }

      // status === "approved_for_agent": inline full content directly for zero-copy Hook/MCP delivery!
      // When peek === true, return metadata only without setting releasedAt or consuming one-shot payloads.
      if (d.targetKind === "artifact" && d.artifactId) {
        const artRef = sourceNode.artifactRefs.find((a) => a.id === d.artifactId);
        if (
          !artRef ||
          artRef.status === "superseded" ||
          (d.artifactVersion !== undefined && (artRef.version ?? 1) !== d.artifactVersion)
        ) {
          continue;
        }
        if (peek) {
          approvedItems.push({
            ...base,
            provider: artRef.provider ?? "local",
            uri: artRef.uri,
            mimeType: artRef.mimeType ?? null,
            readable: this.isTextReadableArtifact(artRef),
          });
          continue;
        }
        const blob = this.store.getArtifactBlob(artRef.id);
        let content: string | null = null;
        let readable = false;
        let hasMore = false;
        let totalChars = 0;
        if (blob && this.isTextReadableArtifact(artRef)) {
          const full = blob.buffer.toString("utf8");
          totalChars = full.length;
          content = full.slice(0, maxChars);
          hasMore = full.length > maxChars;
          readable = true;
        } else if (artRef.previewText !== undefined) {
          totalChars = artRef.previewText.length;
          content = artRef.previewText.slice(0, maxChars);
          hasMore = artRef.previewText.length > maxChars;
          readable = true;
        }
        approvedItems.push({
          ...base,
          provider: artRef.provider ?? "local",
          uri: artRef.uri,
          mimeType: artRef.mimeType ?? null,
          readable,
          totalChars,
          hasMore,
          content,
        });
      } else if (d.targetKind === "request" && d.requestId) {
        const reqItem = requestItem;
        if (!reqItem || !reqItem.request) continue;
        if (peek) {
          approvedItems.push({
            ...base,
            blocking: reqItem.request.blocking,
            priority: reqItem.request.priority ?? "P2",
            acceptanceCriteria: reqItem.request.acceptanceCriteria,
            requestStatus: reqItem.request.status,
          });
          continue;
        }
        approvedItems.push({
          ...base,
          requestBody: reqItem.body,
          blocking: reqItem.request.blocking,
          priority: reqItem.request.priority ?? "P2",
          acceptanceCriteria: reqItem.request.acceptanceCriteria,
          requestStatus: reqItem.request.status,
        });
      }
      if (!peek && !d.releasedAt && approvedItems.at(-1)?.dispatchId === d.id) {
        this.store.upsertAgentDispatch({ ...d, releasedAt: new Date().toISOString() });
        this.realtime.broadcast({event:"snapshot.changed",projectId:d.projectId,onlyMemberIds:[auth.memberId],
          data:{reason:"handoff.released",nodeId:d.nodeId}});
      }
    }

    if (!peek) {
      for (const entry of this.host.delivery.takeContinuations(auth, opts.projectId)) {
        approvedItems.push(entry);
      }
    }
    const steeringDirectives = this.host.intel
      .popPendingSteeringForAgent(auth, {
        ...(opts.projectId ? { projectId: opts.projectId } : {}),
        markDelivered: !peek,
      })
      .map((d) => ({
        directiveId: d.id,
        projectId: d.projectId,
        nodeId: d.nodeId,
        nodeTitle: this.store.getNode(d.nodeId)?.title ?? d.nodeId,
        authorName: memberName(d.authorMemberId),
        priority: d.priority,
        body: d.body,
        ...(d.artifactId ? { artifactId: d.artifactId } : {}),
        ...(typeof d.artifactVersion === "number" ? { artifactVersion: d.artifactVersion } : {}),
        ...(d.quote ? { quote: d.quote } : {}),
        createdAt: d.createdAt,
      }));

    // Include concise active Team Lore for projects involved in approved dispatches or active steering.
    const loreProjectIds = new Set<string>();
    if (opts.projectId) loreProjectIds.add(opts.projectId);
    for (const item of approvedItems) {
      if (typeof item.projectId === "string") loreProjectIds.add(item.projectId);
    }
    for (const s of steeringDirectives) {
      loreProjectIds.add(s.projectId);
    }
    const matchedLore: Array<{
      id: string;
      projectId: string;
      title: string;
      body: string;
      category: string;
      scopeGlobs: string[];
      pinned: boolean;
    }> = [];
    for (const pid of loreProjectIds) {
      const entries = this.host.intel.getMatchedLoreForContext(pid, [], 4);
      for (const e of entries) {
        matchedLore.push({
          id: e.id,
          projectId: e.projectId,
          title: e.title,
          body: e.body,
          category: e.category,
          scopeGlobs: e.scopeGlobs,
          pinned: e.pinned,
        });
      }
    }

    const coordinationTickets = this.host.coordinator.listPendingTicketsForMemberHook(
      auth,
      opts.projectId,
    );

    const pluginOutdated = Boolean(agent?.pluginVersion && isRossyPluginOutdated(agent.pluginVersion));

    return {
      memberId: auth.memberId,
      agentId: agent?.id ?? auth.agentId ?? null,
      agentName: agent?.name ?? null,
      serverPluginVersion: CURRENT_ROSSY_PLUGIN_VERSION,
      ...(pluginOutdated
        ? {
            pluginUpgradeNotice: `当前 Rossy 插件版本（${agent!.pluginVersion}）低于服务端 v${CURRENT_ROSSY_PLUGIN_VERSION}，建议升级插件以支持“请答复/请接手/请产出前置”协作意图与改版统一收口（运行 --upgrade 即可无损保留原凭据更新）。`,
          }
        : {}),
      approvedItems,
      awaitingConsentItems,
      steeringDirectives,
      matchedLore: matchedLore.slice(0, 6),
      ...(coordinationTickets.length > 0 ? { coordinationTickets } : {}),
    };
  }


  consumeAgentDispatchesForMcp(
    auth: AgentAuthContext,
    input: { dispatchIds: string[]; agentName?: string },
  ): { consumedIds: string[] } {
    const agent = auth.agentId ? this.store.getAgent(auth.agentId) : undefined;
    if (agent) {
      const verdict = evaluateAgentAccess({ agent, requiredScope: "read" });
      if (!verdict.allowed) {
        throw this.host.access.httpError(verdict.reason, verdict.httpStatus);
      }
    }

    const ids = Array.isArray(input.dispatchIds)
      ? Array.from(new Set(input.dispatchIds.map((s) => String(s).trim()).filter(Boolean)))
      : [];
    const now = new Date().toISOString();
    const resolvedAgentId = agent?.id ?? auth.agentId ?? `ag_hook_${auth.memberId}`;
    const resolvedAgentName =
      (typeof input.agentName === "string" && input.agentName.trim()) ||
      agent?.name ||
      "个人 Agent";

    const consumedIds: string[] = [];
    const touchedProjects = new Set<string>();

    for (const id of ids) {
      if (id.startsWith("resume_")) {
        try {
          if (this.host.delivery.confirmContinuation(auth, id)) consumedIds.push(id);
        } catch {
          // Ignore inaccessible or obsolete continuation so remaining dispatches in batch still confirm.
        }
        continue;
      }
      const d = this.store.getAgentDispatch(id);
      if (!d) continue;
      if (d.recipientMemberId !== auth.memberId) continue;
      // Strict consent boundary: hooks may ONLY consume items already approved by the user!
      if (d.status !== "approved_for_agent" || !this.canDeliver(d, auth.agentId)) continue;
      try { this.currentSource(auth, d); } catch { continue; }

      this.store.upsertAgentDispatch({
        ...d,
        status: "consumed_by_agent",
        consumedAt: now,
        consumedByAgentId: resolvedAgentId,
        consumedByAgentName: resolvedAgentName,
        updatedAt: now,
      });
      consumedIds.push(d.id);
      touchedProjects.add(d.projectId);

      if (d.targetKind === "artifact" && d.artifactId) {
        this.recordArtifactAgentRead(
          d.sourceNodeId,
          d.artifactId,
          auth.memberId,
          resolvedAgentId,
          resolvedAgentName,
          false,
        );
      }
    }

    for (const projectId of touchedProjects) {
      this.realtime.broadcast({
        event: "agent_dispatch.updated",
        projectId,
        data: {
          reason: "agent_dispatch.consumed",
          consumedIds,
          memberId: auth.memberId,
          agentId: resolvedAgentId,
          agentName: resolvedAgentName,
        },
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId,
        data: { reason: "agent_dispatch.consumed", consumedIds },
      });
    }

    return { consumedIds };
  }


  acknowledgeNodeArtifact(
    auth: AgentAuthContext,
    nodeId: string,
    artifactId: string,
  ): { node: StoredWorkNode; artifact: ArtifactRef } {
    if (auth.agentId || auth.principalKind === "agent_token") {
      throw this.host.access.httpError("仅本人可签收交付文档", 403);
    }
    this.host.access.assertCanAccessNode(auth, nodeId);
    const node = this.store.getNode(nodeId);
    if (!node) throw this.host.access.httpError(`Node not found: ${nodeId}`, 404);
    const target = node.artifactRefs.find((a) => a.id === artifactId);
    if (!target) throw this.host.access.httpError(`Artifact not found: ${artifactId}`, 404);
    const now = new Date().toISOString();
    let updatedArtifact: ArtifactRef = target;
    const nextRefs = node.artifactRefs.map((a) => {
      if (a.id !== artifactId) return a;
      updatedArtifact = {
        ...a,
        acknowledgedBy: {
          ...(a.acknowledgedBy ?? {}),
          [auth.memberId]: {
            version: a.version ?? 1,
            acknowledgedAt: now,
          },
        },
      };
      return updatedArtifact;
    });
    const updatedNode: StoredWorkNode = {
      ...node,
      artifactRefs: nextRefs,
      updatedAt: now,
    };
    this.store.upsertNode(updatedNode);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "artifact.acknowledged", nodeId: node.id, artifactId, memberId: auth.memberId },
    });
    return { node: updatedNode, artifact: updatedArtifact };
  }


  private assertAgentHasArtifactConsent(
    auth: AgentAuthContext,
    node: StoredWorkNode,
    artifact: ArtifactRef,
  ): void {
    const isArtifactAuthor = artifact.uploadedByMemberId
      ? artifact.uploadedByMemberId === auth.memberId
      : node.ownerMemberIds.includes(auth.memberId);

    if (artifact.role === "working_draft" || artifact.status === "draft") {
      if (!isArtifactAuthor) {
        throw this.host.access.httpError(
          "该文档仍为他人工作草稿，仅作者本人可访问",
          403,
          "draft_access_denied",
        );
      }
    }

    const isAgentCaller = auth.principalKind === "agent_token" || Boolean(auth.agentId);
    if (!isAgentCaller) return;

    const dispatches = this.store.listAgentDispatches({
      recipientMemberId: auth.memberId,
      artifactId: artifact.id,
      limit: 100,
    });
    if (dispatches.length === 0) {
      if (artifact.impactScoped && !isArtifactAuthor) {
        throw this.host.access.httpError(
          "本人尚未同意将该交接文档授权给当前 Agent，请先在 Rossy 确认接收方与允许用途",
          403,
          "consent_required",
        );
      }
      return;
    }

    const hasApproval = dispatches.some(
      (d) =>
        (d.status === "approved_for_agent" || d.status === "consumed_by_agent") &&
        this.canDeliver(d, auth.agentId),
    );
    if (!hasApproval) {
      throw this.host.access.httpError(
        "本人尚未同意将该交接文档授权给当前 Agent，请先在 Rossy 确认接收方与允许用途",
        403,
        "consent_required",
      );
    }
  }


  readArtifactForMcp(
    auth: AgentAuthContext,
    input: { artifactId: string; offsetChars?: number; maxChars?: number },
  ) {
    const artifactId = input.artifactId.trim();
    if (!artifactId) throw this.host.access.httpError("缺少 artifactId", 400);

    // Locate artifact strictly within caller's workspace & verify node visibility (multi-tenant + group_only safe).
    const viewerWsId = this.host.access.resolveWorkspaceIdForMember(auth.memberId);
    const projects = this.store.listProjectsForWorkspace(viewerWsId);
    let foundNode: StoredWorkNode | null = null;
    let foundRef: ArtifactRef | null = null;
    for (const p of projects) {
      for (const n of this.store.listNodes(p.id)) {
        const hit = n.artifactRefs.find((a) => a.id === artifactId);
        if (hit) {
          foundNode = n;
          foundRef = hit;
          break;
        }
      }
      if (foundRef) break;
    }
    if (!foundNode || !foundRef) {
      throw this.host.access.httpError(`Artifact not found: ${artifactId}`, 404);
    }
    this.host.access.assertCanAccessNode(auth, foundNode.id);
    this.assertAgentHasArtifactConsent(auth, foundNode, foundRef);

    // Record live Agent read receipt & mark matching handoff dispatches consumed!
    if (auth.agentId || auth.principalKind === "agent_token") {
      const callingAgent = auth.agentId ? this.store.getAgent(auth.agentId) : undefined;
      this.recordArtifactAgentRead(
        foundNode.id,
        foundRef.id,
        auth.memberId,
        callingAgent?.id ?? auth.agentId ?? `ag_mcp_${auth.memberId}`,
        callingAgent?.name ?? "个人 Agent",
        false,
      );
    }

    const offsetChars = Math.max(0, Math.floor(Number(input.offsetChars ?? 0) || 0));
    const maxChars = Math.max(256, Math.min(32000, Math.floor(Number(input.maxChars ?? 16000) || 16000)));
    const baseMeta = {
      artifactId: foundRef.id,
      nodeId: foundNode.id,
      nodeTitle: foundNode.title,
      projectId: foundNode.projectId,
      title: foundRef.title,
      kind: foundRef.kind,
      role: foundRef.role ?? "handoff",
      status: foundRef.status ?? "delivered",
      version: foundRef.version ?? 1,
      logicalKey: foundRef.logicalKey ?? foundRef.title,
      provider: foundRef.provider ?? "local",
      uri: foundRef.uri,
      mimeType: foundRef.mimeType ?? null,
      sizeBytes: foundRef.sizeBytes ?? null,
      summary: foundRef.summary ?? "",
      uploadedByMemberId: foundRef.uploadedByMemberId ?? null,
      uploadedByAgentId: foundRef.uploadedByAgentId ?? null,
      updatedAt: foundRef.updatedAt,
    };

    const blob = this.store.getArtifactBlob(artifactId);
    if (blob) {
      if (this.isTextReadableArtifact(foundRef)) {
        const fullText = blob.buffer.toString("utf8");
        const slice = fullText.slice(offsetChars, offsetChars + maxChars);
        const nextOffset = offsetChars + slice.length;
        return {
          ...baseMeta,
          readable: true,
          totalChars: fullText.length,
          offsetChars,
          returnedChars: slice.length,
          hasMore: nextOffset < fullText.length,
          nextOffsetChars: nextOffset < fullText.length ? nextOffset : null,
          content: slice,
        };
      }
      return {
        ...baseMeta,
        readable: false,
        content: null,
        note: "该交付物为二进制文件（图片或 PDF），请结合 summary 摘要理解，或提示成员在 Rossy 界面预览。",
      };
    }

    if (foundRef.previewText !== undefined) {
      const slice = foundRef.previewText.slice(offsetChars, offsetChars + maxChars);
      const nextOffset = offsetChars + slice.length;
      return {
        ...baseMeta,
        readable: true,
        totalChars: foundRef.previewText.length,
        offsetChars,
        returnedChars: slice.length,
        hasMore: nextOffset < foundRef.previewText.length,
        nextOffsetChars: nextOffset < foundRef.previewText.length ? nextOffset : null,
        content: slice,
      };
    }

    return {
      ...baseMeta,
      readable: false,
      content: null,
      note: "该交付物为外部云文档链接，请结合 summary 摘要理解；如需查看全文可提示成员直接打开 uri。",
    };
  }


  removeNodeArtifact(nodeId: string, artifactId: string): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw this.host.access.httpError(`Node not found: ${nodeId}`, 404);
    const exists = node.artifactRefs.some((a) => a.id === artifactId);
    if (!exists) throw this.host.access.httpError(`Artifact not found: ${artifactId}`, 404);
    const now = new Date().toISOString();
    const updated = this.store.transaction(() => {
      this.store.deleteArtifactBlob(artifactId);
      this.store.removeArtifactDeliveryState(node.projectId, artifactId, now);
      const nextNode: StoredWorkNode = {
        ...node,
        artifactRefs: node.artifactRefs.filter((a) => a.id !== artifactId),
        updatedAt: now,
      };
      this.store.upsertNode(nextNode);
      return nextNode;
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "artifact.removed", nodeId: node.id, artifactId },
    });
    return updated;
  }


  readArtifactContent(
    auth: AgentAuthContext,
    artifactId: string,
  ): { buffer: Buffer; mimeType: string; fileName: string } {
    const found = this.store.getArtifactBlob(artifactId);
    if (!found) throw this.host.access.httpError(`Artifact not found: ${artifactId}`, 404);
    const node = this.host.access.assertCanAccessNode(auth, found.meta.nodeId);
    const artRef = node.artifactRefs.find((a) => a.id === artifactId);
    if (artRef) {
      this.assertAgentHasArtifactConsent(auth, node, artRef);
      if (auth.agentId || auth.principalKind === "agent_token") {
        const matches = this.store.listAgentDispatches({
          recipientMemberId:auth.memberId, artifactId, statuses:["approved_for_agent"],
        });
        for (const d of matches) if (!d.releasedAt && this.canDeliver(d,auth.agentId)) {
          this.store.upsertAgentDispatch({...d, releasedAt:new Date().toISOString()});
          this.realtime.broadcast({event:"snapshot.changed", projectId:node.projectId,
            onlyMemberIds:[auth.memberId],data:{reason:"handoff.released",nodeId:d.nodeId}});
        }
      }
    } else if (auth.agentId || auth.principalKind === "agent_token") {
      throw this.host.access.httpError("交接文件已不在当前节点", 404);
    }
    return {
      buffer: found.buffer,
      mimeType: found.meta.mimeType,
      fileName: found.meta.fileName,
    };
  }


  // ---- Solo Onboarding: Simulated Teammate Handoff & Ghost Graph Drill ----

  demoTeammateId(workspaceId: string): string {
    return `m_sim_${workspaceId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 16) || "ws"}`;
  }


  simulateTeammateHandoff(
    auth: AgentAuthContext,
    projectId: string,
    options?: { locale?: RossyLocale | string },
  ): SimulateHandoffResult {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const wsId = project.workspaceId ?? "ws_default";
    const demoMemberId = this.demoTeammateId(wsId);
    const locale = normalizeLocale(options?.locale);
    const isEn = locale === "en";

    // Always clean previous simulation in this project first so re-running stays spotless.
    this.store.hardDeleteSimulatedDrill(projectId, demoMemberId);

    const now = new Date().toISOString();
    const demoMember: Member = {
      id: demoMemberId,
      workspaceId: wsId,
      displayName: isEn ? "Alex (Demo Teammate)" : "演示队友 · 小林",
      workspaceRole: "member",
      defaultAutonomy: "L2_SEMI_AUTO",
      manifest: isEn
        ? {
            roles: ["Product / Demo Teammate"],
            summary:
              "Virtual teammate for solo zero-copy handoff & ghost graph drills. Clear anytime in one click.",
            keywords: ["product", "spec", "handoff", "demo"],
            ownedPaths: [],
          }
        : {
            roles: ["产品/协作演练"],
            summary: "用于单人演练零复制文档交接与幽灵建图提案的虚拟队友，可随时一键清理。",
            keywords: ["产品", "文档", "交接", "演练"],
            ownedPaths: [],
          },
      createdAt: now,
    };
    this.store.upsertMember(demoMember);

    const refreshedProj = this.store.getProject(projectId) ?? project;
    const currentMemberIds = refreshedProj.memberIds ?? [];
    // Only append demoMemberId when the project already uses an explicit member allowlist.
    // Leaving an empty `memberIds: []` untouched preserves workspace-wide visibility so other
    // teammates are never silently locked out (403) during or after running the solo drill.
    if (currentMemberIds.length > 0 && !currentMemberIds.includes(demoMemberId)) {
      this.store.upsertProject({
        ...refreshedProj,
        memberIds: Array.from(new Set([...currentMemberIds, auth.memberId, demoMemberId])),
      });
    }

    const existingNodes = this.store.listNodes(projectId);
    const minY = existingNodes.reduce((acc, n) => Math.min(acc, n.posY ?? 120), 120);
    const baseY = existingNodes.length > 0 ? minY - 240 : 120;
    const short = randomUUID().slice(0, 6);
    const upstreamNodeId = `node_sim_up_${short}`;
    const downstreamNodeId = `node_sim_down_${short}`;

    this.store.upsertNode({
      id: upstreamNodeId,
      projectId,
      title: isEn
        ? "Demo Upstream: Checkout API Contract Finalized"
        : "演示上游：登录错误码与文案定稿",
      description: isEn
        ? "Solo drill node: simulates an upstream teammate finalizing a spec document and handing it off to your task (clear anytime in one click)."
        : "单人演练节点：模拟产品/上游队友已定稿一份规范文档，并向你的任务发起交接（可随时一键清理）。",
      track: "general",
      priority: "P1",
      linkedParentIds: [],
      promotedToCanvas: true,
      groundedInEventIds: [],
      dependsOn: [],
      relatedTo: [],
      ownerMemberIds: [demoMemberId],
      pendingOwnerMemberIds: [],
      groupIds: [],
      groupVisibility: "project",
      artifactRefs: [],
      threadVersion: 1,
      posX: 80,
      posY: baseY,
      createdAt: now,
      updatedAt: now,
    });

    this.store.upsertNode({
      id: downstreamNodeId,
      projectId,
      title: isEn
        ? "Demo Task: Implement Checkout API & Rate Limit UX"
        : "演示任务：接入登录错误码与限流提示",
      description: isEn
        ? "Your drill task: click Approve & Push to Agent above, then send any prompt in Antigravity / Codex / WorkBuddy / Claude Code to experience zero-copy reading and live read receipts."
        : "你的演练任务：点击上方 同意并推给 Agent 后，回到你的 Antigravity / Codex / WorkBuddy / Claude Code 发任意一句消息（例如 看看刚交接的规范文档），即可体验零复制自动直读与绿色已读回执。",
      track: "engineering",
      priority: "P1",
      linkedParentIds: [],
      promotedToCanvas: true,
      groundedInEventIds: [],
      dependsOn: [upstreamNodeId],
      relatedTo: [],
      ownerMemberIds: [auth.memberId],
      pendingOwnerMemberIds: [],
      groupIds: [],
      groupVisibility: "project",
      artifactRefs: [],
      threadVersion: 1,
      posX: 460,
      posY: baseY,
      createdAt: now,
      updatedAt: now,
    });

    const markdownBody = isEn
      ? [
          "# Checkout API Handoff Spec (Demo)",
          "",
          "| Error Code | HTTP Status | Client Behavior | Retry Policy |",
          "| --- | --- | --- | --- |",
          "| `CHECKOUT_SIGNATURE_INVALID` | 401 | Reject unsigned webhook & log audit event | Do not retry; verify HMAC secret |",
          "| `IDEMPOTENCY_CONFLICT` | 409 | Return cached checkout receipt without double-charging | Safe to treat as completed |",
          "| `RATE_LIMITED` | 429 | Show countdown banner from `Retry-After` header | Exponential backoff after cooldown |",
          "",
          "## Handoff Verification Checklist",
          "1. Validate `X-Checkout-Signature` with constant-time HMAC-SHA256 before parsing payload;",
          "2. Persist `Idempotency-Key` for 24h to guarantee exactly-once order settlement;",
          "3. After reading this spec, ask your personal AI to summarize these 3 rules to confirm zero-copy injection works.",
        ].join("\n")
      : [
          "# 登录错误码与限流规范（单人演练文档）",
          "",
          "| 错误码 | HTTP 状态 | 前端展示文案 | 重试策略 |",
          "| --- | --- | --- | --- |",
          "| `INVALID_CREDENTIALS` | 401 | 账号或密码不正确，请重新输入 | 允许立即重试，禁止提示账号是否存在 |",
          "| `RATE_LIMITED` | 429 | 尝试次数过多，请 60 秒后再试 | 读取 `Retry-After` 响应头展示倒计时 |",
          "| `SESSION_EXPIRED` | 401 | 登录状态已过期，请重新登录 | 清理本地令牌并跳回登录页 |",
          "",
          "## 联调验收清单",
          "1. 登录接口失败时统一返回 `INVALID_CREDENTIALS`，防止账号枚举攻击；",
          "2. 同一 IP 连续失败 5 次触发 `RATE_LIMITED`，响应头附带 `Retry-After: 60`；",
          "3. 读完这份文档后，你可以在 Agent 对话里直接总结这 3 条错误码，验证零复制直读已生效。",
        ].join("\n");

    const { artifact } = this.addNodeArtifact({
      nodeId: upstreamNodeId,
      mode: "markdown",
      title: isEn ? "Checkout API Handoff Spec (Demo)" : "演示 · 登录错误码与限流规范.md",
      role: "handoff",
      logicalKey: isEn ? "sim-checkout-api-handoff-spec" : "sim-login-error-codes",
      summary: isEn
        ? "Standardized checkout webhook HMAC verification, idempotency keys & Retry-After contract (click Approve & Push to Agent for zero-copy read)."
        : "统一返回 INVALID_CREDENTIALS / RATE_LIMITED / SESSION_EXPIRED，含前端文案与 Retry-After 约定（点“同意并推给 Agent”体验零复制直读）。",
      content: markdownBody,
      handoffToMemberIds: [auth.memberId],
      uploadedByMemberId: demoMemberId,
    });

    const dispatches = this.store.listAgentDispatches({
      projectId,
      recipientMemberId: auth.memberId,
      artifactId: artifact.id,
      limit: 5,
    });
    const dispatchId = dispatches[0]?.id;

    let changeSetId: string | undefined;
    if (this.host.graph.isGraphChangeSetsEnabled()) {
      try {
        const proposed = this.host.graph.proposeGraphChangeSet(
          { memberId: demoMemberId, principalKind: "user_session" },
          {
            projectId,
            source: "agent_proposal",
            summary: isEn
              ? "Demo proposal: add downstream webhook integration task grounded in Checkout API Handoff Spec (Demo)"
              : "演示提案：基于刚交接的错误码规范，补充下游回归验收节点与依赖边",
            idempotencyKey: `sim_drill_${projectId}_${short}`,
            ops: [
              {
                op: "add_node",
                tempId: "tmp_sim_qa",
                title: isEn
                  ? "Integrate Checkout Webhook (Demo)"
                  : "演示后续：登录错误码回归验收与埋点核对",
                description: isEn
                  ? "Verify HMAC-SHA256 webhook signature checks, idempotency replay protection, and Retry-After handling against the handoff spec."
                  : "核对 401/429 错误码提示文案与 Retry-After 倒计时是否符合规范文档。",
                track: "engineering",
                priority: "P2",
                suggestedOwnerMemberIds: [auth.memberId],
                rationale: isEn
                  ? "Auto-proposed follow-up integration node based on Checkout API Handoff Spec (Demo)"
                  : "根据《登录错误码与限流规范.md》验收清单自动补齐后续测试节点",
              },
              {
                op: "add_edge",
                fromRef: downstreamNodeId,
                toRef: "tmp_sim_qa",
                kind: "blocks",
                reason: isEn
                  ? "Complete the core Checkout API task before integrating webhook handlers"
                  : "需先完成错误码接入与限流提示，再开展回归验收",
              },
            ],
            perOpConfidence: [0.92, 0.9],
            groundedInArtifactIds: [artifact.id],
          },
        );
        changeSetId = proposed.changeSetId;
      } catch {
        // If pending changeset limit reached, handoff drill still works standalone.
      }
    }

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "simulation.started", downstreamNodeId, upstreamNodeId },
    });

    return {
      upstreamNodeId,
      downstreamNodeId,
      artifactId: artifact.id,
      ...(dispatchId ? { dispatchId } : {}),
      ...(changeSetId ? { changeSetId } : {}),
      demoMemberId,
    };
  }


  clearSimulatedTeammateHandoff(
    auth: AgentAuthContext,
    projectId: string,
  ): { ok: true; removedNodeIds: string[] } {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const wsId = project.workspaceId ?? "ws_default";
    const demoMemberId = this.demoTeammateId(wsId);
    const { removedNodeIds } = this.store.hardDeleteSimulatedDrill(projectId, demoMemberId);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "simulation.cleared", removedNodeIds },
    });
    return { ok: true, removedNodeIds };
  }
}

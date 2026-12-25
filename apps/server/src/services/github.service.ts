import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { FileConflictAdvisory, GitHubPrInfo, WorktreeSnapshot } from "../../../../packages/protocol/src/index.ts";
import type { RealtimeHub } from "../realtime.ts";
import type { RossyStore, StoredWorkNode } from "../store.ts";
import type { RossyService } from "../service.ts";

export class GitHubService {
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


  // ---- GitHub Integration (Local gh CLI Bridge + GitHub App Signed Webhook) ----

  private resolveNodeForGitHubEvent(
    branch?: string,
    bodyText?: string,
    explicitNodeId?: string,
  ): StoredWorkNode | undefined {
    if (explicitNodeId) {
      const direct = this.store.getNode(explicitNodeId);
      if (direct) return direct;
    }
    // 1. Check explicit anchor in PR body or comment: `Rossy-Node: <id>`
    if (bodyText) {
      const m = /Rossy-Node:\s*([a-zA-Z0-9_-]+)/i.exec(bodyText);
      if (m?.[1]) {
        const found = this.store.getNode(m[1]);
        if (found) return found;
      }
    }
    // 2. Check branch convention: `rossy/<nodeId>/...`
    if (branch) {
      const bm = /^rossy\/([a-zA-Z0-9_-]+)\//i.exec(branch);
      if (bm?.[1]) {
        const found = this.store.getNode(bm[1]);
        if (found) return found;
      }
      // 3. Match existing Worktree snapshot by branch name
      for (const proj of this.store.listProjects()) {
        const wt = this.store
          .listWorktreesForProject(proj.id)
          .find((w) => w.branch === branch);
        if (wt) {
          const found = this.store.getNode(wt.nodeId);
          if (found) return found;
        }
      }
    }
    return undefined;
  }


  /** Resolves the node a PR sync would touch (used by HTTP for the S6 access check). */
  resolveNodeForPrSync(branch: string, title?: string, nodeId?: string): StoredWorkNode | undefined {
    return this.resolveNodeForGitHubEvent(branch, title, nodeId);
  }


  syncGitHubPr(input: {
    nodeId?: string;
    branch: string;
    repoName?: string;
    worktreePath?: string;
    ownerMemberId?: string;
    agentId?: string;
    changedFiles?: string[];
    latestCommit?: string;
    githubPr: GitHubPrInfo;
  }): {
    matched: boolean;
    nodeId?: string;
    automatedAction?: string;
    conflicts: FileConflictAdvisory[];
  } {
    const node = this.resolveNodeForGitHubEvent(
      input.branch,
      input.githubPr.title,
      input.nodeId,
    );
    if (!node) {
      return { matched: false, conflicts: [] };
    }

    const now = new Date().toISOString();
    const existingWt = this.store
      .listWorktreesForProject(node.projectId)
      .find((w) => w.nodeId === node.id && w.branch === input.branch);
    // S26: no hard-coded seed ids; without any member there is nobody to attribute the PR to.
    const ownerMemberId =
      input.ownerMemberId ??
      existingWt?.ownerMemberId ??
      node.ownerMemberIds[0] ??
      this.store.listMembers()[0]?.id;
    if (!ownerMemberId) {
      return { matched: false, conflicts: [] };
    }
    const agentId =
      input.agentId ??
      existingWt?.agentId ??
      this.store.listAgents().find((a) => a.ownerMemberId === ownerMemberId)?.id ??
      `local_${ownerMemberId}`;

    const derivedTestStatus: WorktreeSnapshot["testStatus"] =
      input.githubPr.ciStatus === "failing"
        ? "failing"
        : input.githubPr.ciStatus === "passing"
          ? "passing"
          : existingWt?.testStatus ?? "unknown";

    const latestCommit = input.latestCommit ?? existingWt?.latestCommit;
    const wt: WorktreeSnapshot = {
      agentId,
      ownerMemberId,
      nodeId: node.id,
      repoName: input.repoName ?? existingWt?.repoName ?? input.githubPr.repo.split("/").slice(-1)[0] ?? "github-repo",
      branch: input.branch,
      worktreePath: input.worktreePath ?? existingWt?.worktreePath ?? `github://${input.githubPr.repo}/${input.branch}`,
      changedFiles: input.changedFiles ?? existingWt?.changedFiles ?? [],
      ...(latestCommit ? { latestCommit } : {}),
      testStatus: derivedTestStatus,
      githubPr: {
        ...input.githubPr,
        updatedAt: input.githubPr.updatedAt ?? now,
      },
      updatedAt: now,
    };
    const conflicts = this.host.collab.upsertWorktreeTelemetry(wt);

    // Ensure PR artifact link is attached/updated on the WorkNode (idempotent by URI/number).
    const prArtId = `gh_pr_${input.githubPr.repo.replace(/[^a-zA-Z0-9]/g, "_")}_${input.githubPr.number}`;
    const otherArtifacts = node.artifactRefs.filter(
      (a) => a.id !== prArtId && a.uri !== input.githubPr.url,
    );
    const updatedNode: StoredWorkNode = {
      ...node,
      artifactRefs: [
        {
          id: prArtId,
          kind: "git_pr",
          title: `PR #${input.githubPr.number} ${input.githubPr.title}`,
          uri: input.githubPr.url,
          updatedAt: now,
        },
        ...otherArtifacts,
      ],
      updatedAt: now,
    };
    this.store.upsertNode(updatedNode);

    let automatedAction: string | undefined;

    // Signal 1: GitHub Review "CHANGES_REQUESTED" -> idempotent Request for PR owner
    if (input.githubPr.reviewDecision === "CHANGES_REQUESTED") {
      this.host.collab.createRequest({
        nodeId: node.id,
        authorMemberId: ownerMemberId,
        body: `PR #${input.githubPr.number} 评审意见：请处理 ${input.githubPr.title} 的修改建议后重新提交（${input.githubPr.url}）`,
        targetMemberIds: [ownerMemberId],
        priority: node.priority,
        blocking: true,
        acceptanceCriteria: [`PR #${input.githubPr.number} 获得 Review Approval`],
        idempotencyKey: `gh_cr_${input.githubPr.repo}_${input.githubPr.number}_${input.githubPr.updatedAt ?? "latest"}`,
        autoScheduleTriage: false,
      });
      automatedAction = "created_review_request";
    }

    // Signal 2: GitHub PR MERGED -> trigger Agent completion assessment (L2 private pre-flight / L3 auto)
    if (input.githubPr.state === "MERGED") {
      const mergedKey = `gh_merged_${input.githubPr.repo}_${input.githubPr.number}`;
      const existingDraft = this.store
        .listAllDraftsForProjectInternal(node.projectId)
        .find((d) => d.nodeId === node.id && d.status === "pending_owner" && d.evidence.some((e) => e.includes(`PR #${input.githubPr.number}`)));
      const alreadyDone = this.store
        .listThreadItemsForNode(node.id)
        .some((t) => t.idempotencyKey.startsWith(mergedKey));

      if (!existingDraft && !alreadyDone && this.store.getAgent(agentId)) {
        const res = this.host.collab.submitAgentAction({
          nodeId: node.id,
          agentId,
          ownerMemberId,
          actionType: "reply",
          replyBody: `GitHub PR #${input.githubPr.number}（${input.githubPr.title}）已合并至主干，CI 检查状态：${input.githubPr.ciStatus}。`,
          completionPercent: 100,
          marksNodeComplete: true,
          evidence: [
            `GitHub PR #${input.githubPr.number} 已合并 (${input.githubPr.url})`,
            `CI 状态：${input.githubPr.ciStatus}`,
          ],
          confidence: 0.95,
          questionsForOwner:
            node.track === "engineering"
              ? [`PR #${input.githubPr.number} 已合并，确认同步推进节点并通知下游协作者吗？`]
              : [],
          riskFlags: [],
          // S12: re-read — a review request created above has already bumped the version.
          baseThreadVersion: this.store.getNode(node.id)?.threadVersion ?? updatedNode.threadVersion,
          idempotencyKey: mergedKey,
        });
        automatedAction = `pr_merged_${res.status}`;
      }
      this.host.graph.onOriginRequestNodeCompleted(node.id, ownerMemberId);
      // Phase 1: Auto-draft a dev-preflight Acceptance Brief when an engineering PR merges on a node linked to non-dev stakeholders
      try {
        this.host.acceptance.autoDraftOnPrMerged({
          node,
          ownerMemberId,
          pr: input.githubPr,
          agentId,
        });
      } catch {
        // Non-fatal: never interrupt PR sync
      }
    }

    this.realtime.broadcast({
      event: "github.pr_synced",
      projectId: node.projectId,
      data: {
        nodeId: node.id,
        branch: input.branch,
        prNumber: input.githubPr.number,
        state: input.githubPr.state,
        ciStatus: input.githubPr.ciStatus,
        reviewDecision: input.githubPr.reviewDecision ?? null,
      },
    });

    return {
      matched: true,
      nodeId: node.id,
      ...(automatedAction !== undefined ? { automatedAction } : {}),
      conflicts,
    };
  }


  handleGitHubWebhook(input: {
    eventName: string;
    signature256?: string;
    rawBody: string;
    payload: Record<string, unknown>;
    secret?: string;
  }): { handled: boolean; action: string; nodeId?: string } {
    // S7: in strict mode an unsigned webhook endpoint would let anyone forge "PR merged" events.
    if (!input.secret && this.host.authMode === "strict") {
      throw this.host.access.httpError(
        "GitHub Webhook 未启用：严格模式下必须配置 ROSSY_GITHUB_WEBHOOK_SECRET 才能接收 GitHub 事件",
        503,
      );
    }
    if (input.secret) {
      const expected =
        "sha256=" +
        createHmac("sha256", input.secret).update(input.rawBody).digest("hex");
      const provided = input.signature256 ?? "";
      const expectedBuf = Buffer.from(expected, "utf8");
      const providedBuf = Buffer.from(provided, "utf8");
      if (
        expectedBuf.length !== providedBuf.length ||
        !timingSafeEqual(expectedBuf, providedBuf)
      ) {
        const err = new Error("Invalid GitHub webhook signature (X-Hub-Signature-256)") as Error & {
          statusCode?: number;
        };
        err.statusCode = 401;
        throw err;
      }
    }

    const repoObj = (input.payload.repository ?? {}) as Record<string, unknown>;
    const repoFullName = String(repoObj.full_name ?? "github/repo");

    // 1. pull_request event
    if (input.eventName === "pull_request") {
      const pr = (input.payload.pull_request ?? {}) as Record<string, unknown>;
      const head = (pr.head ?? {}) as Record<string, unknown>;
      const branch = String(head.ref ?? "");
      const bodyText = String(pr.body ?? "");
      const merged = Boolean(pr.merged);
      const rawState = String(pr.state ?? "open").toLowerCase();
      const state: GitHubPrInfo["state"] = merged
        ? "MERGED"
        : rawState === "closed"
          ? "CLOSED"
          : "OPEN";
      const mergeableState = String(pr.mergeable_state ?? "");
      const mergeable: GitHubPrInfo["mergeable"] =
        pr.mergeable === false || mergeableState === "dirty"
          ? "CONFLICTING"
          : pr.mergeable === true
            ? "MERGEABLE"
            : "UNKNOWN";

      const resolvedNodeId = this.resolveNodeForGitHubEvent(branch, bodyText)?.id;
      const synced = this.syncGitHubPr({
        branch,
        ...(resolvedNodeId ? { nodeId: resolvedNodeId } : {}),
        githubPr: {
          repo: repoFullName,
          number: Number(pr.number ?? 0),
          title: String(pr.title ?? ""),
          url: String(pr.html_url ?? ""),
          state,
          ciStatus: "unknown",
          mergeable,
          updatedAt: String(pr.updated_at ?? new Date().toISOString()),
        },
      });
      return {
        handled: synced.matched,
        action: synced.automatedAction ?? (synced.matched ? "pr_synced" : "ignored_unmatched_branch"),
        ...(synced.nodeId ? { nodeId: synced.nodeId } : {}),
      };
    }

    // 2. check_suite / check_run event -> drives automatic CI blocked/passing status
    if (input.eventName === "check_suite" || input.eventName === "check_run") {
      const checkObj = (input.payload.check_run ?? input.payload.check_suite ?? {}) as Record<
        string,
        unknown
      >;
      const suiteObj = (checkObj.check_suite ?? checkObj) as Record<string, unknown>;
      const branch = String(suiteObj.head_branch ?? checkObj.head_branch ?? "");
      const conclusion = String(checkObj.conclusion ?? suiteObj.conclusion ?? "").toLowerCase();
      const status = String(checkObj.status ?? suiteObj.status ?? "").toLowerCase();
      const ciStatus: GitHubPrInfo["ciStatus"] =
        conclusion === "failure" || conclusion === "timed_out" || conclusion === "cancelled"
          ? "failing"
          : conclusion === "success"
            ? "passing"
            : status === "in_progress" || status === "queued"
              ? "pending"
              : "unknown";
      const checkName = typeof checkObj.name === "string" ? checkObj.name : undefined;

      const node = this.resolveNodeForGitHubEvent(branch);
      if (!node) return { handled: false, action: "ignored_unmatched_branch" };

      const existingWt = this.store
        .listWorktreesForProject(node.projectId)
        .find((w) => w.nodeId === node.id && w.branch === branch);
      const prMeta: GitHubPrInfo = existingWt?.githubPr
        ? {
            ...existingWt.githubPr,
            ciStatus,
            ...(ciStatus === "failing" && checkName ? { failingChecks: [checkName] } : { failingChecks: [] }),
          }
        : {
            repo: repoFullName,
            number: Number(
              ((Array.isArray(suiteObj.pull_requests) ? suiteObj.pull_requests[0] : undefined) as
                | Record<string, unknown>
                | undefined)?.number ?? 0,
            ),
            title: `Branch ${branch}`,
            url: `https://github.com/${repoFullName}/tree/${branch}`,
            state: "OPEN",
            ciStatus,
            ...(ciStatus === "failing" && checkName ? { failingChecks: [checkName] } : {}),
          };

      const synced = this.syncGitHubPr({ nodeId: node.id, branch, githubPr: prMeta });
      return {
        handled: synced.matched,
        action: `ci_${ciStatus}`,
        ...(synced.nodeId ? { nodeId: synced.nodeId } : {}),
      };
    }

    // 3. pull_request_review event
    if (input.eventName === "pull_request_review") {
      const pr = (input.payload.pull_request ?? {}) as Record<string, unknown>;
      const review = (input.payload.review ?? {}) as Record<string, unknown>;
      const head = (pr.head ?? {}) as Record<string, unknown>;
      const branch = String(head.ref ?? "");
      const reviewState = String(review.state ?? "").toLowerCase();
      const reviewDecision: GitHubPrInfo["reviewDecision"] =
        reviewState === "changes_requested"
          ? "CHANGES_REQUESTED"
          : reviewState === "approved"
            ? "APPROVED"
            : "REVIEW_REQUIRED";
      const node = this.resolveNodeForGitHubEvent(branch, String(pr.body ?? ""));
      if (!node) return { handled: false, action: "ignored_unmatched_branch" };
      const existingWt = this.store
        .listWorktreesForProject(node.projectId)
        .find((w) => w.nodeId === node.id && w.branch === branch);

      const synced = this.syncGitHubPr({
        nodeId: node.id,
        branch,
        githubPr: {
          repo: repoFullName,
          number: Number(pr.number ?? existingWt?.githubPr?.number ?? 0),
          title: String(pr.title ?? existingWt?.githubPr?.title ?? ""),
          url: String(pr.html_url ?? existingWt?.githubPr?.url ?? ""),
          state: "OPEN",
          reviewDecision,
          ciStatus: existingWt?.githubPr?.ciStatus ?? "unknown",
          updatedAt: String(review.submitted_at ?? new Date().toISOString()),
        },
      });
      return {
        handled: synced.matched,
        action: synced.automatedAction ?? `review_${reviewDecision.toLowerCase()}`,
        ...(synced.nodeId ? { nodeId: synced.nodeId } : {}),
      };
    }

    // 4. issue_comment event — STRICTLY gated on explicit `@rossy` mention (anti-noise!)
    if (input.eventName === "issue_comment") {
      const comment = (input.payload.comment ?? {}) as Record<string, unknown>;
      const issue = (input.payload.issue ?? {}) as Record<string, unknown>;
      const body = String(comment.body ?? "");
      if (!/@rossy\b/i.test(body)) {
        return { handled: false, action: "ignored_no_rossy_mention" };
      }

      const cleaned = body.replace(/@rossy\b/gi, "").trim();
      // S10: explicit parentheses — the anchor-resolved node must win over the fallback.
      const firstProject = this.store.listProjects()[0];
      const node =
        this.resolveNodeForGitHubEvent(undefined, `${String(issue.body ?? "")} ${body}`) ??
        (firstProject ? this.store.listNodes(firstProject.id)[0] : undefined);
      if (!node) return { handled: false, action: "ignored_no_node" };

      const authorFallback = node.ownerMemberIds[0] ?? this.store.listMembers()[0]?.id;
      if (!authorFallback) return { handled: false, action: "ignored_no_member" };
      this.host.collab.createRequest({
        nodeId: node.id,
        authorMemberId: authorFallback,
        body: `来自 GitHub #${String(issue.number ?? "")}：${cleaned}`,
        targetMemberIds: [],
        blocking: false,
        acceptanceCriteria: [],
        idempotencyKey: `gh_cmt_${String(comment.id ?? randomUUID())}`,
        autoScheduleTriage: false,
      });
      return { handled: true, action: "created_request_from_github_mention", nodeId: node.id };
    }

    return { handled: false, action: `ignored_event_${input.eventName}` };
  }
}

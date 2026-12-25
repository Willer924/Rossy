import type {
  AgentInfo,
  ArtifactRef,
  EnrichedWorkNode,
  FileConflictAdvisory,
  GitHubPrInfo,
  Member,
  PriorityLevel,
  ProjectSnapshot,
  ProjectTrack,
  WorktreeSnapshot,
} from "../types";
import { translateStatusReason, type AppLocale } from "./i18nCore.ts";

export type WeeklyReportRangeDays = 7 | 14 | 0;

export interface WeeklyReportPrEntry {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: GitHubPrInfo["state"];
  ciStatus: GitHubPrInfo["ciStatus"];
  reviewDecision?: GitHubPrInfo["reviewDecision"];
  branch: string;
  ownerName: string;
}

export interface WeeklyReportNodeItem {
  nodeId: string;
  title: string;
  track: ProjectTrack;
  priority: PriorityLevel;
  status: EnrichedWorkNode["derivedState"]["status"];
  progressPct: number;
  owners: string[];
  agentNames: string[];
  updatedAt: string;
  inPeriod: boolean;
  prs: WeeklyReportPrEntry[];
  branches: Array<{ repoName: string; branch: string; testStatus: WorktreeSnapshot["testStatus"] }>;
  deliverableTitles: string[];
  latestNote?: string;
}

export interface WeeklyReportArtifactItem {
  artifactId: string;
  nodeId: string;
  nodeTitle: string;
  title: string;
  version: number;
  provider: string;
  uri: string;
  summary: string;
  updatedAt: string;
  uploaderName: string;
  humanAckCount: number;
  agentReadCount: number;
}

export interface WeeklyReportBlockerItem {
  nodeId: string;
  title: string;
  priority: PriorityLevel;
  status: EnrichedWorkNode["derivedState"]["status"];
  owners: string[];
  reason: string;
}

export interface WeeklyReportConflictItem {
  repoName: string;
  filePath: string;
  severity: FileConflictAdvisory["severity"];
  participants: string[];
}

export interface WeeklyReportMemberSummary {
  memberId: string;
  displayName: string;
  agentLabels: string[];
  assignedCount: number;
  completedCount: number;
  inProgressCount: number;
  prCount: number;
  deliveredArtifactCount: number;
  aiHandoffsConsumed: number;
}

export interface WeeklyReportBundle {
  projectName: string;
  workspaceName: string;
  locale: AppLocale;
  rangeDays: WeeklyReportRangeDays;
  periodLabel: string;
  generatedAt: string;
  fileName: string;
  summary: {
    totalNodes: number;
    completedTotal: number;
    completedInPeriod: number;
    inProgressCount: number;
    blockedCount: number;
    clarificationCount: number;
    unassignedCount: number;
    avgProgressPct: number;
    prTotal: number;
    prMerged: number;
    prOpen: number;
    prFailingCi: number;
    deliveredArtifactsInPeriod: number;
    agentConsumedHandoffsInPeriod: number;
    acceptedDeliveriesInPeriod?: number;
    conflictCount: number;
  };
  completedItems: WeeklyReportNodeItem[];
  activeAndPrItems: WeeklyReportNodeItem[];
  handoffDeliverables: WeeklyReportArtifactItem[];
  blockedNodes: WeeklyReportBlockerItem[];
  conflicts: WeeklyReportConflictItem[];
  staleNodes: Array<{ nodeId: string; title: string; owners: string[]; updatedAt: string }>;
  memberContributions: WeeklyReportMemberSummary[];
  markdown: string;
  chatBotPayload: {
    title: string;
    headline: string;
    summary: string;
  };
}

const PRIORITY_RANK: Record<PriorityLevel, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function agentKindDisplayName(kind: AgentInfo["kind"]): string {
  switch (kind) {
    case "antigravity":
      return "Antigravity";
    case "codex":
      return "Codex";
    case "claude_code":
      return "Claude Code";
    case "workbuddy":
      return "WorkBuddy";
    case "openclaw":
      return "OpenClaw";
    case "langgraph":
      return "LangGraph";
    default:
      return "MCP Agent";
  }
}

function formatDateYmd(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function slugifyProjectName(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  return cleaned || "project";
}

function trimOneLine(text: string, max = 120): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  return `${one.slice(0, max - 1)}…`;
}

function isDeliveredArtifact(art: ArtifactRef): boolean {
  return art.role !== "working_draft" && art.status !== "draft" && art.status !== "superseded";
}

function prStateTag(pr: GitHubPrInfo, isEn: boolean): string {
  if (pr.state === "MERGED") return isEn ? "MERGED" : "已合并";
  if (pr.state === "CLOSED") return isEn ? "CLOSED" : "已关闭";
  if (pr.ciStatus === "failing") return isEn ? "OPEN · CI Failing" : "进行中 · CI 失败";
  if (pr.reviewDecision === "APPROVED") return isEn ? "OPEN · Approved" : "进行中 · 已通过评审";
  if (pr.reviewDecision === "CHANGES_REQUESTED") return isEn ? "OPEN · Changes Requested" : "进行中 · 待修改";
  return isEn ? "OPEN" : "评审中";
}

export function buildWeeklyReport(input: {
  snapshot: ProjectSnapshot;
  rangeDays: WeeklyReportRangeDays;
  locale: AppLocale;
  filteredNodeIds?: Set<string>;
  nowIso?: string;
}): WeeklyReportBundle {
  const { snapshot, rangeDays, locale, filteredNodeIds } = input;
  const isEn = locale === "en";
  const nowIso = input.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const cutoffMs = rangeDays > 0 ? nowMs - rangeDays * 24 * 60 * 60 * 1000 : 0;
  const staleCutoffMs = nowMs - 48 * 60 * 60 * 1000;

  const isInPeriod = (iso?: string): boolean => {
    if (rangeDays === 0) return true;
    if (!iso) return false;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) && ms >= cutoffMs;
  };

  const scopedNodes =
    filteredNodeIds && filteredNodeIds.size > 0
      ? snapshot.nodes.filter((n) => filteredNodeIds.has(n.id))
      : snapshot.nodes;
  const scopedNodeIdSet = new Set(scopedNodes.map((n) => n.id));
  const memberById = new Map<string, Member>(snapshot.members.map((m) => [m.id, m]));
  const memberName = (id: string) => memberById.get(id)?.displayName ?? id;

  // Map worktrees & PRs per node
  const worktreesByNode = new Map<string, WorktreeSnapshot[]>();
  for (const wt of snapshot.worktrees) {
    if (!scopedNodeIdSet.has(wt.nodeId)) continue;
    const list = worktreesByNode.get(wt.nodeId) ?? [];
    list.push(wt);
    worktreesByNode.set(wt.nodeId, list);
  }

  // Latest meaningful thread note per node inside period (or overall fallback)
  const latestNoteByNode = new Map<string, string>();
  const sortedThreads = [...snapshot.threadItems]
    .filter((item) => scopedNodeIdSet.has(item.nodeId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const item of sortedThreads) {
    if (latestNoteByNode.has(item.nodeId)) continue;
    const cleaned = trimOneLine(item.body, 110);
    if (!cleaned) continue;
    latestNoteByNode.set(item.nodeId, cleaned);
  }

  const prsForNode = (nodeId: string): WeeklyReportPrEntry[] => {
    const wts = worktreesByNode.get(nodeId) ?? [];
    const seen = new Set<string>();
    const out: WeeklyReportPrEntry[] = [];
    for (const wt of wts) {
      if (!wt.githubPr) continue;
      const key = `${wt.githubPr.repo}#${wt.githubPr.number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        repo: wt.githubPr.repo,
        number: wt.githubPr.number,
        title: wt.githubPr.title,
        url: wt.githubPr.url,
        state: wt.githubPr.state,
        ciStatus: wt.githubPr.ciStatus,
        reviewDecision: wt.githubPr.reviewDecision,
        branch: wt.branch,
        ownerName: memberName(wt.ownerMemberId),
      });
    }
    return out;
  };

  const toNodeItem = (n: EnrichedWorkNode): WeeklyReportNodeItem => {
    const owners = n.ownerMemberIds.map(memberName);
    const agentNames = Array.from(
      new Set(
        snapshot.agents
          .filter((a) => !a.revokedAt && n.ownerMemberIds.includes(a.ownerMemberId))
          .map((a) => agentKindDisplayName(a.kind)),
      ),
    );
    const prs = prsForNode(n.id);
    const branches = (worktreesByNode.get(n.id) ?? [])
      .filter((wt) => !wt.githubPr && wt.branch)
      .map((wt) => ({
        repoName: wt.repoName,
        branch: wt.branch,
        testStatus: wt.testStatus,
      }));
    const deliverableTitles = n.artifactRefs
      .filter(isDeliveredArtifact)
      .map((a) => `${a.title} v${a.version ?? 1}`);
    const latestNote = latestNoteByNode.get(n.id);
    return {
      nodeId: n.id,
      title: n.title,
      track: n.track,
      priority: n.priority ?? "P2",
      status: n.derivedState.status,
      progressPct: n.derivedState.completionPercent ?? 0,
      owners,
      agentNames,
      updatedAt: n.updatedAt,
      inPeriod: isInPeriod(n.updatedAt) || prs.some((p) => isInPeriod(n.updatedAt)),
      prs,
      branches,
      deliverableTitles,
      ...(latestNote ? { latestNote } : {}),
    };
  };

  const sortNodeItems = (a: WeeklyReportNodeItem, b: WeeklyReportNodeItem) => {
    if (a.inPeriod !== b.inPeriod) return a.inPeriod ? -1 : 1;
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;
    return b.updatedAt.localeCompare(a.updatedAt);
  };

  const completedAll = scopedNodes.filter((n) => n.derivedState.status === "completed");
  const completedItems = completedAll
    .filter((n) => rangeDays === 0 || isInPeriod(n.updatedAt))
    .map(toNodeItem)
    .sort(sortNodeItems);

  const activeAndPrItems = scopedNodes
    .filter((n) => {
      const st = n.derivedState.status;
      if (st === "active" || st === "pending_owner_confirm") return true;
      if (st !== "completed" && prsForNode(n.id).length > 0) return true;
      return false;
    })
    .map(toNodeItem)
    .sort(sortNodeItems);

  // Delivered handoff artifacts updated in period
  const handoffDeliverables: WeeklyReportArtifactItem[] = [];
  for (const n of scopedNodes) {
    for (const art of n.artifactRefs) {
      if (!isDeliveredArtifact(art)) continue;
      if (rangeDays > 0 && !isInPeriod(art.updatedAt)) continue;
      const uploaderName = art.uploadedByMemberId
        ? memberName(art.uploadedByMemberId)
        : n.ownerMemberIds[0]
          ? memberName(n.ownerMemberIds[0])
          : isEn
            ? "Teammate"
            : "团队成员";
      handoffDeliverables.push({
        artifactId: art.id,
        nodeId: n.id,
        nodeTitle: n.title,
        title: art.title,
        version: art.version ?? 1,
        provider: art.provider ?? "local",
        uri: art.uri,
        summary: art.summary ?? "",
        updatedAt: art.updatedAt,
        uploaderName,
        humanAckCount: Object.keys(art.acknowledgedBy ?? {}).length,
        agentReadCount: Object.keys(art.agentReadBy ?? {}).length,
      });
    }
  }
  handoffDeliverables.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  // Blockers & clarifications
  const blockedNodes: WeeklyReportBlockerItem[] = scopedNodes
    .filter(
      (n) =>
        n.derivedState.status === "blocked" ||
        n.derivedState.status === "needs_clarification",
    )
    .sort((a, b) => PRIORITY_RANK[a.priority ?? "P2"] - PRIORITY_RANK[b.priority ?? "P2"])
    .map((n) => {
      const rawReason = n.derivedState.reasons[0] ?? "";
      const reason = rawReason
        ? isEn
          ? translateStatusReason(rawReason, "en")
          : rawReason
        : isEn
          ? "Needs follow-up"
          : "需要进一步跟进";
      return {
        nodeId: n.id,
        title: n.title,
        priority: n.priority ?? "P2",
        status: n.derivedState.status,
        owners: n.ownerMemberIds.map(memberName),
        reason,
      };
    });

  // File conflicts scoped to visible nodes
  const conflicts: WeeklyReportConflictItem[] = snapshot.conflicts
    .filter((c) => c.participants.some((p) => scopedNodeIdSet.has(p.nodeId)))
    .map((c) => ({
      repoName: c.repoName,
      filePath: c.filePath,
      severity: c.severity,
      participants: c.participants.map(
        (p) => `${memberName(p.memberId)} (${p.branch})`,
      ),
    }));

  // Stale nodes (>48h untouched and not completed)
  const staleNodes = scopedNodes
    .filter((n) => {
      if (n.derivedState.status === "completed") return false;
      const ms = Date.parse(n.updatedAt);
      return Number.isFinite(ms) && ms < staleCutoffMs;
    })
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    .slice(0, 8)
    .map((n) => ({
      nodeId: n.id,
      title: n.title,
      owners: n.ownerMemberIds.map(memberName),
      updatedAt: n.updatedAt,
    }));

  // Deduplicated PR summary across scoped worktrees
  const allPrMap = new Map<string, WeeklyReportPrEntry>();
  for (const n of scopedNodes) {
    for (const pr of prsForNode(n.id)) {
      allPrMap.set(`${pr.repo}#${pr.number}`, pr);
    }
  }
  const allPrs = Array.from(allPrMap.values());
  const prMerged = allPrs.filter((p) => p.state === "MERGED").length;
  const prOpen = allPrs.filter((p) => p.state === "OPEN").length;
  const prFailingCi = allPrs.filter((p) => p.state === "OPEN" && p.ciStatus === "failing").length;

  const acceptedDeliveries = (snapshot.acceptanceBriefs ?? []).filter(
    (b) =>
      scopedNodeIdSet.has(b.sourceNodeId) &&
      b.status === "accepted" &&
      (rangeDays === 0 || isInPeriod(b.decidedAt ?? b.updatedAt)),
  );
  const consumedDispatches = (snapshot.agentDispatches ?? []).filter(
    (d) =>
      scopedNodeIdSet.has(d.nodeId) &&
      d.status === "consumed_by_agent" &&
      (rangeDays === 0 || isInPeriod(d.consumedAt ?? d.updatedAt)),
  );

  // Per-member contributions (excluding simulated demo teammates unless they own scoped items)
  const memberContributions: WeeklyReportMemberSummary[] = snapshot.members
    .filter((m) => {
      if (m.id.startsWith("m_sim_")) {
        return scopedNodes.some((n) => n.ownerMemberIds.includes(m.id));
      }
      return true;
    })
    .map((m) => {
      const owned = scopedNodes.filter((n) => n.ownerMemberIds.includes(m.id));
      const completedCount = owned.filter((n) => n.derivedState.status === "completed").length;
      const inProgressCount = owned.filter(
        (n) =>
          n.derivedState.status === "active" ||
          n.derivedState.status === "pending_owner_confirm",
      ).length;
      const memberPrs = new Set<string>();
      for (const wt of snapshot.worktrees) {
        if (wt.ownerMemberId === m.id && scopedNodeIdSet.has(wt.nodeId) && wt.githubPr) {
          memberPrs.add(`${wt.githubPr.repo}#${wt.githubPr.number}`);
        }
      }
      const deliveredArtifactCount = handoffDeliverables.filter((a) => {
        const node = scopedNodes.find((n) => n.id === a.nodeId);
        const art = node?.artifactRefs.find((r) => r.id === a.artifactId);
        return art?.uploadedByMemberId === m.id || (!art?.uploadedByMemberId && node?.ownerMemberIds[0] === m.id);
      }).length;
      const aiHandoffsConsumed = consumedDispatches.filter(
        (d) => d.recipientMemberId === m.id,
      ).length;
      const agentLabels = Array.from(
        new Set(
          snapshot.agents
            .filter((a) => !a.revokedAt && a.ownerMemberId === m.id)
            .map((a) => agentKindDisplayName(a.kind)),
        ),
      );
      return {
        memberId: m.id,
        displayName: m.displayName,
        agentLabels,
        assignedCount: owned.length,
        completedCount,
        inProgressCount,
        prCount: memberPrs.size,
        deliveredArtifactCount,
        aiHandoffsConsumed,
      };
    })
    .filter(
      (mc) =>
        mc.assignedCount > 0 ||
        mc.prCount > 0 ||
        mc.deliveredArtifactCount > 0 ||
        mc.aiHandoffsConsumed > 0,
    )
    .sort((a, b) => b.completedCount - a.completedCount || b.assignedCount - a.assignedCount);

  const totalNodes = scopedNodes.length;
  const completedTotal = completedAll.length;
  const inProgressCount = scopedNodes.filter(
    (n) =>
      n.derivedState.status === "active" ||
      n.derivedState.status === "pending_owner_confirm",
  ).length;
  const blockedCount = scopedNodes.filter((n) => n.derivedState.status === "blocked").length;
  const clarificationCount = scopedNodes.filter(
    (n) => n.derivedState.status === "needs_clarification",
  ).length;
  const unassignedCount = scopedNodes.filter(
    (n) => n.derivedState.status === "unassigned",
  ).length;
  const avgProgressPct =
    totalNodes > 0
      ? Math.round(
          scopedNodes.reduce((sum, n) => sum + (n.derivedState.completionPercent ?? 0), 0) /
            totalNodes,
        )
      : 0;

  const endDate = formatDateYmd(nowIso);
  const startDate =
    rangeDays > 0
      ? formatDateYmd(new Date(cutoffMs).toISOString())
      : "";
  const periodLabel =
    rangeDays === 0
      ? isEn
        ? `All Time (as of ${endDate})`
        : `项目全周期（截至 ${endDate}）`
      : isEn
        ? `Last ${rangeDays} Days (${startDate} – ${endDate})`
        : `近 ${rangeDays} 天（${startDate} 至 ${endDate}）`;

  const workspaceName = snapshot.workspace?.name ?? (isEn ? "Rossy Workspace" : "Rossy 空间");
  const projectName = snapshot.project.name;

  // Build crisp, executive-ready Markdown
  const md: string[] = [];
  if (isEn) {
    md.push(`# ${projectName} — Team & AI Progress Report`);
    md.push("");
    md.push(`> Workspace: **${workspaceName}** · Period: **${periodLabel}** · Generated by Rossy`);
    md.push("");
    md.push("## 1. Executive Summary");
    md.push("");
    md.push("| Metric | Value |");
    md.push("| :--- | :--- |");
    md.push(`| Overall Progress | **${avgProgressPct}%** (${completedTotal}/${totalNodes} nodes completed) |`);
    md.push(`| Completed This Period | **${completedItems.length}** |`);
    md.push(`| In Progress | **${inProgressCount}** |`);
    md.push(`| Blocked / Needs Clarification | **${blockedCount}** blocked · **${clarificationCount}** clarification · **${unassignedCount}** unassigned |`);
    md.push(`| GitHub PRs | **${allPrs.length}** total (${prMerged} merged · ${prOpen} open${prFailingCi > 0 ? ` · ${prFailingCi} CI failing` : ""}) |`);
    md.push(`| Handoff Deliverables & AI Reads | **${handoffDeliverables.length}** deliverables · **${consumedDispatches.length}** AI zero-copy handoffs |`);
    if (acceptedDeliveries.length > 0) {
      md.push(`| Verified Acceptance Checklists | **${acceptedDeliveries.length}** passed |`);
    }
    if (conflicts.length > 0) {
      md.push(`| Cross-Branch File Conflicts | **${conflicts.length}** active advisories |`);
    }
    md.push("");

    md.push("## 2. Completed Highlights");
    md.push("");
    if (completedItems.length === 0) {
      md.push("- No nodes marked completed in this period.");
    } else {
      for (const item of completedItems) {
        const ownerTxt = item.owners.length > 0 ? item.owners.join(", ") : "Unassigned";
        const trackTxt = item.track === "engineering" ? "Eng" : "General";
        const prLinks = item.prs
          .map((p) => `[${p.repo}#${p.number} (${prStateTag(p, true)})](${p.url})`)
          .join(", ");
        const extras = [
          prLinks ? `PR: ${prLinks}` : null,
          item.deliverableTitles.length > 0 ? `Docs: ${item.deliverableTitles.join(", ")}` : null,
        ].filter(Boolean);
        md.push(
          `- **[${item.priority}][${trackTxt}] ${item.title}** — ${ownerTxt}${extras.length > 0 ? ` · ${extras.join(" · ")}` : ""}`,
        );
      }
    }
    md.push("");

    md.push("## 3. In Progress & GitHub PRs");
    md.push("");
    if (activeAndPrItems.length === 0) {
      md.push("- No active nodes or open PRs right now.");
    } else {
      for (const item of activeAndPrItems) {
        const ownerTxt = item.owners.length > 0 ? item.owners.join(", ") : "Unassigned";
        const aiTxt = item.agentNames.length > 0 ? ` (${item.agentNames.join(" / ")})` : "";
        md.push(`- **[${item.priority}] ${item.title}** — **${item.progressPct}%** · ${ownerTxt}${aiTxt}`);
        for (const pr of item.prs) {
          md.push(
            `  - PR: [${pr.repo}#${pr.number} ${pr.title}](${pr.url}) · \`${pr.branch}\` · ${prStateTag(pr, true)}`,
          );
        }
        for (const br of item.branches) {
          const testLabel =
            br.testStatus === "passing"
              ? "tests passing"
              : br.testStatus === "failing"
                ? "tests failing"
                : "active branch";
          md.push(`  - Branch: \`${br.branch}\` (${br.repoName} · ${testLabel})`);
        }
        if (item.latestNote) {
          md.push(`  - Latest update: ${item.latestNote}`);
        }
      }
    }
    md.push("");

    md.push("## 4. Handoff Documents & Deliverables");
    md.push("");
    if (handoffDeliverables.length === 0) {
      md.push("- No handoff deliverables updated in this period.");
    } else {
      for (const art of handoffDeliverables) {
        const titlePart =
          art.uri.startsWith("http://") || art.uri.startsWith("https://")
            ? `[${art.title} v${art.version}](${art.uri})`
            : `**${art.title} v${art.version}**`;
        const ackPart = `Human ack: ${art.humanAckCount} · AI read: ${art.agentReadCount}`;
        md.push(`- ${titlePart} (from *${art.nodeTitle}*, by ${art.uploaderName}) — ${ackPart}`);
        if (art.summary) {
          md.push(`  - Summary: ${trimOneLine(art.summary, 140)}`);
        }
      }
    }
    md.push("");

    md.push("## 5. Blockers, Conflicts & Attention Needed");
    md.push("");
    if (blockedNodes.length === 0 && conflicts.length === 0 && staleNodes.length === 0) {
      md.push("- All clear: zero blockers, zero cross-branch file conflicts, and zero stale tasks.");
    } else {
      for (const b of blockedNodes) {
        const ownerTxt = b.owners.length > 0 ? b.owners.join(", ") : "Unassigned";
        md.push(`- **[${b.priority}] ${b.title}** (${ownerTxt}) — ${b.reason}`);
      }
      for (const c of conflicts) {
        md.push(
          `- **File Conflict [${c.severity}]** \`${c.repoName}/${c.filePath}\` — touched by ${c.participants.join(" vs ")}`,
        );
      }
      if (staleNodes.length > 0) {
        md.push(
          `- **Stale (>48h without updates)**: ${staleNodes.map((s) => `${s.title} (${s.owners.join("/") || "Unassigned"})`).join("; ")}`,
        );
      }
    }
    md.push("");

    if (memberContributions.length > 0) {
      md.push("## 6. Team & Personal AI Activity");
      md.push("");
      md.push("| Member | Personal AI | Assigned | Completed | PRs | Deliverables | AI Handoffs |");
      md.push("| :--- | :--- | :---: | :---: | :---: | :---: | :---: |");
      for (const mc of memberContributions) {
        md.push(
          `| ${mc.displayName} | ${mc.agentLabels.join(", ") || "-"} | ${mc.assignedCount} | ${mc.completedCount} | ${mc.prCount} | ${mc.deliveredArtifactCount} | ${mc.aiHandoffsConsumed} |`,
        );
      }
      md.push("");
    }
  } else {
    md.push(`# ${projectName} — 团队与 AI 进展周报`);
    md.push("");
    md.push(`> 所属空间：**${workspaceName}** · 统计周期：**${periodLabel}** · 由 Rossy 自动汇总`);
    md.push("");
    md.push("## 一、进展总览");
    md.push("");
    md.push("| 指标 | 数值 |");
    md.push("| :--- | :--- |");
    md.push(`| 项目整体进度 | **${avgProgressPct}%**（已完成 ${completedTotal}/${totalNodes} 个节点） |`);
    md.push(`| 本周期完成 | **${completedItems.length}** 项 |`);
    md.push(`| 进行中 | **${inProgressCount}** 项 |`);
    md.push(`| 风险与待确认 | 阻塞 **${blockedCount}** · 待确认分工 **${clarificationCount}** · 待认领 **${unassignedCount}** |`);
    md.push(`| 研发 PR 进展 | 共 **${allPrs.length}** 个（已合并 ${prMerged} · 进行中 ${prOpen}${prFailingCi > 0 ? ` · CI 失败 ${prFailingCi}` : ""}） |`);
    md.push(`| 交接文档与 AI 签收 | 交付物 **${handoffDeliverables.length}** 份 · 个人 AI 零复制签收 **${consumedDispatches.length}** 次 |`);
    if (acceptedDeliveries.length > 0) {
      md.push(`| 已验收研发交付 | **${acceptedDeliveries.length}** 份清单验收通过 |`);
    }
    if (conflicts.length > 0) {
      md.push(`| 跨分支文件冲突预警 | **${conflicts.length}** 处 |`);
    }
    md.push("");

    md.push("## 二、本周期已完成事项");
    md.push("");
    if (completedItems.length === 0) {
      md.push("- 本周期暂无新完成节点。");
    } else {
      for (const item of completedItems) {
        const ownerTxt = item.owners.length > 0 ? item.owners.join("、") : "待认领";
        const trackTxt = item.track === "engineering" ? "研发" : "非研发";
        const prLinks = item.prs
          .map((p) => `[${p.repo}#${p.number} (${prStateTag(p, false)})](${p.url})`)
          .join("、");
        const extras = [
          prLinks ? `PR: ${prLinks}` : null,
          item.deliverableTitles.length > 0 ? `交付物: ${item.deliverableTitles.join("、")}` : null,
        ].filter(Boolean);
        md.push(
          `- **[${item.priority}][${trackTxt}] ${item.title}** — ${ownerTxt}${extras.length > 0 ? ` · ${extras.join(" · ")}` : ""}`,
        );
      }
    }
    md.push("");

    md.push("## 三、进行中节点与 GitHub PR");
    md.push("");
    if (activeAndPrItems.length === 0) {
      md.push("- 当前暂无进行中的节点或活跃 PR。");
    } else {
      for (const item of activeAndPrItems) {
        const ownerTxt = item.owners.length > 0 ? item.owners.join("、") : "待认领";
        const aiTxt = item.agentNames.length > 0 ? `（${item.agentNames.join(" / ")}）` : "";
        md.push(`- **[${item.priority}] ${item.title}** — **${item.progressPct}%** · ${ownerTxt}${aiTxt}`);
        for (const pr of item.prs) {
          md.push(
            `  - PR: [${pr.repo}#${pr.number} ${pr.title}](${pr.url}) · \`${pr.branch}\` · ${prStateTag(pr, false)}`,
          );
        }
        for (const br of item.branches) {
          const testLabel =
            br.testStatus === "passing"
              ? "测试通过"
              : br.testStatus === "failing"
                ? "测试失败"
                : "分支开发中";
          md.push(`  - 分支：\`${br.branch}\`（${br.repoName} · ${testLabel}）`);
        }
        if (item.latestNote) {
          md.push(`  - 最新进展：${item.latestNote}`);
        }
      }
    }
    md.push("");

    md.push("## 四、交接文档与交付物");
    md.push("");
    if (handoffDeliverables.length === 0) {
      md.push("- 本周期暂无新增或更新的交接文档。");
    } else {
      for (const art of handoffDeliverables) {
        const titlePart =
          art.uri.startsWith("http://") || art.uri.startsWith("https://")
            ? `[${art.title} v${art.version}](${art.uri})`
            : `**${art.title} v${art.version}**`;
        const ackPart = `成员已阅 ${art.humanAckCount} · AI 已直读 ${art.agentReadCount}`;
        md.push(`- ${titlePart}（来自 *${art.nodeTitle}* · ${art.uploaderName}）— ${ackPart}`);
        if (art.summary) {
          md.push(`  - 摘要：${trimOneLine(art.summary, 140)}`);
        }
      }
    }
    md.push("");

    md.push("## 五、阻塞、冲突与需重点关注");
    md.push("");
    if (blockedNodes.length === 0 && conflicts.length === 0 && staleNodes.length === 0) {
      md.push("- 整体顺畅：当前无阻塞节点、无跨分支文件冲突、无超 48 小时停滞事项。");
    } else {
      for (const b of blockedNodes) {
        const ownerTxt = b.owners.length > 0 ? b.owners.join("、") : "待认领";
        md.push(`- **[${b.priority}] ${b.title}**（${ownerTxt}）— ${b.reason}`);
      }
      for (const c of conflicts) {
        md.push(
          `- **跨分支冲突 [${c.severity}]** \`${c.repoName}/${c.filePath}\` — 涉及 ${c.participants.join(" 与 ")}`,
        );
      }
      if (staleNodes.length > 0) {
        md.push(
          `- **超过 48h 未更新**：${staleNodes.map((s) => `${s.title}（${s.owners.join("/") || "待认领"}）`).join("；")}`,
        );
      }
    }
    md.push("");

    if (memberContributions.length > 0) {
      md.push("## 六、成员与个人 AI 协同概览");
      md.push("");
      md.push("| 成员 | 个人 AI | 负责节点 | 已完成 | 关联 PR | 交付文档 | AI 签收 |");
      md.push("| :--- | :--- | :---: | :---: | :---: | :---: | :---: |");
      for (const mc of memberContributions) {
        md.push(
          `| ${mc.displayName} | ${mc.agentLabels.join("、") || "-"} | ${mc.assignedCount} | ${mc.completedCount} | ${mc.prCount} | ${mc.deliveredArtifactCount} | ${mc.aiHandoffsConsumed} |`,
        );
      }
      md.push("");
    }
  }

  const markdown = md.join("\n").trim() + "\n";

  // Compact summary tailored for Feishu / DingTalk / WeCom / Slack cards
  const botSummaryLines: string[] = [];
  if (isEn) {
    botSummaryLines.push(
      `Progress: ${avgProgressPct}% (${completedTotal}/${totalNodes} done) · Completed this period: ${completedItems.length} · In progress: ${inProgressCount} · Blockers: ${blockedCount + clarificationCount}`,
    );
    botSummaryLines.push(
      `PRs: ${allPrs.length} (${prMerged} merged, ${prOpen} open) · Deliverables: ${handoffDeliverables.length} · AI handoffs: ${consumedDispatches.length}`,
    );
    if (completedItems.length > 0) {
      botSummaryLines.push(
        `Highlights: ${completedItems.slice(0, 3).map((i) => i.title).join("; ")}`,
      );
    }
    if (blockedNodes.length > 0) {
      botSummaryLines.push(
        `Needs attention: ${blockedNodes.slice(0, 3).map((b) => `${b.title} (${b.reason})`).join("; ")}`,
      );
    }
  } else {
    botSummaryLines.push(
      `整体进度 ${avgProgressPct}%（已完成 ${completedTotal}/${totalNodes}）· 本周期完成 ${completedItems.length} 项 · 进行中 ${inProgressCount} 项 · 阻塞/待确认 ${blockedCount + clarificationCount} 项`,
    );
    botSummaryLines.push(
      `PR 共 ${allPrs.length} 个（已合并 ${prMerged} / 进行中 ${prOpen}）· 交接文档 ${handoffDeliverables.length} 份 · AI 零复制签收 ${consumedDispatches.length} 次`,
    );
    if (completedItems.length > 0) {
      botSummaryLines.push(
        `已完成亮点：${completedItems.slice(0, 3).map((i) => i.title).join("；")}`,
      );
    }
    if (blockedNodes.length > 0) {
      botSummaryLines.push(
        `重点关注阻塞：${blockedNodes.slice(0, 3).map((b) => `${b.title}（${b.reason}）`).join("；")}`,
      );
    }
  }

  const fileName = `rossy-weekly-${slugifyProjectName(projectName)}-${endDate}.md`;

  return {
    projectName,
    workspaceName,
    locale,
    rangeDays,
    periodLabel,
    generatedAt: nowIso,
    fileName,
    summary: {
      totalNodes,
      completedTotal,
      completedInPeriod: completedItems.length,
      inProgressCount,
      blockedCount,
      clarificationCount,
      unassignedCount,
      avgProgressPct,
      prTotal: allPrs.length,
      prMerged,
      prOpen,
      prFailingCi,
      deliveredArtifactsInPeriod: handoffDeliverables.length,
      agentConsumedHandoffsInPeriod: consumedDispatches.length,
      acceptedDeliveriesInPeriod: acceptedDeliveries.length,
      conflictCount: conflicts.length,
    },
    completedItems,
    activeAndPrItems,
    handoffDeliverables,
    blockedNodes,
    conflicts,
    staleNodes,
    memberContributions,
    markdown,
    chatBotPayload: {
      title: isEn ? `Weekly AI Progress · ${projectName}` : `团队 AI 进展周报 · ${projectName}`,
      headline: `${periodLabel} · ${avgProgressPct}%`,
      summary: botSummaryLines.join("\n"),
    },
  };
}

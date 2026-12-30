import type {
  EnrichedWorkNode,
  Project,
  ProjectSnapshot,
} from "../types";
import type { NavWorkflowViewMode } from "./navHistory.ts";
import { SETTINGS_SECTIONS, type SettingsSectionId } from "../components/settings/types.ts";

export type CommandPaletteCategory = "pending" | "command" | "node" | "project" | "settings";

export type CommandPaletteAction =
  | { type: "approve_dispatch"; dispatchId: string; title: string }
  | { type: "select_node"; nodeId: string; switchToMap?: boolean }
  | { type: "switch_tab"; tab: "workflow" | "inbox" | "worktrees" }
  | { type: "switch_workflow_mode"; mode: NavWorkflowViewMode }
  | { type: "new_node" }
  | { type: "filter_mine" }
  | { type: "filter_blocked" }
  | { type: "clear_filters" }
  | { type: "open_team_lore" }
  | { type: "open_efficiency" }
  | { type: "open_weekly_report" }
  | { type: "switch_project"; projectId: string }
  | { type: "open_settings"; sectionId: SettingsSectionId };

export interface CommandPaletteItem {
  id: string;
  category: CommandPaletteCategory;
  title: string;
  subtitle?: string;
  badge?: string;
  tone?: "default" | "wait" | "collide" | "done";
  keywords: string;
  mcpUri?: string;
  action: CommandPaletteAction;
}

const STATUS_LABELS: Record<string, string> = {
  blocked: "已阻塞",
  needs_clarification: "待澄清",
  pending_owner_confirm: "待本人确认",
  active: "进行中",
  unassigned: "待认领",
  idle: "未开始",
  completed: "已完成",
};

export function buildCommandPaletteItems(input: {
  snapshot: ProjectSnapshot | null;
  projects: Project[];
  activeProjectId: string;
  currentMemberId: string;
  workflowViewMode: NavWorkflowViewMode;
  hasActiveFilter: boolean;
}): CommandPaletteItem[] {
  const {
    snapshot,
    projects,
    activeProjectId,
    currentMemberId,
    workflowViewMode,
    hasActiveFilter,
  } = input;
  const items: CommandPaletteItem[] = [];

  if (snapshot) {
    const nodeById = new Map<string, EnrichedWorkNode>(snapshot.nodes.map((n) => [n.id, n]));
    const memberName = (id: string) =>
      snapshot.members.find((m) => m.id === id)?.displayName ?? id;

    // 1. Actionable pending items (Consent-First dispatches, private drafts, open elicitations, Steward proposals)
    const awaitingDispatches = (snapshot.agentDispatches ?? []).filter(
      (d) => d.recipientMemberId === currentMemberId && d.status === "awaiting_consent",
    );
    for (const d of awaitingDispatches.slice(0, 8)) {
      items.push({
        id: `pending:dispatch:${d.id}`,
        category: "pending",
        title: `选择 Agent 并授权 · ${d.title}`,
        subtitle: `来自 ${memberName(d.senderMemberId)}，授权后本地 Agent 自动零复制读取`,
        badge: "交接待同意",
        tone: "wait",
        keywords: `同意 交接 推给 agent approve dispatch ${d.title} ${d.summary}`,
        action: { type: "approve_dispatch", dispatchId: d.id, title: d.title },
      });
    }

    const pendingDrafts = snapshot.ownerDrafts.filter(
      (d) => d.ownerMemberId === currentMemberId && d.status === "pending_owner",
    );
    for (const d of pendingDrafts.slice(0, 6)) {
      const node = nodeById.get(d.nodeId);
      items.push({
        id: `pending:draft:${d.id}`,
        category: "pending",
        title: `审阅待确认草稿: ${node?.title ?? d.nodeId}`,
        subtitle:
          d.questionsForOwner.length > 0
            ? `有 ${d.questionsForOwner.length} 个问题需要你先回答`
            : (d.proposedReplyBody ?? "").slice(0, 72) || "等待本人确认后公开发布",
        badge: "待你确认",
        tone: "wait",
        keywords: `草稿 预审 确认 draft preflight ${node?.title ?? ""}`,
        action: { type: "select_node", nodeId: d.nodeId },
      });
    }

    const openElicitations = snapshot.elicitations.filter((e) => e.status === "open");
    for (const el of openElicitations.slice(0, 5)) {
      const node = nodeById.get(el.nodeId);
      items.push({
        id: `pending:el:${el.id}`,
        category: "pending",
        title: `确认分工归属: ${node?.title ?? el.nodeId}`,
        subtitle: el.question,
        badge: "待澄清",
        tone: "wait",
        keywords: `澄清 认领 指派 elicitation ${node?.title ?? ""} ${el.question}`,
        action: { type: "select_node", nodeId: el.nodeId },
      });
    }

    const pendingProposals = (snapshot.coordinatorProposals ?? []).filter(
      (p) => p.status === "pending" && p.targetMemberIds.includes(currentMemberId),
    );
    for (const p of pendingProposals.slice(0, 5)) {
      const firstNodeId = p.relatedNodeIds[0];
      if (!firstNodeId) continue;
      items.push({
        id: `pending:coord:${p.id}`,
        category: "pending",
        title: `处理协作助手建议: ${p.title}`,
        subtitle: p.rationale.slice(0, 80),
        badge: p.severity === "urgent" ? "紧急预警" : "协作建议",
        tone: p.severity === "urgent" ? "collide" : "wait",
        keywords: `steward 协作助手 漂移 冲突 纠偏 协商 拍板 ${p.title}`,
        action: { type: "select_node", nodeId: firstNodeId },
      });
    }

    const pendingBriefs = (snapshot.acceptanceBriefs ?? []).filter(
      (b) => !b.superseded && (
        (b.status === "draft_dev_review" &&
          (b.authorMemberId === currentMemberId ||
            nodeById.get(b.sourceNodeId)?.ownerMemberIds.includes(currentMemberId))) ||
        (b.status === "awaiting_acceptance" && b.reviewerMemberIds.includes(currentMemberId))),
    );
    for (const b of pendingBriefs.slice(0, 5)) {
      const node = nodeById.get(b.sourceNodeId);
      items.push({
        id: `pending:acb:${b.id}`,
        category: "pending",
        title:
          b.status === "draft_dev_review"
            ? `确认发出验收清单 v${b.version}: ${node?.title ?? b.sourceNodeId}`
            : `待验收交付 v${b.version}: ${node?.title ?? b.sourceNodeId}`,
        subtitle: b.humanSummary.slice(0, 80),
        badge: b.status === "draft_dev_review" ? "待发出验收" : "待你验收",
        tone: "wait",
        keywords: `验收 交付 checklist acceptance ${node?.title ?? ""} ${b.humanSummary}`,
        action: { type: "select_node", nodeId: b.sourceNodeId },
      });
    }
  }

  // 2. Quick commands & workflow navigation
  items.push(
    {
      id: "cmd:toggle_view",
      category: "command",
      title: workflowViewMode === "map" ? "切换到分组列表视图" : "切换到 DAG 空间画布视图",
      subtitle:
        workflowViewMode === "map"
          ? "按状态、负责人、轨道或小组折叠浏览事项与依赖"
          : "在实时依赖拓扑画布上查看上下游卡点",
      badge: workflowViewMode === "map" ? "列表" : "画布",
      keywords: "切换 视图 画布 列表 map list canvas dual view",
      action: {
        type: "switch_workflow_mode",
        mode: workflowViewMode === "map" ? "list" : "map",
      },
    },
    {
      id: "cmd:overview",
      category: "command",
      title: "打开项目总览",
      subtitle: "在项目流程图中查看成果交接、版本追踪、成果验收和方案评审",
      badge: "总览",
      keywords: "总览 概览 流程图 overview handoff review acceptance",
      action: { type: "switch_workflow_mode", mode: "overview" },
    },
    {
      id: "cmd:new_node",
      category: "command",
      title: "新建任务节点",
      subtitle: "快捷键 N，创建研发或非研发事项并可同时发起协作请求",
      badge: "N",
      keywords: "新建 创建 节点 任务 node create new",
      action: { type: "new_node" },
    },
    {
      id: "cmd:inbox",
      category: "command",
      title: "打开收件箱与待办中心",
      subtitle: "集中处理交接同意、私密草稿、统一澄清与协作助手建议",
      badge: "G I",
      keywords: "收件箱 待办 审批 inbox notifications",
      action: { type: "switch_tab", tab: "inbox" },
    },
    {
      id: "cmd:worktrees",
      category: "command",
      title: "打开正在进行的分支与冲突雷达",
      subtitle: "查看团队活跃 Git Worktree、PR/CI 与文件撞车预警",
      badge: "G B",
      keywords: "分支 冲突 雷达 git worktree pr conflict",
      action: { type: "switch_tab", tab: "worktrees" },
    },
    {
      id: "cmd:filter_mine",
      category: "command",
      title: "只看我负责的事项",
      subtitle: "在画布和列表视图中聚焦自己名下的任务",
      keywords: "我的 负责 mine filter owner",
      action: { type: "filter_mine" },
    },
    {
      id: "cmd:filter_blocked",
      category: "command",
      title: "定位当前已阻塞与卡点事项",
      subtitle: "快速筛出所有处于已阻塞状态的任务节点",
      badge: "阻塞",
      tone: "collide",
      keywords: "阻塞 卡点 风险 blocked blocker filter",
      action: { type: "filter_blocked" },
    },
    {
      id: "cmd:team_lore",
      category: "command",
      title: "打开团队记忆与约定（Team Lore）",
      subtitle: "管理同步给所有异构 Agent 的架构决策、规范与避坑红线",
      keywords: "记忆 规范 约定 lore rules agents.md",
      action: { type: "open_team_lore" },
    },
    {
      id: "cmd:efficiency",
      category: "command",
      title: "打开协同效能与返工看板",
      subtitle: "查看交接耗时、一次通过率与文件租约防撞统计",
      keywords: "效能 统计 指标 看板 metrics efficiency",
      action: { type: "open_efficiency" },
    },
    {
      id: "cmd:weekly_report",
      category: "command",
      title: "生成本周项目周报并推送到群",
      subtitle: "自动汇总已合并 PR、交付文档与下周关键路径",
      keywords: "周报 简报 汇报 推送 weekly report",
      action: { type: "open_weekly_report" },
    },
  );

  if (hasActiveFilter) {
    items.push({
      id: "cmd:clear_filters",
      category: "command",
      title: "清除当前全部筛选条件",
      subtitle: "恢复显示当前项目中的所有可见节点",
      keywords: "清除 重置 筛选 reset clear filter",
      action: { type: "clear_filters" },
    });
  }

  // 3. Project nodes (with 1-click MCP URI copy support)
  if (snapshot) {
    const memberById = new Map(snapshot.members.map((m) => [m.id, m.displayName]));
    const groupById = new Map(snapshot.groups.map((g) => [g.id, g.name]));
    for (const node of snapshot.nodes) {
      const status = node.derivedState.status;
      const owners = node.ownerMemberIds.map((id) => memberById.get(id) ?? id).join("、");
      const groups = (node.groupIds ?? [])
        .map((gid) => groupById.get(gid))
        .filter(Boolean)
        .join("、");
      const statusLabel = STATUS_LABELS[status] ?? status;
      const trackLabel = node.track === "engineering" ? "研发" : "非研发";
      items.push({
        id: `node:${node.id}`,
        category: "node",
        title: node.title,
        subtitle: [
          node.priority ?? "P2",
          trackLabel,
          owners || "待认领",
          groups,
        ]
          .filter(Boolean)
          .join(" / "),
        badge: statusLabel,
        tone:
          status === "blocked"
            ? "collide"
            : status === "needs_clarification" || status === "pending_owner_confirm"
              ? "wait"
              : status === "completed"
                ? "done"
                : "default",
        keywords: `${node.id} ${node.title} ${node.description} ${node.priority ?? ""} ${statusLabel} ${trackLabel} ${owners} ${groups}`,
        mcpUri: `rossy://nodes/${node.id}/context`,
        action: { type: "select_node", nodeId: node.id },
      });
    }
  }

  // 4. Other active projects
  for (const proj of projects.filter((p) => !p.archivedAt && p.id !== activeProjectId)) {
    items.push({
      id: `project:${proj.id}`,
      category: "project",
      title: `切换项目: ${proj.name}`,
      subtitle: proj.description || "切换当前工作空间下的活跃项目",
      badge: "项目",
      keywords: `切换 项目 project switch ${proj.name} ${proj.description}`,
      action: { type: "switch_project", projectId: proj.id },
    });
  }

  // 5. Settings Center 2.0 direct jumps
  for (const sec of SETTINGS_SECTIONS) {
    items.push({
      id: `settings:${sec.id}`,
      category: "settings",
      title: `设置: ${sec.labelZh}`,
      subtitle: sec.scopeHintZh,
      badge: sec.groupZh,
      keywords: `设置 settings ${sec.labelZh} ${sec.labelEn} ${sec.groupZh} ${sec.keywords}`,
      action: { type: "open_settings", sectionId: sec.id },
    });
  }

  return items;
}

export function filterCommandPaletteItems(
  items: CommandPaletteItem[],
  rawQuery: string,
  limit = 40,
): CommandPaletteItem[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) {
    // Default empty-query landing: all pending + quick commands + top 8 active/blocked nodes
    const pending = items.filter((i) => i.category === "pending").slice(0, 8);
    const commands = items.filter((i) => i.category === "command").slice(0, 10);
    const nodes = items
      .filter((i) => i.category === "node")
      .sort((a, b) => {
        const rank = (t?: CommandPaletteItem["tone"]) =>
          t === "collide" ? 0 : t === "wait" ? 1 : t === "default" ? 2 : 3;
        return rank(a.tone) - rank(b.tone);
      })
      .slice(0, 8);
    return [...pending, ...commands, ...nodes];
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  const scored: Array<{ item: CommandPaletteItem; score: number }> = [];

  for (const item of items) {
    const titleLower = item.title.toLowerCase();
    const subLower = (item.subtitle ?? "").toLowerCase();
    const kwLower = item.keywords.toLowerCase();
    const hay = `${titleLower} ${subLower} ${kwLower}`;

    let matchedAll = true;
    let score = 0;
    for (const tok of tokens) {
      if (!hay.includes(tok)) {
        matchedAll = false;
        break;
      }
      if (titleLower === tok) score += 120;
      else if (titleLower.startsWith(tok)) score += 70;
      else if (titleLower.includes(tok)) score += 40;
      else if (subLower.includes(tok)) score += 18;
      else score += 10;
    }
    if (!matchedAll) continue;
    if (item.category === "pending") score += 25;
    if (item.category === "node") score += 15;
    if (item.category === "command") score += 12;
    scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.item);
}

import type {
  ProjectEfficiencyMetrics,
  ProjectLoreEntry,
  ProjectSnapshot,
} from "../types";

export function downloadTextFile(filename: string, content: string, mime = "text/plain;charset=utf-8"): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const CATEGORY_TITLES: Record<ProjectLoreEntry["category"], string> = {
  architecture: "Architecture Decisions",
  convention: "Team Conventions",
  decision: "Product & Business Decisions",
  pitfall: "Pitfalls & Hard Guardrails",
};

/**
 * Generates an AGENTS.md-compatible Markdown document from active Project Team Lore.
 */
export function buildAgentsMdFromLore(
  projectName: string,
  entries: ProjectLoreEntry[],
): string {
  const active = entries.filter((e) => e.status === "active");
  const lines: string[] = [
    `# ${projectName} - Team Lore & Agent Conventions`,
    "",
    `> Generated from Rossy Team Lore (${active.length} active entries). Keep aligned with Rossy MCP & Hooks.`,
    "",
  ];
  const order: ProjectLoreEntry["category"][] = [
    "pitfall",
    "architecture",
    "convention",
    "decision",
  ];
  for (const cat of order) {
    const group = active.filter((e) => e.category === cat);
    if (group.length === 0) continue;
    lines.push(`## ${CATEGORY_TITLES[cat]}`, "");
    for (const item of group) {
      const scopeTag =
        item.scopeGlobs.length > 0 ? ` (scope: \`${item.scopeGlobs.join("`, `")}\`)` : "";
      const pinTag = item.pinned ? " [Pinned]" : "";
      lines.push(`### ${item.title}${pinTag}${scopeTag}`);
      lines.push("", item.body.trim(), "");
    }
  }
  if (active.length === 0) {
    lines.push("_No active Team Lore entries recorded yet._", "");
  }
  return lines.join("\n");
}

/**
 * Generates a Cursor `.cursor/rules/rossy-lore.mdc` file with YAML frontmatter.
 */
export function buildCursorMdcFromLore(
  projectName: string,
  entries: ProjectLoreEntry[],
): string {
  const active = entries.filter((e) => e.status === "active");
  const allGlobs = Array.from(new Set(active.flatMap((e) => e.scopeGlobs).filter(Boolean)));
  const frontmatter = [
    "---",
    `description: Rossy Team Lore & Engineering Guardrails for ${projectName}`,
    ...(allGlobs.length > 0 ? [`globs: ${allGlobs.join(", ")}`] : ["alwaysApply: true"]),
    "---",
    "",
  ];
  return `${frontmatter.join("\n")}${buildAgentsMdFromLore(projectName, active)}`;
}

/**
 * Exports a clean JSON snapshot backup (without private tokens).
 */
export function buildProjectSnapshotJson(snapshot: ProjectSnapshot): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      workspace: snapshot.workspace ?? null,
      project: snapshot.project,
      members: snapshot.members,
      groups: snapshot.groups,
      nodes: snapshot.nodes,
      projectLore: snapshot.projectLore ?? [],
      fileLeases: snapshot.fileLeases ?? [],
    },
    null,
    2,
  );
}

function csvCell(val: unknown): string {
  const s = val === null || val === undefined ? "" : String(val);
  if (/[",\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Exports per-Agent collaboration efficiency & rework metrics as RFC-4180 CSV.
 */
export function buildEfficiencyCsv(metrics: ProjectEfficiencyMetrics): string {
  const header = [
    "Agent",
    "Kind",
    "Owner",
    "TotalDrafts",
    "ApprovedUnedited",
    "EditedDrafts",
    "DismissedDrafts",
    "FirstPassApprovalRate",
    "ReworkRate",
    "L3AutoPublished",
    "McpCalls",
    "SteeringReceived",
    "ActiveLeases",
  ];
  const rows = metrics.byAgent.map((row) =>
    [
      row.agentName,
      row.agentKind,
      row.ownerName,
      row.totalDrafts,
      row.approvedDrafts,
      row.editedDrafts,
      row.dismissedDrafts,
      row.firstPassApprovalRate !== null ? `${Math.round(row.firstPassApprovalRate * 100)}%` : "",
      row.reworkRate !== null ? `${Math.round(row.reworkRate * 100)}%` : "",
      row.autoPublishedReplies,
      row.mcpCalls,
      row.steeringReceived,
      row.activeLeases,
    ]
      .map(csvCell)
      .join(","),
  );
  return [header.join(","), ...rows].join("\n");
}

#!/usr/bin/env node

/**
 * Rossy Admin Funnel Metrics & Resend Quota CLI
 *
 * Usage:
 *   ROSSY_ADMIN_METRICS_TOKEN=... node scripts/rossy-metrics.mjs
 *   node scripts/rossy-metrics.mjs --url https://getrossy.me --token <token>
 *   node scripts/rossy-metrics.mjs --json
 */

function parseArgs(argv) {
  let url = process.env.ROSSY_SERVER_URL || "https://getrossy.me";
  let token = process.env.ROSSY_ADMIN_METRICS_TOKEN || "";
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--url" && argv[i + 1]) {
      url = argv[++i];
    } else if (arg.startsWith("--url=")) {
      url = arg.slice("--url=".length);
    } else if (arg === "--token" && argv[i + 1]) {
      token = argv[++i];
    } else if (arg.startsWith("--token=")) {
      token = arg.slice("--token=".length);
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "-h" || arg === "--help") {
      help = true;
    }
  }
  return { url: url.trim().replace(/\/+$/, ""), token: token.trim(), json, help };
}

function pct(part, total) {
  if (!total || total <= 0) return "0.0%";
  return `${((part / total) * 100).toFixed(1)}%`;
}

function padRight(str, width) {
  const s = String(str);
  return s.length >= width ? s : s + " ".repeat(width - s.length);
}

function padLeft(str, width) {
  const s = String(str);
  return s.length >= width ? s : " ".repeat(width - s.length) + s;
}

function renderProgressBar(current, limit, width = 28) {
  const ratio = limit > 0 ? Math.max(0, Math.min(1, current / limit)) : 0;
  const filled = Math.round(ratio * width);
  return `[${"#".repeat(filled)}${"-".repeat(Math.max(0, width - filled))}]`;
}

function printTable(headers, rows, alignments = []) {
  const widths = headers.map((h, i) =>
    Math.max(String(h).length, ...rows.map((r) => String(r[i] ?? "").length)),
  );
  const formatRow = (cols) =>
    "| " +
    cols
      .map((c, i) =>
        alignments[i] === "right" ? padLeft(String(c ?? ""), widths[i]) : padRight(String(c ?? ""), widths[i]),
      )
      .join(" | ") +
    " |";
  const sep =
    "+-" + widths.map((w) => "-".repeat(w)).join("-+-") + "-+";

  console.log(sep);
  console.log(formatRow(headers));
  console.log(sep);
  for (const row of rows) {
    console.log(formatRow(row));
  }
  console.log(sep);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        "Rossy Admin Metrics CLI",
        "",
        "Usage:",
        "  node scripts/rossy-metrics.mjs [--url https://getrossy.me] [--token <token>] [--json]",
        "",
        "Environment:",
        "  ROSSY_SERVER_URL           Target Rossy server URL (default: https://getrossy.me)",
        "  ROSSY_ADMIN_METRICS_TOKEN  Bearer token matching server ROSSY_ADMIN_METRICS_TOKEN",
      ].join("\n"),
    );
    return;
  }

  if (!opts.token) {
    console.error(
      "Error: Missing admin metrics token. Set ROSSY_ADMIN_METRICS_TOKEN or pass --token <token>.",
    );
    process.exit(1);
  }

  const endpoint = `${opts.url}/api/v1/admin/metrics`;
  let res;
  try {
    res = await fetch(endpoint, {
      headers: {
        authorization: `Bearer ${opts.token}`,
        accept: "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    console.error(`Error: Failed to reach ${endpoint}: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    console.error(`Error: ${endpoint} returned HTTP ${res.status}${body ? ` — ${body}` : ""}`);
    process.exit(1);
  }

  const data = await res.json();
  if (opts.json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  const ov = data.overview || {};
  const fn = data.funnel || {};
  const eq = data.emailQuota || {};
  const agents = data.agentsByKind || { total: {}, activeLast24h: {} };
  const recent = Array.isArray(data.recentWorkspaces) ? data.recentWorkspaces : [];

  console.log("");
  console.log(`=== Rossy Admin Funnel & Quota Report ===`);
  console.log(`Server:    ${opts.url}`);
  console.log(`Generated: ${data.generatedAt || new Date().toISOString()}`);
  console.log("");

  console.log("Overview");
  printTable(
    ["Metric", "Value"],
    [
      ["Workspaces", String(ov.totalWorkspaces ?? 0)],
      ["Users (GitHub linked)", `${ov.totalUsers ?? 0} (${ov.githubLinkedUsers ?? 0}, ${pct(ov.githubLinkedUsers ?? 0, ov.totalUsers ?? 0)})`],
      ["Projects (Active / Total)", `${ov.activeProjects ?? 0} / ${ov.totalProjects ?? 0}`],
      ["Signups (24h / 7d)", `${ov.signupsLast24h ?? 0} / ${ov.signupsLast7d ?? 0}`],
    ],
    ["left", "right"],
  );

  console.log("");
  console.log("Activation Funnel");
  const base = fn.workspacesCreated ?? 0;
  printTable(
    ["Stage", "Workspaces", "Conv %"],
    [
      ["1. Workspaces Created", String(fn.workspacesCreated ?? 0), base > 0 ? "100.0%" : "0.0%"],
      ["2. Connected Personal AI", String(fn.workspacesWithConnectedAgent ?? 0), pct(fn.workspacesWithConnectedAgent ?? 0, base)],
      ["3. Completed Zero-Copy Handoff", String(fn.workspacesWithCompletedHandoff ?? 0), pct(fn.workspacesWithCompletedHandoff ?? 0, base)],
      ["4. Invited 2nd Teammate", String(fn.workspacesWithSecondTeammate ?? 0), pct(fn.workspacesWithSecondTeammate ?? 0, base)],
      ["5. Graduated Formal Project", String(fn.workspacesWithFormalProject ?? 0), pct(fn.workspacesWithFormalProject ?? 0, base)],
    ],
    ["left", "right", "right"],
  );

  console.log("");
  console.log("Agents by Kind");
  const allKinds = Array.from(
    new Set([...Object.keys(agents.total || {}), ...Object.keys(agents.activeLast24h || {})]),
  ).sort();
  if (allKinds.length === 0) {
    console.log("  (no registered agents yet)");
  } else {
    printTable(
      ["Kind", "Total", "Active 24h"],
      allKinds.map((k) => [k, String(agents.total?.[k] ?? 0), String(agents.activeLast24h?.[k] ?? 0)]),
      ["left", "right", "right"],
    );
  }

  console.log("");
  console.log("Resend Daily Email Quota (UTC)");
  const sentToday = eq.sentTodayUtc ?? 0;
  const limit = eq.dailyLimit ?? 100;
  const threshold = eq.alertThreshold ?? 80;
  const util = typeof eq.utilizationPercent === "number" ? eq.utilizationPercent.toFixed(1) : "0.0";
  const bar = renderProgressBar(sentToday, limit);
  const statusTag = eq.alertTriggeredToday ? "ALERT TRIGGERED" : "OK";
  console.log(`  ${bar} ${sentToday}/${limit} (${util}%)  |  Threshold: ${threshold}  |  7d Total: ${eq.sentLast7d ?? 0}  |  Status: ${statusTag}`);

  if (recent.length > 0) {
    console.log("");
    console.log("Recent Workspaces (last 10)");
    printTable(
      ["Workspace", "Members", "Agents", "Formal", "Created (UTC)"],
      recent.map((w) => [
        `${w.name} (${w.workspaceId})`.slice(0, 36),
        String(w.memberCount ?? 0),
        Array.isArray(w.agentKinds) && w.agentKinds.length > 0 ? w.agentKinds.join(",") : "-",
        w.hasFormalProject ? "yes" : "no",
        String(w.createdAt || "").slice(0, 19).replace("T", " "),
      ]),
      ["left", "right", "left", "left", "left"],
    );
  }
  console.log("");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

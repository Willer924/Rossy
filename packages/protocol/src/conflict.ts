import type {
  AgentSession,
  AgentSessionState,
  FileConflictAdvisory,
  FileLease,
  FileLeaseConflict,
  ProjectLoreEntry,
  WorktreeSnapshot,
} from "./types.ts";

const HIGH_RISK_PATH_PATTERNS = [
  /package\.json$/i,
  /package-lock\.json$/i,
  /pnpm-lock\.yaml$/i,
  /schema\.prisma$/i,
  /migrations?\//i,
  /router\.(ts|tsx|js|jsx)$/i,
  /types?\.(ts|tsx)$/i,
];

function isHighRiskPath(filePath: string): boolean {
  return HIGH_RISK_PATH_PATTERNS.some((pattern) => pattern.test(filePath));
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

/**
 * Detects cross-member / cross-branch file collisions across active engineering worktrees
 * (inspired by MCP Agent Mail's advisory file leases).
 */
export function detectWorktreeConflicts(
  snapshots: WorktreeSnapshot[],
): FileConflictAdvisory[] {
  const index = new Map<
    string,
    {
      repoName: string;
      filePath: string;
      participants: Map<
        string,
        { memberId: string; agentId: string; nodeId: string; branch: string }
      >;
    }
  >();

  for (const snapshot of snapshots) {
    for (const rawFile of snapshot.changedFiles) {
      const filePath = normalizePath(rawFile);
      if (!filePath) continue;
      const key = `${snapshot.repoName}::${filePath}`;
      let entry = index.get(key);
      if (!entry) {
        entry = {
          repoName: snapshot.repoName,
          filePath,
          participants: new Map(),
        };
        index.set(key, entry);
      }
      const participantKey = `${snapshot.ownerMemberId}::${snapshot.branch}`;
      entry.participants.set(participantKey, {
        memberId: snapshot.ownerMemberId,
        agentId: snapshot.agentId,
        nodeId: snapshot.nodeId,
        branch: snapshot.branch,
      });
    }
  }

  const advisories: FileConflictAdvisory[] = [];
  for (const entry of index.values()) {
    const participants = Array.from(entry.participants.values());
    const distinctMembers = new Set(participants.map((p) => p.memberId));
    const distinctBranches = new Set(participants.map((p) => p.branch));

    // Only warn if multiple members or multiple distinct branches touch the same file.
    if (distinctMembers.size > 1 || distinctBranches.size > 1) {
      advisories.push({
        repoName: entry.repoName,
        filePath: entry.filePath,
        participants,
        severity:
          isHighRiskPath(entry.filePath) || distinctMembers.size > 2
            ? "high"
            : "warning",
      });
    }
  }

  return advisories.sort((a, b) => {
    if (a.severity !== b.severity) {
      return a.severity === "high" ? -1 : 1;
    }
    return a.filePath.localeCompare(b.filePath);
  });
}

// ---- Advisory File & Glob Lease Matching ----

export function normalizeGlobPath(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/")
    .trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegExp(rawPattern: string): RegExp {
  const pattern = normalizeGlobPath(rawPattern).replace(/\/+$/, "");
  let re = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        // "**/" matches zero or more path segments; trailing "**" matches anything
        if (pattern[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else {
      re += escapeRegExp(ch);
    }
  }
  re += "$";
  return new RegExp(re, "i");
}

/** Returns true if a glob pattern or directory prefix matches a concrete file path. */
export function globMatchesPath(rawPattern: string, rawFilePath: string): boolean {
  const pattern = normalizeGlobPath(rawPattern);
  const filePath = normalizeGlobPath(rawFilePath);
  if (!pattern || !filePath) return false;
  if (pattern.toLowerCase() === filePath.toLowerCase()) return true;
  if (pattern.endsWith("/")) {
    return filePath.toLowerCase().startsWith(pattern.toLowerCase());
  }
  const hasWildcard = /[*?]/.test(pattern);
  if (!hasWildcard) {
    return filePath.toLowerCase().startsWith(`${pattern.toLowerCase()}/`);
  }
  return globToRegExp(pattern).test(filePath);
}

function staticDirPrefix(pattern: string): string {
  const normalized = normalizeGlobPath(pattern);
  const wildcardIdx = normalized.search(/[*?]/);
  const base = wildcardIdx >= 0 ? normalized.slice(0, wildcardIdx) : normalized;
  return base.replace(/\/+$/, "").toLowerCase();
}

/** Conservative overlap check between two file paths or glob patterns. */
export function patternsMayOverlap(rawA: string, rawB: string): boolean {
  const a = normalizeGlobPath(rawA);
  const b = normalizeGlobPath(rawB);
  if (!a || !b) return false;
  if (a.toLowerCase() === b.toLowerCase()) return true;
  if (globMatchesPath(a, b) || globMatchesPath(b, a)) return true;

  const aWild = /[*?]/.test(a);
  const bWild = /[*?]/.test(b);
  if (aWild || bWild) {
    const prefA = staticDirPrefix(a);
    const prefB = staticDirPrefix(b);
    if (!prefA || !prefB) return true;
    if (prefA === prefB) return true;
    if (prefA.startsWith(`${prefB}/`) || prefB.startsWith(`${prefA}/`)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks requested patterns against active leases held by OTHER members or OTHER agents.
 */
export function findFileLeaseConflicts(
  requestedPatterns: string[],
  activeLeases: FileLease[],
  actorMemberId: string,
  actorAgentId?: string,
  nowMs: number = Date.now(),
): FileLeaseConflict[] {
  const cleaned = requestedPatterns.map(normalizeGlobPath).filter(Boolean);
  if (cleaned.length === 0) return [];

  const conflicts: FileLeaseConflict[] = [];
  const seen = new Set<string>();

  for (const lease of activeLeases) {
    if (lease.releasedAt) continue;
    const expMs = Date.parse(lease.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) continue;
    // Same holder renewing/overlapping their own lease is allowed.
    if (
      lease.holderMemberId === actorMemberId &&
      (!actorAgentId || !lease.holderAgentId || lease.holderAgentId === actorAgentId)
    ) {
      continue;
    }
    for (const reqPat of cleaned) {
      for (const existingPat of lease.patterns) {
        if (patternsMayOverlap(reqPat, existingPat)) {
          const dedupKey = `${lease.id}::${reqPat}::${existingPat}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          conflicts.push({
            requestedPattern: reqPat,
            existingLeaseId: lease.id,
            existingPattern: existingPat,
            holderMemberId: lease.holderMemberId,
            ...(lease.holderAgentId ? { holderAgentId: lease.holderAgentId } : {}),
            nodeId: lease.nodeId,
            reason: lease.reason,
            expiresAt: lease.expiresAt,
          });
        }
      }
    }
  }

  return conflicts;
}

/**
 * Selects the most relevant active Project Lore entries for a given set of file paths
 * (ranking: path-matched + pinned > pinned global > path-matched > recent global).
 */
export function selectRelevantProjectLore(
  entries: ProjectLoreEntry[],
  contextPaths: string[] = [],
  limit = 6,
): ProjectLoreEntry[] {
  const normalizedPaths = contextPaths.map(normalizeGlobPath).filter(Boolean);
  const scored: Array<{ entry: ProjectLoreEntry; score: number }> = [];

  for (const entry of entries) {
    if (entry.status !== "active") continue;
    const isGlobal = entry.scopeGlobs.length === 0;
    const pathMatched =
      !isGlobal &&
      normalizedPaths.length > 0 &&
      entry.scopeGlobs.some((glob) =>
        normalizedPaths.some((p) => patternsMayOverlap(glob, p)),
      );
    if (!isGlobal && !pathMatched && normalizedPaths.length > 0) {
      // Scoped lore that does not match any of the current context paths is skipped unless pinned.
      if (!entry.pinned) continue;
    }
    let score = 0;
    if (entry.pinned) score += 100;
    if (pathMatched) score += 50;
    if (isGlobal) score += 20;
    if (entry.category === "pitfall" || entry.category === "architecture") score += 5;
    scored.push({ entry, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.entry.updatedAt.localeCompare(a.entry.updatedAt);
  });

  return scored.slice(0, Math.max(1, limit)).map((s) => s.entry);
}

/**
 * Derives display session state: active sessions whose heartbeat is older than `staleThresholdMs`
 * (default 15 minutes) automatically surface as `"stale"` without mutating persisted state.
 */
export function deriveAgentSessionState(
  session: Pick<AgentSession, "state" | "lastHeartbeatAt">,
  nowMs: number = Date.now(),
  staleThresholdMs: number = 15 * 60 * 1000,
): AgentSessionState {
  if (session.state !== "active" && session.state !== "pending") {
    return session.state;
  }
  const hb = Date.parse(session.lastHeartbeatAt);
  if (Number.isFinite(hb) && nowMs - hb > staleThresholdMs) {
    return "stale";
  }
  return session.state;
}

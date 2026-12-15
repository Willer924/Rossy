import type { FileConflictAdvisory, WorktreeSnapshot } from "./types.ts";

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

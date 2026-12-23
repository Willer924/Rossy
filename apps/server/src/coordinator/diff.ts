export interface UnifiedDiffResult {
  hasChanges: boolean;
  whitespaceOnly: boolean;
  addedLines: number;
  removedLines: number;
  truncated: boolean;
  diffText: string;
}

interface DiffOp {
  type: "equal" | "add" | "remove";
  line: string;
  oldNum: number;
  newNum: number;
}

const MAX_LCS_CELLS = 400_000;

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized) return [];
  return normalized.split("\n");
}

function computeLineOps(oldLines: string[], newLines: string[]): DiffOp[] {
  // Trim common prefix and suffix first to keep LCS matrix small and fast.
  let prefixLen = 0;
  while (
    prefixLen < oldLines.length &&
    prefixLen < newLines.length &&
    oldLines[prefixLen] === newLines[prefixLen]
  ) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < oldLines.length - prefixLen &&
    suffixLen < newLines.length - prefixLen &&
    oldLines[oldLines.length - 1 - suffixLen] === newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefixLen; i++) {
    ops.push({ type: "equal", line: oldLines[i]!, oldNum: i + 1, newNum: i + 1 });
  }

  const midOld = oldLines.slice(prefixLen, oldLines.length - suffixLen);
  const midNew = newLines.slice(prefixLen, newLines.length - suffixLen);

  const m = midOld.length;
  const n = midNew.length;

  if (m === 0 && n === 0) {
    // identical
  } else if (m === 0) {
    for (let j = 0; j < n; j++) {
      ops.push({ type: "add", line: midNew[j]!, oldNum: prefixLen, newNum: prefixLen + j + 1 });
    }
  } else if (n === 0) {
    for (let i = 0; i < m; i++) {
      ops.push({ type: "remove", line: midOld[i]!, oldNum: prefixLen + i + 1, newNum: prefixLen });
    }
  } else if (m * n <= MAX_LCS_CELLS) {
    // Classic DP LCS on middle window
    const width = n + 1;
    const dp = new Uint32Array((m + 1) * width);
    for (let i = m - 1; i >= 0; i--) {
      const rowOffset = i * width;
      const nextRowOffset = (i + 1) * width;
      for (let j = n - 1; j >= 0; j--) {
        if (midOld[i] === midNew[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
        } else {
          const down = dp[nextRowOffset + j]!;
          const right = dp[rowOffset + j + 1]!;
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        ops.push({
          type: "equal",
          line: midOld[i]!,
          oldNum: prefixLen + i + 1,
          newNum: prefixLen + j + 1,
        });
        i++;
        j++;
      } else if (dp[(i + 1) * width + j]! >= dp[i * width + (j + 1)]!) {
        ops.push({
          type: "remove",
          line: midOld[i]!,
          oldNum: prefixLen + i + 1,
          newNum: prefixLen + j,
        });
        i++;
      } else {
        ops.push({
          type: "add",
          line: midNew[j]!,
          oldNum: prefixLen + i,
          newNum: prefixLen + j + 1,
        });
        j++;
      }
    }
    while (i < m) {
      ops.push({
        type: "remove",
        line: midOld[i]!,
        oldNum: prefixLen + i + 1,
        newNum: prefixLen + j,
      });
      i++;
    }
    while (j < n) {
      ops.push({
        type: "add",
        line: midNew[j]!,
        oldNum: prefixLen + i,
        newNum: prefixLen + j + 1,
      });
      j++;
    }
  } else {
    // Fallback for huge documents: greedy set-based diff to remain O(m+n)
    const newSet = new Set(midNew);
    const oldSet = new Set(midOld);
    for (let i = 0; i < m; i++) {
      const line = midOld[i]!;
      ops.push({
        type: newSet.has(line) ? "equal" : "remove",
        line,
        oldNum: prefixLen + i + 1,
        newNum: prefixLen + i + 1,
      });
    }
    for (let j = 0; j < n; j++) {
      const line = midNew[j]!;
      if (!oldSet.has(line)) {
        ops.push({
          type: "add",
          line,
          oldNum: prefixLen + m,
          newNum: prefixLen + j + 1,
        });
      }
    }
  }

  for (let k = 0; k < suffixLen; k++) {
    const oldIdx = oldLines.length - suffixLen + k;
    const newIdx = newLines.length - suffixLen + k;
    ops.push({
      type: "equal",
      line: oldLines[oldIdx]!,
      oldNum: oldIdx + 1,
      newNum: newIdx + 1,
    });
  }

  return ops;
}

/**
 * Computes a compact unified diff with context hunks between two artifact text versions.
 * Zero third-party dependencies; safe for large inputs via hard char truncation.
 */
export function computeUnifiedTextDiff(
  oldText: string,
  newText: string,
  options: { contextLines?: number; maxChars?: number } = {},
): UnifiedDiffResult {
  const contextLines = Math.max(0, Math.min(6, options.contextLines ?? 2));
  const maxChars = Math.max(400, options.maxChars ?? 4200);

  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  const ops = computeLineOps(oldLines, newLines);

  let addedLines = 0;
  let removedLines = 0;
  const changedIndexes: number[] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op.type === "add") {
      addedLines++;
      changedIndexes.push(i);
    } else if (op.type === "remove") {
      removedLines++;
      changedIndexes.push(i);
    }
  }

  if (changedIndexes.length === 0) {
    return {
      hasChanges: false,
      whitespaceOnly: false,
      addedLines: 0,
      removedLines: 0,
      truncated: false,
      diffText: "",
    };
  }

  const normOld = oldText.replace(/\s+/g, "");
  const normNew = newText.replace(/\s+/g, "");
  const whitespaceOnly = normOld === normNew;

  // Group changed indexes into hunks with +/- contextLines
  const hunks: Array<{ start: number; end: number }> = [];
  for (const idx of changedIndexes) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const prev = hunks[hunks.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
    } else {
      hunks.push({ start, end });
    }
  }

  const outLines: string[] = [];
  for (const hunk of hunks) {
    const first = ops[hunk.start]!;
    const last = ops[hunk.end]!;
    outLines.push(`@@ -L${first.oldNum}..${last.oldNum} +L${first.newNum}..${last.newNum} @@`);
    for (let i = hunk.start; i <= hunk.end; i++) {
      const op = ops[i]!;
      const prefix = op.type === "add" ? "+" : op.type === "remove" ? "-" : " ";
      outLines.push(`${prefix}${op.line}`);
    }
  }

  let diffText = outLines.join("\n");
  let truncated = false;
  if (diffText.length > maxChars) {
    const headLen = Math.floor(maxChars * 0.7);
    const tailLen = maxChars - headLen - 48;
    diffText = `${diffText.slice(0, headLen)}\n... [diff truncated for context budget] ...\n${diffText.slice(-Math.max(0, tailLen))}`;
    truncated = true;
  }

  return {
    hasChanges: true,
    whitespaceOnly,
    addedLines,
    removedLines,
    truncated,
    diffText,
  };
}

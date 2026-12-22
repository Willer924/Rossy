export interface DiffLine {
  kind: "equal" | "add" | "remove";
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface LineDiffResult {
  lines: DiffLine[];
  added: number;
  removed: number;
  unchanged: number;
}

/**
 * Pure zero-dependency line-by-line LCS diff for handoff document revision comparison (v1 -> v2).
 * Caps matrix work on very large files by falling back to linear prefix/suffix diffing so the UI
 * never freezes on huge documents.
 */
export function computeLineDiff(oldText: string, newText: string): LineDiffResult {
  const a = oldText.replace(/\r\n/g, "\n").split("\n");
  const b = newText.replace(/\r\n/g, "\n").split("\n");

  // Trim shared prefix and suffix to keep DP matrix tiny even on long documents.
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  const lines: DiffLine[] = [];
  let added = 0;
  let removed = 0;
  let unchanged = 0;

  for (let i = 0; i < prefix; i += 1) {
    lines.push({ kind: "equal", oldLine: i + 1, newLine: i + 1, text: a[i] ?? "" });
    unchanged += 1;
  }

  const m = midA.length;
  const n = midB.length;

  if (m === 0 && n === 0) {
    // identical
  } else if (m * n > 250_000) {
    // Safety fallback for massive documents: emit removed block then added block
    for (let i = 0; i < m; i += 1) {
      lines.push({ kind: "remove", oldLine: prefix + i + 1, text: midA[i] ?? "" });
      removed += 1;
    }
    for (let j = 0; j < n; j += 1) {
      lines.push({ kind: "add", newLine: prefix + j + 1, text: midB[j] ?? "" });
      added += 1;
    }
  } else {
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      const row = dp[i]!;
      const nextRow = dp[i + 1]!;
      const ai = midA[i];
      for (let j = n - 1; j >= 0; j -= 1) {
        if (ai === midB[j]) {
          row[j] = nextRow[j + 1]! + 1;
        } else {
          row[j] = Math.max(nextRow[j]!, row[j + 1]!);
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        lines.push({
          kind: "equal",
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midA[i] ?? "",
        });
        unchanged += 1;
        i += 1;
        j += 1;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        lines.push({ kind: "remove", oldLine: prefix + i + 1, text: midA[i] ?? "" });
        removed += 1;
        i += 1;
      } else {
        lines.push({ kind: "add", newLine: prefix + j + 1, text: midB[j] ?? "" });
        added += 1;
        j += 1;
      }
    }
    while (i < m) {
      lines.push({ kind: "remove", oldLine: prefix + i + 1, text: midA[i] ?? "" });
      removed += 1;
      i += 1;
    }
    while (j < n) {
      lines.push({ kind: "add", newLine: prefix + j + 1, text: midB[j] ?? "" });
      added += 1;
      j += 1;
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    const oldIdx = a.length - suffix + s;
    const newIdx = b.length - suffix + s;
    lines.push({
      kind: "equal",
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
      text: a[oldIdx] ?? "",
    });
    unchanged += 1;
  }

  return { lines, added, removed, unchanged };
}

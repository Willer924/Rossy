#!/usr/bin/env node
// UI token guard for apps/desktop/src (see DESIGN.md §6).
// Fails when source code reintroduces the patterns the redesign removed:
//   - hard-coded hex colours in Tailwind classes:   bg-[#...], text-[#...]/40, ...
//   - sub-12px arbitrary font sizes:                 text-[9px], text-[10.5px], text-[11px]
//   - left accent bars:                              border-l-[3px], border-l-[#...]
//   - uppercase eyebrow labels:                      uppercase
// Usage: node scripts/check-ui-tokens.mjs   (or: npm run lint:ui)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const srcRoot = join(repoRoot, "apps", "desktop", "src");

const RULES = [
  { id: "hex-in-class", re: /\[#[0-9a-fA-F]{3,8}\]/g, hint: "use a semantic token (bg-paper, text-ink, border-rule, ...)" },
  { id: "tiny-font", re: /text-\[(?:[0-9]|1[01])(?:\.\d+)?px\]/g, hint: "use text-caption (12px) or larger" },
  { id: "left-bar", re: /border-l-\[/g, hint: "no left accent bars; outline the whole object or say the state in words" },
  { id: "uppercase", re: /(?<![\w.-])uppercase(?![\w-])/g, hint: "no uppercase eyebrow labels" },
  { id: "corner-quotes", re: /[「」]/g, hint: "avoid corner quotes in crisp Simplified Chinese UI copy; use spacing or standard quotes" },
  { id: "heavy-brackets", re: /[【】]/g, hint: "avoid heavy bracket prefixes in UI copy; use concise labels or colons" },
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|jsx?|css)$/.test(name)) out.push(p);
  }
  return out;
}

const violations = [];
for (const file of walk(srcRoot)) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(line))) {
        violations.push({ file: relative(repoRoot, file), line: i + 1, rule, match: m[0] });
      }
    }
  });
}

if (violations.length > 0) {
  for (const v of violations) {
    console.error(`${v.file}:${v.line}  ${v.rule.id}  "${v.match}"  -> ${v.rule.hint}`);
  }
  console.error(`\ncheck-ui-tokens: ${violations.length} violation(s).`);
  process.exit(1);
}
console.log("check-ui-tokens: ok (tokens, typography, and crisp copy guards passed)");

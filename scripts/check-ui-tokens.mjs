#!/usr/bin/env node
// UI token & anti-slop guard for apps/desktop/src (see DESIGN.md §6).
// Fails when source code reintroduces forbidden patterns or undefined Tailwind tokens:
//   - hard-coded hex colours in Tailwind classes:   bg-[#...], text-[#...]/40, ...
//   - sub-12px arbitrary font sizes:                 text-[9px], text-[10.5px], text-[11px]
//   - decorative edge accent bars (all 4 sides):     border-[tlrb]-2/4/8/[...], top/bottom-0 h-0.5/1, left/right-0 w-0.5/1
//   - uppercase eyebrow labels:                      uppercase
//   - cliché AI Sparkles icon:                       Sparkles import / <Sparkles />
//   - undefined / dead Tailwind tokens:              bg-ok, text-warn, bg-danger-soft,
//                                                    rounded-input, rounded-panel, shadow-xs, ...
// Usage: node scripts/check-ui-tokens.mjs   (or: npm run lint:ui)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const srcRoot = join(repoRoot, "apps", "desktop", "src");
const themeCssPath = join(srcRoot, "index.css");

/** Parse valid custom @theme tokens directly from apps/desktop/src/index.css. */
function parseThemeTokens(cssText) {
  const colors = new Set();
  const radii = new Set();
  const shadows = new Set();
  const texts = new Set();

  const themeMatch = cssText.match(/@theme(?:\s+static)?\s*\{([\s\S]*?)\n\}/);
  const block = themeMatch ? themeMatch[1] : cssText;

  for (const m of block.matchAll(/--color-([a-z0-9-]+)\s*:/g)) colors.add(m[1]);
  for (const m of block.matchAll(/--radius-([a-z0-9-]+)\s*:/g)) radii.add(m[1]);
  for (const m of block.matchAll(/--shadow-([a-z0-9-]+)\s*:/g)) shadows.add(m[1]);
  for (const m of block.matchAll(/--text-([a-z0-9-]+)\s*:/g)) {
    if (!m[1].endsWith("--line-height")) texts.add(m[1]);
  }
  return { colors, radii, shadows, texts };
}

const THEME = parseThemeTokens(readFileSync(themeCssPath, "utf8"));

const STANDARD_COLORS = new Set(["transparent", "current", "inherit", "white", "black"]);
const STANDARD_BG = new Set([
  ...STANDARD_COLORS,
  "none",
  "clip-text",
  "clip-border",
  "clip-padding",
  "clip-content",
  "cover",
  "contain",
  "auto",
  "center",
  "top",
  "bottom",
  "left",
  "right",
  "repeat",
  "no-repeat",
  "fixed",
  "local",
  "scroll",
]);
const STANDARD_TEXT = new Set([
  ...STANDARD_COLORS,
  "left",
  "center",
  "right",
  "justify",
  "start",
  "end",
  "wrap",
  "nowrap",
  "balance",
  "pretty",
  "ellipsis",
  "clip",
  "xs",
  "sm",
  "base",
  "lg",
  "xl",
  "2xl",
  "3xl",
  "4xl",
]);
const STANDARD_BORDER = new Set([
  ...STANDARD_COLORS,
  "0",
  "1",
  "2",
  "4",
  "8",
  "t",
  "r",
  "b",
  "l",
  "x",
  "y",
  "s",
  "e",
  "solid",
  "dashed",
  "dotted",
  "double",
  "hidden",
  "none",
  "collapse",
  "separate",
]);
const STANDARD_RING = new Set([
  ...STANDARD_COLORS,
  "0",
  "1",
  "2",
  "4",
  "8",
  "inset",
]);
const STANDARD_ROUNDED = new Set([
  "none",
  "full",
  "sm",
  "md",
  "lg",
  "xl",
  "2xl",
  "3xl",
]);
const STANDARD_SHADOW = new Set(["none", "inner"]);
const DIRECTIONAL_SIDE_RE = /^(?:t|r|b|l|x|y|s|e|tl|tr|bl|br|ss|se|es|ee)-(.+)$/;

const CORNER_QUOTE = /[\u300c\u300d]|\\u(?:300[cd]|\{300[cd]\})|&#(?:x0*300[cd]|0*1230[01]);/i;
const RULES = [
  { id: "hex-in-class", re: /\[#[0-9a-fA-F]{3,8}\]/g, hint: "use a semantic token (bg-paper, text-ink, border-rule, ...)" },
  { id: "tiny-font", re: /text-\[(?:[0-9]|1[01])(?:\.\d+)?px\]/g, hint: "use text-caption (12px) or larger" },
  {
    id: "edge-accent-bar",
    re: /border-[tlrb]-(?:\[|2\b|4\b|8\b)|(?:(?:left|right)-0[^"\n]*\bw-(?:0\.5|1|\[[2-8]px\])\b|\bw-(?:0\.5|1|\[[2-8]px\])[^"\n]*(?:left|right)-0\b)|(?:(?:top|bottom)-0[^"\n]*\bh-(?:0\.5|1|\[[2-8]px\])\b|\bh-(?:0\.5|1|\[[2-8]px\])[^"\n]*(?:top|bottom)-0\b)|(?:before|after):(?:left|right)-[^"\n]*(?:before|after):w-(?:0\.5|1|\[[2-8]px\])\b|(?:before|after):(?:top|bottom)-[^"\n]*(?:before|after):h-(?:0\.5|1|\[[2-8]px\])\b/g,
    hint: "no decorative edge accent bars or capsules on any side (top/bottom/left/right) of cards, boxes, tabs, or buttons; use tonal surface fill, font weight, or full hairline outline",
  },
  { id: "uppercase", re: /(?<![\w.-])uppercase(?![\w-])/g, hint: "no uppercase eyebrow labels" },
  { id: "corner-quotes", re: new RegExp(CORNER_QUOTE.source, "gi"), hint: "avoid corner quotes in crisp Simplified Chinese UI copy; use spacing or standard quotes" },
  { id: "heavy-brackets", re: /[【】]/g, hint: "avoid heavy bracket prefixes in UI copy; use concise labels or colons" },
];

const SPARKLES_RE = /\bSparkles\b/g;

// Known dead/hallucinated Tailwind tokens previously leaked by AI PRs.
const DEAD_TOKEN_RE =
  /(?<![A-Za-z0-9_-])(?:[a-z0-9-]+:)*(?:(?:bg|text|border|ring|fill|stroke)-(?:ok|warn|danger)(?:-soft)?|rounded-(?:input|panel)|shadow-xs)(?:\/\d+)?(?![A-Za-z0-9_-])/g;

// Validate custom Tailwind utility classes inside JSX/TS string & template segments.
const CLASS_TOKEN_RE =
  /(?<![A-Za-z0-9_-])(?:(?:hover|focus|focus-visible|focus-within|active|disabled|group-hover|group-focus-visible|peer-hover|dark|sm|md|lg|xl|2xl|placeholder|first|last|odd|even|aria-[a-z-]+|data-\[[^\]]+\]):)*!?(bg|text|border|ring|rounded|shadow)-([a-z0-9-]+)(?:\/\d+)?(?![A-Za-z0-9_-])/g;

function isValidUtilityToken(prefix, value) {
  if (prefix === "bg") {
    return THEME.colors.has(value) || STANDARD_BG.has(value) || value.startsWith("gradient-") || value.startsWith("linear-");
  }
  if (prefix === "text") {
    return THEME.colors.has(value) || THEME.texts.has(value) || STANDARD_TEXT.has(value);
  }
  if (prefix === "border") {
    if (THEME.colors.has(value) || STANDARD_BORDER.has(value)) return true;
    const dir = value.match(DIRECTIONAL_SIDE_RE);
    if (dir) {
      const rest = dir[1];
      return THEME.colors.has(rest) || STANDARD_BORDER.has(rest);
    }
    return false;
  }
  if (prefix === "ring") {
    if (THEME.colors.has(value) || STANDARD_RING.has(value)) return true;
    if (value.startsWith("offset-")) {
      const rest = value.slice("offset-".length);
      return THEME.colors.has(rest) || STANDARD_COLORS.has(rest) || /^(?:0|1|2|4|8)$/.test(rest);
    }
    return false;
  }
  if (prefix === "rounded") {
    if (THEME.radii.has(value) || STANDARD_ROUNDED.has(value)) return true;
    const dir = value.match(DIRECTIONAL_SIDE_RE);
    if (dir) {
      const rest = dir[1];
      return THEME.radii.has(rest) || STANDARD_ROUNDED.has(rest);
    }
    return false;
  }
  if (prefix === "shadow") {
    return THEME.shadows.has(value) || STANDARD_SHADOW.has(value);
  }
  return true;
}

/** Extract double-quoted, single-quoted, and backtick string segments on a line. */
function extractStringSegments(line) {
  const segments = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|`([^`\\]*(?:\\.[^`\\]*)*)`/g;
  let m;
  while ((m = re.exec(line))) {
    const raw = m[1] ?? m[2] ?? m[3] ?? "";
    // Strip ${...} JS expressions inside template strings before scanning tokens.
    segments.push(raw.replace(/\$\{[^}]*\}/g, " "));
  }
  return segments;
}

function walk(dir, out = [], files = /\.(tsx?|jsx?|css)$/) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out, files);
    else if (files.test(name)) out.push(p);
  }
  return out;
}

const violations = [];
// Copy also reaches the UI through notifications, generated summaries and bundled agents.
const copyRoots = [
  "apps/server/src", "apps/desktop/src-tauri/src", "apps/desktop/src-tauri/resources",
  "packages/protocol/src", "packages/mcp-server/src", "packages/skill", "packages/plugins", "connectors",
];
const copyFiles = [
  "apps/desktop/index.html", "README.md", "DESIGN.md", "deploy/DEPLOY.md", "start-rossy.command",
  // Local design explorations and privately held HTML demos under docs/ are not shipped.
  ...readdirSync(join(repoRoot, "docs")).filter(name => name.endsWith(".md")).map(name => join("docs", name)),
].map(name => join(repoRoot, name));
for (const dir of copyRoots) {
  walk(join(repoRoot, dir), copyFiles, /\.(?:[cm]?[jt]sx?|rs|md|example|html|json)$/);
}
for (const file of copyFiles) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    const found = CORNER_QUOTE.exec(line);
    if (found) violations.push({ file: relative(repoRoot, file), line: i + 1,
      id: "corner-quotes", match: found[0], hint: "use standard quotes or spacing in product copy" });
  });
}
for (const file of walk(srcRoot)) {
  const rel = relative(repoRoot, file);
  const isCodeFile = /\.(tsx?|jsx?)$/.test(file);
  const lines = readFileSync(file, "utf8").split("\n");

  lines.forEach((line, i) => {
    const lineNo = i + 1;
    const trimmed = line.trim();
    const isCommentLine = trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*");

    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(line))) {
        violations.push({ file: rel, line: lineNo, id: rule.id, match: m[0], hint: rule.hint });
      }
    }

    if (isCodeFile && !isCommentLine) {
      SPARKLES_RE.lastIndex = 0;
      let sm;
      while ((sm = SPARKLES_RE.exec(line))) {
        violations.push({
          file: rel,
          line: lineNo,
          id: "ban-sparkles",
          match: sm[0],
          hint: "Sparkles icon is banned (AI cliché); use Compass, Layers, Cpu, GitBranch, ShieldCheck, or AgentBrandIcon",
        });
      }

      DEAD_TOKEN_RE.lastIndex = 0;
      let dm;
      while ((dm = DEAD_TOKEN_RE.exec(line))) {
        violations.push({
          file: rel,
          line: lineNo,
          id: "dead-token",
          match: dm[0],
          hint: "dead Tailwind token; use done/wait/collide, rounded-btn/card/modal, or border-rule",
        });
      }

      // Allowlist-check Tailwind utility classes in JSX/TSX string literals.
      if (/\.(tsx|jsx)$/.test(file)) {
        for (const seg of extractStringSegments(line)) {
          // Skip URLs, file paths, or plain non-class identifiers containing slashes/dots.
          if (seg.includes("://") || seg.startsWith("/") || seg.startsWith("./")) continue;
          CLASS_TOKEN_RE.lastIndex = 0;
          let cm;
          while ((cm = CLASS_TOKEN_RE.exec(seg))) {
            const [, prefix, val] = cm;
            // Ignore CSS property strings like "border-color" or "text-align" in non-class text.
            if (
              (prefix === "border" && (val === "color" || val === "width" || val === "radius" || val === "style")) ||
              (prefix === "text" && (val === "align" || val === "decoration" || val === "transform" || val === "overflow")) ||
              (prefix === "bg" && val === "color")
            ) {
              continue;
            }
            if (!isValidUtilityToken(prefix, val)) {
              violations.push({
                file: rel,
                line: lineNo,
                id: "undefined-theme-token",
                match: cm[0],
                hint: `"${prefix}-${val}" is not declared in apps/desktop/src/index.css @theme`,
              });
            }
          }
        }
      }
    }
  });
}

if (violations.length > 0) {
  for (const v of violations) {
    console.error(`${v.file}:${v.line}  ${v.id}  "${v.match}"  -> ${v.hint}`);
  }
  console.error(`\ncheck-ui-tokens: ${violations.length} violation(s).`);
  process.exit(1);
}
console.log(
  `check-ui-tokens: ok (${THEME.colors.size} color, ${THEME.radii.size} radius, ${THEME.shadows.size} shadow, ${THEME.texts.size} text tokens verified)`,
);

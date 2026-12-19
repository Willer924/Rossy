import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const repoRoot = resolve(pkgRoot, "../..");
const outFile = resolve(pkgRoot, "dist/rossy-mcp.mjs");
const hookOutFile = resolve(pkgRoot, "dist/rossy-hook.mjs");
const tauriResDir = resolve(repoRoot, "apps/desktop/src-tauri/resources");
const skillSrc = resolve(repoRoot, "packages/skill/rossy-collab/SKILL.md");

mkdirSync(dirname(outFile), { recursive: true });
mkdirSync(tauriResDir, { recursive: true });

await build({
  entryPoints: [resolve(pkgRoot, "src/index.ts")],
  outfile: outFile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  minify: false,
  legalComments: "none",
});

await build({
  entryPoints: [resolve(pkgRoot, "src/hook.ts")],
  outfile: hookOutFile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  minify: false,
  legalComments: "none",
});

chmodSync(outFile, 0o755);
chmodSync(hookOutFile, 0o755);
copyFileSync(outFile, resolve(tauriResDir, "rossy-mcp.mjs"));
chmodSync(resolve(tauriResDir, "rossy-mcp.mjs"), 0o755);
copyFileSync(hookOutFile, resolve(tauriResDir, "rossy-hook.mjs"));
chmodSync(resolve(tauriResDir, "rossy-hook.mjs"), 0o755);
copyFileSync(skillSrc, resolve(tauriResDir, "SKILL.md"));

console.log(`[rossy-mcp] Bundled standalone zero-dependency CLI -> ${outFile}`);
console.log(`[rossy-hook] Bundled standalone zero-dependency Hook -> ${hookOutFile}`);
console.log(`[rossy-mcp] Synced desktop bundle resources -> ${tauriResDir}`);

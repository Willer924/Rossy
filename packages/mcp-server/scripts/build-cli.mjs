import { chmodSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const repoRoot = resolve(pkgRoot, "../..");
const outFile = resolve(pkgRoot, "dist/rossy-mcp.mjs");
const hookOutFile = resolve(pkgRoot, "dist/rossy-hook.mjs");
const installerOutFile = resolve(pkgRoot, "dist/install-rossy-plugin.mjs");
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

// The public installer is downloaded without node_modules. Ship the parser
// and its redistribution notice in the same file as the installer.
const tomlDir = dirname(fileURLToPath(import.meta.resolve("smol-toml")));
const license = readFileSync(resolve(tomlDir, "../LICENSE"), "utf8");
await build({
  entryPoints: [resolve(repoRoot, "packages/plugins/install-rossy-plugin.mjs")],
  outfile: installerOutFile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  legalComments: "none",
  banner: { js: "/* smol-toml (BSD-3-Clause)\n" + license + "\n*/" },
});
chmodSync(installerOutFile, 0o755);
chmodSync(outFile, 0o755);
chmodSync(hookOutFile, 0o755);
copyFileSync(outFile, resolve(tauriResDir, "rossy-mcp.mjs"));
chmodSync(resolve(tauriResDir, "rossy-mcp.mjs"), 0o755);
copyFileSync(hookOutFile, resolve(tauriResDir, "rossy-hook.mjs"));
chmodSync(resolve(tauriResDir, "rossy-hook.mjs"), 0o755);
copyFileSync(skillSrc, resolve(tauriResDir, "SKILL.md"));

console.log(`[rossy-mcp] Bundled standalone zero-dependency CLI -> ${outFile}`);
console.log(`[rossy-hook] Bundled standalone zero-dependency Hook -> ${hookOutFile}`);
console.log(`[rossy-plugin] Bundled standalone installer -> ${installerOutFile}`);
console.log(`[rossy-mcp] Synced desktop bundle resources -> ${tauriResDir}`);

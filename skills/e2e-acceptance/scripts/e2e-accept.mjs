#!/usr/bin/env node
/**
 * Portable launcher for @lumenopen/e2e-acceptance.
 *
 * Works in both repo/symlink installs and standalone copies (e.g. `npx skills add`
 * or ClawHub, where only `skills/e2e-acceptance/` is copied without `src/`):
 *   1. Local repo checkout (`../../../src/cli.mjs`) when present.
 *   2. Global/PATH `e2e-accept` binary (skipping self to avoid recursion).
 *   3. `npx -y @lumenopen/e2e-acceptance` (zero-install fallback).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { platform } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const selfFile = realpathSync(fileURLToPath(import.meta.url));
const localCli = resolve(dirname(selfFile), "../../../src/cli.mjs");

// 1. In-repo / symlinked development install
if (existsSync(localCli)) {
  const { runCli } = await import(pathToFileURL(localCli).href);
  await runCli(args);
  process.exit(process.exitCode ?? 0);
}

// 2. Installed `e2e-accept` binary on PATH (guard against self-recursion)
function findOnPath(binName) {
  const finder = platform() === "win32" ? "where" : "which";
  try {
    const out = execFileSync(finder, [binName], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const rawLine of out.split(/\r?\n/)) {
      const candidate = rawLine.trim();
      if (!candidate || !existsSync(candidate)) continue;
      try {
        if (realpathSync(candidate) === selfFile) continue;
      } catch {
        // Keep candidate if realpath cannot be inspected
      }
      return candidate;
    }
  } catch {
    // Not on PATH
  }
  return null;
}

const pathBin = findOnPath("e2e-accept");
if (pathBin) {
  const res = spawnSync(pathBin, args, { stdio: "inherit" });
  if (res.error) throw res.error;
  process.exit(res.status ?? 1);
}

// 3. Standalone skill copy fallback via npm/npx
const npxBin = platform() === "win32" ? "npx.cmd" : "npx";
const res = spawnSync(npxBin, ["-y", "@lumenopen/e2e-acceptance", ...args], {
  stdio: "inherit",
});
if (res.error) {
  console.error(
    `Failed to invoke @lumenopen/e2e-acceptance via ${npxBin}: ${res.error.message}\n` +
      `Install globally with: npm install -g @lumenopen/e2e-acceptance`,
  );
  process.exit(1);
}
process.exit(res.status ?? 1);

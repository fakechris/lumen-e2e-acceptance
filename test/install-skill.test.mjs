import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/e2e-accept.mjs", import.meta.url));
const name = "e2e-acceptance";

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), "install skill "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  function run(...args) {
    return spawnSync(process.execPath, [cli, "install-skill", ...args], {
      encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home },
    });
  }
  function install(...args) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return JSON.parse(result.stdout);
  }
  return { home, run, install };
}

test("preview never writes, fresh install links the bundled skill and repeats are no-ops", t => {
  const { home, install } = sandbox(t);
  const target = join(home, ".agents/skills", name);
  assert.equal(install("--dry-run").results[0].action, "link");
  assert.ok(!existsSync(join(home, ".agents")));
  const { source } = install();
  assert.equal(realpathSync(target), source);
  assert.ok(existsSync(join(target, "SKILL.md")));
  assert.equal(install().results[0].action, "unchanged");
  assert.ok(!existsSync(join(home, ".skill-backups")));
});

test("shared agent roots are deduplicated and old contents survive outside discovery", t => {
  const { home, install } = sandbox(t);
  const root = join(home, ".skills");
  const target = join(root, name);
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "custom"), "saved");
  for (const agent of [".codex", ".agents", ".claude"]) {
    mkdirSync(join(home, agent));
    symlinkSync(root, join(home, agent, "skills"), "dir");
  }
  mkdirSync(join(home, ".cursor/skills"), { recursive: true });
  assert.equal(install("--dry-run").results.length, 2);
  assert.ok(!existsSync(join(home, ".skill-backups")));
  const { results, source } = install();
  assert.equal(results.length, 2);
  const backup = results.find(r => r.action === "replace").backup;
  assert.equal(readFileSync(join(backup, "custom"), "utf8"), "saved");
  assert.equal(realpathSync(join(home, ".claude/skills", name)), source);
  assert.equal(realpathSync(join(home, ".cursor/skills", name)), source);
});

test("explicit directory limits scope and preserves even a dangling relative link", t => {
  const { home, install } = sandbox(t);
  const dir = join(home, "custom skills");
  mkdirSync(dir);
  mkdirSync(join(home, ".skills"));
  symlinkSync("../missing", join(dir, name), "dir");
  const { results, source } = install("--dir", dir);
  assert.equal(readlinkSync(results[0].backup), "../missing");
  assert.equal(realpathSync(join(dir, name)), source);
  assert.ok(!existsSync(join(home, ".skills", name)));
});

test("invalid flags and unexpected files fail without replacing anything", t => {
  const { home, run } = sandbox(t);
  for (const args of [["--dryrun"], ["--dir"], ["--dir="], ["--dry-run=false"]]) {
    assert.equal(run(...args).status, 1);
  }
  assert.ok(!existsSync(join(home, ".agents")));
  const path = join(home, name);
  writeFileSync(path, "keep");
  assert.equal(run("--dir", home).status, 1);
  assert.equal(readFileSync(path, "utf8"), "keep");
});

test("a backup failure leaves the old directory intact and reports the failed target", t => {
  const { home, run } = sandbox(t);
  const target = join(home, ".skills", name);
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "custom"), "keep");
  writeFileSync(join(home, ".skill-backups"), "occupied");
  const result = run();
  assert.equal(result.status, 1);
  assert.ok(JSON.parse(result.stdout).results[0].error);
  assert.equal(readFileSync(join(target, "custom"), "utf8"), "keep");
});

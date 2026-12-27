import {
  lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync,
  renameSync, statSync, symlinkSync, unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const name = "e2e-acceptance";
const bundled = fileURLToPath(new URL("../skills/e2e-acceptance", import.meta.url));
const roots = [".skills", ".agents/skills", ".codex/skills", ".claude/skills", ".cursor/skills", ".openclaw/skills"];
const entry = path => lstatSync(path, { throwIfNoEntry: false });

function plan(root, source) {
  const target = join(root, name);
  const current = entry(target);
  if (current?.isSymbolicLink()) {
    if (statSync(target, { throwIfNoEntry: false }) && realpathSync(target) === source) {
      return { target, action: "unchanged" };
    }
    return { target, action: "replace", previousLink: readlinkSync(target) };
  }
  if (current && !current.isDirectory()) throw new Error(`Unexpected file at ${target}`);
  if (target === source || source.startsWith(target + sep) || target.startsWith(source + sep)) {
    throw new Error(`Skill destination overlaps the package: ${target}`);
  }
  return { target, action: current ? "replace" : "link" };
}

function apply(item, source) {
  if (item.action === "unchanged") return;
  const { target } = item;
  if (item.action === "replace") {
    const base = join(homedir(), ".skill-backups");
    mkdirSync(base, { recursive: true, mode: 0o700 });
    const backup = join(mkdtempSync(join(base, name + "-")), name);
    renameSync(target, backup);
    item.backup = backup;
  }
  let linked = false;
  try {
    symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir");
    linked = true;
    if (realpathSync(target) !== source) throw new Error(`Link verification failed: ${target}`);
  } catch (error) {
    if (linked) unlinkSync(target);
    if (item.backup && !entry(target)) {
      renameSync(item.backup, target);
      delete item.backup;
    }
    throw error;
  }
}

export function installSkill({ dir, dryRun = false } = {}) {
  const source = realpathSync(bundled);
  if (source.split(sep).includes("_npx")) {
    throw new Error("Run install-skill from a global npm installation, not the temporary npx cache.");
  }
  if (!statSync(join(source, "SKILL.md")).isFile()) throw new Error("Missing bundled SKILL.md");

  const paths = dir ? [resolve(dir)] : roots.map(root => join(homedir(), root)).filter(entry);
  if (!paths.length) paths.push(join(homedir(), ".agents/skills"));
  const unique = new Set(paths.map(path => {
    if (!entry(path)) {
      if (dryRun) return path;
      mkdirSync(path, { recursive: true });
    }
    if (!statSync(path).isDirectory()) throw new Error(`Expected a skills directory: ${path}`);
    return realpathSync(path);
  }));
  const results = [...unique].map(root => plan(root, source));
  if (!dryRun) {
    for (const item of results) {
      try {
        apply(item, source);
      } catch (error) {
        item.error = error.message;
      }
    }
  }
  return { source, dryRun, results };
}

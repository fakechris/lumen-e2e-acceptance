/**
 * Artifact Persistence & Archive Export (`archive.mjs`, v2.5).
 *
 * Separates ephemeral isolated app runtime (stays in `/tmp`) from durable E2E evidence
 * (default `~/.e2e-acceptance/artifacts/<repo>/<timestamp>-<short>/`).
 *
 * Provides:
 *   - `collectArchiveFiles(dir, { includeSegments, includeRawVideo })`
 *   - `saveRunArtifacts({ dir, to, zip, includeSegments, includeRawVideo })`
 *   - `createTempZipArchive(dir, opts)` (zero extra npm deps; uses `zip` or `python3` zipfile)
 *   - `revealFolderInOs(dir)` (macOS Finder `open`, Linux `xdg-open`, Windows `explorer`)
 */
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { findBinary } from "./browser.mjs";

const SKIP_DIRS_DEFAULT = new Set(["segments", "node_modules", ".git"]);
const SKIP_FILES_ALWAYS = new Set([".probe-cache.json", ".ff-badge.png", ".DS_Store"]);

function walkDir(root, rel = "", opts = {}, out = []) {
  const fullDir = rel ? join(root, rel) : root;
  if (!existsSync(fullDir)) return out;
  for (const name of readdirSync(fullDir)) {
    if (SKIP_FILES_ALWAYS.has(name)) continue;
    if (name.endsWith(".tmp") || name.endsWith(".concat.txt")) continue;
    const childRel = rel ? `${rel}/${name}` : name;
    const full = join(root, childRel);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (!opts.includeSegments && SKIP_DIRS_DEFAULT.has(name)) continue;
      if (name === "node_modules" || name === ".git") continue;
      walkDir(root, childRel, opts, out);
    } else if (st.isFile()) {
      if (
        !opts.includeRawVideo &&
        opts.hasPolished &&
        (childRel === "recording.mp4" || childRel === "recording.webm")
      ) {
        continue;
      }
      out.push({ rel: childRel, abs: full, size: st.size });
    }
  }
  return out;
}

export function collectArchiveFiles(
  dir,
  { includeSegments = false, includeRawVideo = false } = {},
) {
  const root = resolve(dir);
  if (!existsSync(root)) {
    throw new Error(`Artifact directory not found: ${root}`);
  }
  const hasPolished = existsSync(join(root, "polished.mp4"));
  const files = walkDir(root, "", { includeSegments, includeRawVideo, hasPolished });
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  const segmentsDir = join(root, "segments");
  return {
    root,
    files,
    fileCount: files.length,
    totalBytes,
    excludedSegments: !includeSegments && existsSync(segmentsDir),
  };
}

function buildZipFile(rootDir, relFiles, outZipPath) {
  mkdirSync(dirname(outZipPath), { recursive: true });
  if (existsSync(outZipPath)) rmSync(outZipPath, { force: true });

  const zipBin = findBinary("zip");
  if (zipBin) {
    // Write paths via stdin (-@) to avoid ARG_MAX limits on large screenshot/DOM suites
    execFileSync(zipBin, ["-q", outZipPath, "-@"], {
      cwd: rootDir,
      input: `${relFiles.join("\n")}\n`,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 180000,
    });
    return outZipPath;
  }

  const pyBin = findBinary("python3") || findBinary("python");
  if (pyBin) {
    const script = [
      "import sys, zipfile, os",
      "out, root = sys.argv[1], sys.argv[2]",
      "files = [l.strip() for l in sys.stdin if l.strip()]",
      "with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, allowZip64=True) as zf:",
      "    for rel in files:",
      "        full = os.path.join(root, rel)",
      "        if os.path.isfile(full):",
      "            zf.write(full, arcname=rel)",
    ].join("\n");
    execFileSync(pyBin, ["-c", script, outZipPath, rootDir], {
      input: `${relFiles.join("\n")}\n`,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 180000,
    });
    return outZipPath;
  }

  throw new Error("Neither `zip` nor `python3` was found to build a ZIP archive.");
}

export function saveRunArtifacts({
  dir,
  to = null,
  zip = false,
  includeSegments = false,
  includeRawVideo = false,
  defaultRoot = null,
}) {
  const inventory = collectArchiveFiles(dir, { includeSegments, includeRawVideo });
  if (inventory.fileCount === 0) {
    throw new Error(`No artifacts found in ${inventory.root}`);
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
  const slug = basename(inventory.root).replace(/[^a-zA-Z0-9._-]+/g, "-") || "acceptance";

  if (zip) {
    const targetZip = to
      ? resolve(String(to).endsWith(".zip") ? String(to) : `${String(to)}.zip`)
      : join(defaultRoot || dirname(inventory.root), `${slug}-${stamp}.zip`);
    buildZipFile(
      inventory.root,
      inventory.files.map((f) => f.rel),
      targetZip,
    );
    const zipBytes = statSync(targetZip).size;
    return {
      mode: "zip",
      sourceDir: inventory.root,
      outputPath: targetZip,
      fileCount: inventory.fileCount,
      totalBytes: inventory.totalBytes,
      archiveBytes: zipBytes,
      excludedSegments: inventory.excludedSegments,
    };
  }

  const targetDir = to
    ? resolve(String(to))
    : join(defaultRoot || dirname(inventory.root), `${slug}-${stamp}`);
  if (targetDir === inventory.root) {
    return {
      mode: "dir",
      sourceDir: inventory.root,
      outputPath: targetDir,
      fileCount: inventory.fileCount,
      totalBytes: inventory.totalBytes,
      excludedSegments: inventory.excludedSegments,
    };
  }
  mkdirSync(targetDir, { recursive: true });
  for (const f of inventory.files) {
    const dest = join(targetDir, f.rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(f.abs, dest);
  }
  return {
    mode: "dir",
    sourceDir: inventory.root,
    outputPath: targetDir,
    fileCount: inventory.fileCount,
    totalBytes: inventory.totalBytes,
    excludedSegments: inventory.excludedSegments,
  };
}

export function createTempZipArchive(dir, { includeSegments = false, includeRawVideo = false } = {}) {
  const tempDir = mkdtempSync(join(tmpdir(), "e2e-export-"));
  const zipPath = join(tempDir, `${basename(resolve(dir)) || "acceptance"}.zip`);
  const res = saveRunArtifacts({
    dir,
    to: zipPath,
    zip: true,
    includeSegments,
    includeRawVideo,
  });
  return {
    ...res,
    cleanup: () => {
      try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

export function revealFolderInOs(dir) {
  const target = resolve(dir);
  if (!existsSync(target)) {
    return { ok: false, reason: `Directory not found: ${target}` };
  }
  try {
    let cmd = null;
    let args = [];
    if (process.platform === "darwin") {
      cmd = "open";
      args = [target];
    } else if (process.platform === "win32") {
      cmd = "explorer";
      args = [target];
    } else {
      cmd = findBinary("xdg-open");
      args = [target];
    }
    if (!cmd) {
      return { ok: false, reason: "No OS file manager command available" };
    }
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.unref();
    return { ok: true, dir: target };
  } catch (err) {
    return { ok: false, reason: err?.message || String(err) };
  }
}

export { relative };

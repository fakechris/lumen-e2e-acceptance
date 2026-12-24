/**
 * Smart runtime binary & browser discovery for @lumenopen/e2e-acceptance.
 * Zero external binary wrappers — resolves playwright-core, Chromium/Chrome, ffmpeg, and ffprobe directly.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

export function findBinary(name) {
  const envKey = `E2E_${name.toUpperCase()}`;
  if (process.env[envKey] && existsSync(process.env[envKey])) {
    return process.env[envKey];
  }
  const cmd = platform() === "win32" ? "where" : "which";
  try {
    const out = execFileSync(cmd, [name], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    if (first && existsSync(first)) return first;
  } catch {
    // Fall back to common install locations
  }
  const common = [
    `/opt/homebrew/bin/${name}`,
    `/usr/local/bin/${name}`,
    `/usr/bin/${name}`,
  ];
  for (const candidate of common) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function findFfmpeg() {
  return findBinary("ffmpeg");
}

export function findFfprobe() {
  return findBinary("ffprobe");
}

export function hasFfmpegFilter(ffmpegPath, filterName) {
  if (!ffmpegPath) return false;
  try {
    const out = execFileSync(ffmpegPath, ["-hide_banner", "-filters"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    });
    const re = new RegExp(`\\s${filterName}\\s+`);
    return re.test(out);
  } catch {
    return false;
  }
}

export function probeVideoDurationMs(videoPath, ffprobePath = findFfprobe()) {
  if (!ffprobePath || !videoPath || !existsSync(videoPath)) return null;
  try {
    const out = execFileSync(
      ffprobePath,
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "csv=p=0",
        videoPath,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 },
    ).trim();
    const sec = Number.parseFloat(out);
    return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : null;
  } catch {
    return null;
  }
}

export function probeVideoInfo(videoPath, ffprobePath = findFfprobe()) {
  if (!ffprobePath || !videoPath || !existsSync(videoPath)) return null;
  try {
    const out = execFileSync(
      ffprobePath,
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,r_frame_rate,codec_name:format=duration,size",
        "-of",
        "json",
        videoPath,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 },
    );
    const parsed = JSON.parse(out);
    const stream = parsed.streams?.[0] || {};
    const format = parsed.format || {};
    let fps = 25;
    if (typeof stream.r_frame_rate === "string" && stream.r_frame_rate.includes("/")) {
      const [num, den] = stream.r_frame_rate.split("/").map(Number);
      if (num > 0 && den > 0) fps = Math.round((num / den) * 100) / 100;
    }
    const durationSec = Number.parseFloat(format.duration ?? "0");
    return {
      width: Number(stream.width) || 1280,
      height: Number(stream.height) || 720,
      codec: stream.codec_name || "unknown",
      fps: Number.isFinite(fps) && fps > 0 ? fps : 25,
      durationMs: Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec * 1000) : 0,
      sizeBytes: Number(format.size) || 0,
    };
  } catch {
    return null;
  }
}

function findMsPlaywrightChromium() {
  const home = homedir();
  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(home, "Library", "Caches", "ms-playwright"),
    join(home, ".cache", "ms-playwright"),
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "ms-playwright") : null,
  ].filter(Boolean);

  const subPaths = [
    ["chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
    ["chrome-mac", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
    ["chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"],
    ["chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"],
    ["chrome-linux", "chrome"],
    ["chrome-win", "chrome.exe"],
  ];

  for (const root of cacheRoots) {
    if (!existsSync(root)) continue;
    let entries = [];
    try {
      entries = readdirSync(root)
        .filter((d) => d.startsWith("chromium-"))
        .sort()
        .reverse();
    } catch {
      continue;
    }
    for (const dir of entries) {
      for (const rel of subPaths) {
        const full = join(root, dir, ...rel);
        if (existsSync(full)) return full;
      }
    }
  }
  return null;
}

function findSystemChrome() {
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

export async function resolveChromiumExecutable(chromium, explicitPath) {
  const envPath = explicitPath || process.env.E2E_BROWSER || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envPath && existsSync(envPath)) return envPath;

  try {
    const def = chromium.executablePath();
    if (def && existsSync(def)) return def;
  } catch {
    // Ignore when playwright-core has no bundled browser metadata matching cache
  }

  const cached = findMsPlaywrightChromium();
  if (cached) return cached;

  const sys = findSystemChrome();
  if (sys) return sys;

  return null;
}

export async function launchBrowser(opts = {}) {
  const { chromium } = await import("playwright-core");
  const executablePath = await resolveChromiumExecutable(chromium, opts.executablePath);
  return chromium.launch({
    headless: opts.headless ?? true,
    ...(executablePath ? { executablePath } : {}),
    ...(Array.isArray(opts.args) ? { args: opts.args } : {}),
  });
}

export async function runDoctor() {
  let pwOk = false;
  let pwVersion = null;
  let browserOk = false;
  let screencastOk = false;
  let browserPath = null;
  let browserErr = "";
  try {
    const { chromium } = await import("playwright-core");
    pwOk = true;
    try {
      const pwPkg = JSON.parse(readFileSync(new URL("../node_modules/playwright-core/package.json", import.meta.url), "utf8"));
      pwVersion = pwPkg.version || null;
    } catch { /* ignore */ }
    browserPath = await resolveChromiumExecutable(chromium);
    const b = await launchBrowser();
    const ctx = await b.newContext();
    const p = await ctx.newPage();
    screencastOk = Boolean(p.screencast && typeof p.screencast.start === "function");
    await ctx.close();
    await b.close();
    browserOk = true;
  } catch (e) {
    browserErr = e?.message || String(e);
  }
  const ffmpeg = findFfmpeg();
  const ffprobe = findFfprobe();
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0], 10);
  const nodeOk = nodeMajor >= 22;

  return {
    node: process.version,
    nodeOk,
    playwrightCore: pwOk,
    ...(pwVersion ? { playwrightVersion: pwVersion } : {}),
    screencastApi: screencastOk,
    chromiumExecutable: browserPath || "not found",
    chromiumLaunch: browserOk,
    ...(browserErr ? { browserError: browserErr } : {}),
    ffmpeg: ffmpeg || "not found (optional for MP4/GIF transcoding & native polish)",
    ffprobe: ffprobe || "not found (optional for exact videoOffsetMs calibration)",
    ffmpegFilters: ffmpeg
      ? {
          crop: hasFfmpegFilter(ffmpeg, "crop"),
          scale: hasFfmpegFilter(ffmpeg, "scale"),
          drawbox: hasFfmpegFilter(ffmpeg, "drawbox"),
          drawtext: hasFfmpegFilter(ffmpeg, "drawtext"),
          overlay: hasFfmpegFilter(ffmpeg, "overlay"),
          freezedetect: hasFfmpegFilter(ffmpeg, "freezedetect"),
          palettegen: hasFfmpegFilter(ffmpeg, "palettegen"),
        }
      : null,
    ready: nodeOk && pwOk && browserOk,
  };
}

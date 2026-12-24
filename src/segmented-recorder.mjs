/**
 * Crash-Resilient Segmented Screencast Recorder (`segmented-recorder.mjs`, v2.3).
 *
 * Uses Playwright's public `page.screencast.start({ onFrame, size, quality, fps })` API
 * (Playwright >= 1.59, `fps` option >= 1.64) — NO raw CDP plumbing and NO BrowserContext restarts,
 * preserving SPA memory state, SSE, WebSocket connections, and drafts.
 *
 * Architecture:
 *   - Primary evidence: fixed-duration H.264 MP4 segments (`segments/<surface>/seg_XXXX_YYY.mp4`)
 *     + atomic `manifest.json` index (with `segments[]`, `gaps[]`, `encoderRestarts`).
 *   - Real-clock frame pacing: ticks at target `fps`, repeating the last received JPEG frame on
 *     static pages so a 60s wait actually occupies 60s on the timeline.
 *   - Bounded backpressure: drops stale intermediate frames if FFmpeg lags behind.
 *   - Decoupled fault tolerance: if FFmpeg crashes or is SIGKILLed mid-run, previously completed
 *     segments stay intact & decodable, a gap interval is recorded, FFmpeg restarts automatically,
 *     and the test execution continues uninterrupted.
 *   - Derived artifacts: `concatFromManifest()` stitches segments into `recording.mp4` via
 *     lossless stream copy (`-c copy`), and `sliceFromManifest()` extracts cross-segment
 *     3s failure clips directly from `segments[]` even without a full `recording.mp4`.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { findFfmpeg, findFfprobe, probeVideoDurationMs } from "./browser.mjs";

function atomicWrite(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 6)}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, filePath);
}

function parseSegmentCsv(csvPath) {
  if (!existsSync(csvPath)) return [];
  try {
    const raw = readFileSync(csvPath, "utf8");
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      // format: filename,start_time_sec,end_time_sec
      const parts = trimmed.split(",");
      if (parts.length < 3) continue;
      const filename = parts[0].trim();
      const startSec = Number.parseFloat(parts[1]);
      const endSec = Number.parseFloat(parts[2]);
      if (!filename || !Number.isFinite(startSec) || !Number.isFinite(endSec)) continue;
      out.push({ filename, startSec, endSec });
    }
    return out;
  } catch {
    return [];
  }
}

export function supportsPlaywrightScreencast(page) {
  return Boolean(page && page.screencast && typeof page.screencast.start === "function");
}

export class SegmentedScreencastRecorder {
  constructor({
    page,
    outDir,
    surface = "main",
    width = 1360,
    height = 860,
    fps = 12,
    quality = 80,
    segmentSec = 10,
    keyframeSec = 2,
    crf = 26,
    maxRestarts = 5,
    onSegment = null,
    onGap = null,
    nowMs = () => Date.now(),
  }) {
    this.page = page;
    this.outDir = resolve(outDir);
    this.surface = surface;
    this.segDir = join(this.outDir, "segments", surface);
    this.manifestPath = join(this.segDir, "manifest.json");
    this.width = width % 2 === 0 ? width : width - 1;
    this.height = height % 2 === 0 ? height : height - 1;
    this.fps = Math.max(2, Math.min(30, Number(fps) || 12));
    this.quality = Math.max(30, Math.min(95, Number(quality) || 80));
    this.segmentSec = Math.max(1, Number(segmentSec) || 10);
    this.keyframeSec = Math.max(1, Math.min(this.segmentSec, Number(keyframeSec) || 2));
    this.crf = Number(crf) || 26;
    this.maxRestarts = maxRestarts;
    this.onSegment = onSegment;
    this.onGap = onGap;
    this.nowMs = nowMs;

    this.ffmpegPath = findFfmpeg();
    this.ffprobePath = findFfprobe();
    this.startedAtMs = 0;
    this.stopped = false;
    this.stopping = false;
    this.degraded = false;
    this.encoderSeq = 0;
    this.encoderRestarts = 0;
    this.currentProc = null;
    this.currentProcStartMs = 0;
    this.currentCsvPath = null;
    this.currentSeenFiles = new Set();
    this.lastFrame = null;
    this.pendingDrain = false;
    this.droppedFrames = 0;
    this.framesWritten = 0;
    this.paceTimer = null;
    this.csvTimer = null;
    this.restartTimer = null;
    this.screencastHandle = null;
    this.segments = [];
    this.gaps = [];
    this.openGapStartMs = null;
    this.openGapReason = null;
    this.exitWaiter = null;

    this.manifest = {
      version: 1,
      surface: this.surface,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      width: this.width,
      height: this.height,
      fps: this.fps,
      segmentSec: this.segmentSec,
      keyframeSec: this.keyframeSec,
      status: "initializing",
      totalDurationMs: 0,
      encoderRestarts: 0,
      droppedFrames: 0,
      framesWritten: 0,
      segments: [],
      gaps: [],
    };
  }

  _elapsedMs() {
    return Math.max(0, Math.round(this.nowMs() - this.startedAtMs));
  }

  _writeManifest(statusOverride = null) {
    this.manifest.updatedAt = new Date().toISOString();
    if (statusOverride) this.manifest.status = statusOverride;
    this.manifest.encoderRestarts = this.encoderRestarts;
    this.manifest.droppedFrames = this.droppedFrames;
    this.manifest.framesWritten = this.framesWritten;
    this.manifest.segments = this.segments;
    this.manifest.gaps = this.gaps;
    this.manifest.totalDurationMs = this.segments.length
      ? Math.max(this._elapsedMs(), Math.round(this.segments.at(-1).endMs))
      : this._elapsedMs();
    try {
      atomicWrite(this.manifestPath, `${JSON.stringify(this.manifest, null, 2)}\n`);
    } catch {
      // Non-fatal
    }
  }

  _harvestCompletedSegments(csvPath, epochStartMs, seenSet) {
    const entries = parseSegmentCsv(csvPath);
    for (const item of entries) {
      if (seenSet.has(item.filename)) continue;
      const absPath = join(this.segDir, item.filename);
      if (!existsSync(absPath)) continue;
      let sizeBytes = 0;
      try {
        sizeBytes = statSync(absPath).size;
      } catch {
        continue;
      }
      if (sizeBytes === 0) continue;

      seenSet.add(item.filename);
      const startMs = Math.round(epochStartMs + item.startSec * 1000);
      const endMs = Math.round(epochStartMs + item.endSec * 1000);
      const relFile = `segments/${this.surface}/${item.filename}`;
      const seg = {
        id: `${this.surface}-${this.segments.length}`,
        file: relFile,
        filename: item.filename,
        startMs,
        endMs: Math.max(startMs + 10, endMs),
        durationMs: Math.max(10, endMs - startMs),
        sizeBytes,
        complete: true,
      };
      this.segments.push(seg);
      this._writeManifest();
      if (typeof this.onSegment === "function") {
        try { this.onSegment(seg, this.manifest); } catch { /* ignore */ }
      }
    }
  }

  _spawnEncoder() {
    if (this.stopped || this.stopping || !this.ffmpegPath) return;
    const seq = String(++this.encoderSeq).padStart(4, "0");
    const epochStartMs = this._elapsedMs();
    const csvPath = join(this.segDir, `.seg_${seq}.csv`);
    const outPattern = join(this.segDir, `seg_${seq}_%03d.mp4`);
    const seenSet = new Set();

    const gop = String(this.fps * this.keyframeSec);
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "image2pipe",
      "-vcodec",
      "mjpeg",
      "-framerate",
      String(this.fps),
      "-i",
      "-",
      "-vf",
      `scale=${this.width}:${this.height}:force_original_aspect_ratio=decrease,pad=${this.width}:${this.height}:(ow-iw)/2:(oh-ih)/2`,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      String(this.crf),
      "-pix_fmt",
      "yuv420p",
      "-g",
      gop,
      "-keyint_min",
      gop,
      "-sc_threshold",
      "0",
      "-force_key_frames",
      `expr:gte(t,n_forced*${this.keyframeSec})`,
      "-f",
      "segment",
      "-segment_time",
      String(this.segmentSec),
      "-segment_format",
      "mp4",
      "-segment_format_options",
      "movflags=+faststart",
      "-reset_timestamps",
      "1",
      "-segment_list",
      csvPath,
      "-segment_list_type",
      "csv",
      outPattern,
    ];

    const proc = spawn(this.ffmpegPath, args, {
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderrTail = "";
    proc.stderr?.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-500);
    });
    proc.stdin?.on("error", () => {
      // Ignore EPIPE when ffmpeg crashes or is SIGKILLed
    });

    this.currentProc = proc;
    this.currentProcStartMs = epochStartMs;
    this.currentCsvPath = csvPath;
    this.currentSeenFiles = seenSet;
    this.pendingDrain = false;

    if (this.openGapStartMs !== null) {
      const gap = {
        startMs: this.openGapStartMs,
        endMs: epochStartMs,
        durationMs: Math.max(0, epochStartMs - this.openGapStartMs),
        reason: this.openGapReason || "encoder_restart",
      };
      this.gaps.push(gap);
      this.openGapStartMs = null;
      this.openGapReason = null;
      if (typeof this.onGap === "function") {
        try { this.onGap(gap, this.manifest); } catch { /* ignore */ }
      }
      this._writeManifest("recording");
    }

    this.exitWaiter = new Promise((resolveExit) => {
      proc.once("close", (code, signal) => {
        // Harvest any completed segments recorded in CSV before exit
        this._harvestCompletedSegments(csvPath, epochStartMs, seenSet);
        if (this.currentProc === proc) {
          this.currentProc = null;
          this.pendingDrain = false;
        }
        if (!this.stopping && !this.stopped) {
          const reason = `ffmpeg exited (code=${code}, signal=${signal || "none"})${stderrTail ? `: ${stderrTail.trim().slice(0, 120)}` : ""}`;
          this.openGapStartMs = this._elapsedMs();
          this.openGapReason = reason;
          if (this.encoderRestarts < this.maxRestarts) {
            this.encoderRestarts++;
            this._writeManifest("recovering");
            this.restartTimer = setTimeout(() => {
              this.restartTimer = null;
              this._spawnEncoder();
            }, 350);
          } else {
            this.degraded = true;
            this.gaps.push({
              startMs: this.openGapStartMs,
              endMs: this.openGapStartMs,
              durationMs: 0,
              reason: `encoder_gave_up: ${reason}`,
            });
            this._writeManifest("degraded");
          }
        }
        resolveExit();
      });
    });
  }

  _writeFrame(buf) {
    const proc = this.currentProc;
    if (!proc || !proc.stdin || proc.stdin.destroyed || !buf) return;
    if (this.pendingDrain) {
      this.droppedFrames++;
      return;
    }
    try {
      const ok = proc.stdin.write(buf);
      this.framesWritten++;
      if (!ok) {
        this.pendingDrain = true;
        proc.stdin.once("drain", () => {
          this.pendingDrain = false;
        });
      }
    } catch {
      // Ignore EPIPE; close handler will recover
    }
  }

  async start() {
    if (!this.ffmpegPath) {
      this.degraded = true;
      this.gaps.push({ startMs: 0, endMs: 0, durationMs: 0, reason: "ffmpeg_not_found" });
      this._writeManifest("degraded");
      return false;
    }
    if (!supportsPlaywrightScreencast(this.page)) {
      this.degraded = true;
      this.gaps.push({ startMs: 0, endMs: 0, durationMs: 0, reason: "screencast_api_unavailable" });
      this._writeManifest("degraded");
      return false;
    }

    mkdirSync(this.segDir, { recursive: true });
    this.startedAtMs = this.nowMs();
    this._writeManifest("recording");

    // Capture an initial frame immediately so static pages have a valid starting image
    try {
      this.lastFrame = await this.page.screenshot({ type: "jpeg", quality: this.quality });
    } catch {
      this.lastFrame = null;
    }

    this._spawnEncoder();

    const intervalMs = Math.max(33, Math.round(1000 / this.fps));
    this.paceTimer = setInterval(() => {
      if (this.stopped || this.stopping) return;
      if (this.lastFrame) {
        this._writeFrame(this.lastFrame);
      }
    }, intervalMs);

    this.csvTimer = setInterval(() => {
      if (this.currentCsvPath) {
        this._harvestCompletedSegments(this.currentCsvPath, this.currentProcStartMs, this.currentSeenFiles);
      }
    }, 800);

    this.screencastHandle = await this.page.screencast.start({
      onFrame: ({ data }) => {
        if (data && data.length > 0) {
          this.lastFrame = data;
        }
      },
      size: { width: this.width, height: this.height },
      quality: this.quality,
      fps: this.fps,
    });

    return true;
  }

  /** Exposed primarily for crash-recovery testing (e.g., SIGKILL encoder). */
  getEncoderPid() {
    return this.currentProc?.pid || null;
  }

  async stop() {
    if (this.stopped) return this.manifest;
    this.stopping = true;

    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.paceTimer) {
      clearInterval(this.paceTimer);
      this.paceTimer = null;
    }
    if (this.csvTimer) {
      clearInterval(this.csvTimer);
      this.csvTimer = null;
    }

    try {
      if (this.page?.screencast?.stop) {
        await this.page.screencast.stop();
      }
    } catch {
      // Page may already be closed
    }

    const proc = this.currentProc;
    const waiter = this.exitWaiter;
    if (proc && proc.stdin && !proc.stdin.destroyed) {
      try { proc.stdin.end(); } catch { /* ignore */ }
    }
    if (waiter) {
      await Promise.race([
        waiter,
        new Promise((r) => setTimeout(() => {
          try { proc?.kill("SIGKILL"); } catch { /* ignore */ }
          r();
        }, 12000)),
      ]);
    }

    if (this.currentCsvPath) {
      this._harvestCompletedSegments(this.currentCsvPath, this.currentProcStartMs, this.currentSeenFiles);
    }

    if (this.openGapStartMs !== null) {
      const endMs = this._elapsedMs();
      this.gaps.push({
        startMs: this.openGapStartMs,
        endMs,
        durationMs: Math.max(0, endMs - this.openGapStartMs),
        reason: this.openGapReason || "stopped_during_gap",
      });
      this.openGapStartMs = null;
    }

    // Refine final total duration with ffprobe on segment files when available
    if (this.ffprobePath && this.segments.length > 0) {
      let runningMs = 0;
      for (const seg of this.segments) {
        const abs = join(this.outDir, seg.file);
        const probed = probeVideoDurationMs(abs, this.ffprobePath);
        if (probed !== null && probed > 0) {
          seg.durationMs = probed;
          if (this.gaps.length === 0) {
            seg.startMs = runningMs;
            seg.endMs = runningMs + probed;
          }
          runningMs += probed;
        } else {
          runningMs += seg.durationMs;
        }
      }
    }

    this.stopped = true;
    this._writeManifest(this.degraded ? "degraded" : "stopped");
    return this.manifest;
  }
}

/**
 * Losslessly stitch completed MP4 segments listed in `manifest.json` into a single derived `recording.mp4`.
 * Never destroys or modifies the primary segments.
 */
export function concatFromManifest(manifestPath, outMp4Path, ffmpegPath = findFfmpeg()) {
  if (!ffmpegPath || !existsSync(manifestPath)) return { ok: false, reason: "missing_ffmpeg_or_manifest" };
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const segDir = dirname(manifestPath);
  const files = (manifest.segments || [])
    .map((s) => join(segDir, s.filename || s.file.split("/").pop()))
    .filter((p) => existsSync(p) && statSync(p).size > 0);
  if (files.length === 0) return { ok: false, reason: "no_segments" };

  const listPath = join(segDir, ".concat.txt");
  writeFileSync(
    listPath,
    `${files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n")}\n`,
  );

  try {
    execFileSync(
      ffmpegPath,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listPath,
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        outMp4Path,
      ],
      { stdio: "pipe", timeout: 120000 },
    );
    return { ok: true, outMp4Path, segmentsUsed: files.length };
  } catch (err) {
    return { ok: false, reason: String(err?.stderr || err?.message || "concat_failed").slice(0, 200) };
  }
}

/**
 * Extract a clip `[startMs, endMs]` directly from `segments[]` + `manifest.json`,
 * seamlessly spanning segment boundaries even when `recording.mp4` does not exist!
 */
export function sliceFromManifest({ manifestPath, startMs, endMs, outPath, ffmpegPath = findFfmpeg() }) {
  if (!ffmpegPath || !existsSync(manifestPath)) return { ok: false, reason: "missing_ffmpeg_or_manifest" };
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const segDir = dirname(manifestPath);
  const overlapping = (manifest.segments || []).filter(
    (s) => s.endMs >= startMs && s.startMs <= endMs && existsSync(join(segDir, s.filename || s.file.split("/").pop())),
  );
  if (overlapping.length === 0) return { ok: false, reason: "no_overlapping_segments" };

  const firstStart = overlapping[0].startMs;
  const localStartSec = Math.max(0, (startMs - firstStart) / 1000).toFixed(3);
  const durSec = Math.max(0.2, (endMs - startMs) / 1000).toFixed(3);

  mkdirSync(dirname(outPath), { recursive: true });
  const listPath = `${outPath}.concat.txt`;
  const files = overlapping.map((s) => join(segDir, s.filename || s.file.split("/").pop()));

  try {
    if (files.length === 1) {
      execFileSync(
        ffmpegPath,
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-ss",
          localStartSec,
          "-t",
          durSec,
          "-i",
          files[0],
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-movflags",
          "+faststart",
          outPath,
        ],
        { stdio: "pipe", timeout: 30000 },
      );
    } else {
      writeFileSync(
        listPath,
        `${files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n")}\n`,
      );
      execFileSync(
        ffmpegPath,
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          listPath,
          "-ss",
          localStartSec,
          "-t",
          durSec,
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-movflags",
          "+faststart",
          outPath,
        ],
        { stdio: "pipe", timeout: 30000 },
      );
    }
    return { ok: true, outPath, segmentsSpanned: files.length };
  } catch (err) {
    return { ok: false, reason: String(err?.stderr || err?.message || "slice_failed").slice(0, 200) };
  }
}

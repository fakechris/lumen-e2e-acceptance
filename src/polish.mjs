/**
 * 100% Self-Contained Native Video Post-Production Engine (`polish.mjs`, v2).
 *
 * Zero dependency on `open-capture` or any external video editing library:
 *   - Pure Node.js RGBA PNG generator (`zlib.deflateSync` + bitmap glyph renderer) for `>> 4x` fast-forward HUD badges
 *     so rendering works even on minimal `ffmpeg` builds without `libfreetype`/`drawtext`.
 *   - Piecewise segment compiler (`trim` + `setpts` + static `crop` + `scale` + `concat`) for:
 *       1. Automatic idle-wait acceleration (e.g. 4x speedup over >2.2s async/LLM waits)
 *       2. Camera zoom framing onto key target/assertion bounding boxes
 *   - Chroma-safe (`>= 6px` padded, even-pixel aligned) opaque `#111318` privacy redaction masks (`drawbox`)
 *   - Semantic assertion target highlight frames (`#22c55e` pass / `#ef4444` fail)
 *   - `freezedetect` quality inspection
 *   - MP4 (`libx264` + `yuv420p` + `+faststart`), WebM (`libvpx-vp9`), and 2-pass palette GIF export
 *   - Exact piecewise-linear timestamp remapping (`remapReportToPolishedTimeline`) so `report.json`
 *     and `report.html` dual-layer timeline ticks stay millisecond-accurate on the edited video!
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { findFfmpeg, findFfprobe, hasFfmpegFilter, probeVideoInfo } from "./browser.mjs";

// --- Zero-dependency Pure-Node RGBA PNG Encoder & 5x7 Pixel Font ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function encodeRgbaPng(width, height, rgba) {
  const rowStride = width * 4 + 1;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y++) {
    raw[y * rowStride] = 0; // Filter type 0 (None)
    rgba.copy(raw, y * rowStride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const GLYPHS_5X7 = {
  ">": ["10000", "01000", "00100", "00010", "00100", "01000", "10000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  "x": ["00000", "10001", "01010", "00100", "01010", "10001", "00000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "F": ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
};

export function renderFastForwardBadgePng(label = ">> 4x FAST") {
  const scale = 2;
  const padX = 12;
  const padY = 8;
  const charW = 5 * scale;
  const charH = 7 * scale;
  const gap = 2 * scale;
  const chars = [...String(label)];
  const width = padX * 2 + chars.length * charW + Math.max(0, chars.length - 1) * gap;
  const height = padY * 2 + charH;
  const rgba = Buffer.alloc(width * height * 4);

  const setPx = (x, y, r, g, b, a) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const off = (y * width + x) * 4;
    rgba[off] = r;
    rgba[off + 1] = g;
    rgba[off + 2] = b;
    rgba[off + 3] = a;
  };

  // Rounded dark pill background (#0f172a @ 230 alpha) + sky border (#38bdf8)
  const radius = 8;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let inside = true;
      let distSq = 0;
      const cx = x < radius ? radius : x >= width - radius ? width - radius - 1 : x;
      const cy = y < radius ? radius : y >= height - radius ? height - radius - 1 : y;
      if (cx !== x || cy !== y) {
        distSq = (x - cx) ** 2 + (y - cy) ** 2;
        inside = distSq <= radius * radius;
      }
      if (!inside) continue;
      const isBorder =
        x === 0 ||
        x === width - 1 ||
        y === 0 ||
        y === height - 1 ||
        (distSq > (radius - 1.4) ** 2 && distSq <= radius * radius);
      if (isBorder) {
        setPx(x, y, 56, 189, 248, 220);
      } else {
        setPx(x, y, 15, 23, 42, 232);
      }
    }
  }

  // Draw bitmap glyphs
  chars.forEach((ch, idx) => {
    const glyph = GLYPHS_5X7[ch] || GLYPHS_5X7[" "];
    const ox = padX + idx * (charW + gap);
    const isArrow = ch === ">";
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] !== "1") continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            setPx(
              ox + gx * scale + sx,
              padY + gy * scale + sy,
              isArrow ? 56 : 241,
              isArrow ? 189 : 245,
              isArrow ? 248 : 249,
              255,
            );
          }
        }
      }
    }
  });

  return encodeRgbaPng(width, height, rgba);
}

// --- Geometry & Piecewise Timeline Helpers ---

function toEven(n, min = 2) {
  const v = Math.max(min, Math.round(n));
  return v % 2 === 0 ? v : v - 1;
}

export function computeZoomCrop(rect, videoWidth, videoHeight, zoomFactor = 1.35) {
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  const areaRatio = (rect.width * rect.height) / (videoWidth * videoHeight);
  // Skip zoom if target already occupies > 48% of the screen
  if (areaRatio > 0.48) return null;

  const effectiveZoom = Math.max(1.15, Math.min(2.0, zoomFactor));
  let cropW = toEven(Math.max(videoWidth / effectiveZoom, rect.width + 120));
  let cropH = toEven(Math.round((cropW * videoHeight) / videoWidth));
  if (cropH < rect.height + 80) {
    cropH = toEven(Math.min(videoHeight, rect.height + 80));
    cropW = toEven(Math.min(videoWidth, Math.round((cropH * videoWidth) / videoHeight)));
  }
  if (cropW >= videoWidth - 8 || cropH >= videoHeight - 8) return null;

  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const x = toEven(Math.max(0, Math.min(videoWidth - cropW, Math.round(cx - cropW / 2))), 0);
  const y = toEven(Math.max(0, Math.min(videoHeight - cropH, Math.round(cy - cropH / 2))), 0);

  return { x, y, width: cropW, height: cropH, zoom: Math.round((videoWidth / cropW) * 100) / 100 };
}

export function buildPolishPlan({
  report,
  timelineEvents,
  videoInfo,
  idleSpeed = 4.0,
  minIdleMs = 2200,
  enableZoom = true,
  zoomFactor = 1.35,
  maxZooms = 12,
  minZoomGapMs = 2500,
  extraRedactions = [],
}) {
  const width = toEven(videoInfo?.width || timelineEvents?.recording?.dimensions?.width || 1360);
  const height = toEven(videoInfo?.height || timelineEvents?.recording?.dimensions?.height || 860);
  const offsetMs = report?.videoOffsetMs || timelineEvents?.recording?.videoOffsetMs || 0;
  const rawDurationMs =
    videoInfo?.durationMs ||
    Math.max(500, (report?.durationMs || timelineEvents?.recording?.durationMs || 3000) - offsetMs);

  const toVideoMs = (sourceMs) =>
    Math.max(0, Math.min(rawDurationMs, Math.round(sourceMs - offsetMs)));

  // 1. Collect non-overlapping idle spans in raw video clock
  const rawIdles = (timelineEvents?.events || [])
    .filter((e) => e.type === "idle" && e.endMs - e.startMs >= minIdleMs)
    .map((e) => ({
      startMs: toVideoMs(e.startMs + 250),
      endMs: toVideoMs(e.endMs - 200),
      label: e.label || "async wait",
    }))
    .filter((e) => e.endMs - e.startMs >= 1000)
    .sort((a, b) => a.startMs - b.startMs);

  const mergedIdles = [];
  for (const span of rawIdles) {
    const prev = mergedIdles.at(-1);
    if (prev && span.startMs <= prev.endMs + 200) {
      prev.endMs = Math.max(prev.endMs, span.endMs);
    } else {
      mergedIdles.push({ ...span });
    }
  }

  // 2. Collect non-overlapping, throttled zoom windows prioritizing failed/refuted/high-value assertions
  const zoomWindows = [];
  if (enableZoom && maxZooms > 0) {
    const scoreAssertion = (a) => {
      if (!a.passed) return 0;
      if (a.falsifiability === "refuted") return 1;
      if (a.dimension === "data-fidelity" || a.dimension === "negative" || a.dimension === "error") return 2;
      return 3;
    };
    const candidates = (report?.assertions || [])
      .filter((a) => (!a.surface || a.surface === "main") && a.rect)
      .sort((a, b) => scoreAssertion(a) - scoreAssertion(b) || (a.videoAtMs ?? a.atMs ?? 0) - (b.videoAtMs ?? b.atMs ?? 0));

    const picked = [];
    for (const a of candidates) {
      if (picked.length >= maxZooms) break;
      const crop = computeZoomCrop(a.rect, width, height, zoomFactor);
      if (!crop) continue;
      const centerMs = Math.max(0, Math.min(rawDurationMs, a.videoAtMs ?? toVideoMs(a.atMs)));
      const zStart = Math.max(0, centerMs - 450);
      const zEnd = Math.min(rawDurationMs, centerMs + 950);
      if (zEnd - zStart < 300) continue;
      const overlapsIdle = mergedIdles.some((id) => zStart < id.endMs && zEnd > id.startMs);
      if (overlapsIdle) continue;
      const overlapsPicked = picked.some(
        (p) => zStart < p.endMs + minZoomGapMs && zEnd > p.startMs - minZoomGapMs,
      );
      if (overlapsPicked) continue;
      picked.push({
        assertionId: a.id,
        startMs: zStart,
        endMs: zEnd,
        crop,
      });
    }
    picked.sort((a, b) => a.startMs - b.startMs);
    zoomWindows.push(...picked);
  }

  // 3. Build piecewise cut points across [0, rawDurationMs]
  const cutSet = new Set([0, rawDurationMs]);
  for (const id of mergedIdles) {
    cutSet.add(id.startMs);
    cutSet.add(id.endMs);
  }
  for (const zw of zoomWindows) {
    cutSet.add(zw.startMs);
    cutSet.add(zw.endMs);
  }
  const cuts = [...cutSet].sort((a, b) => a - b);

  const segments = [];
  let editedCursor = 0;
  for (let i = 0; i < cuts.length - 1; i++) {
    const s = cuts[i];
    const e = cuts[i + 1];
    if (e - s < 80) {
      // Absorb tiny sliver into previous segment if possible
      if (segments.length > 0) {
        const prev = segments.at(-1);
        const addEdited = Math.round((e - s) / prev.speed);
        prev.endMs = e;
        prev.editedEndMs += addEdited;
        editedCursor += addEdited;
      }
      continue;
    }
    const mid = (s + e) / 2;
    const idleMatch = mergedIdles.find((id) => mid >= id.startMs && mid <= id.endMs);
    const zoomMatch = !idleMatch
      ? zoomWindows.find((zw) => mid >= zw.startMs && mid <= zw.endMs)
      : null;

    const speed = idleMatch ? idleSpeed : 1.0;
    const editedDur = Math.max(40, Math.round((e - s) / speed));
    segments.push({
      startMs: s,
      endMs: e,
      speed,
      kind: idleMatch ? "idle" : zoomMatch ? "zoom" : "normal",
      crop: zoomMatch ? zoomMatch.crop : null,
      editedStartMs: editedCursor,
      editedEndMs: editedCursor + editedDur,
    });
    editedCursor += editedDur;
  }

  if (segments.length === 0) {
    segments.push({
      startMs: 0,
      endMs: rawDurationMs,
      speed: 1.0,
      kind: "normal",
      crop: null,
      editedStartMs: 0,
      editedEndMs: rawDurationMs,
    });
    editedCursor = rawDurationMs;
  }

  // 4. Assertion highlight overlays (mapped to edited timeline)
  const highlights = [];
  for (const a of report?.assertions || []) {
    if ((a.surface && a.surface !== "main") || !a.rect) continue;
    const rawAt = a.videoAtMs ?? toVideoMs(a.atMs);
    const seg = segments.find((sg) => rawAt >= sg.startMs && rawAt <= sg.endMs);
    const editedAt = mapVideoMsToEditedMs(rawAt, segments);
    let box = { ...a.rect };
    // Transform rect into zoomed viewport coordinates if active segment is cropped
    if (seg?.crop) {
      const sx = width / seg.crop.width;
      const sy = height / seg.crop.height;
      box = {
        x: Math.round((box.x - seg.crop.x) * sx),
        y: Math.round((box.y - seg.crop.y) * sy),
        width: Math.round(box.width * sx),
        height: Math.round(box.height * sy),
      };
    }
    const pad = 4;
    const x = Math.max(0, box.x - pad);
    const y = Math.max(0, box.y - pad);
    const w = Math.min(width - x, box.width + pad * 2);
    const h = Math.min(height - y, box.height + pad * 2);
    if (w > 8 && h > 8) {
      highlights.push({
        assertionId: a.id,
        passed: a.passed,
        editedStartMs: Math.max(0, editedAt - 200),
        editedEndMs: Math.min(editedCursor, editedAt + 1200),
        rect: { x, y, width: w, height: h },
      });
    }
  }

  // 5. Privacy redaction masks (padded >= 6px & even-pixel aligned for yuv420p chroma safety)
  const redactions = [];
  for (const r of timelineEvents?.redactionSpans || []) {
    const rs = mapVideoMsToEditedMs(toVideoMs(r.startMs), segments);
    const re = mapVideoMsToEditedMs(toVideoMs(r.endMs), segments);
    if (re <= rs) continue;
    redactions.push({
      editedStartMs: rs,
      editedEndMs: re,
      rect: alignChromaSafeRect(r.rect, width, height),
    });
  }
  for (const er of extraRedactions) {
    redactions.push({
      editedStartMs: er.editedStartMs ?? 0,
      editedEndMs: er.editedEndMs ?? editedCursor,
      rect: alignChromaSafeRect(er.rect || er, width, height),
    });
  }

  return {
    version: 2,
    dimensions: { width, height },
    rawDurationMs,
    editedDurationMs: editedCursor,
    idleSpeed,
    segments,
    highlights,
    redactions,
  };
}

function alignChromaSafeRect(rect, maxW, maxH) {
  const pad = 6;
  const x = toEven(Math.max(0, (rect.x || 0) - pad), 0);
  const y = toEven(Math.max(0, (rect.y || 0) - pad), 0);
  const width = toEven(Math.min(maxW - x, (rect.width || 40) + pad * 2), 4);
  const height = toEven(Math.min(maxH - y, (rect.height || 24) + pad * 2), 4);
  return { x, y, width, height };
}

export function mapVideoMsToEditedMs(rawVideoMs, segments) {
  if (!Array.isArray(segments) || segments.length === 0) return rawVideoMs;
  const clamped = Math.max(0, rawVideoMs);
  for (const seg of segments) {
    if (clamped >= seg.startMs && clamped <= seg.endMs) {
      const local = (clamped - seg.startMs) / seg.speed;
      return Math.round(seg.editedStartMs + local);
    }
  }
  const last = segments.at(-1);
  if (clamped > last.endMs) return last.editedEndMs;
  return 0;
}

export function remapReportToPolishedTimeline(report, plan, polishedVideoFilename) {
  const updated = structuredClone(report);
  updated.rawVideoFile = report.rawVideoFile || report.videoFile;
  updated.videoFile = polishedVideoFilename;
  if (updated.surfaceVideos?.main) {
    updated.surfaceVideos.main = polishedVideoFilename;
  }
  updated.polished = {
    polishedAt: new Date().toISOString(),
    rawDurationMs: plan.rawDurationMs,
    editedDurationMs: plan.editedDurationMs,
    idleSegmentsAccelerated: plan.segments.filter((s) => s.kind === "idle").length,
    zoomSegmentsApplied: plan.segments.filter((s) => s.kind === "zoom").length,
    redactionsApplied: plan.redactions.length,
  };
  updated.durationMs = plan.editedDurationMs;

  const remapAssertion = (a) => {
    if (a.surface && a.surface !== "main") return;
    if (a.rawVideoAtMs === undefined) a.rawVideoAtMs = a.videoAtMs;
    a.videoAtMs = mapVideoMsToEditedMs(a.rawVideoAtMs, plan.segments);
  };

  for (const a of updated.assertions || []) remapAssertion(a);
  for (const sc of updated.scenarios || []) {
    if (sc.rawVideoStartMs === undefined) sc.rawVideoStartMs = sc.videoStartMs ?? sc.startMs;
    if (sc.rawVideoEndMs === undefined) sc.rawVideoEndMs = sc.videoEndMs ?? sc.endMs;
    sc.videoStartMs = mapVideoMsToEditedMs(sc.rawVideoStartMs, plan.segments);
    sc.videoEndMs = Math.max(
      sc.videoStartMs + 80,
      mapVideoMsToEditedMs(sc.rawVideoEndMs, plan.segments),
    );
    for (const a of sc.assertions || []) remapAssertion(a);
    for (const st of sc.steps || []) {
      for (const a of st.assertions || []) remapAssertion(a);
    }
  }
  return updated;
}

export function detectVideoFreezes(videoPath, ffmpegPath = findFfmpeg()) {
  if (!ffmpegPath || !existsSync(videoPath) || !hasFfmpegFilter(ffmpegPath, "freezedetect")) {
    return { checked: false, freezes: [] };
  }
  try {
    // ffmpeg writes filter logs to stderr
    execFileSync(
      ffmpegPath,
      ["-hide_banner", "-i", videoPath, "-vf", "freezedetect=n=0.003:d=4.0", "-f", "null", "-"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 45000 },
    );
    return { checked: true, freezes: [] };
  } catch (err) {
    const stderr = String(err?.stderr || "");
    const freezes = [];
    const re = /freeze_duration:\s*([0-9.]+)/g;
    let m;
    while ((m = re.exec(stderr)) !== null) {
      freezes.push(Number.parseFloat(m[1]));
    }
    return { checked: true, freezes };
  }
}

function buildPolishArgsAndMeta({
  dir,
  videoIn = null,
  videoOut = null,
  format = "mp4",
  fps = 30,
  crf = 25,
  idleSpeed = 4.0,
  enableZoom = true,
  zoomFactor = 1.35,
  maxZooms = 12,
  minZoomGapMs = 2500,
  extraRedactions = [],
  planPath = null,
}) {
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) {
    throw new Error("`ffmpeg` is required for native video polishing (`e2e-accept polish`).");
  }
  const ffprobe = findFfprobe();
  const outDir = resolve(dir);
  mkdirSync(outDir, { recursive: true });

  const reportPath = join(outDir, "report.json");
  const eventsPath = join(outDir, "timeline-events.json");
  const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : null;
  const timelineEvents = existsSync(eventsPath) ? JSON.parse(readFileSync(eventsPath, "utf8")) : null;

  const sourceVideo = resolve(
    outDir,
    videoIn || report?.rawVideoFile || report?.videoFile || "recording.mp4",
  );
  if (!existsSync(sourceVideo)) {
    throw new Error(`Source video not found: ${sourceVideo}`);
  }

  const info = probeVideoInfo(sourceVideo, ffprobe);
  const plan = planPath && existsSync(resolve(planPath))
    ? JSON.parse(readFileSync(resolve(planPath), "utf8"))
    : buildPolishPlan({
        report,
        timelineEvents,
        videoInfo: info,
        idleSpeed,
        enableZoom,
        zoomFactor,
        maxZooms,
        minZoomGapMs,
        extraRedactions,
      });

  const savedPlanPath = join(outDir, "polish-plan.json");
  writeFileSync(savedPlanPath, `${JSON.stringify(plan, null, 2)}\n`);

  const targetExt = format.replace(/^\./, "").toLowerCase();
  const outPath = resolve(outDir, videoOut || `polished.${targetExt}`);
  if (resolve(sourceVideo) === outPath) {
    throw new Error("Output path for polished video must differ from source video path.");
  }

  const W = plan.dimensions.width;
  const H = plan.dimensions.height;
  const idleSegs = plan.segments.filter((s) => s.kind === "idle");

  // Write pure-Node fast-forward PNG badge if any idle segments are accelerated
  let badgePngPath = null;
  if (idleSegs.length > 0 && hasFfmpegFilter(ffmpeg, "overlay")) {
    badgePngPath = join(outDir, ".ff-badge.png");
    writeFileSync(badgePngPath, renderFastForwardBadgePng(`>> ${idleSpeed}x FAST`));
  }

  // Construct self-contained FFmpeg filter_complex
  const chainParts = [];
  const segLabels = [];

  plan.segments.forEach((seg, idx) => {
    const sSec = (seg.startMs / 1000).toFixed(3);
    const eSec = (seg.endMs / 1000).toFixed(3);
    const ptsFactor = (1 / seg.speed).toFixed(6);
    const filters = [
      `trim=start=${sSec}:end=${eSec}`,
      `setpts=${ptsFactor}*(PTS-STARTPTS)`,
    ];
    if (seg.crop) {
      filters.push(`crop=${seg.crop.width}:${seg.crop.height}:${seg.crop.x}:${seg.crop.y}`);
      filters.push(`scale=${W}:${H}:flags=lanczos`);
    } else {
      filters.push(`scale=${W}:${H}`);
    }
    filters.push("setsar=1");
    const lbl = `seg${idx}`;
    segLabels.push(`[${lbl}]`);
    chainParts.push(`[0:v]${filters.join(",")}[${lbl}]`);
  });

  let curLabel = "vcat";
  if (segLabels.length === 1) {
    chainParts.push(`${segLabels[0]}null[${curLabel}]`);
  } else {
    chainParts.push(`${segLabels.join("")}concat=n=${segLabels.length}:v=1:a=0[${curLabel}]`);
  }

  // Apply semantic assertion highlight boxes & chroma-safe #111318 redaction masks
  if (hasFfmpegFilter(ffmpeg, "drawbox")) {
    const postBoxes = [];
    for (const hl of plan.highlights || []) {
      const t0 = (hl.editedStartMs / 1000).toFixed(3);
      const t1 = (hl.editedEndMs / 1000).toFixed(3);
      const color = hl.passed ? "0x22c55e@0.9" : "0xef4444@0.95";
      const r = hl.rect;
      postBoxes.push(
        `drawbox=x=${r.x}:y=${r.y}:w=${r.width}:h=${r.height}:color=${color}:t=3:enable='between(t,${t0},${t1})'`,
      );
    }
    for (const rd of plan.redactions || []) {
      const t0 = (rd.editedStartMs / 1000).toFixed(3);
      const t1 = (rd.editedEndMs / 1000).toFixed(3);
      const r = rd.rect;
      postBoxes.push(
        `drawbox=x=${r.x}:y=${r.y}:w=${r.width}:h=${r.height}:color=0x111318@1.0:t=fill:enable='between(t,${t0},${t1})'`,
      );
    }
    if (postBoxes.length > 0) {
      const nextLbl = "vbox";
      chainParts.push(`[${curLabel}]${postBoxes.join(",")}[${nextLbl}]`);
      curLabel = nextLbl;
    }
  }

  // Overlay pure-Node `>> 4x FAST` PNG badge during accelerated idle spans
  const inputs = ["-y", "-i", sourceVideo];
  if (badgePngPath) {
    inputs.push("-i", badgePngPath);
    const betweenExpr = idleSegs
      .map((s) => `between(t,${(s.editedStartMs / 1000).toFixed(3)},${(s.editedEndMs / 1000).toFixed(3)})`)
      .join("+");
    const nextLbl = "vff";
    chainParts.push(
      `[${curLabel}][1:v]overlay=x=16:y=H-h-16:enable='${betweenExpr}'[${nextLbl}]`,
    );
    curLabel = nextLbl;
  }

  if (targetExt === "gif") {
    chainParts.push(`[${curLabel}]fps=${Math.min(fps, 18)},split[g0][g1]`);
    chainParts.push(`[g0]palettegen=stats_mode=diff[pal]`);
    chainParts.push(`[g1][pal]paletteuse=dither=bayer:bayer_scale=5[vout]`);
  } else {
    chainParts.push(`[${curLabel}]fps=${fps},format=yuv420p[vout]`);
  }

  const filterComplex = chainParts.join(";");
  const codecArgs =
    targetExt === "webm"
      ? ["-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0"]
      : targetExt === "gif"
        ? ["-loop", "0"]
        : ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-crf", String(Math.max(16, Math.min(34, Number(crf) || 25)))];

  return {
    ffmpeg,
    outDir,
    reportPath,
    report,
    sourceVideo,
    outPath,
    targetExt,
    plan,
    savedPlanPath,
    idleSegs,
    ffmpegArgs: [...inputs, "-filter_complex", filterComplex, "-map", "[vout]", ...codecArgs, outPath],
  };
}

function finalizePolishResult(ctx) {
  const qc = detectVideoFreezes(ctx.outPath, ctx.ffmpeg);
  let updatedReport = null;
  if (ctx.report && dirname(ctx.outPath) === ctx.outDir && ctx.targetExt !== "gif") {
    updatedReport = remapReportToPolishedTimeline(ctx.report, ctx.plan, basename(ctx.outPath));
    writeFileSync(ctx.reportPath, `${JSON.stringify(updatedReport, null, 2)}\n`);
  }
  return {
    sourceVideo: ctx.sourceVideo,
    polishedVideo: ctx.outPath,
    planPath: ctx.savedPlanPath,
    rawDurationMs: ctx.plan.rawDurationMs,
    editedDurationMs: ctx.plan.editedDurationMs,
    segments: ctx.plan.segments.length,
    idleAccelerated: ctx.idleSegs.length,
    zoomsApplied: ctx.plan.segments.filter((s) => s.kind === "zoom").length,
    redactionsApplied: ctx.plan.redactions.length,
    freezeCheck: qc,
    updatedReport,
  };
}

export function polishRecording(opts) {
  const ctx = buildPolishArgsAndMeta(opts);
  execFileSync(ctx.ffmpeg, ctx.ffmpegArgs, { stdio: "ignore", timeout: 180000 });
  return finalizePolishResult(ctx);
}

/**
 * Async variant emitting real-time FFmpeg `-progress pipe:1` percentage updates.
 */
export async function polishRecordingAsync({ onProgress = null, ...opts }) {
  if (onProgress) onProgress({ pct: 5, message: "Building polish plan" });
  const ctx = buildPolishArgsAndMeta(opts);
  const zooms = ctx.plan.segments.filter((s) => s.kind === "zoom").length;
  const totalSec = Math.max(0.5, ctx.plan.editedDurationMs / 1000);
  if (onProgress) {
    onProgress({
      pct: 10,
      message: `Encoding (${ctx.idleSegs.length} fast-fwd, ${zooms} zooms, ${ctx.plan.redactions.length} redacts)`,
    });
  }

  await new Promise((resolveDone, rejectDone) => {
    const proc = spawn(
      ctx.ffmpeg,
      ["-hide_banner", "-loglevel", "error", "-progress", "pipe:1", "-nostats", ...ctx.ffmpegArgs],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderrTail = "";
    let buf = "";
    let lastEmit = 0;
    const timer = setTimeout(() => {
      try { proc.kill("SIGKILL"); } catch { /* ignore */ }
      rejectDone(new Error("FFmpeg polish timed out after 180s"));
    }, 180000);

    proc.stderr?.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-500);
    });
    proc.stdout?.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";
      for (const line of lines) {
        if (line.startsWith("out_time_us=")) {
          const us = Number.parseInt(line.slice("out_time_us=".length), 10);
          if (Number.isFinite(us) && onProgress && Date.now() - lastEmit >= 300) {
            lastEmit = Date.now();
            const curSec = Math.min(totalSec, us / 1e6);
            const pct = Math.min(88, Math.max(10, Math.round(10 + (curSec / totalSec) * 78)));
            onProgress({
              pct,
              message: `Encoding ${Math.round((curSec / totalSec) * 100)}% (${curSec.toFixed(1)}s/${totalSec.toFixed(1)}s)`,
            });
          }
        }
      }
    });
    proc.once("error", (err) => { clearTimeout(timer); rejectDone(err); });
    proc.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolveDone();
      else rejectDone(new Error(`FFmpeg polish exited with code ${code}: ${stderrTail.trim()}`));
    });
  });

  if (onProgress) onProgress({ pct: 92, message: "Running freezedetect & remapping report.html" });
  const result = finalizePolishResult(ctx);
  if (onProgress) {
    onProgress({
      pct: 100,
      message: `${result.zoomsApplied} zoom(s), ${Math.round(result.rawDurationMs / 1000)}s→${Math.round(result.editedDurationMs / 1000)}s`,
    });
  }
  return result;
}

export { extname };

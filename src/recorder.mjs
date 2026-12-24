/**
 * Deterministic Spec Runner, Recon Explorer & Evidence Collector (v2).
 *
 * Self-contained Playwright execution engine:
 *   - Multi-page / popup surface tracking (`main`, `popup-1`, ...)
 *   - Live overlay updates (HUD, BDD pill, assertion toast, failure red flash, >800ms wait banner)
 *   - Automatic per-assertion screenshot (`shots/<id>.png`), DOM snapshot (`dom/<id>.html`),
 *     correlated network log (`net/requests.jsonl`), and console/error stream (`console.jsonl`)
 *   - `ffprobe` duration calibration (`videoOffsetMs`) so timeline seeking hits the exact frame
 *   - Automatic 3-second failure clip slicing (`failures/<id>.mp4`) via `ffmpeg`
 *   - Detailed `timeline-events.json` (steps, chapters, clicks, bounding boxes, idle waits, redaction rects)
 *     consumed directly by our self-contained native video polish engine (`src/polish.mjs`)
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { findFfmpeg, findFfprobe, launchBrowser, probeVideoDurationMs } from "./browser.mjs";
import {
  SegmentedScreencastRecorder,
  concatFromManifest,
  sliceFromManifest,
  supportsPlaywrightScreencast,
} from "./segmented-recorder.mjs";
import { OVERLAY_INIT_SCRIPT } from "./overlay.mjs";

const DEFAULT_SECRET_PATTERNS = [
  { name: "openai_or_sk_key", regex: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "github_pat", regex: /\bgh[pousr]_[A-Za-z0-9]{24,}\b/ },
  { name: "aws_access_key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "jwt_token", regex: /\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/ },
  { name: "bearer_header", regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/ },
];

function rewriteUrlBase(rawUrl, baseUrlOverride) {
  if (!baseUrlOverride || !rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const target = new URL(baseUrlOverride);
    parsed.protocol = target.protocol;
    parsed.host = target.host;
    return parsed.toString();
  } catch {
    if (rawUrl.startsWith("/")) {
      return new URL(rawUrl, baseUrlOverride).toString();
    }
    return rawUrl;
  }
}

function toRegex(pattern) {
  if (pattern instanceof RegExp) return pattern;
  if (typeof pattern === "string") {
    if (pattern.startsWith("regex:")) {
      return new RegExp(pattern.slice(6));
    }
    const m = /^\/(.+)\/([dgimsuvy]*)$/.exec(pattern);
    if (m && (m[2] === "" || /[\\^$*+?()[\]{}|]/.test(m[1]))) {
      return new RegExp(m[1], m[2]);
    }
    // Escape plain string / URL path substring like "/api/slow-sync"
    return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  }
  return /.*/;
}

export function resolveLocator(page, spec) {
  if (!spec || typeof spec !== "object") {
    throw new Error(`Invalid locator spec: ${JSON.stringify(spec)}`);
  }
  let loc;
  if (spec.testId) {
    loc = page.locator(`[data-testid=${JSON.stringify(spec.testId)}]`);
  } else if (spec.role) {
    const opts = {};
    if (spec.name !== undefined) {
      opts.name =
        typeof spec.name === "string" && spec.name.startsWith("/") && spec.name.lastIndexOf("/") > 0
          ? toRegex(spec.name)
          : spec.name;
    }
    if (spec.exact !== undefined) opts.exact = Boolean(spec.exact);
    loc = page.getByRole(spec.role, opts);
  } else if (spec.label) {
    loc = page.getByLabel(spec.label, { exact: Boolean(spec.exact) });
  } else if (spec.placeholder) {
    loc = page.getByPlaceholder(spec.placeholder, { exact: Boolean(spec.exact) });
  } else if (spec.text) {
    const t =
      typeof spec.text === "string" && spec.text.startsWith("/") && spec.text.lastIndexOf("/") > 0
        ? toRegex(spec.text)
        : spec.text;
    loc = page.getByText(t, { exact: Boolean(spec.exact) });
  } else if (spec.css || spec.selector) {
    loc = page.locator(spec.css || spec.selector);
  } else {
    throw new Error(`Unsupported locator spec: ${JSON.stringify(spec)}`);
  }

  if (spec.hasText) {
    loc = loc.filter({ hasText: spec.hasText });
  }
  if (typeof spec.nth === "number") {
    loc = loc.nth(spec.nth);
  }
  return loc;
}

export function describeLocator(spec) {
  if (!spec) return "(global)";
  if (spec.testId) return `[data-testid="${spec.testId}"]`;
  if (spec.role) return `role=${spec.role}${spec.name ? `[name=${String(spec.name)}]` : ""}`;
  if (spec.label) return `label="${spec.label}"`;
  if (spec.placeholder) return `placeholder="${spec.placeholder}"`;
  if (spec.text) return `text=${String(spec.text)}`;
  return String(spec.css || spec.selector || JSON.stringify(spec));
}

async function safeBoundingBox(locator, viewport) {
  try {
    const box = await locator.first().boundingBox({ timeout: 1200 });
    if (!box || box.width <= 0 || box.height <= 0) return null;
    const x = Math.max(0, Math.round(box.x));
    const y = Math.max(0, Math.round(box.y));
    const width = Math.min(viewport.width - x, Math.round(box.width));
    const height = Math.min(viewport.height - y, Math.round(box.height));
    if (width <= 0 || height <= 0) return null;
    return { x, y, width, height };
  } catch {
    return null;
  }
}

async function collectRedactionRects(page, selectors, viewport) {
  if (!Array.isArray(selectors) || selectors.length === 0) return [];
  const rects = [];
  for (const sel of selectors) {
    try {
      const loc = page.locator(sel);
      const count = await loc.count();
      for (let i = 0; i < Math.min(count, 12); i++) {
        const box = await loc.nth(i).boundingBox({ timeout: 400 });
        if (!box || box.width <= 0 || box.height <= 0) continue;
        // Pad by >= 6px for yuv420p 2x2 chroma subsampling safety
        const pad = 6;
        const x = Math.max(0, Math.floor(box.x - pad));
        const y = Math.max(0, Math.floor(box.y - pad));
        const width = Math.min(viewport.width - x, Math.ceil(box.width + pad * 2));
        const height = Math.min(viewport.height - y, Math.ceil(box.height + pad * 2));
        if (width > 0 && height > 0) {
          rects.push({ selector: sel, x, y, width, height });
        }
      }
    } catch {
      // Ignore transient selector misses
    }
  }
  return rects;
}

function getByJsonPath(obj, pathExpr) {
  if (!pathExpr) return obj;
  const parts = String(pathExpr)
    .replace(/^\$\.?/, "")
    .split(/\.|\[|\]/)
    .filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[p];
  }
  return cur;
}

export async function runRecon({ url, outPath, headless = true, timeoutMs = 15000, onProgress = null }) {
  if (onProgress) onProgress({ pct: 10, message: "Launching browser", currentItem: url });
  const browser = await launchBrowser({ headless });
  try {
    const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    const page = await context.newPage();
    const apiCalls = [];
    const consoleErrors = [];

    page.on("response", async (res) => {
      const req = res.request();
      const rt = req.resourceType();
      if (rt === "xhr" || rt === "fetch") {
        apiCalls.push({
          method: req.method(),
          url: res.url(),
          status: res.status(),
        });
      }
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      consoleErrors.push(err?.message || String(err));
    });

    if (onProgress) onProgress({ pct: 35, message: "Opening page & waiting for network idle", currentItem: url });
    await page.goto(url, { waitUntil: "networkidle", timeout: timeoutMs }).catch(() =>
      page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs }),
    );

    if (onProgress) onProgress({ pct: 75, message: "Scanning DOM controls & testIds", currentItem: url });

    const inventory = await page.evaluate(() => {
      const testIds = [...document.querySelectorAll("[data-testid]")]
        .slice(0, 80)
        .map((el) => ({
          testId: el.getAttribute("data-testid"),
          tag: el.tagName.toLowerCase(),
          text: (el.textContent || "").trim().slice(0, 60),
        }));
      const interactive = [...document.querySelectorAll("button, a[href], input, textarea, select, [role='button'], [role='tab'], [role='row']")]
        .slice(0, 80)
        .map((el) => ({
          tag: el.tagName.toLowerCase(),
          id: el.id || null,
          role: el.getAttribute("role") || null,
          testId: el.getAttribute("data-testid") || null,
          name:
            el.getAttribute("aria-label") ||
            el.getAttribute("placeholder") ||
            (el.textContent || "").trim().slice(0, 60) ||
            null,
          type: el.getAttribute("type") || null,
        }));
      return {
        title: document.title,
        lang: document.documentElement.lang || null,
        testIds,
        interactive,
      };
    });

    const recon = {
      reconAt: new Date().toISOString(),
      baseUrl: url,
      pageTitle: inventory.title,
      lang: inventory.lang,
      discoveredTestIds: inventory.testIds,
      interactiveElements: inventory.interactive,
      observedApiCalls: apiCalls.slice(0, 50),
      initialConsoleErrors: consoleErrors,
    };
    if (outPath) {
      writeFileSync(outPath, `${JSON.stringify(recon, null, 2)}\n`);
    }
    await context.close();
    return recon;
  } finally {
    await browser.close();
  }
}

export async function executeSpec({
  spec,
  specHash = null,
  contract = null,
  outDir,
  recordVideo = true,
  recordMode = "segmented",
  segmentSec = 10,
  recordFps = 12,
  captureArtifacts = true,
  transcodeMp4 = true,
  baseUrlOverride = null,
  contextSetup = null,
  beforeExpectHook = null,
  stopAfterAssertionIds = null,
  onAssertionChecked = null,
  liveTracker = null,
  seedMode = "normal",
  headless = true,
}) {
  if (captureArtifacts || recordVideo) {
    mkdirSync(outDir, { recursive: true });
  }
  const shotsDir = join(outDir, "shots");
  const domDir = join(outDir, "dom");
  const netDir = join(outDir, "net");
  const failuresDir = join(outDir, "failures");
  if (captureArtifacts) {
    mkdirSync(shotsDir, { recursive: true });
    mkdirSync(domDir, { recursive: true });
    mkdirSync(netDir, { recursive: true });
  }

  const viewport = spec.viewport || { width: 1360, height: 860 };
  const redactSelectors = Array.isArray(spec.redactSelectors)
    ? spec.redactSelectors
    : ['input[type="password"]', "[data-redact]"];

  const ffmpegAvailable = Boolean(findFfmpeg());
  const useSegmented =
    recordVideo && recordMode !== "legacy" && ffmpegAvailable;
  const useLegacyRecordVideo = recordVideo && !useSegmented;

  const browser = await launchBrowser({ headless });
  const events = [];
  const netLogs = [];
  const consoleLogs = [];
  const redactionSpans = [];
  const vars = {};
  const surfaces = new Map(); // surfaceName -> { page, video, segRecorder? }
  const segRecorders = new Map(); // surfaceName -> SegmentedScreencastRecorder
  let popupCount = 0;
  let reqSeq = 0;

  try {
    const context = await browser.newContext({
      viewport,
      ...(spec.extraHTTPHeaders ? { extraHTTPHeaders: spec.extraHTTPHeaders } : {}),
      ...(useLegacyRecordVideo ? { recordVideo: { dir: outDir, size: viewport } } : {}),
    });

    if (recordVideo) {
      await context.addInitScript(OVERLAY_INIT_SCRIPT, redactSelectors);
    }
    if (typeof contextSetup === "function") {
      await contextSetup({ context, spec, viewport });
    }

    // Calibrate t0 right before newPage() so videoOffsetMs drift is minimal
    const startedAt = Date.now();
    const nowMs = () => Math.max(0, Date.now() - startedAt);

    const attachPageListeners = async (page, surfaceName) => {
      surfaces.set(surfaceName, { page, surfaceName });

      if (useSegmented && supportsPlaywrightScreencast(page)) {
        const sr = new SegmentedScreencastRecorder({
          page,
          outDir,
          surface: surfaceName,
          width: viewport.width,
          height: viewport.height,
          fps: recordFps,
          segmentSec,
          onSegment: (seg, manifest) => {
            if (liveTracker && surfaceName === "main" && typeof liveTracker.recordSegment === "function") {
              liveTracker.recordSegment(seg, manifest);
            }
          },
          onGap: (gap, manifest) => {
            if (liveTracker && surfaceName === "main" && typeof liveTracker.recordVideoGap === "function") {
              liveTracker.recordVideoGap(gap, manifest);
            }
          },
        });
        segRecorders.set(surfaceName, sr);
        try {
          await sr.start();
        } catch {
          // Recording faults never abort acceptance
        }
      }

      if (recordVideo) {
        try {
          await page.exposeFunction("__lumenRecordEvent__", (ev) => {
            events.push({ ...ev, surface: surfaceName, source_ms: nowMs() });
          });
        } catch {
          // Ignore if already exposed on context
        }
      }

      const pendingReq = new Map();
      page.on("request", (req) => {
        pendingReq.set(req, { id: `req-${++reqSeq}`, startMs: nowMs() });
      });

      page.on("response", async (res) => {
        const req = res.request();
        const meta = pendingReq.get(req) || { id: `req-${++reqSeq}`, startMs: nowMs() };
        pendingReq.delete(req);
        const endMs = nowMs();
        let bodyPreview = "";
        const ct = res.headers()["content-type"] || "";
        if (ct.includes("json") || ct.includes("text")) {
          try {
            const txt = await res.text();
            bodyPreview = txt.slice(0, 2048);
          } catch {
            bodyPreview = "";
          }
        }
        netLogs.push({
          id: meta.id,
          surface: surfaceName,
          method: req.method(),
          url: res.url(),
          resourceType: req.resourceType(),
          status: res.status(),
          startMs: meta.startMs,
          endMs,
          durationMs: Math.max(0, endMs - meta.startMs),
          bodyPreview,
        });
      });

      page.on("requestfailed", (req) => {
        const meta = pendingReq.get(req) || { id: `req-${++reqSeq}`, startMs: nowMs() };
        pendingReq.delete(req);
        const errText = req.failure()?.errorText || "requestfailed";
        // Ignore benign aborted navigations/media fetches
        if (errText.includes("ERR_ABORTED")) return;
        consoleLogs.push({
          type: "requestfailed",
          surface: surfaceName,
          atMs: nowMs(),
          method: req.method(),
          url: req.url(),
          text: `${req.method()} ${req.url()} failed: ${errText}`,
        });
      });

      page.on("console", (msg) => {
        const type = msg.type();
        if (type === "error" || type === "warning") {
          consoleLogs.push({
            type: `console.${type}`,
            surface: surfaceName,
            atMs: nowMs(),
            text: msg.text().slice(0, 1000),
          });
        }
      });

      page.on("pageerror", (err) => {
        consoleLogs.push({
          type: "pageerror",
          surface: surfaceName,
          atMs: nowMs(),
          text: (err?.stack || err?.message || String(err)).slice(0, 1500),
        });
      });
    };

    const mainPage = await context.newPage();
    await attachPageListeners(mainPage, "main");

    context.on("page", (popupPage) => {
      for (const entry of surfaces.values()) {
        if (entry.page === popupPage) return;
      }
      const name = `popup-${++popupCount}`;
      surfaces.set(name, { page: popupPage, surfaceName: name });
      events.push({ type: "popup_opened", surface: name, source_ms: nowMs() });
      void attachPageListeners(popupPage, name);
    });

    const getSurfacePage = (surfaceName = "main") => {
      const entry = surfaces.get(surfaceName);
      if (!entry) {
        throw new Error(`Unknown surface "${surfaceName}" (available: ${[...surfaces.keys()].join(", ")})`);
      }
      return entry.page;
    };

    const setOverlay = async (page, method, arg) => {
      if (!recordVideo) return;
      try {
        await page.evaluate(
          ([m, a]) => {
            window.__lumenOverlay__?.[m]?.(a);
          },
          [method, arg],
        );
      } catch {
        // Ignore during navigation
      }
    };

    const moveCursorSmooth = async (page, box) => {
      if (!recordVideo || !box) return;
      const cx = Math.round(box.x + box.width / 2);
      const cy = Math.round(box.y + box.height / 2);
      try {
        await page.mouse.move(cx, cy, { steps: 7 });
        events.push({ type: "move", x: cx, y: cy, source_ms: nowMs() });
      } catch {
        // Ignore if detached
      }
    };

    const runTimedWait = async (page, label, waitFn) => {
      const wStart = nowMs();
      let timer = null;
      if (recordVideo) {
        timer = setTimeout(() => {
          setOverlay(page, "setWait", label);
        }, 800);
      }
      try {
        return await waitFn();
      } finally {
        if (timer) clearTimeout(timer);
        await setOverlay(page, "setWait", "");
        const wEnd = nowMs();
        if (wEnd - wStart >= 2200) {
          events.push({
            type: "idle",
            label,
            startMs: wStart,
            endMs: wEnd,
          });
        }
      }
    };

    const isProbeRun = !recordVideo && !captureArtifacts;
    const runAction = async (act) => {
      const surfaceName = act.surface || "main";
      const page = getSurfacePage(surfaceName);
      const rawTimeout = act.timeoutMs || 15000;
      const timeout = isProbeRun ? Math.min(rawTimeout, 2800) : rawTimeout;

      switch (act.action) {
        case "goto": {
          const targetUrl = rewriteUrlBase(act.url, baseUrlOverride);
          await runTimedWait(page, `Navigating to ${targetUrl}`, () =>
            page.goto(targetUrl, { waitUntil: act.waitUntil || "domcontentloaded", timeout }),
          );
          break;
        }
        case "click":
        case "dblclick":
        case "hover": {
          const loc = resolveLocator(page, act.target);
          const box = await safeBoundingBox(loc, viewport);
          await moveCursorSmooth(page, box);
          if (box) {
            events.push({
              type: "target_box",
              action: act.action,
              rect: box,
              source_ms: nowMs(),
            });
          }
          if (act.action === "click") await loc.click({ timeout });
          else if (act.action === "dblclick") await loc.dblclick({ timeout });
          else await loc.hover({ timeout });
          break;
        }
        case "fill":
        case "type": {
          const loc = resolveLocator(page, act.target);
          const box = await safeBoundingBox(loc, viewport);
          await moveCursorSmooth(page, box);
          const val = String(act.value ?? "");
          if (act.action === "fill") {
            await loc.fill(val, { timeout });
          } else {
            await loc.pressSequentially(val, { delay: act.delayMs ?? 28, timeout });
          }
          events.push({
            type: "typing",
            sensitive: Boolean(act.sensitive),
            characters: val.length,
            rect: box,
            source_ms: nowMs(),
          });
          break;
        }
        case "press": {
          if (act.target) {
            const loc = resolveLocator(page, act.target);
            await loc.press(act.key, { timeout });
          } else {
            await page.keyboard.press(act.key);
          }
          break;
        }
        case "select": {
          const loc = resolveLocator(page, act.target);
          await loc.selectOption(act.value, { timeout });
          break;
        }
        case "check":
        case "uncheck": {
          const loc = resolveLocator(page, act.target);
          if (act.action === "check") await loc.check({ timeout });
          else await loc.uncheck({ timeout });
          break;
        }
        case "resize": {
          const w = Number(act.width) || 390;
          const h = Number(act.height) || 844;
          await page.setViewportSize({ width: w, height: h });
          events.push({ type: "resize", width: w, height: h, source_ms: nowMs() });
          break;
        }
        case "reload": {
          await runTimedWait(page, "Reloading page", () =>
            page.reload({ waitUntil: act.waitUntil || "domcontentloaded", timeout }),
          );
          break;
        }
        case "goBack": {
          await page.goBack({ waitUntil: act.waitUntil || "domcontentloaded", timeout });
          break;
        }
        case "waitFor": {
          if (act.until === "response") {
            const urlMatcher = toRegex(act.url);
            await runTimedWait(page, `Waiting for ${String(act.url)}`, () =>
              page.waitForResponse(
                (res) =>
                  urlMatcher.test(res.url()) &&
                  (act.status === undefined || res.status() === act.status),
                { timeout },
              ),
            );
          } else if (act.until === "dom") {
            const loc = resolveLocator(page, act.locator);
            await runTimedWait(page, `Waiting for ${describeLocator(act.locator)}`, () =>
              loc.first().waitFor({ state: act.state || "visible", timeout }),
            );
          } else if (act.until === "popup") {
            const targetSurface = act.popupSurface || `popup-${Math.max(1, popupCount)}`;
            await runTimedWait(page, `Waiting for ${targetSurface}`, async () => {
              const deadline = Date.now() + timeout;
              while (!surfaces.has(targetSurface) && Date.now() < deadline) {
                await new Promise((r) => setTimeout(r, 80));
              }
              if (!surfaces.has(targetSurface)) {
                throw new Error(`Timed out waiting for popup surface "${targetSurface}".`);
              }
            });
          } else if (act.until === "networkidle") {
            await runTimedWait(page, "Waiting for network idle", () =>
              page.waitForLoadState("networkidle", { timeout }),
            );
          }
          break;
        }
        case "openPopup": {
          const popupPromise = context.waitForEvent("page", { timeout });
          const loc = resolveLocator(page, act.target);
          const box = await safeBoundingBox(loc, viewport);
          await moveCursorSmooth(page, box);
          await loc.click({ timeout });
          const newPage = await popupPromise;
          // Wait until popup navigates past initial about:blank and finishes loading DOM
          const deadline = Date.now() + Math.min(timeout, 5000);
          while (newPage.url() === "about:blank" && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 40));
          }
          await newPage.waitForLoadState("load", { timeout }).catch(() =>
            newPage.waitForLoadState("domcontentloaded", { timeout }),
          );
          break;
        }
        case "closeSurface": {
          const targetName = act.surface || `popup-${popupCount}`;
          if (targetName !== "main" && surfaces.has(targetName)) {
            await surfaces.get(targetName).page.close();
          }
          break;
        }
        case "http": {
          const targetUrl = rewriteUrlBase(act.url, baseUrlOverride);
          const bodyPayload =
            seedMode === "empty" && act.emptySeedBody !== undefined
              ? act.emptySeedBody
              : act.body;
          const res = await fetch(targetUrl, {
            method: act.method || "POST",
            headers: {
              "content-type": "application/json",
              ...(act.headers || {}),
            },
            ...(bodyPayload !== undefined ? { body: JSON.stringify(bodyPayload) } : {}),
          });
          if (act.as) {
            const ct = res.headers.get("content-type") || "";
            vars[act.as] = ct.includes("json") ? await res.json() : await res.text();
          }
          break;
        }
        case "read": {
          const loc = resolveLocator(page, act.locator);
          const prop = act.property || "text";
          let val;
          if (prop === "value") val = await loc.first().inputValue({ timeout });
          else if (prop === "attr") val = await loc.first().getAttribute(act.attr, { timeout });
          else val = await loc.first().textContent({ timeout });
          if (act.as) {
            vars[act.as] = typeof val === "string" ? val.trim() : val;
          }
          break;
        }
        case "screenshot": {
          if (captureArtifacts) {
            const safe = String(act.name || `step-${nowMs()}`).replace(/[^a-zA-Z0-9._-]+/g, "-");
            const file = safe.endsWith(".png") ? safe : `${safe}.png`;
            await page.screenshot({ path: join(shotsDir, file) });
          }
          break;
        }
        case "raw": {
          await act.fn({ page, vars });
          break;
        }
        default:
          throw new Error(`Unknown action "${act.action}".`);
      }

      if (typeof act.settleMs === "number" && act.settleMs > 0) {
        await page.waitForTimeout(Math.min(act.settleMs, 10000));
      }

      // Sample redaction bounding boxes while active
      if (recordVideo && redactSelectors.length > 0) {
        const rects = await collectRedactionRects(page, redactSelectors, viewport);
        if (rects.length > 0) {
          const t = nowMs();
          for (const r of rects) {
            redactionSpans.push({
              startMs: Math.max(0, t - 250),
              endMs: t + 1500,
              rect: { x: r.x, y: r.y, width: r.width, height: r.height },
              selector: r.selector,
            });
          }
        }
      }
    };

    const evalDomMatcher = async (page, exp, timeout) => {
      if (exp.matcher === "noOverflowX") {
        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        const passed = metrics.scrollWidth <= metrics.innerWidth + 1;
        return {
          passed,
          actual: `scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth}`,
          expected: "scrollWidth <= innerWidth",
          matchCount: 1,
          domHtml: null,
          rect: null,
        };
      }

      const loc = resolveLocator(page, exp.locator);
      const matchCount = await loc.count();
      const rect = matchCount > 0 ? await safeBoundingBox(loc, viewport) : null;
      let domHtml = null;
      if (captureArtifacts && matchCount > 0) {
        try {
          domHtml = await loc.first().evaluate((el) => el.outerHTML.slice(0, 4096));
        } catch {
          domHtml = null;
        }
      }

      const refVal =
        exp.ref !== undefined
          ? exp.refPath
            ? getByJsonPath(vars[exp.ref], exp.refPath)
            : vars[exp.ref]
          : undefined;
      const expectedVal = refVal !== undefined ? String(refVal) : exp.value;

      switch (exp.matcher) {
        case "countEquals":
          return {
            passed: matchCount === Number(expectedVal),
            actual: matchCount,
            expected: Number(expectedVal),
            matchCount,
            domHtml,
            rect,
          };
        case "countAtLeast":
          return {
            passed: matchCount >= Number(expectedVal),
            actual: matchCount,
            expected: `>= ${Number(expectedVal)}`,
            matchCount,
            domHtml,
            rect,
          };
        case "visible": {
          const vis = matchCount > 0 ? await loc.first().isVisible() : false;
          return {
            passed: vis === (exp.value ?? true),
            actual: vis,
            expected: exp.value ?? true,
            matchCount,
            domHtml,
            rect,
          };
        }
        case "hidden": {
          const hidden = matchCount === 0 ? true : await loc.first().isHidden();
          return {
            passed: hidden === (exp.value ?? true),
            actual: hidden,
            expected: exp.value ?? true,
            matchCount,
            domHtml,
            rect,
          };
        }
        case "enabled":
        case "disabled": {
          if (matchCount === 0) {
            return { passed: false, actual: "(0 elements matched)", expected: exp.matcher, matchCount: 0, domHtml: null, rect: null };
          }
          const en = await loc.first().isEnabled({ timeout });
          const wantEnabled = exp.matcher === "enabled" ? (exp.value ?? true) : !(exp.value ?? true);
          return {
            passed: en === wantEnabled,
            actual: en ? "enabled" : "disabled",
            expected: wantEnabled ? "enabled" : "disabled",
            matchCount,
            domHtml,
            rect,
          };
        }
        case "valueEquals":
        case "valueIncludes": {
          if (matchCount === 0) {
            return { passed: false, actual: "(0 elements matched)", expected: expectedVal, matchCount: 0, domHtml: null, rect: null };
          }
          const actual = await loc.first().inputValue({ timeout });
          const passed =
            exp.matcher === "valueEquals"
              ? actual === String(expectedVal)
              : actual.includes(String(expectedVal));
          return { passed, actual, expected: String(expectedVal), matchCount, domHtml, rect };
        }
        case "attrEquals":
        case "attrIncludes": {
          if (matchCount === 0) {
            return { passed: false, actual: "(0 elements matched)", expected: expectedVal, matchCount: 0, domHtml: null, rect: null };
          }
          const actual = (await loc.first().getAttribute(exp.attr, { timeout })) ?? "";
          const passed =
            exp.matcher === "attrEquals"
              ? actual === String(expectedVal)
              : actual.includes(String(expectedVal));
          return {
            passed,
            actual: `${exp.attr}=${JSON.stringify(actual)}`,
            expected: `${exp.attr} ${exp.matcher === "attrEquals" ? "==" : "includes"} ${JSON.stringify(String(expectedVal))}`,
            matchCount,
            domHtml,
            rect,
          };
        }
        case "hasClass":
        case "notHasClass": {
          if (matchCount === 0) {
            return { passed: false, actual: "(0 elements matched)", expected: expectedVal, matchCount: 0, domHtml: null, rect: null };
          }
          const cls = (await loc.first().getAttribute("class", { timeout })) ?? "";
          const tokens = cls.split(/\s+/).filter(Boolean);
          const has = tokens.includes(String(expectedVal));
          return {
            passed: exp.matcher === "hasClass" ? has : !has,
            actual: cls,
            expected: `${exp.matcher}(${expectedVal})`,
            matchCount,
            domHtml,
            rect,
          };
        }
        case "textEquals":
        case "textEqualsRef":
        case "textIncludes":
        case "textIncludesRef":
        case "textNotIncludes":
        case "textMatches":
        default: {
          if (matchCount === 0) {
            return { passed: false, actual: "(0 elements matched)", expected: String(expectedVal), matchCount: 0, domHtml: null, rect: null };
          }
          const rawText = (await loc.first().textContent({ timeout })) ?? "";
          const actual = rawText.trim();
          let passed = false;
          if (exp.matcher === "textEquals" || exp.matcher === "textEqualsRef") {
            passed = actual === String(expectedVal).trim();
          } else if (exp.matcher === "textIncludes" || exp.matcher === "textIncludesRef") {
            passed = actual.includes(String(expectedVal));
          } else if (exp.matcher === "textNotIncludes") {
            passed = !actual.includes(String(expectedVal));
          } else if (exp.matcher === "textMatches") {
            const re = toRegex(expectedVal);
            passed = re.test(actual);
          }
          return {
            passed,
            actual: actual.slice(0, 1000),
            expected: String(expectedVal),
            matchCount,
            domHtml,
            rect,
          };
        }
      }
    };

    const evaluateExpectation = async (exp, { scenarioId, stepId, stepStartMs, stepSynthetic }) => {
      const surfaceName = exp.surface || "main";
      const page = getSurfacePage(surfaceName);
      const timeout = exp.timeoutMs || 8000;

      if (typeof beforeExpectHook === "function") {
        await beforeExpectHook({ page, exp, resolveLocator });
      }

      const atMs = nowMs();
      let result = {
        passed: false,
        actual: null,
        expected: exp.value ?? exp.matcher,
        matchCount: null,
        domHtml: null,
        networkRef: null,
        rect: null,
      };

      try {
        if (exp.kind === "dom") {
          // Auto-retry briefly (like Playwright web-first assertions) so SPA microtask renders right after fetch settle cleanly
          const pollWindowMs = recordVideo ? Math.min(timeout, 2500) : 200;
          const pollDeadline = Date.now() + pollWindowMs;
          let domOut = await evalDomMatcher(page, exp, timeout);
          while (!domOut.passed && Date.now() < pollDeadline) {
            await page.waitForTimeout(80);
            domOut = await evalDomMatcher(page, exp, timeout);
          }
          result = { ...result, ...domOut };
        } else if (exp.kind === "state") {
          // Reload and verify state persists
          const before = await evalDomMatcher(page, { ...exp, matcher: exp.innerMatcher || "textIncludes" }, timeout);
          await runTimedWait(page, "Reloading to verify persistence", () =>
            page.reload({ waitUntil: "domcontentloaded", timeout: 15000 }),
          );
          if (exp.waitAfterReload) {
            await runAction({ action: "waitFor", ...exp.waitAfterReload, surface: surfaceName });
          }
          const after = await evalDomMatcher(page, { ...exp, matcher: exp.innerMatcher || "textIncludes" }, timeout);
          result = {
            ...after,
            passed: before.passed && after.passed,
            actual: `beforeReload=${JSON.stringify(before.actual)} -> afterReload=${JSON.stringify(after.actual)}`,
            expected: `persistsAcrossReload(${JSON.stringify(after.expected)})`,
          };
        } else if (exp.kind === "net") {
          const method = exp.request?.method ? exp.request.method.toUpperCase() : null;
          const matches = netLogs.filter((entry) => {
            if (method && entry.method.toUpperCase() !== method) return false;
            if (exp.request?.sinceStep && entry.startMs < stepStartMs) return false;
            if (exp.request?.urlIncludes) return entry.url.includes(exp.request.urlIncludes);
            if (exp.request?.url) return toRegex(exp.request.url).test(entry.url);
            return true;
          });
          const latest = matches.at(-1) || null;
          result.networkRef = latest
            ? {
                id: latest.id,
                method: latest.method,
                url: latest.url,
                status: latest.status,
                durationMs: latest.durationMs,
                bodyPreview: latest.bodyPreview?.slice(0, 600) || "",
              }
            : null;
          result.matchCount = matches.length;

          if (exp.matcher === "noRequest") {
            result.passed = matches.length === 0;
            result.actual = `${matches.length} matching requests`;
            result.expected = "0 matching requests";
          } else if (exp.matcher === "countEquals") {
            result.passed = matches.length === Number(exp.value);
            result.actual = matches.length;
            result.expected = Number(exp.value);
          } else if (exp.matcher === "countAtLeast") {
            result.passed = matches.length >= Number(exp.value);
            result.actual = matches.length;
            result.expected = `>= ${Number(exp.value)}`;
          } else if (!latest) {
            result.passed = false;
            result.actual = "(no matching network request captured)";
            result.expected = `${method || "ANY"} ${String(exp.request?.url || exp.request?.urlIncludes)}`;
          } else if (exp.matcher === "status") {
            result.passed = latest.status === Number(exp.value);
            result.actual = latest.status;
            result.expected = Number(exp.value);
          } else if (exp.matcher === "bodyIncludes") {
            result.passed = (latest.bodyPreview || "").includes(String(exp.value));
            result.actual = (latest.bodyPreview || "").slice(0, 500);
            result.expected = String(exp.value);
          } else if (exp.matcher === "bodyJsonPath") {
            const parsed = JSON.parse(latest.bodyPreview || "{}");
            const val = getByJsonPath(parsed, exp.jsonPath);
            result.passed = val === exp.value;
            result.actual = val;
            result.expected = exp.value;
          }
        } else if (exp.kind === "integrity") {
          const sinceMs = exp.scope === "step" ? stepStartMs : 0;
          const errs = consoleLogs.filter((c) => c.atMs >= sinceMs);
          const consoleErrs = errs.filter((c) => c.type === "console.error");
          const pageErrs = errs.filter((c) => c.type === "pageerror");
          const failedReqs = errs.filter((c) => c.type === "requestfailed");
          const http5xx = netLogs.filter((n) => n.startMs >= sinceMs && n.status >= 500);

          if (exp.matcher === "noConsoleErrors") {
            result.passed = consoleErrs.length === 0;
            result.actual = consoleErrs.map((e) => e.text);
            result.expected = [];
          } else if (exp.matcher === "noPageErrors") {
            result.passed = pageErrs.length === 0;
            result.actual = pageErrs.map((e) => e.text);
            result.expected = [];
          } else if (exp.matcher === "noFailedRequests") {
            result.passed = failedReqs.length === 0;
            result.actual = failedReqs.map((e) => e.text);
            result.expected = [];
          } else if (exp.matcher === "noErrorStatus") {
            const badHttp = netLogs.filter((n) => n.startMs >= sinceMs && n.status >= 400);
            result.passed = badHttp.length === 0;
            result.actual = badHttp.map((n) => `${n.status} ${n.method} ${n.url}`);
            result.expected = [];
          } else {
            const allIssues = [
              ...consoleErrs.map((e) => `[console] ${e.text}`),
              ...pageErrs.map((e) => `[pageerror] ${e.text}`),
              ...failedReqs.map((e) => `[requestfailed] ${e.text}`),
              ...http5xx.map((n) => `[http ${n.status}] ${n.method} ${n.url}`),
            ];
            result.passed = allIssues.length === 0;
            result.actual = allIssues;
            result.expected = [];
          }
        } else if (exp.kind === "a11y") {
          const loc = resolveLocator(page, exp.locator);
          const count = await loc.count();
          result.matchCount = count;
          result.rect = count > 0 ? await safeBoundingBox(loc, viewport) : null;
          if (count === 0) {
            result.passed = false;
            result.actual = "(0 elements matched)";
            result.expected = exp.value || describeLocator(exp.locator);
          } else if (exp.matcher === "roleExists") {
            result.passed = count > 0;
            result.actual = `${count} element(s) matched`;
            result.expected = ">= 1 accessible element";
          } else if (exp.matcher === "hasAccessibleName") {
            const info = await loc.first().evaluate((el) => ({
              ariaLabel: el.getAttribute("aria-label"),
              title: el.getAttribute("title"),
              placeholder: el.getAttribute("placeholder"),
              text: (el.textContent || "").trim().slice(0, 120),
            }));
            const computed = info.ariaLabel || info.text || info.placeholder || info.title || "";
            result.passed = exp.value
              ? computed.includes(String(exp.value))
              : computed.length > 0;
            result.actual = computed;
            result.expected = exp.value ? String(exp.value) : "(non-empty accessible name)";
          }
        } else if (exp.kind === "privacy") {
          const bodyText = await page.evaluate(() => document.body?.innerText || "");
          const currentUrl = page.url();
          const customPatterns = (exp.patterns || []).map((p, idx) => ({
            name: `custom_${idx + 1}`,
            regex: toRegex(p),
          }));
          const patterns = [...DEFAULT_SECRET_PATTERNS, ...customPatterns];
          const leaks = [];
          for (const pat of patterns) {
            if (pat.regex.test(bodyText)) leaks.push(`DOM matched ${pat.name}`);
            if (pat.regex.test(currentUrl)) leaks.push(`URL matched ${pat.name}`);
            for (const c of consoleLogs) {
              if (pat.regex.test(c.text)) {
                leaks.push(`Console matched ${pat.name}`);
                break;
              }
            }
          }
          result.passed = leaks.length === 0;
          result.actual = leaks;
          result.expected = [];
        } else if (exp.kind === "perf") {
          const elapsed = nowMs() - stepStartMs;
          const budget = Number(exp.value) || 3000;
          result.passed = elapsed <= budget;
          result.actual = `${elapsed}ms`;
          result.expected = `<= ${budget}ms`;
        }
      } catch (err) {
        result.passed = false;
        result.actual = `Error: ${err?.message || String(err)}`;
      }

      const factText =
        exp.fact ||
        `${exp.kind}.${exp.matcher}(${describeLocator(exp.locator)}) => ${JSON.stringify(result.expected)}`;

      if (recordVideo) {
        await setOverlay(page, "toastAssertion", {
          id: exp.id,
          fact: factText,
          passed: result.passed,
        });
      }

      let screenshotRel = null;
      let domRel = null;
      if (captureArtifacts) {
        screenshotRel = `shots/${exp.id}.png`;
        try {
          await page.screenshot({ path: join(shotsDir, `${exp.id}.png`) });
        } catch {
          screenshotRel = null;
        }
        if (result.domHtml) {
          domRel = `dom/${exp.id}.html`;
          writeFileSync(join(domDir, `${exp.id}.html`), result.domHtml);
        }
      }

      events.push({
        type: "assert",
        id: exp.id,
        scenarioId,
        stepId,
        surface: surfaceName,
        passed: result.passed,
        fact: factText,
        rect: result.rect,
        source_ms: atMs,
      });

      return {
        id: exp.id,
        scenarioId,
        stepId,
        surface: surfaceName,
        covers: exp.covers || [],
        dimension: exp.dimension || null,
        kind: exp.kind,
        locator: exp.locator ? describeLocator(exp.locator) : null,
        locatorSpec: exp.locator || null,
        matchCount: result.matchCount,
        matcher: exp.matcher,
        fact: factText,
        expected: result.expected,
        actual: result.actual,
        passed: Boolean(result.passed),
        atMs,
        videoAtMs: atMs, // Calibrated post-close once ffprobe measures videoOffsetMs
        screenshot: screenshotRel,
        domSnapshot: domRel,
        networkRef: result.networkRef,
        rect: result.rect,
        synthetic: Boolean(stepSynthetic || exp.synthetic),
        flaky: false,
        falsifiableBy: exp.falsifiableBy || null,
        falsifiability: "declared",
        falsifiedBy: [],
      };
    };

    // Run `given` setup block
    for (const act of spec.given || []) {
      await runAction(act);
    }

    const scenarioReports = [];
    const flatAssertions = [];
    const totalScenarios = spec.scenarios.length;
    const remainingTargets = stopAfterAssertionIds ? new Set(stopAfterAssertionIds) : null;

    if (liveTracker) {
      liveTracker.seedScenarios(spec.scenarios);
    }

    for (let sIdx = 0; sIdx < totalScenarios; sIdx++) {
      if (remainingTargets && remainingTargets.size === 0) {
        break;
      }
      const scenario = spec.scenarios[sIdx];
      if (liveTracker) {
        liveTracker.scenarioStart(scenario.id, scenario.title);
      }
      const sStartMs = nowMs();
      events.push({
        type: "chapter",
        phase: "start",
        scenarioId: scenario.id,
        title: scenario.title,
        covers: scenario.covers,
        source_ms: sStartMs,
      });

      await setOverlay(mainPage, "setPill", scenario.title);
      await setOverlay(
        mainPage,
        "setHud",
        `${(scenario.covers || []).join(",")} · ${scenario.id} (${sIdx + 1}/${totalScenarios})`,
      );

      const stepReports = [];
      const scenarioAssertions = [];
      let scenarioError = null;

      for (const step of scenario.steps) {
        const stepStartMs = nowMs();
        const stepSynthetic = step.do?.action === "raw";
        const stepAssertions = [];
        let stepActionError = null;

        if (step.do) {
          try {
            await runAction(step.do);
          } catch (err) {
            stepActionError = err?.message || String(err);
            scenarioError = stepActionError;
          }
        }

        if (Array.isArray(step.expect)) {
          for (const exp of step.expect) {
            await setOverlay(
              mainPage,
              "setHud",
              `${(exp.covers || scenario.covers || []).join(",")} · ${scenario.id} (${sIdx + 1}/${totalScenarios}) · ${exp.id}`,
            );
            if (stepActionError) {
              const failedAt = nowMs();
              let errShot = null;
              if (captureArtifacts) {
                errShot = `shots/${exp.id}.png`;
                try {
                  await getSurfacePage(exp.surface || "main").screenshot({
                    path: join(shotsDir, `${exp.id}.png`),
                  });
                } catch {
                  errShot = null;
                }
              }
              const abortedAssertion = {
                id: exp.id,
                scenarioId: scenario.id,
                stepId: step.id,
                surface: exp.surface || "main",
                covers: exp.covers || [],
                dimension: exp.dimension || null,
                kind: exp.kind,
                locator: exp.locator ? describeLocator(exp.locator) : null,
                locatorSpec: exp.locator || null,
                matchCount: 0,
                matcher: exp.matcher,
                fact: exp.fact || `${exp.id} (${exp.kind}.${exp.matcher})`,
                expected: exp.value ?? exp.matcher,
                actual: `Action failed before expectation: ${stepActionError}`,
                passed: false,
                atMs: failedAt,
                videoAtMs: failedAt,
                screenshot: errShot,
                domSnapshot: null,
                networkRef: null,
                rect: null,
                synthetic: Boolean(stepSynthetic || exp.synthetic),
                flaky: false,
                falsifiableBy: exp.falsifiableBy || null,
                falsifiability: "declared",
                falsifiedBy: [],
              };
              await setOverlay(mainPage, "toastAssertion", {
                id: exp.id,
                fact: abortedAssertion.actual,
                passed: false,
              });
              stepAssertions.push(abortedAssertion);
              scenarioAssertions.push(abortedAssertion);
              flatAssertions.push(abortedAssertion);
              if (remainingTargets) remainingTargets.delete(abortedAssertion.id);
              if (onAssertionChecked) onAssertionChecked({ assertion: abortedAssertion, scenarioId: scenario.id, scenarioIndex: sIdx + 1, totalScenarios });
              if (liveTracker) liveTracker.recordAssertion(abortedAssertion);
            } else {
              const evaluated = await evaluateExpectation(exp, {
                scenarioId: scenario.id,
                stepId: step.id,
                stepStartMs,
                stepSynthetic,
              });
              stepAssertions.push(evaluated);
              scenarioAssertions.push(evaluated);
              flatAssertions.push(evaluated);
              if (remainingTargets) remainingTargets.delete(evaluated.id);
              if (onAssertionChecked) onAssertionChecked({ assertion: evaluated, scenarioId: scenario.id, scenarioIndex: sIdx + 1, totalScenarios });
              if (liveTracker) liveTracker.recordAssertion(evaluated);
            }
          }
        }

        const stepEndMs = nowMs();
        const stepStatus = stepActionError
          ? "fail"
          : stepAssertions.length === 0
            ? "setup"
            : stepAssertions.every((a) => a.passed)
              ? "pass"
              : "fail";

        stepReports.push({
          id: step.id,
          action: step.do?.action || null,
          startMs: stepStartMs,
          endMs: stepEndMs,
          status: stepStatus,
          error: stepActionError,
          synthetic: stepSynthetic,
          assertions: stepAssertions,
        });
      }

      if (recordVideo) {
        // Brief pause after scenario assertions so toast is readable on video
        await mainPage.waitForTimeout(450);
      }

      const sEndMs = nowMs();
      events.push({
        type: "chapter",
        phase: "end",
        scenarioId: scenario.id,
        title: scenario.title,
        source_ms: sEndMs,
      });

      const hasAssertions = scenarioAssertions.length > 0;
      const anyFailed = scenarioAssertions.some((a) => !a.passed) || Boolean(scenarioError);
      const status = anyFailed ? "fail" : !hasAssertions ? "inconclusive" : "pass";

      scenarioReports.push({
        id: scenario.id,
        title: scenario.title,
        covers: scenario.covers || [],
        dimensions: scenario.dimensions || [],
        startMs: sStartMs,
        endMs: sEndMs,
        videoStartMs: sStartMs,
        videoEndMs: sEndMs,
        status,
        inconclusive: !hasAssertions,
        steps: stepReports,
        assertions: scenarioAssertions,
      });
      if (liveTracker) {
        liveTracker.scenarioEnd(
          scenario.id,
          status,
          scenarioAssertions.filter((a) => a.passed).length,
          scenarioAssertions.filter((a) => !a.passed).length,
        );
      }
    }

    await setOverlay(mainPage, "setPill", "");
    await setOverlay(mainPage, "setHud", "");

    const durationMs = nowMs();

    // Collect video handles for main and any popup surfaces before closing context
    const surfaceVideoHandles = [];
    const segManifests = {};
    if (useSegmented) {
      for (const [sName, sr] of segRecorders.entries()) {
        try {
          segManifests[sName] = await sr.stop();
        } catch {
          segManifests[sName] = sr.manifest;
        }
      }
    } else if (useLegacyRecordVideo) {
      for (const [sName, entry] of surfaces.entries()) {
        const vid = entry.page.video();
        if (vid) surfaceVideoHandles.push({ surfaceName: sName, video: vid });
      }
    }

    await context.close();

    // Persist videos & calibrate videoOffsetMs via ffprobe
    const surfaceVideos = {};
    const videoGaps = [];
    let videoFile = null;
    let videoPath = null;
    let videoOffsetMs = 0;
    let alignment = "unrecorded";
    let evidenceStatus = recordVideo ? "complete" : "unrecorded";
    let videoManifest = null;

    if (useSegmented) {
      const ffmpeg = findFfmpeg();
      for (const [surfaceName, manifest] of Object.entries(segManifests)) {
        const baseStem = surfaceName === "main" ? "recording" : `recording-${surfaceName}`;
        const mp4Path = join(outDir, `${baseStem}.mp4`);
        const concatRes = concatFromManifest(
          join(outDir, "segments", surfaceName, "manifest.json"),
          mp4Path,
          ffmpeg,
        );
        if (concatRes.ok) {
          surfaceVideos[surfaceName] = `${baseStem}.mp4`;
          if (surfaceName === "main") {
            videoFile = `${baseStem}.mp4`;
            videoPath = mp4Path;
            alignment = manifest.gaps?.length ? "screencast-segmented-with-gaps" : "screencast-segmented";
          }
        } else if (manifest.segments?.length > 0) {
          // Segments remain independently playable even if derived concat fails
          surfaceVideos[surfaceName] = manifest.segments[0].file;
          if (surfaceName === "main") {
            evidenceStatus = "segmented_only";
            alignment = "screencast-segmented-only";
          }
        } else if (surfaceName === "main") {
          evidenceStatus = "degraded";
        }
        if (surfaceName === "main") {
          videoManifest = `segments/${surfaceName}/manifest.json`;
          if (Array.isArray(manifest.gaps) && manifest.gaps.length > 0) {
            videoGaps.push(...manifest.gaps);
            if (evidenceStatus === "complete") evidenceStatus = "degraded_gaps";
          }
        }
      }

      // Apply exact 1:1 timestamps (segmented screencast is real-clock paced)
      for (const a of flatAssertions) {
        a.videoAtMs = Math.max(0, a.atMs);
      }
      for (const sc of scenarioReports) {
        sc.videoStartMs = Math.max(0, sc.startMs);
        sc.videoEndMs = Math.max(sc.videoStartMs + 100, sc.endMs);
      }

      // Extract 3-second failure clips directly from segments manifest (works across segment boundaries!)
      if (ffmpeg && segManifests.main?.segments?.length > 0) {
        const mainManifestPath = join(outDir, "segments", "main", "manifest.json");
        const failedAssertions = flatAssertions.filter((a) => !a.passed);
        if (failedAssertions.length > 0) {
          mkdirSync(failuresDir, { recursive: true });
          for (const fa of failedAssertions) {
            const clipRel = `failures/${fa.id}.mp4`;
            const clipAbs = join(outDir, clipRel);
            const sliceRes = sliceFromManifest({
              manifestPath: mainManifestPath,
              startMs: Math.max(0, fa.videoAtMs - 1500),
              endMs: fa.videoAtMs + 1500,
              outPath: clipAbs,
              ffmpegPath: ffmpeg,
            });
            fa.failureClip = sliceRes.ok ? clipRel : null;
          }
        }
      }
    } else if (useLegacyRecordVideo) {
      const ffmpeg = transcodeMp4 ? findFfmpeg() : null;
      const ffprobe = findFfprobe();

      for (const { surfaceName, video } of surfaceVideoHandles) {
        let rawPath = null;
        try {
          rawPath = await video.path();
        } catch {
          rawPath = null;
        }
        if (!rawPath || !existsSync(rawPath)) continue;

        const baseStem = surfaceName === "main" ? "recording" : `recording-${surfaceName}`;
        const webmPath = join(outDir, `${baseStem}.webm`);
        if (rawPath !== webmPath) {
          renameSync(rawPath, webmPath);
        }

        let finalFile = `${baseStem}.webm`;
        let finalPath = webmPath;

        if (ffmpeg) {
          const mp4Path = join(outDir, `${baseStem}.mp4`);
          try {
            execFileSync(
              ffmpeg,
              [
                "-y",
                "-i",
                webmPath,
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                "-crf",
                "23",
                mp4Path,
              ],
              { stdio: "ignore", timeout: 90000 },
            );
            finalFile = `${baseStem}.mp4`;
            finalPath = mp4Path;
          } catch {
            // Keep .webm if libx264 unavailable
          }
        }

        surfaceVideos[surfaceName] = finalFile;
        if (surfaceName === "main") {
          videoFile = finalFile;
          videoPath = finalPath;
          const probedMs = probeVideoDurationMs(webmPath, ffprobe) ?? probeVideoDurationMs(finalPath, ffprobe);
          if (probedMs !== null) {
            videoOffsetMs = Math.max(0, Math.min(3000, durationMs - probedMs));
            alignment = "ffprobe-calibrated";
          } else {
            videoOffsetMs = 0;
            alignment = "approximate";
          }
        }
      }

      // Apply calibrated videoOffsetMs to all assertion & scenario timestamps
      for (const a of flatAssertions) {
        a.videoAtMs = Math.max(0, a.atMs - videoOffsetMs);
      }
      for (const sc of scenarioReports) {
        sc.videoStartMs = Math.max(0, sc.startMs - videoOffsetMs);
        sc.videoEndMs = Math.max(sc.videoStartMs + 100, sc.endMs - videoOffsetMs);
      }

      // Extract 3-second failure clips (`failures/<id>.mp4`) for failed assertions
      if (ffmpeg && videoPath && existsSync(videoPath)) {
        const failedAssertions = flatAssertions.filter((a) => !a.passed);
        if (failedAssertions.length > 0) {
          mkdirSync(failuresDir, { recursive: true });
          for (const fa of failedAssertions) {
            const clipRel = `failures/${fa.id}.mp4`;
            const clipAbs = join(outDir, clipRel);
            const startSec = Math.max(0, (fa.videoAtMs - 1500) / 1000).toFixed(2);
            try {
              execFileSync(
                ffmpeg,
                [
                  "-y",
                  "-ss",
                  startSec,
                  "-t",
                  "3",
                  "-i",
                  videoPath,
                  "-c:v",
                  "libx264",
                  "-pix_fmt",
                  "yuv420p",
                  "-movflags",
                  "+faststart",
                  clipAbs,
                ],
                { stdio: "ignore", timeout: 30000 },
              );
              fa.failureClip = clipRel;
            } catch {
              fa.failureClip = null;
            }
          }
        }
      }
    }

    if (captureArtifacts) {
      writeFileSync(
        join(netDir, "requests.jsonl"),
        netLogs.map((n) => JSON.stringify(n)).join("\n") + (netLogs.length ? "\n" : ""),
      );
      writeFileSync(
        join(outDir, "console.jsonl"),
        consoleLogs.map((c) => JSON.stringify(c)).join("\n") + (consoleLogs.length ? "\n" : ""),
      );
    }

    const passedCount = flatAssertions.filter((a) => a.passed).length;
    const failedCount = flatAssertions.filter((a) => !a.passed).length;

    const report = {
      version: 2,
      specId: spec.id,
      specHash,
      contractId: contract?.id || null,
      contractHash: contract?.hash || spec.contractHash || null,
      title: spec.title,
      createdAt: new Date().toISOString(),
      durationMs,
      videoOffsetMs,
      alignment,
      evidenceStatus,
      recordMode: useSegmented ? "segmented" : useLegacyRecordVideo ? "legacy" : "none",
      ...(videoManifest ? { videoManifest } : {}),
      ...(videoGaps.length ? { videoGaps } : {}),
      videoFile,
      surfaceVideos,
      passed: passedCount,
      failed: failedCount,
      notes: spec.notes || "",
      unverified: Array.isArray(spec.unverified) ? spec.unverified : [],
      metadata: {
        viewport: `${viewport.width}x${viewport.height}`,
        ...(contract?.subject?.commit ? { commit: contract.subject.commit } : {}),
        ...(spec.metadata || {}),
      },
      integritySummary: {
        consoleErrors: consoleLogs.filter((c) => c.type === "console.error").length,
        pageErrors: consoleLogs.filter((c) => c.type === "pageerror").length,
        failedRequests: consoleLogs.filter((c) => c.type === "requestfailed").length,
        http5xxResponses: netLogs.filter((n) => n.status >= 500).length,
        totalRequests: netLogs.length,
      },
      scenarios: scenarioReports,
      assertions: flatAssertions,
    };

    const timelineEvents = {
      version: 2,
      recording: {
        path: videoFile ? basename(videoFile) : null,
        dimensions: viewport,
        durationMs,
        videoOffsetMs,
      },
      events,
      redactionSpans,
    };

    let reportJsonPath = null;
    let timelineJsonPath = null;
    if (captureArtifacts) {
      reportJsonPath = join(outDir, "report.json");
      timelineJsonPath = join(outDir, "timeline-events.json");
      writeFileSync(reportJsonPath, `${JSON.stringify(report, null, 2)}\n`);
      writeFileSync(timelineJsonPath, `${JSON.stringify(timelineEvents, null, 2)}\n`);
    }

    return {
      report,
      timelineEvents,
      outDir,
      reportJsonPath,
      timelineJsonPath,
      videoPath,
    };
  } finally {
    await browser.close();
  }
}

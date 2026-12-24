/**
 * Live Visual Progress Dashboard & Multi-Agent Run Hub (`live.mjs`, v2.2).
 *
 * Enabled by default across all pipeline stages (opt out via `--no-live` or `E2E_LIVE=0`).
 * Incrementally writes into `<outDir>`:
 *   - `live-state.json`      (atomic snapshot across contract/recon/plan/run/probe/polish/verifier/judge)
 *   - `live-history.jsonl`   (append-only event & round transition log)
 *   - `live-report.html`     (standalone auto-refreshing progress UI with live screenshot, red->green timeline,
 *                             playable video preview once finalized, and Hub switcher when opened via `--serve`)
 *
 * Multi-agent concurrency (lock-free, zero clobbering):
 *   Each `--out` directory hashes to a deterministic `runId = sha256(resolve(outDir)).slice(0, 12)`
 *   and atomically writes ONLY its own registry card `<home>/runs/<runId>.json`
 *   (skipped when `CI=true`/`1` or `E2E_LIVE_REGISTRY=0`).
 *
 * `e2e-accept progress --serve` (with no `--dir`) launches the Multi-Run Hub at `/`,
 * showing all concurrent/recent runs sorted running -> stale (1h+) -> FAIL -> INCONCLUSIVE -> PASS,
 * with per-run deep links at `/runs/<runId>/live-report.html`.
 */
import { createHash } from "node:crypto";
import {
  appendFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { homedir } from "node:os";
import { basename, extname, join, normalize, resolve } from "node:path";

export const LIVE_STAGES = [
  "contract",
  "recon",
  "plan",
  "run",
  "probe",
  "polish",
  "verifier",
  "judge",
];

export const DEFAULT_STALE_MS = 60 * 60 * 1000; // 1 hour
export const DEFAULT_PRUNE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function getRegistryRoot() {
  return resolve(process.env.E2E_ACCEPT_HOME || join(homedir(), ".e2e-acceptance"));
}

export function getRunsDir() {
  return join(getRegistryRoot(), "runs");
}

export function getServerInfoPath() {
  return join(getRegistryRoot(), "server.json");
}

export function computeRunId(outDir) {
  return createHash("sha256").update(resolve(outDir)).digest("hex").slice(0, 12);
}

/**
 * v2.2: Live tracking is ON by default so users can open `e2e-accept progress --serve`
 * before, during, or after any agent run without needing both sides to coordinate flags.
 * Opt out with `--no-live`, `flags.live === false`, or `E2E_LIVE=0|false|no`.
 */
export function isLiveEnabled(flags = {}) {
  if (flags && (flags["no-live"] === true || flags.live === false || flags.live === "false" || flags.live === "0")) {
    return false;
  }
  const env = String(process.env.E2E_LIVE ?? "").toLowerCase();
  if (env === "0" || env === "false" || env === "no") return false;
  return true;
}

export function shouldUseRegistry(explicit = undefined) {
  if (explicit === false) return false;
  if (explicit === true) return true;
  if (process.env.E2E_LIVE_REGISTRY === "0") return false;
  if (process.env.E2E_LIVE_REGISTRY === "1") return true;
  const ci = String(process.env.CI || "").toLowerCase();
  if (ci === "true" || ci === "1") return false;
  return true;
}

function escapeHtml(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

function atomicWrite(filePath, content) {
  mkdirSync(resolve(filePath, ".."), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 6)}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, filePath);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function writeServerInfo({ pid = process.pid, url, port, host = "127.0.0.1", mode = "hub" }) {
  try {
    atomicWrite(
      getServerInfoPath(),
      `${JSON.stringify({ pid, url, port, host, mode, startedAt: new Date().toISOString() }, null, 2)}\n`,
    );
  } catch {
    // Non-fatal on read-only $HOME
  }
}

export function clearServerInfo(ownerPid = process.pid) {
  try {
    const p = getServerInfoPath();
    if (!existsSync(p)) return;
    const cur = JSON.parse(readFileSync(p, "utf8"));
    if (cur.pid === ownerPid || !isPidAlive(cur.pid)) {
      unlinkSync(p);
    }
  } catch {
    // Non-fatal
  }
}

export function readActiveServerInfo() {
  try {
    const p = getServerInfoPath();
    if (!existsSync(p)) return null;
    const info = JSON.parse(readFileSync(p, "utf8"));
    if (!info?.url || !isPidAlive(info.pid)) {
      return null;
    }
    return info;
  } catch {
    return null;
  }
}

export function getLiveUrlForRun(runId) {
  const srv = readActiveServerInfo();
  if (!srv) return null;
  const base = String(srv.url).replace(/\/+$/, "").replace(/\/live-report\.html$/, "");
  if (srv.mode === "hub") {
    return `${base}/runs/${runId}/live-report.html`;
  }
  return `${base}/live-report.html`;
}

function buildRegistryEntry(state, runId, repoName = null) {
  const alist = Object.values(state.assertions || {});
  const totalFromTodo = (state.todo || []).reduce((n, t) => n + (t.total || 0), 0);
  const total = Math.max(alist.length, totalFromTodo);
  const passed = alist.filter((a) => a.passed && !a.fixed).length;
  const fixed = alist.filter((a) => a.passed && a.fixed).length;
  const failed = alist.filter((a) => !a.passed).length;
  const proven = alist.filter((a) => a.falsifiability === "proven").length;
  const refuted = alist.filter((a) => a.falsifiability === "refuted").length;

  return {
    runId,
    outDir: state.outDir,
    repo: repoName || state.repo || basename(state.outDir),
    title: state.title || "E2E Acceptance",
    overallStatus: state.overallStatus || "running",
    currentStage: state.currentStage || null,
    currentItem: state.currentItem || null,
    round: state.round || 0,
    pid: process.pid,
    passed,
    failed,
    fixed,
    total,
    proven,
    refuted,
    hasFinalReport: Boolean(state.hasFinalReport),
    videoFile: state.videoFile || null,
    latestScreenshot: state.latestScreenshot || null,
    coverage: state.coverage || null,
    startedAt: state.startedAt || new Date().toISOString(),
    updatedAt: state.updatedAt || new Date().toISOString(),
  };
}

function statusRank(displayStatus) {
  switch (displayStatus) {
    case "running":
      return 0;
    case "stale":
      return 1;
    case "FAIL":
      return 2;
    case "INCONCLUSIVE":
      return 3;
    case "PASS":
      return 4;
    default:
      return 5;
  }
}

export function listRegisteredRuns({
  staleMs = DEFAULT_STALE_MS,
  pruneMs = DEFAULT_PRUNE_MS,
  prune = true,
} = {}) {
  const dir = getRunsDir();
  if (!existsSync(dir)) return [];
  const now = Date.now();
  const out = [];

  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const full = join(dir, name);
    try {
      const entry = JSON.parse(readFileSync(full, "utf8"));
      if (!entry?.runId || !entry?.outDir) continue;
      const updatedMs = Date.parse(entry.updatedAt || entry.startedAt || "") || 0;
      const ageMs = Math.max(0, now - updatedMs);

      if (!existsSync(entry.outDir) || (entry.overallStatus !== "running" && ageMs > pruneMs)) {
        if (prune) {
          try { unlinkSync(full); } catch { /* ignore */ }
        }
        continue;
      }

      const displayStatus =
        entry.overallStatus === "running" && ageMs > staleMs
          ? "stale"
          : entry.overallStatus || "running";

      out.push({ ...entry, displayStatus, ageMs });
    } catch {
      // Ignore corrupt/partial entry
    }
  }

  out.sort((a, b) => {
    const r = statusRank(a.displayStatus) - statusRank(b.displayStatus);
    if (r !== 0) return r;
    return (Date.parse(b.updatedAt || 0) || 0) - (Date.parse(a.updatedAt || 0) || 0);
  });
  return out;
}

export function findRegisteredRun(runId) {
  if (!/^[a-f0-9]{12}$/.test(String(runId || ""))) return null;
  const full = join(getRunsDir(), `${runId}.json`);
  if (!existsSync(full)) return null;
  try {
    const entry = JSON.parse(readFileSync(full, "utf8"));
    return entry?.outDir && existsSync(entry.outDir) ? entry : null;
  } catch {
    return null;
  }
}

function emptyState(outDir, runId) {
  const stages = {};
  for (const s of LIVE_STAGES) {
    stages[s] = { status: "pending", startedAt: null, updatedAt: null, message: "" };
  }
  return {
    version: 2,
    runId,
    outDir: resolve(outDir),
    repo: basename(resolve(outDir)),
    title: "E2E Acceptance Live Progress",
    overallStatus: "running", // running | PASS | FAIL | INCONCLUSIVE
    currentStage: null,
    currentItem: null,
    round: 0,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    contractId: null,
    contractHash: null,
    stages,
    stageHistory: [],
    todo: [],
    assertions: {},
    transitions: [],
    latestScreenshot: null,
    videoFile: null,
    segments: [],
    videoGaps: [],
    hasFinalReport: false,
    verdict: null,
    coverage: null,
    qualitySignals: null,
    reviewerNeedsToSee: [],
  };
}

export class LiveProgressTracker {
  constructor(outDir, { enabled = true, title = null, repo = null, registry = undefined } = {}) {
    this.outDir = resolve(outDir);
    this.runId = computeRunId(this.outDir);
    this.enabled = Boolean(enabled);
    this.useRegistry = this.enabled && shouldUseRegistry(registry);
    this.statePath = join(this.outDir, "live-state.json");
    this.historyPath = join(this.outDir, "live-history.jsonl");
    this.htmlPath = join(this.outDir, "live-report.html");
    this.registryPath = join(getRunsDir(), `${this.runId}.json`);
    this.repo = repo || null;
    this.state = null;
    this._lastFlushAt = 0;

    if (this.enabled) {
      mkdirSync(this.outDir, { recursive: true });
      this.state = this._loadOrCreate();
      if (title) this.state.title = title;
      if (repo) this.state.repo = repo;
      this.flush();
    }
  }

  _loadOrCreate() {
    if (existsSync(this.statePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.statePath, "utf8"));
        if (parsed && parsed.stages && parsed.assertions) {
          parsed.runId = this.runId;
          parsed.outDir = this.outDir;
          if (!parsed.repo) parsed.repo = this.repo || basename(this.outDir);
          if (!Array.isArray(parsed.stageHistory)) parsed.stageHistory = [];
          for (const s of LIVE_STAGES) {
            if (!parsed.stages[s]) {
              parsed.stages[s] = { status: "pending", startedAt: null, updatedAt: null, message: "" };
            }
          }
          return parsed;
        }
      } catch {
        // Recreate on corrupt JSON
      }
    }
    return emptyState(this.outDir, this.runId);
  }

  _recordHistory(event) {
    if (!this.enabled) return;
    try {
      appendFileSync(this.historyPath, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
    } catch {
      // Non-fatal
    }
  }

  _pushTransition(tr) {
    this.state.transitions.unshift({
      at: new Date().toISOString(),
      round: this.state.round,
      ...tr,
    });
    if (this.state.transitions.length > 200) {
      this.state.transitions.length = 200;
    }
    this._recordHistory({ type: "transition", ...tr });
  }

  setTitle(title) {
    if (!this.enabled || !title) return;
    this.state.title = String(title);
    this.flush();
  }

  setContract(contract) {
    if (!this.enabled || !contract) return;
    this.state.contractId = contract.id || null;
    this.state.contractHash = contract.hash || null;
    if (contract.subject?.repo) {
      this.state.repo = contract.subject.repo;
      this.repo = contract.subject.repo;
    }
    if (this.state.todo.length === 0 && Array.isArray(contract.requirements)) {
      this.state.todo = contract.requirements
        .filter((r) => r.priority === "must")
        .map((r) => ({
          id: r.id,
          title: r.text,
          covers: [r.id],
          kind: "requirement",
          status: "pending",
          passed: 0,
          failed: 0,
          total: 0,
          updatedAt: new Date().toISOString(),
        }));
    }
    this.flush();
  }

  seedScenarios(scenarios = []) {
    if (!this.enabled || !Array.isArray(scenarios)) return;
    const prevById = new Map(this.state.todo.map((t) => [t.id, t]));
    this.state.todo = scenarios.map((sc) => {
      const prev = prevById.get(sc.id);
      const total = (sc.steps || []).reduce((acc, st) => acc + (st.expect?.length || 0), 0);
      return {
        id: sc.id,
        title: sc.title,
        covers: sc.covers || [],
        kind: "scenario",
        status: prev?.status === "fail" ? "retrying" : "pending",
        wasFailed: Boolean(prev?.wasFailed || prev?.status === "fail"),
        passed: 0,
        failed: 0,
        total,
        updatedAt: new Date().toISOString(),
      };
    });
    this.flush();
  }

  stageStart(stage, message = "") {
    if (!this.enabled) return;
    const now = new Date().toISOString();
    this.state.overallStatus = "running";
    this.state.currentStage = stage;
    if (stage === "run") {
      this.state.round = (this.state.round || 0) + 1;
    }
    const prevVisits = this.state.stages[stage]?.visits || 0;
    this.state.stages[stage] = {
      status: "running",
      pct: 0,
      visits: prevVisits + 1,
      startedAt: now,
      updatedAt: now,
      message: String(message || ""),
    };
    if (!Array.isArray(this.state.stageHistory)) this.state.stageHistory = [];
    this.state.stageHistory.push({
      at: now,
      round: this.state.round,
      stage,
      status: "running",
      message: String(message || ""),
    });
    if (this.state.stageHistory.length > 100) {
      this.state.stageHistory = this.state.stageHistory.slice(-100);
    }
    this._recordHistory({ type: "stage_start", stage, round: this.state.round, message });
    this.flush();
  }

  stageProgress(stage, { pct = null, message = "", currentItem = undefined, minFlushMs = 0 } = {}) {
    if (!this.enabled) return;
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const prev = this.state.stages[stage] || { status: "running", startedAt: now };
    const clampedPct =
      pct !== null && Number.isFinite(Number(pct))
        ? Math.max(0, Math.min(100, Math.round(Number(pct))))
        : prev.pct ?? null;
    this.state.stages[stage] = {
      ...prev,
      status: prev.status === "pending" ? "running" : prev.status,
      ...(clampedPct !== null ? { pct: clampedPct } : {}),
      updatedAt: now,
      message: message ? String(message) : prev.message || "",
    };
    if (currentItem !== undefined) {
      this.state.currentItem = currentItem ? String(currentItem) : null;
    }
    this.state.currentStage = stage;
    if (minFlushMs > 0 && nowMs - this._lastFlushAt < minFlushMs) {
      return;
    }
    this.flush();
  }

  stageEnd(stage, status = "done", message = "") {
    if (!this.enabled) return;
    const now = new Date().toISOString();
    const prev = this.state.stages[stage] || {};
    this.state.stages[stage] = {
      ...prev,
      status,
      pct: 100,
      updatedAt: now,
      message: String(message || prev.message || ""),
    };
    if (Array.isArray(this.state.stageHistory)) {
      const last = [...this.state.stageHistory].reverse().find((h) => h.stage === stage && h.round === this.state.round);
      if (last) {
        last.status = status;
        last.endedAt = now;
        if (message) last.message = String(message);
      } else {
        this.state.stageHistory.push({
          at: now,
          endedAt: now,
          round: this.state.round,
          stage,
          status,
          message: String(message || ""),
        });
      }
    }
    this.state.currentItem = null;
    this._recordHistory({ type: "stage_end", stage, status, round: this.state.round, message });
    this.flush();
  }

  scenarioStart(scenarioId, title) {
    if (!this.enabled) return;
    this.state.currentItem = `${scenarioId}: ${title}`;
    const item = this.state.todo.find((t) => t.id === scenarioId);
    if (item) {
      item.status = "running";
      item.passed = 0;
      item.failed = 0;
      item.updatedAt = new Date().toISOString();
    }
    this.flush();
  }

  scenarioEnd(scenarioId, scenarioStatus, passed, failed) {
    if (!this.enabled) return;
    const item = this.state.todo.find((t) => t.id === scenarioId);
    if (item) {
      const wasBad = item.wasFailed || item.status === "retrying";
      if (scenarioStatus === "fail" || failed > 0) {
        item.status = "fail";
        item.wasFailed = true;
      } else if (scenarioStatus === "pass") {
        item.status = wasBad ? "fixed" : "pass";
      } else {
        item.status = "inconclusive";
      }
      item.passed = passed;
      item.failed = failed;
      item.updatedAt = new Date().toISOString();
    }
    this.flush();
  }

  recordAssertion(a) {
    if (!this.enabled || !a?.id) return;
    const prev = this.state.assertions[a.id];
    const now = new Date().toISOString();
    const passed = Boolean(a.passed);
    const everFailed = Boolean(prev?.everFailed || !passed);
    const everRefuted = Boolean(prev?.everRefuted);
    let fixed = Boolean(prev?.fixed);

    if (prev && prev.passed === false && passed === true) {
      fixed = true;
      this._pushTransition({
        stage: "run",
        id: a.id,
        change: "red_to_green",
        from: "fail",
        to: "pass",
        fact: a.fact || "",
        prevActual: prev.actual,
        nextActual: a.actual,
      });
    } else if (prev && prev.passed === true && passed === false) {
      fixed = false;
      this._pushTransition({
        stage: "run",
        id: a.id,
        change: "green_to_red",
        from: "pass",
        to: "fail",
        fact: a.fact || "",
        prevActual: prev.actual,
        nextActual: a.actual,
      });
    } else if (!prev && !passed) {
      this._pushTransition({
        stage: "run",
        id: a.id,
        change: "new_fail",
        from: "pending",
        to: "fail",
        fact: a.fact || "",
        prevActual: null,
        nextActual: a.actual,
      });
    }

    const incomingFals = a.falsifiability || null;
    const resolvedFals =
      incomingFals && incomingFals !== "declared"
        ? incomingFals
        : prev?.falsifiability === "refuted"
          ? "refuted"
          : incomingFals || prev?.falsifiability || "declared";
    const refutedRecovered = Boolean(prev?.refutedRecovered);

    this.state.assertions[a.id] = {
      id: a.id,
      scenarioId: a.scenarioId || prev?.scenarioId || null,
      covers: a.covers || prev?.covers || [],
      dimension: a.dimension || prev?.dimension || null,
      kind: a.kind || prev?.kind || "dom",
      matcher: a.matcher || prev?.matcher || null,
      fact: a.fact || prev?.fact || "",
      passed,
      falsifiability: resolvedFals,
      falsifiedBy: a.falsifiedBy?.length ? a.falsifiedBy : prev?.falsifiedBy || [],
      actual: a.actual,
      expected: a.expected,
      screenshot: a.screenshot || prev?.screenshot || null,
      round: this.state.round,
      everFailed,
      everRefuted,
      refutedRecovered,
      fixed,
      updatedAt: now,
    };
    if (a.screenshot) {
      this.state.latestScreenshot = a.screenshot;
    }

    const scItem = this.state.todo.find((t) => t.id === a.scenarioId);
    if (scItem) {
      const scAsserts = Object.values(this.state.assertions).filter((x) => x.scenarioId === a.scenarioId);
      scItem.passed = scAsserts.filter((x) => x.passed).length;
      scItem.failed = scAsserts.filter((x) => !x.passed).length;
      scItem.updatedAt = now;
    }

    const totalFromTodo = (this.state.todo || []).reduce((n, t) => n + (t.total || 0), 0);
    const doneCnt = Object.keys(this.state.assertions).length;
    const totalCnt = Math.max(doneCnt, totalFromTodo);
    if (totalCnt > 0 && this.state.stages.run) {
      this.state.stages.run.pct = Math.round((doneCnt / totalCnt) * 100);
      this.state.stages.run.message = `${doneCnt}/${totalCnt} assertions`;
      this.state.stages.run.updatedAt = now;
    }

    this.flush();
  }

  recordProbeMutation(mutation, info) {
    if (!this.enabled) return;
    const now = new Date().toISOString();
    for (const id of info.falsifiedAssertions || []) {
      const cur = this.state.assertions[id];
      if (!cur) continue;
      if (cur.falsifiability === "refuted" || (cur.everRefuted && !cur.refutedRecovered && cur.falsifiability !== "proven")) {
        cur.fixed = true;
        cur.refutedRecovered = true;
        this._pushTransition({
          stage: "probe",
          id,
          change: "refuted_to_proven",
          from: "refuted",
          to: "proven",
          fact: cur.fact || "",
          prevActual: cur.falsifiabilityNote || "stayed green under mutation",
          nextActual: `falsified by ${mutation}`,
        });
      }
      cur.falsifiability = "proven";
      cur.falsifiedBy = [...new Set([...(cur.falsifiedBy || []), mutation])];
      cur.updatedAt = now;
    }
    for (const id of info.survivedAssertions || []) {
      const cur = this.state.assertions[id];
      if (!cur || cur.falsifiability === "proven") continue;
      if (cur.falsifiability !== "refuted") {
        this._pushTransition({
          stage: "probe",
          id,
          change: "refuted",
          from: cur.falsifiability,
          to: "refuted",
          fact: cur.fact || "",
          prevActual: null,
          nextActual: `survived mutation ${mutation}`,
        });
      }
      cur.falsifiability = "refuted";
      cur.everRefuted = true;
      cur.falsifiabilityNote = `Survived mutation ${mutation}`;
      cur.updatedAt = now;
    }
    this.flush();
  }

  setVideo(videoFilename) {
    if (!this.enabled || !videoFilename) return;
    this.state.videoFile = videoFilename;
    this.flush();
  }

  recordSegment(seg, manifest = null) {
    if (!this.enabled || !seg?.file) return;
    if (!Array.isArray(this.state.segments)) this.state.segments = [];
    if (!this.state.segments.some((s) => s.file === seg.file)) {
      this.state.segments.push({
        id: seg.id,
        file: seg.file,
        startMs: seg.startMs,
        endMs: seg.endMs,
        durationMs: seg.durationMs,
        sizeBytes: seg.sizeBytes,
      });
      if (this.state.segments.length > 500) {
        this.state.segments.shift();
      }
    }
    if (Array.isArray(manifest?.gaps)) {
      this.state.videoGaps = manifest.gaps;
    }
    this._recordHistory({ type: "segment", file: seg.file, startMs: seg.startMs, endMs: seg.endMs });
    this.flush();
  }

  recordVideoGap(gap, manifest = null) {
    if (!this.enabled || !gap) return;
    if (!Array.isArray(this.state.videoGaps)) this.state.videoGaps = [];
    this.state.videoGaps.push(gap);
    if (manifest?.encoderRestarts !== undefined) {
      this.state.encoderRestarts = manifest.encoderRestarts;
    }
    this._recordHistory({ type: "video_gap", ...gap });
    this.flush();
  }

  setFinalVerdict(verdictObj, { hasFinalReport = true } = {}) {
    if (!this.enabled || !verdictObj) return;
    this.state.verdict = verdictObj.verdict;
    this.state.overallStatus = verdictObj.verdict;
    this.state.coverage = verdictObj.coverage || null;
    this.state.qualitySignals = verdictObj.qualitySignals || null;
    this.state.reviewerNeedsToSee = verdictObj.reviewerNeedsToSee || [];
    this.state.hasFinalReport = Boolean(hasFinalReport);
    this.state.currentStage = null;
    this.state.currentItem = null;
    this.state.stages.judge = {
      status: verdictObj.verdict === "PASS" ? "done" : verdictObj.verdict === "FAIL" ? "failed" : "done",
      startedAt: this.state.stages.judge?.startedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      message: `${verdictObj.verdict} (${verdictObj.coverage?.coveredMust ?? 0}/${verdictObj.coverage?.totalMust ?? 0} must proven)`,
    };
    this._recordHistory({ type: "verdict", verdict: verdictObj.verdict, coverage: verdictObj.coverage });
    this.flush();
  }

  getLiveUrl() {
    return this.useRegistry ? getLiveUrlForRun(this.runId) : null;
  }

  flush() {
    if (!this.enabled || !this.state) return;
    this._lastFlushAt = Date.now();
    this.state.updatedAt = new Date(this._lastFlushAt).toISOString();
    atomicWrite(this.statePath, `${JSON.stringify(this.state, null, 2)}\n`);
    atomicWrite(this.htmlPath, renderLiveReportHtml(this.state));
    if (this.useRegistry) {
      try {
        atomicWrite(
          this.registryPath,
          `${JSON.stringify(buildRegistryEntry(this.state, this.runId, this.repo), null, 2)}\n`,
        );
      } catch {
        // Non-fatal on restricted $HOME
      }
    }
  }
}

export function renderLiveReportHtml(state) {
  const safeJson = JSON.stringify(state).replace(/</g, "\\u003c");
  const isRunning = state.overallStatus === "running";
  const metaRefresh = isRunning ? `<meta http-equiv="refresh" content="3" data-live-refresh="1" />` : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
${metaRefresh}
<title>[LIVE · ${escapeHtml(state.overallStatus)}] ${escapeHtml(state.title || "E2E Acceptance")}</title>
<style>
  :root {
    --bg: #0b0e14; --panel: #121620; --panel-2: #191f2d; --border: #262f42;
    --text: #e5e7eb; --muted: #94a3b8;
    --pass: #22c55e; --fail: #ef4444; --inc: #f59e0b; --accent: #38bdf8; --fixed: #a855f7;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 13.5px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; min-height: 100vh; }
  header { padding: 14px 22px; background: var(--panel); border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
  .brand { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .hub-nav { display: none; align-items: center; gap: 8px; }
  .hub-nav a { color: #bae6fd; text-decoration: none; border: 1px solid rgba(56,189,248,0.35); background: rgba(56,189,248,0.08); padding: 4px 9px; border-radius: 6px; font-size: 12px; }
  .hub-nav select { background: var(--panel-2); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 4px 8px; font-size: 12px; max-width: 260px; }
  .status-pill { font: 700 11.5px/1 ui-monospace, monospace; padding: 5px 10px; border-radius: 6px; letter-spacing: .04em; text-transform: uppercase; }
  .st-running { background: rgba(56,189,248,0.16); color: #7dd3fc; border: 1px solid rgba(56,189,248,0.5); }
  .st-stale { background: rgba(245,158,11,0.16); color: #fde68a; border: 1px solid rgba(245,158,11,0.45); }
  .st-PASS { background: rgba(34,197,94,0.18); color: #4ade80; border: 1px solid rgba(34,197,94,0.5); }
  .st-FAIL { background: rgba(239,68,68,0.2); color: #f87171; border: 1px solid rgba(239,68,68,0.55); }
  .st-INCONCLUSIVE { background: rgba(245,158,11,0.18); color: #fbbf24; border: 1px solid rgba(245,158,11,0.5); }
  .pulse { display: inline-block; width: 8px; height: 8px; border-radius: 999px; background: #38bdf8; margin-right: 6px; animation: blink 1.2s ease-in-out infinite; }
  @keyframes blink { 0%,100% { opacity: 1; } 50% { opacity: .25; } }
  .meta { font-size: 12px; color: var(--muted); display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
  .meta a { color: var(--accent); text-decoration: none; border: 1px solid rgba(56,189,248,0.35); padding: 3px 9px; border-radius: 6px; }
  .container { max-width: 1320px; margin: 0 auto; padding: 18px 22px; display: flex; flex-direction: column; gap: 16px; }
  .stages { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; }
  .stage { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; font-size: 12px; }
  .stage.running { border-color: var(--accent); background: rgba(56,189,248,0.1); }
  .stage.done { border-color: rgba(34,197,94,0.45); }
  .stage.failed { border-color: rgba(239,68,68,0.55); background: rgba(239,68,68,0.08); }
  .stage .sname { font-weight: 700; text-transform: uppercase; font-size: 11px; letter-spacing: .04em; display: flex; justify-content: space-between; align-items: center; gap: 4px; }
  .stage .spct { font: 600 10px/1 ui-monospace, monospace; color: var(--muted); }
  .stage .smsg { color: var(--muted); font-size: 11px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .stage-bar { height: 3px; border-radius: 999px; background: var(--panel-2); overflow: hidden; margin-top: 5px; }
  .stage-bar > div { height: 100%; background: var(--accent); transition: width .25s ease; }
  .stage.done .stage-bar > div { background: var(--pass); }
  .stage.failed .stage-bar > div { background: var(--fail); }
  .stage-visit { font: 600 9.5px/1 ui-monospace, monospace; background: rgba(168,85,247,0.22); color: #d8b4fe; border-radius: 999px; padding: 2px 5px; }
  .stage-hist { display: none; align-items: center; gap: 6px; flex-wrap: wrap; background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 8px 12px; font-size: 11.5px; }
  .stage-hist.visible { display: flex; }
  .sh-label { color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: .04em; margin-right: 4px; }
  .sh-chip { font: 600 11px/1 ui-monospace, monospace; padding: 3px 7px; border-radius: 5px; border: 1px solid var(--border); background: var(--panel-2); color: var(--text); }
  .sh-chip.running { border-color: var(--accent); color: #7dd3fc; }
  .sh-chip.done { border-color: rgba(34,197,94,0.45); color: #86efac; }
  .sh-chip.failed { border-color: rgba(239,68,68,0.55); color: #fca5a5; }
  .sh-chip.loop { border-color: rgba(168,85,247,0.6); color: #d8b4fe; background: rgba(168,85,247,0.14); }
  .sh-arrow { color: var(--muted); font-size: 11px; }
  .shot-fallback { display: none; font: 11.5px ui-monospace, monospace; color: var(--muted); background: var(--panel-2); border: 1px dashed var(--border); border-radius: 8px; padding: 14px; text-align: center; }
  .progress-card { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
  .bar-bg { height: 10px; border-radius: 999px; background: var(--panel-2); overflow: hidden; display: flex; }
  .bar-pass { background: var(--pass); }
  .bar-fixed { background: var(--fixed); }
  .bar-fail { background: var(--fail); }
  .kpis { display: flex; gap: 18px; flex-wrap: wrap; font-size: 12.5px; }
  .kpis b { font-family: ui-monospace, monospace; }
  .grid { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(340px, 1fr); gap: 16px; align-items: start; }
  @media (max-width: 960px) { .grid { grid-template-columns: 1fr; } }
  .card { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
  .card h2 { margin: 0; font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); display: flex; justify-content: space-between; align-items: center; }
  .filters { display: flex; gap: 6px; }
  .fbtn { background: var(--panel-2); color: var(--muted); border: 1px solid var(--border); border-radius: 6px; padding: 2px 8px; cursor: pointer; font-size: 11px; }
  .fbtn.active { color: var(--text); border-color: var(--accent); }
  .todo-item { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: rgba(255,255,255,0.015); font-size: 12.5px; cursor: pointer; transition: border-color .12s, background .12s; }
  .todo-item:hover { border-color: rgba(56,189,248,0.65); background: rgba(56,189,248,0.05); }
  .todo-item.selected { border-color: var(--accent); box-shadow: 0 0 0 1px rgba(56,189,248,0.45); background: rgba(56,189,248,0.09); }
  .todo-item.fail { border-color: rgba(239,68,68,0.5); background: rgba(239,68,68,0.07); }
  .todo-item.fixed { border-color: rgba(168,85,247,0.55); background: rgba(168,85,247,0.08); }
  .todo-item.running { border-color: rgba(56,189,248,0.55); background: rgba(56,189,248,0.08); }
  .seg-strip { display: flex; gap: 6px; flex-wrap: wrap; }
  .seg-pill { font: 600 11px/1 ui-monospace, monospace; background: var(--panel-2); color: #bae6fd; border: 1px solid var(--border); border-radius: 6px; padding: 4px 8px; cursor: pointer; }
  .seg-pill.active, .seg-pill:hover { border-color: var(--accent); background: rgba(56,189,248,0.16); }
  .drawer-backdrop { display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.45); z-index: 900; justify-content: flex-end; }
  .drawer-backdrop.open { display: flex; }
  .drawer-panel { width: min(560px, 94vw); height: 100vh; background: var(--panel); border-left: 1px solid var(--border); display: flex; flex-direction: column; box-shadow: -12px 0 40px rgba(0,0,0,0.5); }
  .drawer-head { padding: 14px 18px; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
  .drawer-close { background: var(--panel-2); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 4px 10px; cursor: pointer; font-size: 13px; }
  .drawer-body { flex: 1; overflow-y: auto; padding: 14px 18px; display: flex; flex-direction: column; gap: 10px; }
  .a-card { border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; background: var(--panel-2); display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
  .a-card.fail { border-color: rgba(239,68,68,0.5); background: rgba(239,68,68,0.06); }
  .a-card.fixed { border-color: rgba(168,85,247,0.55); background: rgba(168,85,247,0.07); }
  .kv-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .kv-box { background: #0d1017; border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; font: 11px/1.4 ui-monospace, monospace; white-space: pre-wrap; word-break: break-word; max-height: 110px; overflow-y: auto; }
  .kv-lbl { display: block; font-size: 10px; color: var(--muted); text-transform: uppercase; margin-bottom: 2px; }
  .img-modal { display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.88); z-index: 1000; align-items: center; justify-content: center; padding: 20px; cursor: zoom-out; }
  .img-modal.open { display: flex; }
  .img-modal img { max-width: 95vw; max-height: 92vh; border-radius: 8px; border: 1px solid var(--border); }
  .badge { font: 700 10.5px/1 ui-monospace, monospace; padding: 3px 7px; border-radius: 999px; white-space: nowrap; }
  .b-pass { background: rgba(34,197,94,0.18); color: #4ade80; }
  .b-fixed { background: rgba(168,85,247,0.22); color: #d8b4fe; }
  .b-fail { background: rgba(239,68,68,0.22); color: #fca5a5; }
  .b-running { background: rgba(56,189,248,0.2); color: #7dd3fc; }
  .b-pending { background: var(--panel-2); color: var(--muted); }
  .tr-row { border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; font-size: 12px; background: var(--panel-2); }
  .tr-row.red_to_green, .tr-row.refuted_to_proven { border-color: rgba(168,85,247,0.55); }
  .tr-row.new_fail, .tr-row.green_to_red, .tr-row.refuted { border-color: rgba(239,68,68,0.55); }
  .shot, .vid { width: 100%; border-radius: 8px; border: 1px solid var(--border); background: #000; max-height: 260px; object-fit: contain; }
  .warn-box { background: rgba(245,158,11,0.12); border: 1px solid rgba(245,158,11,0.4); color: #fde68a; border-radius: 8px; padding: 8px 11px; font-size: 12px; }
  .info-box { background: rgba(56,189,248,0.08); border: 1px solid rgba(56,189,248,0.3); color: #bae6fd; border-radius: 8px; padding: 8px 11px; font-size: 12px; }
</style>
</head>
<body>
<header>
  <div class="brand">
    <span class="hub-nav" id="hubNav">
      <a href="/">← All Runs</a>
      <select id="runSwitcher" title="Switch active run"></select>
    </span>
    <span class="status-pill st-${escapeHtml(state.overallStatus)}" id="statusBadge">${isRunning ? '<span class="pulse"></span>' : ""}${escapeHtml(state.overallStatus)}</span>
    <strong style="font-size:15px" id="pageTitle">${escapeHtml(state.title)}</strong>
    <span style="font-size:12px;color:var(--muted)" id="roundLabel">Round ${state.round || 0}</span>
  </div>
  <div class="meta" id="headerMeta"></div>
</header>
<div class="container">
  <div class="stages" id="stagesBar"></div>
  <div class="stage-hist" id="stageHistoryBar"></div>
  <div class="progress-card">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
      <span id="currentItem" style="font-size:12.5px;color:#bae6fd"></span>
      <span id="pctLabel" style="font:700 13px ui-monospace,monospace"></span>
    </div>
    <div class="bar-bg" id="progBar"></div>
    <div class="kpis" id="kpis"></div>
  </div>
  <div id="signalsWrap"></div>
  <div class="grid">
    <section class="card">
      <h2>
        <span>Scenarios &amp; Todo</span>
        <span class="filters">
          <button class="fbtn active" data-f="all">All</button>
          <button class="fbtn" data-f="fail">Fail</button>
          <button class="fbtn" data-f="fixed">Fixed</button>
          <button class="fbtn" data-f="pending">Todo</button>
        </span>
      </h2>
      <div id="todoList" style="display:flex;flex-direction:column;gap:7px"></div>
    </section>
    <div style="display:flex;flex-direction:column;gap:16px">
      <section class="card">
        <h2><span>Red → Green &amp; Refuted Timeline</span><span id="trCount"></span></h2>
        <div id="transitionsList" style="display:flex;flex-direction:column;gap:7px;max-height:360px;overflow-y:auto"></div>
      </section>
      <section class="card" id="mediaCard">
        <h2><span id="mediaHeading">Live Preview</span><span id="shotLabel" style="font-family:ui-monospace,monospace;font-size:11px;text-transform:none"></span></h2>
        <div id="videoHint" class="info-box" style="display:none">Segmented recording active — finalized 10s MP4 chunks unlock below as they complete; live screenshots update on every assertion.</div>
        <div id="segmentsStrip" class="seg-strip" style="display:none"></div>
        <video id="videoPlayer" class="vid" controls playsinline style="display:none"></video>
        <img id="latestShot" class="shot" alt="Latest captured screenshot" style="display:none;cursor:zoom-in" />
        <div id="shotFallback" class="shot-fallback"></div>
      </section>
    </div>
  </div>
</div>
<div class="drawer-backdrop" id="todoDrawer">
  <div class="drawer-panel" role="dialog" aria-label="Scenario details">
    <div class="drawer-head">
      <div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <strong id="drTitle" style="font-size:14.5px"></strong>
          <span id="drBadge" class="badge b-pending"></span>
        </div>
        <div id="drMeta" style="font-size:11.5px;color:var(--muted);margin-top:3px"></div>
      </div>
      <button class="drawer-close" id="drClose" title="Close (Esc)">✕ Close</button>
    </div>
    <div class="drawer-body" id="drBody"></div>
  </div>
</div>
<div class="img-modal" id="imgModal"><img id="modalImg" alt="Zoomed screenshot" /></div>
<script>
const STAGES = ${JSON.stringify(LIVE_STAGES)};
const IS_HUB_ROUTE = location.pathname.startsWith('/runs/');
let STATE = ${safeJson};
let FILTER = 'all';
let SELECTED_TODO_ID = null;
let ACTIVE_VIDEO_SRC = null;

const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const fmtTime = (iso) => iso ? iso.slice(11, 19) + 'Z' : '';
const fmtSec = (ms) => { const s = Math.max(0, Math.round((ms || 0) / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const fmtVal = (v) => v === undefined || v === null ? '—' : (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

const imgModal = document.getElementById('imgModal');
const modalImg = document.getElementById('modalImg');
imgModal.onclick = () => imgModal.classList.remove('open');
window.__zoomShot__ = (src) => { modalImg.src = src; imgModal.classList.add('open'); };
const shotImg = document.getElementById('latestShot');
const shotFallback = document.getElementById('shotFallback');
shotImg.onclick = () => {
  if (shotImg.style.display !== 'none' && shotImg.src) window.__zoomShot__(shotImg.src);
};
shotImg.onerror = () => {
  shotImg.style.display = 'none';
  if (STATE.latestScreenshot) {
    shotFallback.textContent = 'Frame unavailable: ' + STATE.latestScreenshot;
    shotFallback.style.display = 'block';
  }
};
shotImg.onload = () => {
  shotFallback.style.display = 'none';
};

const drawer = document.getElementById('todoDrawer');
const closeDrawer = () => { SELECTED_TODO_ID = null; drawer.classList.remove('open'); document.querySelectorAll('.todo-item.selected').forEach(el => el.classList.remove('selected')); };
document.getElementById('drClose').onclick = closeDrawer;
drawer.onclick = (e) => { if (e.target === drawer) closeDrawer(); };
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (imgModal.classList.contains('open')) imgModal.classList.remove('open');
    else if (SELECTED_TODO_ID) closeDrawer();
  }
});

window.__openTodo__ = (id) => {
  SELECTED_TODO_ID = id;
  renderDrawer(STATE);
  drawer.classList.add('open');
  document.querySelectorAll('.todo-item').forEach(el => el.classList.toggle('selected', el.dataset.id === id));
};

window.__selectVideo__ = (src) => {
  ACTIVE_VIDEO_SRC = src;
  const videoEl = document.getElementById('videoPlayer');
  if (videoEl.getAttribute('data-src') !== src) {
    videoEl.src = src;
    videoEl.setAttribute('data-src', src);
  }
  videoEl.style.display = 'block';
  document.querySelectorAll('.seg-pill').forEach(p => p.classList.toggle('active', p.dataset.src === src));
};

function renderDrawer(st) {
  if (!SELECTED_TODO_ID) return;
  const item = (st.todo || []).find(t => t.id === SELECTED_TODO_ID);
  if (!item) return;
  const body = document.getElementById('drBody');
  const prevScroll = body.scrollTop;
  document.getElementById('drTitle').textContent = item.id + ' · ' + item.title;
  const b = document.getElementById('drBadge');
  const bCls = item.status === 'retrying' ? 'running' : item.status === 'inconclusive' ? 'pending' : item.status;
  b.className = 'badge b-' + bCls;
  b.textContent = item.status;
  document.getElementById('drMeta').textContent =
    'covers ' + ((item.covers || []).join(', ') || '—') +
    (item.total ? ' · ' + (item.passed || 0) + '/' + item.total + ' passed' : '') +
    (st.overallStatus === 'running' ? ' · live updating' : '');

  const asserts = Object.values(st.assertions || {}).filter(a =>
    a.scenarioId === item.id || (item.kind === 'requirement' && (a.covers || []).includes(item.id))
  );
  if (asserts.length === 0) {
    body.innerHTML = '<div class="info-box">No assertions executed yet for <b>' + esc(item.id) + '</b>. This drawer updates live automatically as assertions complete.</div>';
    return;
  }
  body.innerHTML = asserts.map(a => {
    const cls = !a.passed ? 'fail' : a.fixed ? 'fixed' : '';
    const fBadge = a.falsifiability === 'proven' ? '<span class="badge b-pass">proven</span>'
      : a.falsifiability === 'refuted' ? '<span class="badge b-fail">refuted</span>'
      : '<span class="badge b-pending">' + esc(a.falsifiability || 'declared') + '</span>';
    const fixBadge = a.fixed ? ' <span class="badge b-fixed">red→green</span>' : '';
    const shotHtml = a.screenshot
      ? '<img src="' + esc(a.screenshot) + '" style="width:100%;max-height:160px;object-fit:contain;border-radius:6px;border:1px solid var(--border);background:#000;cursor:zoom-in" onclick="window.__zoomShot__(\\'' + esc(a.screenshot) + '\\')" />'
      : '';
    return '<div class="a-card ' + cls + '">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap">' +
        '<div><b>' + esc(a.id) + '</b> · <span style="color:var(--muted)">' + esc(a.kind || 'assert') + (a.matcher ? '.' + esc(a.matcher) : '') + '</span></div>' +
        '<div><span class="badge ' + (a.passed ? 'b-pass' : 'b-fail') + '">' + (a.passed ? 'PASS' : 'FAIL') + '</span> ' + fBadge + fixBadge + '</div>' +
      '</div>' +
      '<div>' + esc(a.fact || '') + '</div>' +
      '<div class="kv-row">' +
        '<div class="kv-box"><span class="kv-lbl">Expected</span>' + esc(fmtVal(a.expected)) + '</div>' +
        '<div class="kv-box"><span class="kv-lbl">Actual</span>' + esc(fmtVal(a.actual)) + '</div>' +
      '</div>' +
      shotHtml +
    '</div>';
  }).join('');
  body.scrollTop = prevScroll;
}

document.querySelectorAll('.fbtn').forEach(btn => {
  btn.onclick = () => {
    FILTER = btn.dataset.f;
    document.querySelectorAll('.fbtn').forEach(b => b.classList.toggle('active', b === btn));
    render(STATE);
  };
});

const switcher = document.getElementById('runSwitcher');
if (IS_HUB_ROUTE) {
  document.getElementById('hubNav').style.display = 'inline-flex';
  switcher.onchange = () => {
    if (switcher.value && switcher.value !== STATE.runId) {
      location.href = '/runs/' + switcher.value + '/live-report.html';
    }
  };
}

function render(st) {
  const running = st.overallStatus === 'running';
  const badge = document.getElementById('statusBadge');
  badge.className = 'status-pill st-' + st.overallStatus;
  badge.innerHTML = (running ? '<span class="pulse"></span>' : '') + esc(st.overallStatus);
  document.getElementById('pageTitle').textContent = st.title || 'E2E Acceptance';
  document.getElementById('roundLabel').textContent = (st.repo ? st.repo + ' · ' : '') + 'Round ' + (st.round || 0);

  const metaParts = ['Updated ' + fmtTime(st.updatedAt)];
  if (st.contractHash) metaParts.push('contract ' + st.contractHash.slice(0, 14) + '…');
  let metaHtml = metaParts.map(p => '<span>' + esc(p) + '</span>').join('');
  if (st.videoFile) metaHtml += '<a href="' + esc(st.videoFile) + '" target="_blank">Video (' + esc(st.videoFile) + ')</a>';
  if (st.hasFinalReport) metaHtml += '<a href="report.html">Open Final report.html →</a>';
  document.getElementById('headerMeta').innerHTML = metaHtml;

  document.getElementById('stagesBar').innerHTML = STAGES.map(name => {
    const info = st.stages?.[name] || { status: 'pending', message: '' };
    const icon = info.status === 'done' ? '✓' : info.status === 'failed' ? '✕' : info.status === 'running' ? '●' : '○';
    const pct = typeof info.pct === 'number' ? info.pct : (info.status === 'done' ? 100 : info.status === 'pending' ? 0 : null);
    const visits = info.visits || 0;
    const visitHtml = visits > 1 ? '<span class="stage-visit" title="Entered ' + visits + ' times">×' + visits + '</span>' : '';
    const pctHtml = pct !== null && (info.status === 'running' || info.status === 'failed') ? '<span class="spct">' + pct + '%</span>' : '';
    const barHtml = pct !== null ? '<div class="stage-bar"><div style="width:' + pct + '%"></div></div>' : '';
    return '<div class="stage ' + esc(info.status) + '"><div class="sname"><span>' + icon + ' ' + esc(name) + '</span><span style="display:inline-flex;gap:4px;align-items:center">' + visitHtml + pctHtml + '</span></div><div class="smsg" title="' + esc(info.message || info.status) + '">' + esc(info.message || info.status) + '</div>' + barHtml + '</div>';
  }).join('');

  // Chronological stage history strip (highlights loop-backs such as polish -> run)
  const histBar = document.getElementById('stageHistoryBar');
  const hist = Array.isArray(st.stageHistory) ? st.stageHistory : [];
  if (hist.length > 0) {
    histBar.classList.add('visible');
    const stageOrder = Object.fromEntries(STAGES.map((s, i) => [s, i]));
    histBar.innerHTML = '<span class="sh-label">History</span>' + hist.map((h, i) => {
      const prev = i > 0 ? hist[i - 1] : null;
      const isLoop = prev && (stageOrder[h.stage] ?? 0) < (stageOrder[prev.stage] ?? 0);
      const cls = isLoop ? 'loop' : (h.status || 'running');
      const tip = (h.message ? h.message + ' · ' : '') + fmtTime(h.at) + (isLoop ? ' (looped back)' : '');
      return (i > 0 ? '<span class="sh-arrow">' + (isLoop ? '↺' : '→') + '</span>' : '') +
        '<span class="sh-chip ' + esc(cls) + '" title="' + esc(tip) + '">R' + (h.round || 0) + ' ' + esc(h.stage) + '</span>';
    }).join('');
  } else {
    histBar.classList.remove('visible');
  }

  const alist = Object.values(st.assertions || {});
  const totalA = Math.max(alist.length, (st.todo || []).reduce((n, t) => n + (t.total || 0), 0));
  const passedA = alist.filter(a => a.passed && !a.fixed).length;
  const fixedA = alist.filter(a => a.passed && a.fixed).length;
  const failedA = alist.filter(a => !a.passed).length;
  const provenA = alist.filter(a => a.falsifiability === 'proven').length;
  const refutedA = alist.filter(a => a.falsifiability === 'refuted').length;
  const pendingA = Math.max(0, totalA - alist.length);
  const donePct = totalA > 0 ? Math.round((alist.length / totalA) * 100) : 0;

  document.getElementById('currentItem').textContent = st.currentItem
    ? 'Active: ' + st.currentItem
    : (running ? 'Active stage: ' + (st.currentStage || 'waiting for next step') : 'Completed');
  document.getElementById('pctLabel').textContent = alist.length + '/' + totalA + ' assertions (' + donePct + '%)';
  const denom = Math.max(1, totalA);
  document.getElementById('progBar').innerHTML =
    '<div class="bar-pass" style="width:' + ((passedA / denom) * 100) + '%"></div>' +
    '<div class="bar-fixed" style="width:' + ((fixedA / denom) * 100) + '%"></div>' +
    '<div class="bar-fail" style="width:' + ((failedA / denom) * 100) + '%"></div>';

  document.getElementById('kpis').innerHTML =
    '<span style="color:#4ade80"><b>' + passedA + '</b> pass</span>' +
    '<span style="color:#d8b4fe"><b>' + fixedA + '</b> fixed (red→green)</span>' +
    '<span style="color:#f87171"><b>' + failedA + '</b> fail</span>' +
    '<span style="color:#94a3b8"><b>' + pendingA + '</b> todo</span>' +
    '<span style="color:#4ade80"><b>' + provenA + '</b> proven</span>' +
    (refutedA ? '<span style="color:#fda4af"><b>' + refutedA + '</b> refuted</span>' : '') +
    (st.coverage ? '<span style="color:#7dd3fc"><b>' + st.coverage.coveredMust + '/' + st.coverage.totalMust + '</b> must</span>' : '');

  const warnings = st.qualitySignals?.warnings || [];
  document.getElementById('signalsWrap').innerHTML = warnings.length
    ? warnings.map(w => '<div class="warn-box"><b>Quality Signal:</b> ' + esc(w) + '</div>').join('')
    : '';

  const todos = (st.todo || []).filter(t => {
    if (FILTER === 'all') return true;
    if (FILTER === 'fail') return t.status === 'fail';
    if (FILTER === 'fixed') return t.status === 'fixed';
    if (FILTER === 'pending') return t.status === 'pending' || t.status === 'running' || t.status === 'retrying';
    return true;
  });
  document.getElementById('todoList').innerHTML = todos.length
    ? todos.map(t =>
        '<div class="todo-item ' + esc(t.status) + (SELECTED_TODO_ID === t.id ? ' selected' : '') + '" data-id="' + esc(t.id) + '" onclick="window.__openTodo__(\\'' + esc(t.id) + '\\')">' +
          '<div style="flex:1"><b>' + esc(t.id) + '</b> ' + esc(t.title) +
          '<div style="font-size:11px;color:var(--muted)">covers ' + esc((t.covers || []).join(', ')) + (t.total ? ' · ' + t.passed + '/' + t.total + ' passed' : '') + ' · click for details</div></div>' +
          '<span class="badge b-' + esc(t.status === 'retrying' ? 'running' : t.status === 'inconclusive' ? 'pending' : t.status) + '">' + esc(t.status) + '</span>' +
        '</div>'
      ).join('')
    : '<div style="color:var(--muted);font-size:12px">No items match this filter.</div>';

  const trs = st.transitions || [];
  document.getElementById('trCount').textContent = trs.length;
  document.getElementById('transitionsList').innerHTML = trs.length
    ? trs.map(tr => {
        const tag = tr.change === 'red_to_green' ? 'FIXED RED→GREEN'
          : tr.change === 'refuted_to_proven' ? 'FIXED REFUTED→PROVEN'
          : tr.change === 'green_to_red' ? 'REGRESSION GREEN→RED'
          : tr.change === 'refuted' ? 'VACUOUS REFUTED'
          : 'FAILED';
        return '<div class="tr-row ' + esc(tr.change) + '">' +
          '<div><b>' + esc(tr.id) + '</b> · <span class="badge ' + (tr.change.includes('green') || tr.change.includes('proven') ? 'b-fixed' : 'b-fail') + '">' + tag + '</span> <span style="color:var(--muted)">R' + (tr.round || 0) + ' ' + fmtTime(tr.at) + '</span></div>' +
          '<div style="margin-top:3px">' + esc(tr.fact || '') + '</div>' +
          (tr.nextActual !== undefined && tr.nextActual !== null ? '<div style="font:11px ui-monospace,monospace;color:var(--muted);margin-top:2px">' + esc(String(tr.nextActual).slice(0, 120)) + '</div>' : '') +
        '</div>';
      }).join('')
    : '<div style="color:var(--muted);font-size:12px">No failures or red→green transitions yet.</div>';

  const videoHint = document.getElementById('videoHint');
  const stripEl = document.getElementById('segmentsStrip');
  const videoEl = document.getElementById('videoPlayer');
  const shotEl = document.getElementById('latestShot');
  const labelEl = document.getElementById('shotLabel');
  const segs = Array.isArray(st.segments) ? st.segments : [];
  if (st.videoFile || segs.length > 0) {
    videoHint.style.display = 'none';
    const pills = [];
    if (st.videoFile) pills.push({ label: 'Full (' + st.videoFile + ')', src: st.videoFile });
    segs.slice(-12).forEach((sg, i) => {
      pills.push({ label: 'Seg ' + (segs.length > 12 ? segs.length - 12 + i : i) + ' ' + fmtSec(sg.startMs) + '-' + fmtSec(sg.endMs), src: sg.file });
    });
    stripEl.style.display = pills.length > 1 ? 'flex' : 'none';
    const chosen = ACTIVE_VIDEO_SRC && pills.some(p => p.src === ACTIVE_VIDEO_SRC)
      ? ACTIVE_VIDEO_SRC
      : (st.videoFile || segs.at(-1).file);
    ACTIVE_VIDEO_SRC = chosen;
    stripEl.innerHTML = pills.map(p =>
      '<button class="seg-pill' + (p.src === chosen ? ' active' : '') + '" data-src="' + esc(p.src) + '" onclick="window.__selectVideo__(\\'' + esc(p.src) + '\\')">' + esc(p.label) + '</button>'
    ).join('');
    if (videoEl.getAttribute('data-src') !== chosen) {
      videoEl.src = chosen;
      videoEl.setAttribute('data-src', chosen);
    }
    videoEl.style.display = 'block';
    document.getElementById('mediaHeading').textContent = st.videoFile ? 'Recording & Latest Frame' : 'Live Video Segments (' + segs.length + ')';
  } else {
    stripEl.style.display = 'none';
    videoEl.style.display = 'none';
    videoHint.style.display = running ? 'block' : 'none';
    document.getElementById('mediaHeading').textContent = 'Latest Captured Frame';
  }
  if (st.latestScreenshot) {
    shotFallback.style.display = 'none';
    shotEl.style.display = 'block';
    labelEl.textContent = st.latestScreenshot;
    shotEl.src = st.latestScreenshot + (running ? '?t=' + Date.now() : '');
  } else {
    shotEl.style.display = 'none';
    shotFallback.style.display = 'none';
    labelEl.textContent = '';
  }

  if (SELECTED_TODO_ID) renderDrawer(st);

  if (!running) {
    const mr = document.querySelector('meta[data-live-refresh]');
    if (mr) mr.remove();
  }
}

async function refreshSwitcher() {
  if (!IS_HUB_ROUTE) return;
  try {
    const res = await fetch('/api/runs?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const runs = data.runs || [];
    const cur = switcher.value || STATE.runId;
    switcher.innerHTML = runs.map(r =>
      '<option value="' + esc(r.runId) + '"' + (r.runId === cur ? ' selected' : '') + '>' +
      '[' + esc(r.displayStatus) + '] ' + esc(r.repo) + ' · ' + esc((r.title || '').slice(0, 28)) +
      '</option>'
    ).join('');
  } catch { /* ignore */ }
}

render(STATE);

if (location.protocol.startsWith('http')) {
  // Remove meta-refresh on HTTP so the page never hard-reloads (closing open drawers or resetting video playback)
  const mr = document.querySelector('meta[data-live-refresh]');
  if (mr) mr.remove();
  refreshSwitcher();
  const timer = setInterval(async () => {
    try {
      const res = await fetch('live-state.json?t=' + Date.now(), { cache: 'no-store' });
      if (res.ok) {
        STATE = await res.json();
        render(STATE);
      }
      if (IS_HUB_ROUTE) refreshSwitcher();
      if (!IS_HUB_ROUTE && STATE.overallStatus !== 'running') clearInterval(timer);
    } catch {
      // Ignore transient write/network error
    }
  }, 1500);
}
</script>
</body>
</html>`;
}

export function renderHubHtml({ runs = [], staleMs = DEFAULT_STALE_MS } = {}) {
  const safeRuns = JSON.stringify(runs).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>E2E Acceptance · Live Runs Hub</title>
<style>
  :root {
    --bg: #0b0e14; --panel: #121620; --panel-2: #191f2d; --border: #262f42;
    --text: #e5e7eb; --muted: #94a3b8;
    --pass: #22c55e; --fail: #ef4444; --inc: #f59e0b; --accent: #38bdf8; --fixed: #a855f7;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 13.5px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; min-height: 100vh; }
  header { padding: 16px 24px; background: var(--panel); border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
  .filters { display: flex; gap: 6px; flex-wrap: wrap; }
  .fbtn { background: var(--panel-2); color: var(--muted); border: 1px solid var(--border); border-radius: 6px; padding: 4px 10px; cursor: pointer; font-size: 12px; }
  .fbtn.active { color: var(--text); border-color: var(--accent); background: rgba(56,189,248,0.12); }
  .container { max-width: 1280px; margin: 0 auto; padding: 20px 24px; display: flex; flex-direction: column; gap: 16px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 14px; }
  .card { display: flex; flex-direction: column; gap: 10px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; text-decoration: none; color: inherit; transition: border-color .15s, transform .15s; }
  .card:hover { border-color: var(--accent); transform: translateY(-1px); }
  .card.st-running { border-color: rgba(56,189,248,0.55); }
  .card.st-FAIL { border-color: rgba(239,68,68,0.55); }
  .card.st-stale { border-color: rgba(245,158,11,0.45); opacity: 0.9; }
  .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .pill { font: 700 10.5px/1 ui-monospace, monospace; padding: 3px 8px; border-radius: 999px; text-transform: uppercase; letter-spacing: .04em; white-space: nowrap; }
  .p-running { background: rgba(56,189,248,0.18); color: #7dd3fc; }
  .p-stale { background: rgba(245,158,11,0.18); color: #fde68a; }
  .p-PASS { background: rgba(34,197,94,0.18); color: #4ade80; }
  .p-FAIL { background: rgba(239,68,68,0.2); color: #fca5a5; }
  .p-INCONCLUSIVE { background: rgba(245,158,11,0.18); color: #fbbf24; }
  .pulse { display: inline-block; width: 7px; height: 7px; border-radius: 999px; background: #38bdf8; margin-right: 5px; animation: blink 1.2s ease-in-out infinite; }
  @keyframes blink { 0%,100% { opacity: 1; } 50% { opacity: .25; } }
  .bar-bg { height: 7px; border-radius: 999px; background: var(--panel-2); overflow: hidden; display: flex; }
  .bar-pass { background: var(--pass); }
  .bar-fixed { background: var(--fixed); }
  .bar-fail { background: var(--fail); }
  .muted { color: var(--muted); font-size: 12px; }
  .mono { font-family: ui-monospace, monospace; font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .empty { background: var(--panel); border: 1px dashed var(--border); border-radius: 10px; padding: 32px; text-align: center; color: var(--muted); }
  .empty code { color: #bae6fd; background: var(--panel-2); padding: 2px 6px; border-radius: 4px; }
</style>
</head>
<body>
<header>
  <div>
    <strong style="font-size:16px">E2E Acceptance · Live Runs Hub</strong>
    <span id="summaryCounts" class="muted" style="margin-left:10px"></span>
  </div>
  <div class="filters">
    <button class="fbtn active" data-f="all">All</button>
    <button class="fbtn" data-f="running">Running</button>
    <button class="fbtn" data-f="stale">Stale</button>
    <button class="fbtn" data-f="FAIL">Failed</button>
    <button class="fbtn" data-f="done">Done</button>
  </div>
</header>
<div class="container">
  <div id="runsGrid" class="grid"></div>
  <div id="emptyBox" class="empty" style="display:none">
    <div style="font-size:15px;color:var(--text);margin-bottom:6px">No acceptance runs registered yet</div>
    <div>Any agent running <code>e2e-accept contract/run/probe/polish/judge</code> automatically appears here — no matching <code>--dir</code> or <code>--live</code> flag required.</div>
    <div style="margin-top:8px;font-size:12px">Stale threshold: ${Math.round(staleMs / 60000)} min · Disable with <code>--no-live</code> or <code>E2E_LIVE=0</code>.</div>
  </div>
</div>
<script>
let RUNS = ${safeRuns};
let FILTER = 'all';
const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const relAge = (ms) => {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  if (s < 60) return s + 's ago';
  const m = Math.round(s / 60);
  if (m < 60) return m + 'm ago';
  return Math.round(m / 60) + 'h ago';
};

document.querySelectorAll('.fbtn').forEach(btn => {
  btn.onclick = () => {
    FILTER = btn.dataset.f;
    document.querySelectorAll('.fbtn').forEach(b => b.classList.toggle('active', b === btn));
    render();
  };
});

function render() {
  const runningCnt = RUNS.filter(r => r.displayStatus === 'running').length;
  const staleCnt = RUNS.filter(r => r.displayStatus === 'stale').length;
  const failCnt = RUNS.filter(r => r.displayStatus === 'FAIL').length;
  document.getElementById('summaryCounts').textContent =
    RUNS.length + ' total · ' + runningCnt + ' running' + (staleCnt ? ' · ' + staleCnt + ' stale' : '') + (failCnt ? ' · ' + failCnt + ' failed' : '');

  const shown = RUNS.filter(r => {
    if (FILTER === 'all') return true;
    if (FILTER === 'running') return r.displayStatus === 'running';
    if (FILTER === 'stale') return r.displayStatus === 'stale';
    if (FILTER === 'FAIL') return r.displayStatus === 'FAIL';
    if (FILTER === 'done') return r.displayStatus === 'PASS' || r.displayStatus === 'INCONCLUSIVE';
    return true;
  });

  const grid = document.getElementById('runsGrid');
  const empty = document.getElementById('emptyBox');
  if (shown.length === 0) {
    grid.innerHTML = '';
    empty.style.display = 'block';
    return;
  }
  empty.style.display = 'none';
  grid.innerHTML = shown.map(r => {
    const denom = Math.max(1, r.total || 0);
    const st = r.displayStatus || r.overallStatus || 'running';
    const stageText = r.currentStage ? 'stage: ' + r.currentStage : (r.hasFinalReport ? 'final report ready' : 'idle');
    return '<a class="card st-' + esc(st) + '" href="/runs/' + esc(r.runId) + '/live-report.html">' +
      '<div class="row">' +
        '<strong>' + esc(r.repo || 'run') + '</strong>' +
        '<span class="pill p-' + esc(st) + '">' + (st === 'running' ? '<span class="pulse"></span>' : '') + esc(st) + '</span>' +
      '</div>' +
      '<div style="font-size:13px">' + esc(r.title || 'E2E Acceptance') + '</div>' +
      '<div class="bar-bg">' +
        '<div class="bar-pass" style="width:' + (((r.passed || 0) / denom) * 100) + '%"></div>' +
        '<div class="bar-fixed" style="width:' + (((r.fixed || 0) / denom) * 100) + '%"></div>' +
        '<div class="bar-fail" style="width:' + (((r.failed || 0) / denom) * 100) + '%"></div>' +
      '</div>' +
      '<div class="row muted">' +
        '<span>' + esc(stageText) + ' · R' + (r.round || 0) + '</span>' +
        '<span>' + (r.passed || 0) + ' pass · ' + (r.fixed || 0) + ' fixed · ' + (r.failed || 0) + ' fail / ' + (r.total || 0) + '</span>' +
      '</div>' +
      '<div class="row mono"><span>' + esc(r.outDir) + '</span><span>' + esc(relAge(r.ageMs)) + '</span></div>' +
    '</a>';
  }).join('');
}

render();
setInterval(async () => {
  try {
    const res = await fetch('/api/runs?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    RUNS = data.runs || [];
    render();
  } catch { /* ignore transient error */ }
}, 1500);
</script>
</body>
</html>`;
}

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".gif": "image/gif",
};

function serveFileFromRoot(req, res, rootDir, relPath) {
  const root = resolve(rootDir);
  const safeRel = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
  const full = resolve(root, safeRel);
  if (!(full === root || full.startsWith(root + "/")) || !existsSync(full) || statSync(full).isDirectory()) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
    return;
  }
  const stat = statSync(full);
  const ct = MIME_MAP[extname(full).toLowerCase()] || "application/octet-stream";
  if (basename(full) === "live-report.html") {
    // Strip meta-refresh over HTTP so the 1.5s fetch() poller handles updates without hard-reloading open drawers/videos
    const html = readFileSync(full, "utf8").replace(/<meta[^>]*data-live-refresh="1"[^>]*>\s*/i, "");
    const buf = Buffer.from(html, "utf8");
    res.writeHead(200, {
      "content-type": ct,
      "content-length": buf.length,
      "cache-control": "no-store",
    });
    res.end(buf);
    return;
  }
  const range = req.headers.range;
  if (range && ct.startsWith("video/")) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const start = m && m[1] ? Number.parseInt(m[1], 10) : 0;
    const end = m && m[2] ? Math.min(stat.size - 1, Number.parseInt(m[2], 10)) : stat.size - 1;
    res.writeHead(206, {
      "content-range": `bytes ${start}-${end}/${stat.size}`,
      "accept-ranges": "bytes",
      "content-length": end - start + 1,
      "content-type": ct,
    });
    createReadStream(full, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    "content-type": ct,
    "content-length": stat.size,
    "cache-control": "no-store",
  });
  createReadStream(full).pipe(res);
}

export function startLiveServer({
  dir = null,
  port = 0,
  host = "127.0.0.1",
  staleMs = DEFAULT_STALE_MS,
  useServerFile = true,
} = {}) {
  const isHub = !dir;
  const fixedRoot = dir ? resolve(dir) : null;

  const server = http.createServer((req, res) => {
    const rawPath = decodeURIComponent((req.url || "/").split("?")[0]);
    if (rawPath === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (rawPath === "/api/runs") {
      const runs = isHub
        ? listRegisteredRuns({ staleMs })
        : (() => {
            const statePath = join(fixedRoot, "live-state.json");
            if (!existsSync(statePath)) return [];
            try {
              const st = JSON.parse(readFileSync(statePath, "utf8"));
              const entry = buildRegistryEntry(st, computeRunId(fixedRoot));
              const ageMs = Math.max(0, Date.now() - (Date.parse(entry.updatedAt || "") || 0));
              const displayStatus = entry.overallStatus === "running" && ageMs > staleMs ? "stale" : entry.overallStatus;
              return [{ ...entry, displayStatus, ageMs }];
            } catch {
              return [];
            }
          })();
      const body = JSON.stringify({ runs, staleMs, updatedAt: new Date().toISOString() });
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
      return;
    }

    if (isHub) {
      if (rawPath === "/" || rawPath === "/index.html") {
        const html = renderHubHtml({ runs: listRegisteredRuns({ staleMs }), staleMs });
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(html);
        return;
      }
      if (rawPath === "/live-report.html") {
        res.writeHead(302, { location: "/" });
        res.end();
        return;
      }
      const m = /^\/runs\/([a-f0-9]{12})(?:\/(.*))?$/.exec(rawPath);
      if (m) {
        const entry = findRegisteredRun(m[1]);
        if (!entry) {
          res.writeHead(404, { "content-type": "text/plain" });
          res.end("Run not found");
          return;
        }
        const sub = m[2] || "live-report.html";
        serveFileFromRoot(req, res, entry.outDir, sub);
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
      return;
    }

    const rel = rawPath === "/" ? "live-report.html" : rawPath.replace(/^\/+/, "");
    serveFileFromRoot(req, res, fixedRoot, rel);
  });

  if (useServerFile) {
    server.once("close", () => clearServerInfo(process.pid));
  }

  return new Promise((res) => {
    server.listen(port, host, () => {
      const addr = server.address();
      const mode = isHub ? "hub" : "dir";
      const url = isHub
        ? `http://${host}:${addr.port}/`
        : `http://${host}:${addr.port}/live-report.html`;
      if (useServerFile) {
        writeServerInfo({ pid: process.pid, url, port: addr.port, host, mode });
      }
      res({
        server,
        mode,
        url,
        port: addr.port,
      });
    });
  });
}

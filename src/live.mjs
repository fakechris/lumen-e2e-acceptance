/**
 * Opt-in Live Visual Progress Dashboard (`live.mjs`, v2.1).
 *
 * When enabled via `--live` or `E2E_LIVE=1`, incrementally writes:
 *   - `live-state.json`      (atomic snapshots across contract/recon/plan/run/probe/polish/verifier/judge)
 *   - `live-history.jsonl`   (append-only event & round transition log)
 *   - `live-report.html`     (standalone auto-refreshing progress UI showing todos, red items, red->green fixes,
 *                             latest screenshot, and links to final report.html / videos)
 *
 * Works seamlessly over `file://` (meta-refresh while running) AND via `e2e-accept progress --serve`
 * (zero-flicker HTTP polling with Range support for video playback).
 */
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { extname, join, normalize, resolve } from "node:path";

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

export function isLiveEnabled(flags = {}) {
  if (flags && flags.live === false) return false;
  if (flags && (flags.live === true || flags.live === "true" || flags.live === "1")) return true;
  const env = String(process.env.E2E_LIVE || "").toLowerCase();
  return env === "1" || env === "true" || env === "yes";
}

function escapeHtml(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

function emptyState(outDir) {
  const stages = {};
  for (const s of LIVE_STAGES) {
    stages[s] = { status: "pending", startedAt: null, updatedAt: null, message: "" };
  }
  return {
    version: 2,
    outDir: resolve(outDir),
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
    todo: [], // [{ id, title, covers, status, passed, failed, total, updatedAt }]
    assertions: {}, // { [id]: { id, scenarioId, covers, dimension, fact, passed, falsifiability, actual, expected, screenshot, round, updatedAt, everFailed, everRefuted, fixed } }
    transitions: [], // [{ at, round, stage, id, change, from, to, fact, prevActual, nextActual }]
    latestScreenshot: null,
    videoFile: null,
    hasFinalReport: false,
    verdict: null,
    coverage: null,
    qualitySignals: null,
    reviewerNeedsToSee: [],
  };
}

function atomicWrite(filePath, content) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, filePath);
}

export class LiveProgressTracker {
  constructor(outDir, { enabled = false, title = null } = {}) {
    this.outDir = resolve(outDir);
    this.enabled = Boolean(enabled);
    this.statePath = join(this.outDir, "live-state.json");
    this.historyPath = join(this.outDir, "live-history.jsonl");
    this.htmlPath = join(this.outDir, "live-report.html");
    this.state = null;

    if (this.enabled) {
      mkdirSync(this.outDir, { recursive: true });
      this.state = this._loadOrCreate();
      if (title) this.state.title = title;
      this.flush();
    }
  }

  _loadOrCreate() {
    if (existsSync(this.statePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.statePath, "utf8"));
        if (parsed && parsed.stages && parsed.assertions) {
          // Ensure any newly introduced stage key exists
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
    return emptyState(this.outDir);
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
    // Seed initial requirement todos if no scenarios loaded yet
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
    this.state.stages[stage] = {
      status: "running",
      startedAt: now,
      updatedAt: now,
      message: String(message || ""),
    };
    if (stage === "run") {
      this.state.round = (this.state.round || 0) + 1;
    }
    this._recordHistory({ type: "stage_start", stage, round: this.state.round, message });
    this.flush();
  }

  stageEnd(stage, status = "done", message = "") {
    if (!this.enabled) return;
    const now = new Date().toISOString();
    const prev = this.state.stages[stage] || {};
    this.state.stages[stage] = {
      ...prev,
      status,
      updatedAt: now,
      message: String(message || prev.message || ""),
    };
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
    let everFailed = Boolean(prev?.everFailed || !passed);
    let everRefuted = Boolean(prev?.everRefuted);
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

    this.state.assertions[a.id] = {
      id: a.id,
      scenarioId: a.scenarioId || prev?.scenarioId || null,
      covers: a.covers || prev?.covers || [],
      dimension: a.dimension || prev?.dimension || null,
      kind: a.kind || prev?.kind || "dom",
      matcher: a.matcher || prev?.matcher || null,
      fact: a.fact || prev?.fact || "",
      passed,
      falsifiability: a.falsifiability || prev?.falsifiability || "declared",
      falsifiedBy: a.falsifiedBy || prev?.falsifiedBy || [],
      actual: a.actual,
      expected: a.expected,
      screenshot: a.screenshot || prev?.screenshot || null,
      round: this.state.round,
      everFailed,
      everRefuted,
      fixed,
      updatedAt: now,
    };
    if (a.screenshot) {
      this.state.latestScreenshot = a.screenshot;
    }

    // Update running scenario counters immediately
    const scItem = this.state.todo.find((t) => t.id === a.scenarioId);
    if (scItem) {
      const scAsserts = Object.values(this.state.assertions).filter((x) => x.scenarioId === a.scenarioId);
      scItem.passed = scAsserts.filter((x) => x.passed).length;
      scItem.failed = scAsserts.filter((x) => !x.passed).length;
      scItem.updatedAt = now;
    }

    this.flush();
  }

  recordProbeMutation(mutation, info) {
    if (!this.enabled) return;
    const now = new Date().toISOString();
    for (const id of info.falsifiedAssertions || []) {
      const cur = this.state.assertions[id];
      if (!cur) continue;
      if (cur.falsifiability === "refuted") {
        cur.fixed = true;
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

  flush() {
    if (!this.enabled || !this.state) return;
    this.state.updatedAt = new Date().toISOString();
    atomicWrite(this.statePath, `${JSON.stringify(this.state, null, 2)}\n`);
    atomicWrite(this.htmlPath, renderLiveReportHtml(this.state));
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
  .status-pill { font: 700 11.5px/1 ui-monospace, monospace; padding: 5px 10px; border-radius: 6px; letter-spacing: .04em; text-transform: uppercase; }
  .st-running { background: rgba(56,189,248,0.16); color: #7dd3fc; border: 1px solid rgba(56,189,248,0.5); }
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
  .stage .sname { font-weight: 700; text-transform: uppercase; font-size: 11px; letter-spacing: .04em; }
  .stage .smsg { color: var(--muted); font-size: 11px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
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
  .todo-item { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: rgba(255,255,255,0.015); font-size: 12.5px; }
  .todo-item.fail { border-color: rgba(239,68,68,0.5); background: rgba(239,68,68,0.07); }
  .todo-item.fixed { border-color: rgba(168,85,247,0.55); background: rgba(168,85,247,0.08); }
  .todo-item.running { border-color: rgba(56,189,248,0.55); background: rgba(56,189,248,0.08); }
  .badge { font: 700 10.5px/1 ui-monospace, monospace; padding: 3px 7px; border-radius: 999px; white-space: nowrap; }
  .b-pass { background: rgba(34,197,94,0.18); color: #4ade80; }
  .b-fixed { background: rgba(168,85,247,0.22); color: #d8b4fe; }
  .b-fail { background: rgba(239,68,68,0.22); color: #fca5a5; }
  .b-running { background: rgba(56,189,248,0.2); color: #7dd3fc; }
  .b-pending { background: var(--panel-2); color: var(--muted); }
  .tr-row { border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; font-size: 12px; background: var(--panel-2); }
  .tr-row.red_to_green, .tr-row.refuted_to_proven { border-color: rgba(168,85,247,0.55); }
  .tr-row.new_fail, .tr-row.green_to_red, .tr-row.refuted { border-color: rgba(239,68,68,0.55); }
  .shot { width: 100%; border-radius: 8px; border: 1px solid var(--border); background: #000; max-height: 260px; object-fit: contain; }
  .warn-box { background: rgba(245,158,11,0.12); border: 1px solid rgba(245,158,11,0.4); color: #fde68a; border-radius: 8px; padding: 8px 11px; font-size: 12px; }
</style>
</head>
<body>
<header>
  <div class="brand">
    <span class="status-pill st-${escapeHtml(state.overallStatus)}" id="statusBadge">${isRunning ? '<span class="pulse"></span>' : ""}${escapeHtml(state.overallStatus)}</span>
    <strong style="font-size:15px" id="pageTitle">${escapeHtml(state.title)}</strong>
    <span style="font-size:12px;color:var(--muted)" id="roundLabel">Round ${state.round || 0}</span>
  </div>
  <div class="meta" id="headerMeta"></div>
</header>
<div class="container">
  <div class="stages" id="stagesBar"></div>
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
      <section class="card" id="previewCard" style="display:none">
        <h2><span>Latest Captured Frame</span><span id="shotLabel" style="font-family:ui-monospace,monospace;font-size:11px"></span></h2>
        <img id="latestShot" class="shot" alt="Latest captured screenshot" />
      </section>
    </div>
  </div>
</div>
<script>
const STAGES = ${JSON.stringify(LIVE_STAGES)};
let STATE = ${safeJson};
let FILTER = 'all';

const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const fmtTime = (iso) => iso ? iso.slice(11, 19) + 'Z' : '';

document.querySelectorAll('.fbtn').forEach(btn => {
  btn.onclick = () => {
    FILTER = btn.dataset.f;
    document.querySelectorAll('.fbtn').forEach(b => b.classList.toggle('active', b === btn));
    render(STATE);
  };
});

function render(st) {
  const running = st.overallStatus === 'running';
  const badge = document.getElementById('statusBadge');
  badge.className = 'status-pill st-' + st.overallStatus;
  badge.innerHTML = (running ? '<span class="pulse"></span>' : '') + esc(st.overallStatus);
  document.getElementById('pageTitle').textContent = st.title || 'E2E Acceptance';
  document.getElementById('roundLabel').textContent = 'Round ' + (st.round || 0);

  const metaParts = ['Updated ' + fmtTime(st.updatedAt)];
  if (st.contractHash) metaParts.push('contract ' + st.contractHash.slice(0, 14) + '…');
  let metaHtml = metaParts.map(p => '<span>' + esc(p) + '</span>').join('');
  if (st.videoFile) metaHtml += '<a href="' + esc(st.videoFile) + '" target="_blank">Video (' + esc(st.videoFile) + ')</a>';
  if (st.hasFinalReport) metaHtml += '<a href="report.html">Open Final report.html →</a>';
  document.getElementById('headerMeta').innerHTML = metaHtml;

  // Stages bar
  document.getElementById('stagesBar').innerHTML = STAGES.map(name => {
    const info = st.stages?.[name] || { status: 'pending', message: '' };
    const icon = info.status === 'done' ? '✓' : info.status === 'failed' ? '✕' : info.status === 'running' ? '●' : '○';
    return '<div class="stage ' + esc(info.status) + '"><div class="sname">' + icon + ' ' + esc(name) + '</div><div class="smsg">' + esc(info.message || info.status) + '</div></div>';
  }).join('');

  // Assertion KPIs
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
    : (running ? 'Active stage: ' + (st.currentStage || 'initializing') : 'Completed');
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

  // Quality warnings / reviewer signals
  const warnings = st.qualitySignals?.warnings || [];
  document.getElementById('signalsWrap').innerHTML = warnings.length
    ? warnings.map(w => '<div class="warn-box"><b>Quality Signal:</b> ' + esc(w) + '</div>').join('')
    : '';

  // Todo list
  const todos = (st.todo || []).filter(t => {
    if (FILTER === 'all') return true;
    if (FILTER === 'fail') return t.status === 'fail';
    if (FILTER === 'fixed') return t.status === 'fixed';
    if (FILTER === 'pending') return t.status === 'pending' || t.status === 'running' || t.status === 'retrying';
    return true;
  });
  document.getElementById('todoList').innerHTML = todos.length
    ? todos.map(t =>
        '<div class="todo-item ' + esc(t.status) + '">' +
          '<div style="flex:1"><b>' + esc(t.id) + '</b> ' + esc(t.title) +
          '<div style="font-size:11px;color:var(--muted)">covers ' + esc((t.covers || []).join(', ')) + (t.total ? ' · ' + t.passed + '/' + t.total + ' passed' : '') + '</div></div>' +
          '<span class="badge b-' + esc(t.status === 'retrying' ? 'running' : t.status === 'inconclusive' ? 'pending' : t.status) + '">' + esc(t.status) + '</span>' +
        '</div>'
      ).join('')
    : '<div style="color:var(--muted);font-size:12px">No items match this filter.</div>';

  // Transitions (Red -> Green recovery feed)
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

  // Latest screenshot
  const card = document.getElementById('previewCard');
  if (st.latestScreenshot) {
    card.style.display = 'flex';
    document.getElementById('shotLabel').textContent = st.latestScreenshot;
    document.getElementById('latestShot').src = st.latestScreenshot + (running ? '?t=' + Date.now() : '');
  }

  // Stop meta refresh when finished
  if (!running) {
    const mr = document.querySelector('meta[data-live-refresh]');
    if (mr) mr.remove();
  }
}

render(STATE);

// Smooth zero-flicker polling when opened via e2e-accept progress --serve
if (location.protocol.startsWith('http')) {
  const timer = setInterval(async () => {
    try {
      const res = await fetch('live-state.json?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return;
      STATE = await res.json();
      render(STATE);
      if (STATE.overallStatus !== 'running') clearInterval(timer);
    } catch {
      // Ignore transient write/network error
    }
  }, 1500);
}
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

export function startLiveServer({ dir, port = 0, host = "127.0.0.1" }) {
  const root = resolve(dir);
  const server = http.createServer((req, res) => {
    const rawPath = decodeURIComponent((req.url || "/").split("?")[0]);
    if (rawPath === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    const rel = rawPath === "/" ? "live-report.html" : rawPath.replace(/^\/+/, "");
    const safeRel = normalize(rel).replace(/^(\.\.(\/|\\|$))+/, "");
    const full = resolve(root, safeRel);
    if (!full.startsWith(root) || !existsSync(full) || statSync(full).isDirectory()) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
      return;
    }
    const stat = statSync(full);
    const ct = MIME_MAP[extname(full).toLowerCase()] || "application/octet-stream";
    const range = req.headers.range;
    if (range && (ct.startsWith("video/"))) {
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
  });

  return new Promise((res) => {
    server.listen(port, host, () => {
      const addr = server.address();
      res({
        server,
        url: `http://${host}:${addr.port}/live-report.html`,
        port: addr.port,
      });
    });
  });
}

/**
 * Single-File Offline Interactive Acceptance Report Generator (`report-html.mjs`, v2).
 *
 * Implements the full v2 report architecture:
 *   - Verdict header (`PASS` / `FAIL` / `INCONCLUSIVE`) + `covered / required` ratio + contract hash
 *   - Top "What Reviewer Still Needs to Inspect" banner (top 3 actionable gaps, never buried under summary)
 *   - Multi-surface video switcher (`main`, `popup-1`, ...)
 *   - Dual-Layer Interactive Timeline:
 *       Upper track: Scenario segments (`pass` / `fail` / `inconclusive` / `unproven`)
 *       Lower track: Precision assertion ticks at calibrated `videoAtMs`
 *   - Keyboard navigation: `Space` play/pause, `←/→` previous/next assertion, `[/]` scenario, `F` next failure, `U` unverified
 *   - 4-Tab Right Panel:
 *       1. Assertions & Evidence Drawer (expected vs actual diff, locator count, inline screenshot modal, DOM, network, 3s failure clip, falsifiability badge)
 *       2. Coverage Matrix (`Requirements × Dimensions` + 8-Gate checklist diagnostics)
 *       3. Blind Review & Scope (Independent verifier findings, structured unverified items, non-goals, author notes)
 *       4. History (Assertion-by-assertion diff across runs of the same `contractHash`)
 */

function escapeHtml(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

export function renderReportHtml({
  report,
  verdict = null,
  contract = null,
  videoFilename = null,
}) {
  const mainVideo = videoFilename || report.videoFile || "recording.mp4";
  const defaultPoster =
    (report.assertions || []).find((a) => a.screenshot)?.screenshot || "";
  const payload = {
    report,
    verdict,
    contract,
    mainVideo,
  };
  const dataJson = JSON.stringify(payload).replace(/</g, "\\u003c");

  const vStatus = verdict?.verdict || (report.failed > 0 ? "FAIL" : "INCONCLUSIVE");
  const covText = verdict?.coverage
    ? `Must Coverage ${verdict.coverage.coveredMust}/${verdict.coverage.totalMust} (${verdict.coverage.percent}%)`
    : `${report.passed ?? 0} passed / ${report.failed ?? 0} failed`;

  const metaPairs = Object.entries(report.metadata || {}).filter(
    ([, v]) => v !== undefined && v !== null && v !== "",
  );
  if (report.alignment) metaPairs.push(["sync", report.alignment]);
  if (report.polished) metaPairs.push(["polished", `${Math.round(report.polished.rawDurationMs / 1000)}s→${Math.round(report.polished.editedDurationMs / 1000)}s`]);

  const metaHtml = metaPairs
    .map(([k, v]) => `<span class="meta-pill"><b>${escapeHtml(k)}</b> ${escapeHtml(v)}</span>`)
    .join("");

  const contractShort = (verdict?.contractHash || report.contractHash || "").slice(0, 19);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>[${escapeHtml(vStatus)}] ${escapeHtml(report.title || "E2E Acceptance Report")}</title>
<style>
  :root {
    --bg: #0b0e14; --panel: #121620; --panel-2: #191f2d; --panel-3: #20283a;
    --border: #262f42; --text: #e5e7eb; --muted: #94a3b8;
    --pass: #22c55e; --fail: #ef4444; --inc: #f59e0b; --accent: #38bdf8; --refuted: #f43f5e;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 13.5px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; height: 100vh; display: flex; flex-direction: column; overflow: hidden; }
  @media (max-width: 980px) { body { height: auto; overflow: auto; } }
  header { padding: 10px 18px; border-bottom: 1px solid var(--border); background: var(--panel); display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
  .head-left { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .verdict-badge { font: 700 12px/1 ui-monospace, SFMono-Regular, Menlo, monospace; padding: 5px 10px; border-radius: 6px; letter-spacing: 0.04em; }
  .verdict-PASS { background: rgba(34,197,94,0.18); color: #4ade80; border: 1px solid rgba(34,197,94,0.5); }
  .verdict-FAIL { background: rgba(239,68,68,0.2); color: #f87171; border: 1px solid rgba(239,68,68,0.55); }
  .verdict-INCONCLUSIVE { background: rgba(245,158,11,0.18); color: #fbbf24; border: 1px solid rgba(245,158,11,0.5); }
  .title { font-size: 15.5px; font-weight: 600; }
  .cov-pill { font: 600 12px/1 ui-monospace, SFMono-Regular, monospace; padding: 4px 9px; border-radius: 6px; background: var(--panel-2); border: 1px solid var(--border); color: #bae6fd; }
  .meta { display: flex; gap: 7px; flex-wrap: wrap; align-items: center; }
  .meta-pill { font-size: 11.5px; color: var(--muted); background: var(--panel-2); border: 1px solid var(--border); border-radius: 999px; padding: 2px 9px; }
  .meta-pill b { color: var(--text); font-weight: 600; margin-right: 3px; }
  .review-strip { padding: 7px 18px; border-bottom: 1px solid var(--border); background: #10141e; display: flex; gap: 10px; flex-wrap: wrap; align-items: center; font-size: 12.5px; }
  .review-item { padding: 3px 10px; border-radius: 6px; display: inline-flex; align-items: center; gap: 6px; }
  .review-item.danger { background: rgba(239,68,68,0.14); border: 1px solid rgba(239,68,68,0.4); color: #fca5a5; }
  .review-item.warning { background: rgba(245,158,11,0.13); border: 1px solid rgba(245,158,11,0.38); color: #fde68a; }
  .review-item.info { background: rgba(56,189,248,0.11); border: 1px solid rgba(56,189,248,0.32); color: #bae6fd; }
  .review-item.ok { background: rgba(34,197,94,0.12); border: 1px solid rgba(34,197,94,0.35); color: #86efac; }
  main { flex: 1; display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(390px, 1.05fr); min-height: 0; }
  @media (max-width: 980px) { main { grid-template-columns: 1fr; } }
  .stage { display: flex; flex-direction: column; padding: 14px 18px; gap: 10px; min-height: 0; }
  .surface-bar { display: none; gap: 6px; align-items: center; font-size: 12px; color: var(--muted); }
  .surface-bar.visible { display: flex; }
  .surf-btn { background: var(--panel); color: var(--muted); border: 1px solid var(--border); border-radius: 6px; padding: 3px 9px; cursor: pointer; font-size: 11.5px; }
  .surf-btn.active { background: rgba(56,189,248,0.16); color: var(--text); border-color: var(--accent); }
  .video-wrap { flex: 1; background: #000; border-radius: 10px; overflow: hidden; display: flex; align-items: center; justify-content: center; border: 1px solid var(--border); min-height: 260px; position: relative; }
  video { width: 100%; height: 100%; object-fit: contain; }
  .timeline-box { background: var(--panel); border: 1px solid var(--border); border-radius: 9px; padding: 9px 11px; display: flex; flex-direction: column; gap: 7px; }
  .tl-label { display: flex; justify-content: space-between; font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
  .segments { display: flex; gap: 4px; height: 11px; cursor: pointer; align-items: center; }
  .seg { height: 8px; border-radius: 4px; opacity: 0.72; transition: opacity .15s, height .15s; min-width: 24px; }
  .seg:hover, .seg.active { opacity: 1; height: 11px; box-shadow: 0 0 0 1px #fff; }
  .seg.pass { background: var(--pass); }
  .seg.fail { background: var(--fail); }
  .seg.inconclusive { background: var(--inc); }
  .seg.unproven { background: repeating-linear-gradient(45deg, #22c55e, #22c55e 6px, #ca8a04 6px, #ca8a04 12px); }
  .ticks-track { position: relative; height: 18px; background: var(--panel-2); border-radius: 5px; border: 1px solid var(--border); cursor: pointer; }
  .playhead { position: absolute; top: 0; bottom: 0; width: 2px; background: #fff; pointer-events: none; z-index: 2; }
  .a-tick { position: absolute; top: 2px; width: 9px; height: 12px; margin-left: -4.5px; border-radius: 3px; cursor: pointer; z-index: 3; border: 1px solid rgba(0,0,0,0.6); transition: transform .12s; }
  .a-tick:hover, .a-tick.active { transform: scale(1.35); z-index: 5; border-color: #fff; }
  .a-tick.pass { background: var(--pass); }
  .a-tick.fail { background: var(--fail); }
  .a-tick.refuted { background: var(--refuted); }
  .a-tick.unproven { background: var(--inc); }
  .controls { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--muted); flex-wrap: wrap; }
  .controls button, .controls a { background: var(--panel); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 4px 9px; cursor: pointer; font-size: 11.5px; text-decoration: none; }
  .controls button:hover, .controls a:hover { background: var(--panel-2); }
  .spacer { flex: 1; }
  .sidebar { border-left: 1px solid var(--border); background: var(--panel); display: flex; flex-direction: column; min-height: 0; }
  .tabs { display: flex; border-bottom: 1px solid var(--border); background: #0f131c; padding: 0 10px; gap: 2px; }
  .tab-btn { background: transparent; color: var(--muted); border: none; border-bottom: 2px solid transparent; padding: 10px 11px; cursor: pointer; font-size: 12.5px; font-weight: 600; }
  .tab-btn.active { color: var(--accent); border-bottom-color: var(--accent); }
  .tab-pane { display: none; flex: 1; overflow-y: auto; padding: 14px; flex-direction: column; gap: 12px; }
  .tab-pane.active { display: flex; }
  .drawer { background: var(--panel-2); border: 1px solid rgba(56,189,248,0.35); border-radius: 9px; padding: 11px 12px; display: flex; flex-direction: column; gap: 8px; }
  .drawer-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
  .kv-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .kv-box { background: #0d1017; border: 1px solid var(--border); border-radius: 6px; padding: 7px 9px; font: 11.5px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-x: auto; white-space: pre-wrap; word-break: break-word; max-height: 120px; }
  .kv-box .lbl { display: block; font-size: 10px; color: var(--muted); text-transform: uppercase; margin-bottom: 3px; }
  .pill-tag { font: 600 10.5px/1 ui-monospace, monospace; padding: 3px 7px; border-radius: 999px; border: 1px solid var(--border); background: var(--panel-3); color: var(--muted); }
  .pill-tag.proven { color: #4ade80; border-color: rgba(34,197,94,0.45); background: rgba(34,197,94,0.12); }
  .pill-tag.refuted { color: #fda4af; border-color: rgba(244,63,94,0.55); background: rgba(244,63,94,0.18); }
  .pill-tag.declared { color: #fcd34d; border-color: rgba(245,158,11,0.45); background: rgba(245,158,11,0.12); }
  .shot-thumb { width: 100%; max-height: 150px; object-fit: cover; border-radius: 6px; border: 1px solid var(--border); cursor: zoom-in; background: #000; }
  .sc-card { border: 1px solid var(--border); border-radius: 9px; padding: 10px 11px; background: rgba(255,255,255,0.015); display: flex; flex-direction: column; gap: 6px; }
  .sc-head { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; cursor: pointer; }
  .sc-title { font-weight: 600; font-size: 13px; }
  .a-row { display: flex; align-items: flex-start; gap: 8px; padding: 6px 8px; border-radius: 6px; cursor: pointer; border: 1px solid transparent; font-size: 12.5px; }
  .a-row:hover { background: rgba(255,255,255,0.04); }
  .a-row.active { background: rgba(56,189,248,0.11); border-color: rgba(56,189,248,0.42); }
  .badge { flex: none; width: 16px; height: 16px; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 700; margin-top: 2px; }
  .badge.pass { background: var(--pass); color: #052e16; }
  .badge.fail { background: var(--fail); color: #450a0a; }
  table.matrix { width: 100%; border-collapse: collapse; font-size: 11.5px; }
  table.matrix th, table.matrix td { border: 1px solid var(--border); padding: 6px 7px; text-align: center; }
  table.matrix th { background: var(--panel-2); color: var(--muted); font-weight: 600; }
  table.matrix td.req-col { text-align: left; max-width: 190px; }
  .cell-proven { background: rgba(34,197,94,0.15); color: #86efac; font-weight: 600; cursor: pointer; }
  .cell-passed_unproven { background: rgba(245,158,11,0.14); color: #fde68a; cursor: pointer; }
  .cell-failed, .cell-refuted, .cell-missing { background: rgba(239,68,68,0.18); color: #fca5a5; font-weight: 700; cursor: pointer; }
  .cell-na { color: #475569; }
  .gate-row { border: 1px solid var(--border); border-radius: 7px; padding: 8px 10px; background: var(--panel-2); font-size: 12px; }
  .gate-row ul { margin: 5px 0 0 16px; padding: 0; color: var(--muted); font-size: 11.5px; }
  .modal { position: fixed; inset: 0; background: rgba(0,0,0,0.86); z-index: 9999; display: none; align-items: center; justify-content: center; padding: 24px; cursor: zoom-out; }
  .modal.open { display: flex; }
  .modal img { max-width: 95vw; max-height: 92vh; border-radius: 8px; border: 1px solid var(--border); }
</style>
</head>
<body>
<header>
  <div class="head-left">
    <span class="verdict-badge verdict-${escapeHtml(vStatus)}">${escapeHtml(vStatus)}</span>
    <span class="title">${escapeHtml(report.title || "E2E Acceptance Report")}</span>
    <span class="cov-pill">${escapeHtml(covText)}</span>
  </div>
  <div class="meta">
    ${contractShort ? `<span class="meta-pill"><b>contract</b> ${escapeHtml(contractShort)}…</span>` : ""}
    ${metaHtml}
    <span class="meta-pill">${escapeHtml((report.createdAt || "").slice(0, 19).replace("T", " "))} UTC</span>
  </div>
</header>
<div class="review-strip" id="reviewStrip"></div>
<main>
  <section class="stage">
    <div class="surface-bar" id="surfaceBar"><span>Surface:</span></div>
    <div class="video-wrap"><video id="vid" src="${escapeHtml(mainVideo)}"${defaultPoster ? ` poster="${escapeHtml(defaultPoster)}"` : ""} controls playsinline></video></div>
    <div class="timeline-box">
      <div class="tl-label"><span>Scenarios &amp; Assertion Ticks</span><span id="activeLabel"></span></div>
      <div class="segments" id="segments" role="tablist" aria-label="BDD scenarios"></div>
      <div class="ticks-track" id="ticksTrack" title="Click any assertion tick to seek frame & inspect evidence">
        <div class="playhead" id="playhead" style="left:0%"></div>
      </div>
    </div>
    <div class="controls">
      <button id="prevBtn" title="Previous assertion (←)">⏮ Assert</button>
      <button id="playBtn" title="Play / Pause (Space)">⏯</button>
      <button id="nextBtn" title="Next assertion (→)">Assert ⏭</button>
      <button id="failBtn" title="Jump to next failure (F)">⚠ Next Fail</button>
      <span id="timeLabel">0:00 / 0:00</span>
      <span class="spacer"></span>
      <button id="speedBtn" title="Playback speed">1x</button>
      <a id="downloadLink" href="${escapeHtml(mainVideo)}" download>Download</a>
    </div>
  </section>
  <aside class="sidebar">
    <div class="tabs">
      <button class="tab-btn active" data-tab="evidence">Evidence</button>
      <button class="tab-btn" data-tab="matrix">Matrix &amp; Gates</button>
      <button class="tab-btn" data-tab="review">Verifier &amp; Scope</button>
      <button class="tab-btn" data-tab="history">History</button>
    </div>
    <div class="tab-pane active" id="tab-evidence">
      <div id="evidenceDrawer"></div>
      <div id="scenariosList" style="display:flex;flex-direction:column;gap:9px"></div>
    </div>
    <div class="tab-pane" id="tab-matrix">
      <div id="matrixHint" style="display:none" class="gate-row"></div>
      <div id="matrixWrap" style="overflow-x:auto"></div>
      <div id="gatesWrap" style="display:flex;flex-direction:column;gap:7px"></div>
    </div>
    <div class="tab-pane" id="tab-review" id="reviewWrap"></div>
    <div class="tab-pane" id="tab-history"></div>
  </aside>
</main>
<div class="modal" id="imgModal"><img id="modalImg" alt="Assertion evidence screenshot" /></div>
<script>
const DATA = ${dataJson};
const REPORT = DATA.report || {};
const VERDICT = DATA.verdict || null;
const CONTRACT = DATA.contract || null;
const vid = document.getElementById('vid');
const segEl = document.getElementById('segments');
const ticksTrack = document.getElementById('ticksTrack');
const playhead = document.getElementById('playhead');
const timeLabel = document.getElementById('timeLabel');
const activeLabel = document.getElementById('activeLabel');
const speedBtn = document.getElementById('speedBtn');
const drawerEl = document.getElementById('evidenceDrawer');
const scenariosEl = document.getElementById('scenariosList');
const modal = document.getElementById('imgModal');
const modalImg = document.getElementById('modalImg');

const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const fmt = (sec) => { const v = Math.max(0, Number(sec) || 0); const m = Math.floor(v / 60), r = Math.floor(v % 60); return m + ':' + String(r).padStart(2, '0'); };
const fmtJson = (v) => typeof v === 'string' ? v : JSON.stringify(v, null, 2);

modal.onclick = () => modal.classList.remove('open');
window.__openShot__ = (src) => { modalImg.src = src; modal.classList.add('open'); };

// Tabs
const switchTab = (name) => {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
};
document.querySelectorAll('.tab-btn').forEach(btn => { btn.onclick = () => switchTab(btn.dataset.tab); });

// Top Reviewer Callout Strip
const stripEl = document.getElementById('reviewStrip');
const items = VERDICT?.reviewerNeedsToSee || [];
const qWarnings = VERDICT?.qualitySignals?.warnings || [];
if (VERDICT?.verdict === 'PASS') {
  stripEl.innerHTML = '<span class="review-item ok">✓ All 8 acceptance gates satisfied — every must requirement has falsifiability-proven evidence.</span>' +
    qWarnings.map(w => '<span class="review-item warning">Signal: ' + esc(w) + '</span>').join('');
} else if (items.length > 0) {
  stripEl.innerHTML = '<b style="color:var(--muted);font-size:11.5px">REVIEWER FOCUS:</b>' +
    items.map(it => '<span class="review-item ' + esc(it.severity || 'warning') + '">' + esc(it.text) + '</span>').join('');
} else {
  stripEl.innerHTML = '<span class="review-item warning">Unadjudicated report — run e2e-accept judge to verify contract gates.</span>';
}

// Multi-surface switcher
const surfaceVideos = REPORT.surfaceVideos || { main: DATA.mainVideo };
let currentSurface = 'main';
const surfaceNames = Object.keys(surfaceVideos);
const surfaceBar = document.getElementById('surfaceBar');
const setSurface = (name) => {
  if (!surfaceVideos[name] || currentSurface === name) return;
  currentSurface = name;
  vid.src = surfaceVideos[name];
  document.getElementById('downloadLink').href = surfaceVideos[name];
  surfaceBar.querySelectorAll('.surf-btn').forEach(b => b.classList.toggle('active', b.dataset.surf === name));
};
if (surfaceNames.length > 1) {
  surfaceBar.classList.add('visible');
  surfaceNames.forEach(name => {
    const b = document.createElement('button');
    b.className = 'surf-btn' + (name === 'main' ? ' active' : '');
    b.dataset.surf = name;
    b.textContent = name;
    b.onclick = () => setSurface(name);
    surfaceBar.appendChild(b);
  });
}

const scenarios = REPORT.scenarios || REPORT.steps || [];
const assertions = REPORT.assertions && REPORT.assertions.length
  ? REPORT.assertions
  : scenarios.flatMap((sc, si) => (sc.assertions || []).map((a, ai) => ({
      id: a.id || ('A' + (si + 1) + '_' + (ai + 1)),
      scenarioId: sc.id || ('S' + (si + 1)),
      fact: a.fact || '',
      passed: Boolean(a.passed),
      videoAtMs: sc.videoStartMs ?? sc.startMs ?? 0,
      ...a,
    })));

let totalMs = Math.max(1000, REPORT.durationMs || 1000);
let activeAssertIdx = 0;
const tickNodes = [];
const rowNodes = new Map();
const segNodes = [];

const renderDrawer = (a) => {
  if (!a) { drawerEl.innerHTML = ''; return; }
  const fClass = a.falsifiability === 'proven' ? 'proven' : a.falsifiability === 'refuted' ? 'refuted' : 'declared';
  const fLabel = a.falsifiability === 'proven'
    ? 'proven (' + (a.falsifiedBy || []).join(',') + ')'
    : (a.falsifiability || 'unproven');
  const netHtml = a.networkRef
    ? '<div class="kv-box" style="grid-column:1/-1"><span class="lbl">Correlated Network Request</span>' +
      esc(a.networkRef.method + ' ' + a.networkRef.status + ' (' + a.networkRef.durationMs + 'ms) ' + a.networkRef.url) +
      (a.networkRef.bodyPreview ? '\\n' + esc(a.networkRef.bodyPreview) : '') + '</div>'
    : '';
  const clipHtml = (!a.passed && a.failureClip)
    ? '<div><span style="font-size:11px;color:#fca5a5">3s Failure Clip:</span><video src="' + esc(a.failureClip) + '" controls playsinline style="width:100%;max-height:130px;border-radius:6px;margin-top:4px"></video></div>'
    : '';
  const shotHtml = a.screenshot
    ? '<img class="shot-thumb" src="' + esc(a.screenshot) + '" alt="' + esc(a.id) + '" onclick="window.__openShot__(\\'' + esc(a.screenshot) + '\\')" />'
    : '';

  drawerEl.innerHTML =
    '<div class="drawer">' +
      '<div class="drawer-head">' +
        '<div><b>' + esc(a.id) + '</b> · <span style="color:var(--muted)">covers ' + esc((a.covers || []).join(', ') || '—') + '</span></div>' +
        '<div style="display:flex;gap:5px;flex-wrap:wrap">' +
          '<span class="pill-tag">' + esc(a.kind || 'assert') + (a.matcher ? '.' + esc(a.matcher) : '') + '</span>' +
          '<span class="pill-tag ' + fClass + '">' + esc(fLabel) + '</span>' +
          (a.synthetic ? '<span class="pill-tag refuted">synthetic</span>' : '') +
          '<span class="pill-tag">' + fmt((a.videoAtMs || 0) / 1000) + '</span>' +
        '</div>' +
      '</div>' +
      '<div style="font-size:12.5px">' + esc(a.fact || '') + '</div>' +
      (a.locator ? '<div style="font-size:11.5px;color:var(--muted)">Locator: <code>' + esc(a.locator) + '</code>' +
        (a.matchCount !== null && a.matchCount !== undefined ? ' · matched: <b style="color:' + (a.matchCount === 0 ? 'var(--fail)' : 'var(--text)') + '">' + a.matchCount + '</b>' : '') +
        (a.surface && a.surface !== 'main' ? ' · surface: <b>' + esc(a.surface) + '</b>' : '') + '</div>' : '') +
      '<div class="kv-grid">' +
        '<div class="kv-box"><span class="lbl">Expected</span>' + esc(fmtJson(a.expected)) + '</div>' +
        '<div class="kv-box"><span class="lbl">Observed Actual</span>' + esc(fmtJson(a.actual)) + '</div>' +
        netHtml +
      '</div>' +
      shotHtml +
      clipHtml +
      (a.domSnapshot ? '<div style="font-size:11.5px"><a href="' + esc(a.domSnapshot) + '" target="_blank" style="color:var(--accent)">Open captured DOM snapshot (' + esc(a.domSnapshot) + ')</a></div>' : '') +
      (a.falsifiabilityNote ? '<div style="font-size:11.5px;color:#fda4af">' + esc(a.falsifiabilityNote) + '</div>' : '') +
    '</div>';
};

const selectAssertion = (idx, { seek = true, pause = true } = {}) => {
  const a = assertions[idx];
  if (!a) return;
  activeAssertIdx = idx;
  if (a.surface && surfaceVideos[a.surface]) setSurface(a.surface);
  else if (surfaceVideos.main) setSurface('main');
  if (seek) {
    vid.currentTime = Math.max(0, (a.videoAtMs ?? a.atMs ?? 0) / 1000);
    if (pause) vid.pause();
  }
  tickNodes.forEach((t, i) => t.classList.toggle('active', i === idx));
  rowNodes.forEach((node, id) => node.classList.toggle('active', id === a.id));
  activeLabel.textContent = (a.scenarioId || '') + ' · ' + a.id;
  renderDrawer(a);
};

// Build Scenario segments & BDD Tree
scenarios.forEach((sc, sIdx) => {
  const sStart = sc.videoStartMs ?? sc.startMs ?? 0;
  const sEnd = sc.videoEndMs ?? sc.endMs ?? (sStart + 1000);
  const scAsserts = assertions.filter(a => a.scenarioId === sc.id);
  const anyFail = sc.status === 'fail' || scAsserts.some(a => !a.passed);
  const isInc = sc.inconclusive || scAsserts.length === 0;
  const allProven = scAsserts.length > 0 && scAsserts.every(a => a.falsifiability === 'proven');
  const segClass = anyFail ? 'fail' : isInc ? 'inconclusive' : allProven ? 'pass' : 'unproven';

  const seg = document.createElement('div');
  seg.className = 'seg ' + segClass;
  seg.style.flex = String(Math.max(400, sEnd - sStart));
  seg.title = (sc.id ? sc.id + ': ' : '') + sc.title + ' (' + fmt(sStart / 1000) + ')';
  seg.onclick = () => {
    const firstIdx = assertions.findIndex(a => a.scenarioId === sc.id);
    if (firstIdx >= 0) selectAssertion(firstIdx, { seek: true, pause: false });
    else { vid.currentTime = sStart / 1000; vid.play().catch(() => {}); }
  };
  segEl.appendChild(seg);
  segNodes.push({ el: seg, startMs: sStart, endMs: sEnd });

  const card = document.createElement('div');
  card.className = 'sc-card';
  const head = document.createElement('div');
  head.className = 'sc-head';
  const passCnt = scAsserts.filter(a => a.passed).length;
  head.innerHTML =
    '<span class="sc-title">' + esc((sc.id ? sc.id + ' · ' : '') + sc.title) + '</span>' +
    '<span style="font-size:11.5px;color:var(--muted);white-space:nowrap">' + passCnt + '/' + scAsserts.length + ' · ' + fmt(sStart / 1000) + '</span>';
  head.onclick = seg.onclick;
  card.appendChild(head);

  scAsserts.forEach((a) => {
    const globalIdx = assertions.indexOf(a);
    const row = document.createElement('div');
    row.className = 'a-row';
    const fTag = a.falsifiability === 'proven' ? ' <span class="pill-tag proven">proven</span>'
      : a.falsifiability === 'refuted' ? ' <span class="pill-tag refuted">refuted</span>' : '';
    row.innerHTML =
      '<span class="badge ' + (a.passed ? 'pass' : 'fail') + '">' + (a.passed ? '✓' : '✕') + '</span>' +
      '<div style="flex:1"><b>' + esc(a.id) + '</b> ' + esc(a.fact || '') + fTag + '</div>';
    row.onclick = () => selectAssertion(globalIdx, { seek: true, pause: true });
    card.appendChild(row);
    rowNodes.set(a.id, row);
  });
  scenariosEl.appendChild(card);
});

const layoutTicks = () => {
  const durMs = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration * 1000 : totalMs;
  totalMs = Math.max(500, durMs);
  tickNodes.forEach(t => t.remove());
  tickNodes.length = 0;
  assertions.forEach((a, idx) => {
    const t = document.createElement('div');
    const cls = !a.passed ? 'fail' : a.falsifiability === 'refuted' ? 'refuted' : a.falsifiability === 'proven' ? 'pass' : 'unproven';
    t.className = 'a-tick ' + cls + (idx === activeAssertIdx ? ' active' : '');
    const pct = Math.max(1, Math.min(99, ((a.videoAtMs ?? a.atMs ?? 0) / totalMs) * 100));
    t.style.left = pct + '%';
    t.title = a.id + ': ' + (a.fact || '') + ' (' + fmt((a.videoAtMs || 0) / 1000) + ')';
    t.onclick = (ev) => { ev.stopPropagation(); selectAssertion(idx, { seek: true, pause: true }); };
    ticksTrack.appendChild(t);
    tickNodes.push(t);
  });
};
layoutTicks();
vid.onloadedmetadata = layoutTicks;
if (assertions.length > 0) selectAssertion(0, { seek: false, pause: false });

ticksTrack.onclick = (e) => {
  const rect = ticksTrack.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  vid.currentTime = (ratio * totalMs) / 1000;
};

// Controls & Keyboard Shortcuts
document.getElementById('playBtn').onclick = () => vid.paused ? vid.play() : vid.pause();
document.getElementById('prevBtn').onclick = () => selectAssertion(Math.max(0, activeAssertIdx - 1));
document.getElementById('nextBtn').onclick = () => selectAssertion(Math.min(assertions.length - 1, activeAssertIdx + 1));
const jumpNextFail = () => {
  const failedIdxs = assertions.map((a, i) => (!a.passed || a.falsifiability === 'refuted') ? i : -1).filter(i => i >= 0);
  if (!failedIdxs.length) return;
  const next = failedIdxs.find(i => i > activeAssertIdx) ?? failedIdxs[0];
  switchTab('evidence');
  selectAssertion(next);
};
document.getElementById('failBtn').onclick = jumpNextFail;

const speeds = [1, 1.5, 2, 4];
let sp = 0;
speedBtn.onclick = () => { sp = (sp + 1) % speeds.length; vid.playbackRate = speeds[sp]; speedBtn.textContent = speeds[sp] + 'x'; };

window.addEventListener('keydown', (e) => {
  if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
  if (e.key === 'Escape' && modal.classList.contains('open')) { modal.classList.remove('open'); return; }
  if (e.code === 'Space') { e.preventDefault(); vid.paused ? vid.play() : vid.pause(); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); selectAssertion(Math.max(0, activeAssertIdx - 1)); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); selectAssertion(Math.min(assertions.length - 1, activeAssertIdx + 1)); }
  else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); jumpNextFail(); }
  else if (e.key === 'u' || e.key === 'U') { e.preventDefault(); switchTab('review'); }
});

vid.ontimeupdate = () => {
  const ms = vid.currentTime * 1000;
  const durSec = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : totalMs / 1000;
  timeLabel.textContent = fmt(vid.currentTime) + ' / ' + fmt(durSec);
  playhead.style.left = Math.min(100, (ms / (durSec * 1000)) * 100) + '%';
  segNodes.forEach(s => s.el.classList.toggle('active', ms >= s.startMs && ms <= s.endMs));
};

// Tab 2: Coverage Matrix & 8 Gates
const matrixWrap = document.getElementById('matrixWrap');
const matrixHint = document.getElementById('matrixHint');
const gatesWrap = document.getElementById('gatesWrap');
if (VERDICT?.matrix?.length) {
  const cols = Object.keys(VERDICT.matrix[0].cells || {});
  let html = '<table class="matrix"><thead><tr><th>Requirement</th>' + cols.map(c => '<th>' + esc(c) + '</th>').join('') + '</tr></thead><tbody>';
  VERDICT.matrix.forEach(row => {
    html += '<tr><td class="req-col"><b>' + esc(row.requirementId) + '</b> <span class="pill-tag">' + esc(row.priority) + '</span><div style="color:var(--muted);margin-top:2px">' + esc(row.text) + '</div></td>';
    cols.forEach(col => {
      const cell = row.cells[col];
      if (!cell || cell.status === 'not_applicable') {
        html += '<td class="cell-na">·</td>';
      } else if (cell.status === 'missing') {
        html += '<td class="cell-missing" data-req="' + esc(row.requirementId) + '" data-dim="' + esc(col) + '">∅</td>';
      } else {
        const firstId = cell.assertionIds?.[0] || '';
        html += '<td class="cell-' + esc(cell.status) + '" data-aid="' + esc(firstId) + '">' + esc(cell.assertionIds.join(', ')) + '</td>';
      }
    });
    html += '</tr>';
  });
  html += '</tbody></table>';
  matrixWrap.innerHTML = html;
  matrixWrap.querySelectorAll('td[data-aid]').forEach(td => {
    td.onclick = () => {
      const idx = assertions.findIndex(a => a.id === td.dataset.aid);
      if (idx >= 0) { switchTab('evidence'); selectAssertion(idx); }
    };
  });
  matrixWrap.querySelectorAll('td[data-req]').forEach(td => {
    td.onclick = () => {
      const miss = (VERDICT.coverage?.missingDimensions || []).find(m => m.requirementId === td.dataset.req && m.dimension === td.dataset.dim);
      matrixHint.style.display = 'block';
      matrixHint.innerHTML = '<b>Missing ' + esc(td.dataset.req) + ' × ' + esc(td.dataset.dim) + '</b>: ' +
        esc(miss ? miss.whyRequired + ' — How to prove: ' + miss.howToProve : 'Add an assertion covering this requirement & dimension.');
    };
  });
} else {
  matrixWrap.innerHTML = '<div class="gate-row">No coverage matrix available yet. Run <code>e2e-accept judge</code>.</div>';
}

if (VERDICT?.gates) {
  let gatesHtml = Object.entries(VERDICT.gates).map(([name, g]) =>
    '<div class="gate-row"><span class="badge ' + (g.passed ? 'pass' : 'fail') + '" style="margin-right:7px">' + (g.passed ? '✓' : '✕') + '</span><b>' + esc(name) + '</b>' +
    (g.details?.length ? '<ul>' + g.details.map(d => '<li>' + esc(d) + '</li>').join('') + '</ul>' : '') +
    '</div>'
  ).join('');
  if (VERDICT?.qualitySignals) {
    const qs = VERDICT.qualitySignals;
    gatesHtml += '<div class="gate-row" style="border-color:rgba(56,189,248,0.35)"><b>Anti-Blind-Spot Quality Signals</b>' +
      '<div style="color:var(--muted);font-size:11.5px;margin-top:3px">' +
      'textIncludes: ' + Math.round((qs.textIncludesRatio || 0) * 100) + '% (' + (qs.textIncludesCount || 0) + ') · ' +
      'non-happy: ' + Math.round((qs.nonHappyRatio || 0) * 100) + '% (' + (qs.nonHappyCount || 0) + ') · ' +
      'm3-only: ' + Math.round((qs.m3DominanceRatio || 0) * 100) + '% (' + (qs.m3OnlyCount || 0) + ')' +
      '</div>' +
      (qs.warnings?.length ? '<ul style="color:#fde68a">' + qs.warnings.map(w => '<li>' + esc(w) + '</li>').join('') + '</ul>' : '') +
      '</div>';
  }
  gatesWrap.innerHTML = gatesHtml;
}

// Tab 3: Blind Verifier, Unverified Scope & Notes
const reviewTab = document.getElementById('tab-review');
const ver = VERDICT?.verifier || { status: 'not_run' };
const gapsHtml = (ver.gaps || []).length
  ? (ver.gaps || []).map(g => '<div class="gate-row" style="border-color:rgba(239,68,68,0.45)"><b>Gap on ' + esc(g.requirementId) + ' (' + esc(g.dimension || 'general') + ')</b><div>' + esc(g.why) + '</div>' + (g.suggestedCheck ? '<div style="color:#bae6fd;margin-top:4px">Suggested check: ' + esc(g.suggestedCheck) + '</div>' : '') + '</div>').join('')
  : '<div class="gate-row">0 unresolved blind-verifier gaps.</div>';
const suspHtml = (ver.suspicious || []).map(s =>
  '<div class="gate-row" style="cursor:pointer" data-susp="' + esc(s.assertionId) + '"><b>Suspicious ' + esc(s.assertionId) + (s.vacuous ? ' [VACUOUS]' : '') + ':</b> ' + esc(s.reason) + '</div>'
).join('');
const unvList = (REPORT.unverified || []).map(u =>
  typeof u === 'string' ? '<li>' + esc(u) + '</li>' : '<li><b>' + esc(u.requirementId || u.nonGoalId) + ':</b> ' + esc(u.reason) + '</li>'
).join('');
const nonGoalsHtml = (CONTRACT?.nonGoals || []).map(n => '<li><b>' + esc(n.id) + ' (' + esc(n.text) + '):</b> ' + esc(n.reason) + '</li>').join('');

reviewTab.innerHTML =
  '<div class="gate-row"><b>Blind Verifier Status:</b> ' + esc(ver.status) + (ver.reviewer ? ' (' + esc(ver.reviewer) + ')' : '') + '</div>' +
  gapsHtml + suspHtml +
  '<div class="gate-row"><b>Structured Unverified Scope</b>' + (unvList ? '<ul>' + unvList + '</ul>' : '<div style="color:var(--muted)">None declared.</div>') + '</div>' +
  (nonGoalsHtml ? '<div class="gate-row"><b>Contract Non-Goals</b><ul>' + nonGoalsHtml + '</ul></div>' : '') +
  (REPORT.notes || REPORT.summary ? '<div class="gate-row"><b>Author Notes (non-authoritative)</b><div style="color:var(--muted);margin-top:4px">' + esc(REPORT.notes || REPORT.summary) + '</div></div>' : '');

reviewTab.querySelectorAll('[data-susp]').forEach(el => {
  el.onclick = () => {
    const idx = assertions.findIndex(a => a.id === el.dataset.susp);
    if (idx >= 0) { switchTab('evidence'); selectAssertion(idx); }
  };
});

// Tab 4: History Diff
const histTab = document.getElementById('tab-history');
if (VERDICT?.history) {
  const h = VERDICT.history;
  histTab.innerHTML =
    '<div class="gate-row"><b>Compared ' + h.totalRunsCompared + ' runs</b> under frozen contractHash · ' +
    '<span style="color:#4ade80">' + h.summary.redToGreen + ' red→green</span> · ' +
    '<span style="color:#f87171">' + h.summary.greenToRed + ' green→red</span> · ' +
    h.summary.added + ' added</div>' +
    h.transitions.map(t => '<div class="gate-row"><b>' + esc(t.id) + '</b> <span class="pill-tag">' + esc(t.change) + '</span> ' + esc(t.fact || '') + '</div>').join('');
} else {
  histTab.innerHTML = '<div class="gate-row">Single run recorded for this contractHash. Re-runs into history (<code>--prev-report</code>) will display assertion transitions (red→green, regressions, added/removed) here.</div>';
}
</script>
</body>
</html>`;
}

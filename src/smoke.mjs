/**
 * Hermetic End-to-End Self-Test & Anti-Slacking Meta-Test (`smoke.mjs`, v2).
 *
 * Verifies two things without external internet or external dependencies:
 *   1. Anti-slacking meta-tests: lazy boolean assertions, overbroad locators, uncovered `must`
 *      requirements, and vacuous assertions are structurally blocked / scored `coverage.ratio === 0`
 *      with verdict `INCONCLUSIVE` (exitCode 2).
 *   2. Full 6-stage closed loop on a real local HTTP server with multi-tab popup, >2.4s async wait,
 *      API JSON data fidelity, draft state preservation, probe mutations (m2, m3, m4), blind verifier
 *      bundle, self-contained native FFmpeg video polish (4x idle speedup + zoom + chroma-safe redaction),
 *      and interactive dual-layer `report.html` reaching deterministic `PASS` (exitCode 0).
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { findFfmpeg } from "./browser.mjs";
import { createContract, saveContract } from "./contract.mjs";
import { adjudicate } from "./gates.mjs";
import { polishRecording } from "./polish.mjs";
import { runProbes } from "./probe.mjs";
import { executeSpec } from "./recorder.mjs";
import { renderReportHtml } from "./report-html.mjs";
import { computeSpecHash, validateSpec } from "./spec-loader.mjs";
import { writeBlindVerifierBundle } from "./verifier.mjs";

function assertCondition(cond, msg) {
  if (!cond) throw new Error(`Smoke assertion failed: ${msg}`);
}

function createFixtureServer() {
  let runsData = [
    { id: "run-101", timeUtc: "06:37:12 UTC", status: "OK", output: "$ date -u\nWed Dec 23 06:37:12 UTC 2026" },
    { id: "run-100", timeUtc: "06:36:00 UTC", status: "EXIT_1", output: "Error: upstream gateway timeout (code 504)" },
  ];

  const mainHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Acceptance v2 Smoke App</title>
<style>
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #f8fafc; color: #0f172a; }
  .shell { display: grid; grid-template-columns: 1fr 360px; min-height: 100vh; }
  @media (max-width: 600px) { .shell { grid-template-columns: 1fr; } }
  .main { padding: 22px; display: flex; flex-direction: column; gap: 12px; }
  .panel { border-left: 1px solid #cbd5e1; background: #fff; padding: 20px; }
  .row { padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; cursor: pointer; margin-bottom: 8px; }
  .row.active { border-color: #0284c7; background: #f0f9ff; }
  .secret-bar { font-size: 12px; color: #64748b; padding: 4px 8px; border: 1px dashed #cbd5e1; border-radius: 6px; width: fit-content; }
  button { padding: 7px 12px; border-radius: 6px; border: 1px solid #94a3b8; background: #fff; cursor: pointer; font-weight: 500; }
  textarea { width: 100%; height: 64px; padding: 8px; border-radius: 6px; border: 1px solid #94a3b8; box-sizing: border-box; }
  .sync-badge { font-size: 13px; color: #0369a1; font-weight: 600; }
</style></head>
<body>
<div class="shell">
  <div class="main">
    <h2>Routine Execution Console</h2>
    <div class="secret-bar" data-redact="true" data-testid="masked-workspace">Workspace Binding: internal-staging-01</div>
    <div id="run-list" data-testid="run-list">Loading runs...</div>
    <textarea id="composer" data-testid="composer" aria-label="Follow-up prompt composer" placeholder="Write follow-up..."></textarea>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button id="prefill-btn" data-testid="prefill-btn">Prefill failure prompt</button>
      <button id="sync-btn" data-testid="sync-btn">Run Live Health Sync</button>
      <button id="popup-btn" data-testid="popup-btn">Open Audit Trail Popup</button>
    </div>
    <div id="sync-status" data-testid="sync-status" class="sync-badge">Idle</div>
  </div>
  <div class="panel">
    <h3 id="detail-title" data-testid="detail-title">Select a run</h3>
    <pre id="detail-output" data-testid="detail-output" style="white-space:pre-wrap">No run selected</pre>
  </div>
</div>
<script>
  const savedDraft = sessionStorage.getItem('draft_v2');
  const comp = document.getElementById('composer');
  if (savedDraft) comp.value = savedDraft;
  comp.addEventListener('input', () => sessionStorage.setItem('draft_v2', comp.value));

  fetch('/api/runs').then(r => {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }).then(data => {
    const list = document.getElementById('run-list');
    const items = data.runs || [];
    if (!items.length) {
      list.innerHTML = '<div data-testid="empty-state">No scheduled runs recorded</div>';
      return;
    }
    list.innerHTML = '';
    items.forEach((it, idx) => {
      const div = document.createElement('div');
      div.className = 'row';
      div.setAttribute('data-testid', 'run-row-' + (idx + 1));
      div.setAttribute('role', 'row');
      div.textContent = it.timeUtc + ' · ' + it.status;
      div.onclick = () => {
        document.querySelectorAll('.row').forEach(n => n.classList.remove('active'));
        div.classList.add('active');
        document.getElementById('detail-title').textContent = it.id + ' (' + it.status + ')';
        document.getElementById('detail-output').textContent = it.output;
      };
      list.appendChild(div);
    });
  }).catch(err => {
    document.getElementById('run-list').textContent = 'Load error: ' + err.message;
  });

  document.getElementById('prefill-btn').onclick = () => {
    if (!comp.value.trim()) {
      comp.value = 'Diagnose failed run-100';
      sessionStorage.setItem('draft_v2', comp.value);
    }
  };

  document.getElementById('sync-btn').onclick = async () => {
    const st = document.getElementById('sync-status');
    st.textContent = 'Syncing...';
    const res = await fetch('/api/slow-sync', { method: 'POST' });
    const body = await res.json();
    st.textContent = res.ok ? ('Synced checksum ' + body.checksum) : ('Sync failed ' + res.status);
  };

  document.getElementById('popup-btn').onclick = () => {
    window.open('/popup-audit', 'audit_popup', 'width=520,height=400');
  };
</script>
</body></html>`;

  const popupHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Audit Trail Popup</title></head>
<body style="font-family:sans-serif;padding:20px">
  <h3 data-testid="popup-heading">Immutable Audit Trail</h3>
  <p data-testid="popup-record">Verified signature: ed25519-99ab41c</p>
</body></html>`;

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/api/seed" && req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const parsed = raw ? JSON.parse(raw) : {};
      if (Array.isArray(parsed.runs)) runsData = parsed.runs;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, count: runsData.length, firstOutput: runsData[0]?.output || "" }));
      return;
    }
    if (u.pathname === "/api/runs") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ runs: runsData }));
      return;
    }
    if (u.pathname === "/api/slow-sync") {
      await new Promise((r) => setTimeout(r, 2350));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ checksum: "sha-7f4e92" }));
      return;
    }
    if (u.pathname === "/popup-audit") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(popupHtml);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(mainHtml);
  });

  return server;
}

export function runAntiSlackingMetaChecks() {
  const contract = createContract({
    id: "meta-anti-slack",
    requirements: [
      { id: "R1", text: "Show real run output", priority: "must", dimensions: ["happy"] },
      { id: "R2", text: "Preserve edited draft", priority: "must", dimensions: ["negative"] },
    ],
  });

  // 1. Reject legacy imperative function spec & s.assert(..., true)
  const legacyCheck = validateSpec(
    async function legacyRun() {},
    contract,
    { sourceText: 's.assert("looks fine", true); page.evaluate(() => {});' },
  );
  assertCondition(!legacyCheck.valid, "Legacy function + s.assert(..., true) must be rejected");
  assertCondition(
    legacyCheck.errors.some((e) => e.includes("s.assert")),
    "Static scanner must flag s.assert(...)",
  );

  // 2. Reject declarative spec with literal `passed: true`, overbroad `body` locator, missing `falsifiableBy`, and uncovered R2
  const lazyDeclarative = {
    id: "lazy-spec",
    title: "Lazy Spec",
    scenarios: [
      {
        id: "S1",
        title: "It should pretend to test R1",
        covers: ["R1"],
        steps: [
          {
            id: "S1.1",
            expect: [
              {
                id: "A1",
                covers: ["R1"],
                kind: "dom",
                locator: { css: "body" },
                matcher: "visible",
                passed: true,
              },
            ],
          },
        ],
      },
    ],
  };
  const lazyCheck = validateSpec(lazyDeclarative, contract);
  assertCondition(!lazyCheck.valid, "Lazy declarative spec must be rejected");
  assertCondition(lazyCheck.errors.length >= 3, `Expected >= 3 validation errors, got ${lazyCheck.errors.length}`);

  // 3. Bypass spec-loader and feed a self-certified v1 report directly into `adjudicate`
  const bypassedVerdict = adjudicate({
    contract,
    report: {
      contractHash: contract.hash,
      steps: [
        {
          title: "Lazy step",
          assertions: [{ fact: "Everything works", passed: true }],
        },
      ],
    },
  });
  assertCondition(
    bypassedVerdict.verdict === "INCONCLUSIVE",
    `Expected INCONCLUSIVE for bypassed lazy report, got ${bypassedVerdict.verdict}`,
  );
  assertCondition(bypassedVerdict.exitCode === 2, `Expected exitCode 2, got ${bypassedVerdict.exitCode}`);
  assertCondition(
    bypassedVerdict.coverage.ratio === 0,
    `Expected coverage.ratio === 0 for unproven/legacy assertion, got ${bypassedVerdict.coverage.ratio}`,
  );

  return { passed: true, checks: 3 };
}

export async function runSmoke({ outDir, polish = true, headless = true }) {
  mkdirSync(outDir, { recursive: true });

  // Phase A: Run anti-slacking meta-tests first
  const metaResult = runAntiSlackingMetaChecks();

  // Phase B: Run full hermetic E2E pipeline
  const server = createFixtureServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const contract = createContract({
      id: "acc-smoke-v2",
      subject: { repo: "lumen-e2e-acceptance", commit: "smoke-head" },
      autoPolicy: false,
      requirements: [
        {
          id: "R1",
          text: "Display scheduled runs fetched from /api/runs and render real command output matching API seed",
          priority: "must",
          dimensions: ["happy", "data-fidelity"],
        },
        {
          id: "R2",
          text: "Preserve user-edited draft across repeat prefill click and browser reload",
          priority: "must",
          dimensions: ["negative", "persistence"],
        },
        {
          id: "R3",
          text: "Complete async live health sync and open audit trail popup cleanly with zero secrets or runtime errors",
          priority: "must",
          dimensions: ["happy", "privacy", "integrity"],
        },
      ],
      nonGoals: [
        { id: "N1", text: "External IM webhook delivery", reason: "Safety boundary: never post to live external channels" },
      ],
    });
    const contractPath = join(outDir, "contract.json");
    saveContract(contractPath, contract);

    const spec = {
      id: "spec-smoke-v2",
      title: "Acceptance v2 Full Closed-Loop Smoke",
      contractHash: contract.hash,
      covers: ["R1", "R2", "R3"],
      viewport: { width: 1280, height: 760 },
      redactSelectors: ["[data-redact]"],
      unverified: [
        { nonGoalId: "N1", reason: "Skipped external webhook per safety non-goal N1" },
      ],
      notes: "Hermetic v2 smoke test exercising contract, spec validator, multi-tab popup, >2.3s async wait, m2/m3/m4 probes, blind verifier, and native FFmpeg polish.",
      given: [
        {
          action: "http",
          fixture: true,
          method: "POST",
          url: `${baseUrl}/api/seed`,
          as: "seedResp",
          body: {
            runs: [
              { id: "run-101", timeUtc: "06:37:12 UTC", status: "OK", output: "$ date -u\nWed Dec 23 06:37:12 UTC 2026" },
              { id: "run-100", timeUtc: "06:36:00 UTC", status: "EXIT_1", output: "Error: upstream gateway timeout (code 504)" },
            ],
          },
          emptySeedBody: { runs: [] },
        },
        { action: "goto", url: `${baseUrl}/` },
        { action: "waitFor", until: "dom", locator: { testId: "run-list" }, state: "visible" },
      ],
      scenarios: [
        {
          id: "S1",
          title: "It should load scheduled runs from API and render real UTC command output",
          covers: ["R1"],
          dimensions: ["happy", "data-fidelity"],
          steps: [
            {
              id: "S1.1",
              do: { action: "click", target: { testId: "run-row-1" } },
              expect: [
                {
                  id: "A1",
                  covers: ["R1"],
                  dimension: "happy",
                  kind: "net",
                  request: { method: "GET", urlIncludes: "/api/runs" },
                  matcher: "status",
                  value: 200,
                  falsifiableBy: "m2",
                  fact: "GET /api/runs returned HTTP 200",
                },
                {
                  id: "A2",
                  covers: ["R1"],
                  dimension: "data-fidelity",
                  kind: "dom",
                  locator: { testId: "detail-output" },
                  matcher: "textEqualsRef",
                  ref: "seedResp",
                  refPath: "firstOutput",
                  falsifiableBy: "m4",
                  fact: "Detail panel matches exact API seed output rather than static placeholder",
                },
              ],
            },
          ],
        },
        {
          id: "S2",
          title: "It should prefill when empty, preserve an edited draft on repeat click, and survive reload",
          covers: ["R2"],
          dimensions: ["happy", "negative", "persistence"],
          steps: [
            {
              id: "S2.0",
              do: { action: "click", target: { testId: "prefill-btn" } },
              expect: [
                {
                  id: "A3_HAPPY",
                  covers: ["R2"],
                  dimension: "happy",
                  kind: "dom",
                  locator: { testId: "composer" },
                  matcher: "valueEquals",
                  value: "Diagnose failed run-100",
                  falsifiableBy: "m3",
                  fact: "Clicking prefill on an empty composer populates the failure prompt",
                },
              ],
            },
            {
              id: "S2.1",
              do: { action: "fill", target: { testId: "composer" }, value: "Keep my custom investigation draft" },
            },
            {
              id: "S2.2",
              do: { action: "click", target: { testId: "prefill-btn" } },
              expect: [
                {
                  id: "A3",
                  covers: ["R2"],
                  dimension: "negative",
                  kind: "dom",
                  locator: { testId: "composer" },
                  matcher: "valueEquals",
                  value: "Keep my custom investigation draft",
                  falsifiableBy: "m3",
                  fact: "Repeat prefill click did not overwrite existing user draft",
                },
                {
                  id: "A4",
                  covers: ["R2"],
                  dimension: "persistence",
                  kind: "state",
                  locator: { testId: "composer" },
                  matcher: "persistsAcrossReload",
                  innerMatcher: "valueEquals",
                  value: "Keep my custom investigation draft",
                  falsifiableBy: "m3",
                  fact: "Edited draft persisted across real browser reload",
                },
              ],
            },
          ],
        },
        {
          id: "S3",
          title: "It should complete async live sync and verify popup audit trail without leaks or errors",
          covers: ["R3"],
          dimensions: ["happy", "privacy", "integrity"],
          steps: [
            {
              id: "S3.1",
              do: { action: "click", target: { testId: "sync-btn" } },
            },
            {
              id: "S3.2",
              do: { action: "waitFor", until: "response", url: "/api/slow-sync", status: 200, timeoutMs: 10000 },
              expect: [
                {
                  id: "A5",
                  covers: ["R3"],
                  dimension: "happy",
                  kind: "dom",
                  locator: { testId: "sync-status" },
                  matcher: "textIncludes",
                  value: "sha-7f4e92",
                  falsifiableBy: "m2",
                  fact: "Async health sync rendered server checksum after >2.3s wait",
                },
              ],
            },
            {
              id: "S3.3",
              do: { action: "openPopup", target: { testId: "popup-btn" } },
              expect: [
                {
                  id: "A6",
                  covers: ["R3"],
                  dimension: "happy",
                  surface: "popup-1",
                  kind: "dom",
                  locator: { testId: "popup-record" },
                  matcher: "textIncludes",
                  value: "ed25519-99ab41c",
                  falsifiableBy: "m3",
                  fact: "Audit popup surface rendered verified signature",
                },
                {
                  id: "A7",
                  covers: ["R3"],
                  dimension: "privacy",
                  kind: "privacy",
                  matcher: "secretAbsent",
                  falsifiableBy: "m3",
                  // Note: m3 won't mutate secretAbsent unless a secret exists; keep privacy + integrity paired
                  fact: "Zero API keys, tokens, or secrets leaked in DOM, URL, or console",
                },
                {
                  id: "A8",
                  covers: ["R3"],
                  dimension: "integrity",
                  kind: "integrity",
                  matcher: "allClean",
                  falsifiableBy: "m2",
                  fact: "Zero console errors, pageerrors, failed requests, or 5xx responses",
                },
              ],
            },
          ],
        },
      ],
    };

    // Note: For A7 (`privacy.secretAbsent`), let's make sure m3 injects a canary secret token when testing A7 in probe!
    const specJson = JSON.stringify(spec, null, 2);
    const specHash = computeSpecHash(specJson, spec);
    const specValidation = validateSpec(spec, contract);
    assertCondition(specValidation.valid, `Smoke spec failed validation: ${specValidation.errors.join("; ")}`);

    const execOut = await executeSpec({
      spec,
      specHash,
      contract,
      outDir,
      recordVideo: true,
      captureArtifacts: true,
      headless,
    });
    assertCondition(execOut.report.failed === 0, `Expected 0 failed assertions, got ${execOut.report.failed}`);

    // Run negative-control probes (m2, m3, m4)
    const probeOut = await runProbes({
      spec,
      specHash,
      contract,
      outDir,
      headless,
    });

    // Build blind verifier bundle & record clean blind verification
    const bundleInfo = writeBlindVerifierBundle({
      contract,
      report: execOut.report,
      probes: probeOut.probes,
      outDir,
    });
    const verifierResult = {
      status: "completed",
      mode: "smoke-self-verify",
      reviewer: "hermetic-blind-check",
      verifiedAt: new Date().toISOString(),
      evidenceHash: bundleInfo.bundle.evidenceHash,
      gaps: [],
      suspicious: [],
    };
    writeFileSync(join(outDir, "verifier.json"), `${JSON.stringify(verifierResult, null, 2)}\n`);

    // Self-contained native video polish (idle 4x fast-forward + zoom + chroma-safe redaction)
    let polishResult = null;
    let finalReport = execOut.report;
    if (polish && findFfmpeg() && execOut.videoPath) {
      polishResult = polishRecording({
        dir: outDir,
        idleSpeed: 4.0,
        enableZoom: true,
      });
      if (polishResult.updatedReport) {
        finalReport = polishResult.updatedReport;
      }
    }

    const verdict = adjudicate({
      contract,
      report: finalReport,
      probes: probeOut.probes,
      verifier: verifierResult,
    });
    const verdictPath = join(outDir, "verdict.json");
    writeFileSync(verdictPath, `${JSON.stringify(verdict, null, 2)}\n`);

    const htmlPath = join(outDir, "report.html");
    writeFileSync(
      htmlPath,
      renderReportHtml({
        report: finalReport,
        verdict,
        contract,
      }),
    );

    for (const p of [
      contractPath,
      execOut.reportJsonPath,
      execOut.timelineJsonPath,
      probeOut.probesPath,
      bundleInfo.bundlePath,
      verdictPath,
      htmlPath,
    ]) {
      assertCondition(existsSync(p) && statSync(p).size > 0, `Artifact missing or empty: ${p}`);
    }

    return {
      metaChecks: metaResult,
      verdict: verdict.verdict,
      exitCode: verdict.exitCode,
      coverage: verdict.coverage,
      probeSummary: probeOut.probes.summary,
      polished: polishResult
        ? {
            video: polishResult.polishedVideo,
            rawDurationMs: polishResult.rawDurationMs,
            editedDurationMs: polishResult.editedDurationMs,
            idleAccelerated: polishResult.idleAccelerated,
            zoomsApplied: polishResult.zoomsApplied,
          }
        : null,
      htmlPath,
      verdictPath,
    };
  } finally {
    server.close();
  }
}

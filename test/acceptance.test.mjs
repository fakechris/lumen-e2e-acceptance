import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  DEFAULT_STALE_MS,
  LiveProgressTracker,
  SegmentedScreencastRecorder,
  adjudicate,
  appendVerifierGapsToContract,
  buildBlindEvidenceBundle,
  buildPolishPlan,
  computeContractHash,
  concatFromManifest,
  createContract,
  createDefaultOutDir,
  executeSpec,
  findFfmpeg,
  getArtifactsRoot,
  isLiveEnabled,
  launchBrowser,
  listRegisteredRuns,
  mapVideoMsToEditedMs,
  probeVideoDurationMs,
  readActiveServerInfo,
  renderFastForwardBadgePng,
  resolveExistingVideo,
  runProbes,
  saveRunArtifacts,
  sliceFromManifest,
  startLiveServer,
  validateContract,
  validateSpec,
} from "../src/index.mjs";
import { existsSync as fsExists, readFileSync } from "node:fs";
import { runAntiSlackingMetaChecks, runSmoke } from "../src/smoke.mjs";

test("Contract v2 freezes hash, infers policy dimensions, and detects silent tampering", () => {
  const contract = createContract({
    id: "acc-unit-1",
    request: "Display real API output in panel; preserve edited form draft after reload",
  });
  assert.equal(contract.version, 2);
  assert.equal(contract.requirements.length, 2);
  assert.ok(contract.requirements[0].dimensions.includes("data-fidelity"));
  assert.ok(contract.requirements[1].dimensions.includes("persistence"));
  assert.equal(validateContract(contract).valid, true);

  // Tamper without re-freezing hash -> G0 must catch
  const tampered = structuredClone(contract);
  tampered.requirements.pop();
  const check = validateContract(tampered);
  assert.equal(check.valid, false);
  assert.ok(check.errors.some((e) => e.includes("hash mismatch")));
  assert.notEqual(computeContractHash(tampered), contract.hash);
});

test("Anti-slacking static validator and gate adjudicator block specification gaming", () => {
  const res = runAntiSlackingMetaChecks();
  assert.equal(res.passed, true);

  // Also test raw escape hatch marks assertions synthetic -> excluded from must coverage!
  const contract = createContract({
    id: "acc-raw-test",
    autoPolicy: false,
    requirements: [{ id: "R1", text: "Must requirement", priority: "must", dimensions: ["happy"] }],
  });
  const rawSpec = {
    id: "spec-raw",
    title: "Raw Escape Hatch Spec",
    scenarios: [
      {
        id: "S1",
        title: "It should use raw action",
        covers: ["R1"],
        steps: [
          {
            id: "S1.1",
            do: { action: "raw", fn: async () => {}, justify: "Canvas drag simulation" },
            expect: [
              {
                id: "A1",
                covers: ["R1"],
                kind: "dom",
                locator: { testId: "canvas-node" },
                matcher: "visible",
                falsifiableBy: "m3",
              },
            ],
          },
        ],
      },
    ],
  };
  const check = validateSpec(rawSpec, contract);
  assert.equal(check.valid, false);
  assert.ok(check.errors.some((e) => e.includes("uncovered by non-synthetic expectations: R1")));
});

test("Blind verifier bundle strips spec source and author notes, and must gaps expand contract", () => {
  const contract = createContract({
    id: "acc-blind",
    autoPolicy: false,
    requirements: [{ id: "R1", text: "Render order total", priority: "must", dimensions: ["happy"] }],
  });
  const report = {
    contractHash: contract.hash,
    notes: "SECRET AUTHOR EXCUSE: trust me everything passed!",
    unverified: [{ requirementId: "R1", reason: "author excuse" }],
    assertions: [
      {
        id: "A1",
        scenarioId: "S1",
        stepId: "S1.1",
        covers: ["R1"],
        dimension: "happy",
        kind: "dom",
        locator: '[data-testid="total"]',
        matchCount: 1,
        matcher: "textEquals",
        expected: "$42.00",
        actual: "$42.00",
        passed: true,
        screenshot: "shots/A1.png",
        falsifiability: "proven",
        falsifiedBy: ["m3"],
      },
    ],
  };

  const bundle = buildBlindEvidenceBundle({ contract, report });
  const serialized = JSON.stringify(bundle);
  assert.equal(serialized.includes("SECRET AUTHOR EXCUSE"), false);
  assert.equal(serialized.includes("author excuse"), false);

  // Verifier gap on R1 appends RV2 to contract and forces INCONCLUSIVE
  const verifierWithGap = {
    status: "completed",
    reviewer: "blind-model-b",
    gaps: [
      {
        requirementId: "R1",
        dimension: "data-fidelity",
        why: "$42.00 was hardcoded instead of compared against API payload",
        suggestedCheck: "Use textEqualsRef against /api/order response",
      },
    ],
    suspicious: [],
  };
  const appended = appendVerifierGapsToContract(contract, verifierWithGap.gaps);
  assert.equal(appended.updated, true);
  assert.equal(appended.contract.contractChanged, true);
  assert.equal(appended.contract.requirements.length, 2);

  const verdict = adjudicate({
    contract: appended.contract,
    report,
    probes: { summary: { proven: 1, refuted: 0, declared: 0 } },
    verifier: verifierWithGap,
  });
  assert.equal(verdict.verdict, "INCONCLUSIVE");
  assert.equal(verdict.exitCode, 2);
});

test("Self-contained PNG encoder and piecewise timeline remapper are exact", () => {
  const png = renderFastForwardBadgePng(">> 4x FAST");
  // Verify PNG magic signature
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);

  const plan = buildPolishPlan({
    report: {
      videoOffsetMs: 0,
      durationMs: 10000,
      assertions: [
        { id: "A1", videoAtMs: 1000, passed: true, rect: { x: 100, y: 100, width: 180, height: 48 } },
        { id: "A2", videoAtMs: 9000, passed: true, rect: null },
      ],
    },
    timelineEvents: {
      recording: { dimensions: { width: 1280, height: 720 }, durationMs: 10000, videoOffsetMs: 0 },
      events: [{ type: "idle", startMs: 3000, endMs: 7400, label: "waitFor /api/slow" }],
      redactionSpans: [{ startMs: 500, endMs: 2500, rect: { x: 21, y: 31, width: 99, height: 19 } }],
    },
    videoInfo: { width: 1280, height: 720, durationMs: 10000 },
    idleSpeed: 4.0,
  });

  // Idle span [3250, 7200] (3950ms) sped up 4x -> ~988ms, saving ~2962ms
  assert.ok(plan.editedDurationMs < 7500);
  // A1 at 1000ms (before idle) stays at 1000ms
  assert.equal(mapVideoMsToEditedMs(1000, plan.segments), 1000);
  // A2 at 9000ms (after idle) shifts earlier by exact saved duration
  const saved = plan.rawDurationMs - plan.editedDurationMs;
  assert.ok(Math.abs(mapVideoMsToEditedMs(9000, plan.segments) - (9000 - saved)) <= 2);
  // Redaction coordinates are even-aligned & padded >= 6px for yuv420p safety
  assert.equal(plan.redactions[0].rect.x % 2, 0);
  assert.equal(plan.redactions[0].rect.width % 2, 0);
});

test("Probe m3 catches vacuous typo-locator `hidden` assertion as `refuted`", async () => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-vacuous-probe-"));
  const srv = http.createServer((_, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end('<!doctype html><html><body><div data-testid="real-box">Hello</div></body></html>');
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();

  try {
    const contract = createContract({
      id: "acc-vacuous",
      autoPolicy: false,
      requirements: [{ id: "R1", text: "Error banner hidden", priority: "must", dimensions: ["happy", "integrity"] }],
    });
    const vacuousSpec = {
      id: "spec-vacuous",
      title: "Vacuous Typo Hidden Spec",
      contractHash: contract.hash,
      covers: ["R1"],
      given: [{ action: "goto", url: `http://127.0.0.1:${port}/` }],
      scenarios: [
        {
          id: "S1",
          title: "It should check a typo locator that never existed",
          covers: ["R1"],
          steps: [
            {
              id: "S1.1",
              expect: [
                {
                  id: "A_VACUOUS",
                  covers: ["R1"],
                  dimension: "happy",
                  kind: "dom",
                  locator: { testId: "typo-nonexistent-banner" },
                  matcher: "hidden",
                  falsifiableBy: "m3",
                },
                {
                  id: "A_CLEAN",
                  covers: ["R1"],
                  dimension: "integrity",
                  kind: "integrity",
                  matcher: "allClean",
                  falsifiableBy: "m2",
                },
              ],
            },
          ],
        },
      ],
    };

    const runOut = await executeSpec({
      spec: vacuousSpec,
      specHash: "sha256:vacuous",
      contract,
      outDir: dir,
      recordVideo: false,
      captureArtifacts: true,
    });
    // In normal run, `A_VACUOUS` passes because nonexistent element is "hidden"!
    assert.equal(runOut.report.passed, 2);

    // Now run probe m3: since `#typo-nonexistent-banner` doesn't exist in DOM, m3 cannot unhide it -> stays green -> REFUTED!
    const { probes } = await runProbes({
      spec: vacuousSpec,
      specHash: "sha256:vacuous",
      contract,
      outDir: dir,
    });
    assert.equal(probes.assertions.A_VACUOUS.falsifiability, "refuted");

    const verdict = adjudicate({
      contract,
      report: runOut.report,
      probes,
      verifier: { status: "completed", gaps: [], suspicious: [] },
    });
    assert.equal(verdict.verdict, "INCONCLUSIVE");
    assert.equal(verdict.exitCode, 2);
    assert.equal(verdict.coverage.coveredMust, 0);
  } finally {
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Standalone skill launcher delegates to PATH e2e-accept when copied without src/", () => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-standalone-skill-"));
  const skillScripts = join(dir, "skills/e2e-acceptance/scripts");
  const binDir = join(dir, "bin");
  mkdirSync(skillScripts, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  const launcherCopy = join(skillScripts, "e2e-accept.mjs");
  copyFileSync(
    new URL("../skills/e2e-acceptance/scripts/e2e-accept.mjs", import.meta.url),
    launcherCopy,
  );
  const stubBin = join(binDir, "e2e-accept");
  writeFileSync(stubBin, "#!/usr/bin/env node\nconsole.log('STUB_OK:' + process.argv.slice(2).join(','));\n");
  chmodSync(stubBin, 0o755);

  try {
    const res = spawnSync(process.execPath, [launcherCopy, "doctor", "--json"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH || ""}` },
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.equal(res.stdout.trim(), "STUB_OK:doctor,--json");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v2.1 contract unions manual dimensions with auto-inferred policy unless waived", () => {
  const c = createContract({
    id: "acc-union",
    requirements: [
      {
        id: "R1",
        text: "保存后刷新页面保留数据，并拒绝非法输入与空列表",
        priority: "must",
        dimensions: ["happy"],
      },
      {
        id: "R2",
        text: "Reject invalid input with clear error message and persist after reload",
        priority: "must",
        dimensions: ["happy"],
        dimensionWaivers: { persistence: "Stateless preview dialog" },
      },
    ],
  });
  assert.ok(c.requirements[0].dimensions.includes("happy"));
  assert.ok(c.requirements[0].dimensions.includes("persistence"));
  assert.ok(c.requirements[0].dimensions.includes("negative"));
  assert.ok(c.requirements[0].dimensions.includes("empty"));
  assert.ok(c.requirements[1].dimensions.includes("negative"));
  assert.equal(c.requirements[1].dimensions.includes("persistence"), false);
  assert.equal(c.requirements[1].dimensionWaivers.persistence, "Stateless preview dialog");
});

test("v2.1 gates emit anti-blind-spot qualitySignals warnings", () => {
  const contract = createContract({
    id: "acc-signals",
    autoPolicy: false,
    subject: { repo: "app", commit: "abc12345", baseCommit: "def67890", changedFiles: ["ui.tsx"] },
    requirements: [
      { id: "R1", text: "One", priority: "must", dimensions: ["happy"] },
      { id: "R2", text: "Two", priority: "must", dimensions: ["happy"] },
      { id: "R3", text: "Three", priority: "must", dimensions: ["happy"] },
    ],
  });
  const assertions = Array.from({ length: 6 }, (_, i) => ({
    id: `A${i + 1}`,
    scenarioId: "S1",
    covers: [`R${(i % 3) + 1}`],
    dimension: "happy",
    kind: "dom",
    matcher: "textIncludes",
    fact: `check ${i + 1}`,
    passed: true,
    actual: "ok",
    screenshot: `shots/A${i + 1}.png`,
    falsifiability: "proven",
    falsifiedBy: ["m3"],
  }));
  const verdict = adjudicate({
    contract,
    report: { contractHash: contract.hash, assertions },
    probes: { summary: { proven: 6, refuted: 0, declared: 0 } },
    verifier: { status: "completed", gaps: [], suspicious: [] },
  });
  assert.equal(verdict.qualitySignals.textIncludesRatio, 1);
  assert.equal(verdict.qualitySignals.nonHappyRatio, 0);
  assert.equal(verdict.qualitySignals.m3DominanceRatio, 1);
  assert.equal(verdict.qualitySignals.warnings.length, 3);
});

test("v2.1 buildPolishPlan throttles zooms to maxZooms and prioritizes failures", () => {
  const assertions = Array.from({ length: 18 }, (_, i) => ({
    id: `A${i + 1}`,
    videoAtMs: (i + 1) * 4000,
    passed: i !== 15,
    dimension: i === 12 ? "negative" : "happy",
    rect: { x: 100, y: 100, width: 120, height: 40 },
  }));
  const plan = buildPolishPlan({
    report: { videoOffsetMs: 0, durationMs: 80000, assertions },
    timelineEvents: { recording: { dimensions: { width: 1280, height: 720 }, durationMs: 80000, videoOffsetMs: 0 }, events: [], redactionSpans: [] },
    videoInfo: { width: 1280, height: 720, durationMs: 80000 },
    maxZooms: 5,
    minZoomGapMs: 1000,
  });
  const zoomSegs = plan.segments.filter((s) => s.kind === "zoom");
  assert.equal(zoomSegs.length, 5);
  assert.ok(zoomSegs.some((z) => 64000 >= z.startMs && 64000 <= z.endMs)); // A16 failed prioritized
  assert.ok(zoomSegs.some((z) => 52000 >= z.startMs && 52000 <= z.endMs)); // A13 negative prioritized
});

test("v2.1 LiveProgressTracker records red->green & refuted->proven and stops refresh on verdict", async () => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-live-unit-"));
  try {
    assert.equal(isLiveEnabled({}), true);
    assert.equal(isLiveEnabled({ "no-live": true }), false);
    assert.equal(isLiveEnabled({ live: true }), true);
    const live = new LiveProgressTracker(dir, { enabled: true, title: "Live Demo", registry: false });
    live.seedScenarios([{ id: "S1", title: "Checkout", covers: ["R1"], steps: [{ expect: [{ id: "A1" }] }] }]);
    live.stageStart("run", "Round 1");
    live.recordAssertion({ id: "A1", scenarioId: "S1", covers: ["R1"], fact: "Total matches", passed: false, actual: "$0" });
    live.scenarioEnd("S1", "fail", 0, 1);

    let html = readFileSync(live.htmlPath, "utf8");
    assert.ok(html.includes('data-live-refresh="1"'));

    // Round 2 fixes A1 (red -> green)
    live.stageStart("run", "Round 2");
    live.recordAssertion({ id: "A1", scenarioId: "S1", covers: ["R1"], fact: "Total matches", passed: true, actual: "$42" });
    live.scenarioEnd("S1", "pass", 1, 0);

    // Probe: refuted -> proven
    live.recordProbeMutation("m3", { falsifiedAssertions: [], survivedAssertions: ["A1"] });
    live.recordProbeMutation("m3", { falsifiedAssertions: ["A1"], survivedAssertions: [] });

    const state = JSON.parse(readFileSync(live.statePath, "utf8"));
    assert.equal(state.assertions.A1.fixed, true);
    assert.ok(state.transitions.some((t) => t.change === "red_to_green"));
    assert.ok(state.transitions.some((t) => t.change === "refuted_to_proven"));
    assert.equal(state.todo[0].status, "fixed");

    // Server serves live-state.json cleanly
    const srv = await startLiveServer({ dir, port: 0, useServerFile: false });
    try {
      const resp = await fetch(srv.url.replace("live-report.html", "live-state.json"));
      assert.equal(resp.status, 200);
      const served = await resp.json();
      assert.equal(served.title, "Live Demo");
    } finally {
      srv.server.close();
    }

    // Final verdict removes auto-refresh meta tag
    live.setFinalVerdict({ verdict: "PASS", coverage: { coveredMust: 1, totalMust: 1 }, qualitySignals: { warnings: [] } });
    html = readFileSync(live.htmlPath, "utf8");
    assert.equal(html.includes('data-live-refresh="1"'), false);
    assert.equal(fsExists(live.historyPath), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v2.2 multi-agent live registry isolates concurrent runs, marks 1h stale, and serves Hub", async () => {
  const prevHome = process.env.E2E_ACCEPT_HOME;
  const prevReg = process.env.E2E_LIVE_REGISTRY;
  const home = mkdtempSync(join(tmpdir(), "e2e-hub-home-"));
  const dirA = mkdtempSync(join(tmpdir(), "e2e-agent-a-"));
  const dirB = mkdtempSync(join(tmpdir(), "e2e-agent-b-"));
  process.env.E2E_ACCEPT_HOME = home;
  process.env.E2E_LIVE_REGISTRY = "1";

  try {
    assert.equal(DEFAULT_STALE_MS, 60 * 60 * 1000);
    const a = new LiveProgressTracker(dirA, { enabled: true, title: "Agent A Checkout", repo: "repo-a" });
    const b = new LiveProgressTracker(dirB, { enabled: true, title: "Agent B Billing", repo: "repo-b" });
    assert.notEqual(a.runId, b.runId);

    a.stageStart("run", "S1");
    a.recordAssertion({ id: "A1", scenarioId: "S1", fact: "Cart total", passed: true, actual: "$10" });
    b.stageStart("run", "S2");
    b.recordAssertion({ id: "B1", scenarioId: "S2", fact: "Invoice ok", passed: false, actual: "500" });

    // Backdate B by 61 minutes to verify 1-hour stale transition
    const bEntry = JSON.parse(readFileSync(b.registryPath, "utf8"));
    bEntry.updatedAt = new Date(Date.now() - 61 * 60 * 1000).toISOString();
    writeFileSync(b.registryPath, JSON.stringify(bEntry, null, 2));

    const runs = listRegisteredRuns({ staleMs: DEFAULT_STALE_MS });
    assert.equal(runs.length, 2);
    assert.equal(runs[0].runId, a.runId);
    assert.equal(runs[0].displayStatus, "running");
    assert.equal(runs[1].runId, b.runId);
    assert.equal(runs[1].displayStatus, "stale");

    // Start Multi-Run Hub (dir = null)
    const hub = await startLiveServer({ port: 0, useServerFile: true });
    try {
      assert.equal(hub.mode, "hub");
      assert.equal(readActiveServerInfo()?.port, hub.port);
      assert.equal(a.getLiveUrl(), `${hub.url}runs/${a.runId}/live-report.html`);

      const apiRes = await fetch(`${hub.url}api/runs`);
      assert.equal(apiRes.status, 200);
      const apiJson = await apiRes.json();
      assert.equal(apiJson.runs.length, 2);

      const hubPage = await fetch(hub.url);
      assert.equal(hubPage.status, 200);
      assert.ok((await hubPage.text()).includes("Live Runs Hub"));

      const runAPage = await fetch(`${hub.url}runs/${a.runId}/live-report.html`);
      assert.equal(runAPage.status, 200);
      assert.ok((await runAPage.text()).includes("Agent A Checkout"));

      // Path traversal inside /runs/<id>/ must be rejected
      const trav = await fetch(`${hub.url}runs/${a.runId}/../../etc/passwd`);
      assert.equal(trav.status, 404);
    } finally {
      await new Promise((r) => hub.server.close(r));
    }
    assert.equal(readActiveServerInfo(), null);
  } finally {
    if (prevHome === undefined) delete process.env.E2E_ACCEPT_HOME;
    else process.env.E2E_ACCEPT_HOME = prevHome;
    if (prevReg === undefined) delete process.env.E2E_LIVE_REGISTRY;
    else process.env.E2E_LIVE_REGISTRY = prevReg;
    rmSync(home, { recursive: true, force: true });
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

test("v2.3 SegmentedScreencastRecorder keeps real-clock duration on static page and recovers from SIGKILL", async () => {
  if (!findFfmpeg()) return;
  const dir = mkdtempSync(join(tmpdir(), "e2e-seg-rec-"));
  const browser = await launchBrowser({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 640, height: 360 } });
    const page = await context.newPage();
    await page.setContent('<body style="background:#111827;color:#e5e7eb;font:24px sans-serif;padding:40px">Static Test Page</body>');

    const sr = new SegmentedScreencastRecorder({
      page,
      outDir: dir,
      surface: "main",
      width: 640,
      height: 360,
      fps: 10,
      segmentSec: 2,
      keyframeSec: 1,
    });
    const started = await sr.start();
    assert.equal(started, true);

    // Stay completely static for ~2.6s so at least 1 segment completes, then SIGKILL encoder
    await page.waitForTimeout(2600);
    const encPid = sr.getEncoderPid();
    assert.ok(encPid);
    process.kill(encPid, "SIGKILL");

    // Wait for automatic restart + more frames on the same live page
    await page.setContent('<body style="background:#064e3b;color:#ecfdf5;font:24px sans-serif;padding:40px">After SIGKILL</body>');
    await page.waitForTimeout(3400);
    const manifest = await sr.stop();

    assert.ok(manifest.segments.length >= 2, `Expected >= 2 segments, got ${manifest.segments.length}`);
    assert.ok(manifest.encoderRestarts >= 1, `Expected encoder restart after SIGKILL`);
    assert.ok(manifest.gaps.length >= 1, `Expected recorded video gap after SIGKILL`);

    // Verify completed segments are independently decodable and real-clock paced (>= 2.5s total)
    let totalProbed = 0;
    for (const seg of manifest.segments) {
      const d = probeVideoDurationMs(join(dir, seg.file));
      assert.ok(d && d > 200, `Segment ${seg.file} must be valid playable MP4, got ${d}`);
      totalProbed += d;
    }
    assert.ok(totalProbed >= 2500, `Expected real-clock duration >= 2.5s on static page, got ${totalProbed}ms`);

    // Verify lossless concat & cross-segment slice directly from manifest
    const concatOut = join(dir, "recording.mp4");
    const cRes = concatFromManifest(sr.manifestPath, concatOut);
    assert.equal(cRes.ok, true);
    assert.equal(existsSync(concatOut), true);
    assert.ok((probeVideoDurationMs(concatOut) || 0) >= 2500);

    const boundaryMs = manifest.segments[0].endMs;
    const clipOut = join(dir, "cross-seg.mp4");
    const sRes = sliceFromManifest({
      manifestPath: sr.manifestPath,
      startMs: Math.max(0, boundaryMs - 600),
      endMs: boundaryMs + 600,
      outPath: clipOut,
    });
    assert.equal(sRes.ok, true);
    assert.equal(existsSync(clipOut), true);
    assert.ok((probeVideoDurationMs(clipOut) || 0) >= 200);

    await context.close();
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v2.3 live-report.html interactive Scenarios & Todo drawer stays open and updates live", async () => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-live-drawer-"));
  const live = new LiveProgressTracker(dir, { enabled: true, title: "Drawer Live Check", registry: false });
  live.seedScenarios([{ id: "S1", title: "Save Draft", covers: ["R1"], steps: [{ expect: [{ id: "A1" }] }] }]);
  live.stageStart("run", "Round 1");
  live.recordAssertion({ id: "A1", scenarioId: "S1", covers: ["R1"], fact: "Draft saved", passed: false, actual: "empty", expected: "hello" });

  const srv = await startLiveServer({ dir, port: 0, useServerFile: false });
  const browser = await launchBrowser({ headless: true });
  try {
    const page = await browser.newPage();
    const errs = [];
    page.on("pageerror", (e) => errs.push(`pageerror:${e.message}`));
    page.on("console", (m) => { if (m.type() === "error") errs.push(`console:${m.text()}`); });

    await page.goto(srv.url, { waitUntil: "networkidle" });
    // Click scenario row to open slide-over detail drawer
    await page.click('.todo-item[data-id="S1"]');
    await page.waitForSelector("#todoDrawer.open");
    assert.ok((await page.innerText("#drBody")).includes("empty"));

    // Mutate state in background (red -> green) while drawer stays open (wait >3s to prove no meta-refresh reload!)
    live.stageStart("run", "Round 2");
    live.recordAssertion({ id: "A1", scenarioId: "S1", covers: ["R1"], fact: "Draft saved", passed: true, actual: "hello", expected: "hello" });
    await page.waitForTimeout(3800);

    // Drawer must still be open AND display the updated green actual value!
    assert.equal(await page.evaluate(() => document.getElementById("todoDrawer").classList.contains("open")), true);
    const bodyText = await page.innerText("#drBody");
    assert.ok(bodyText.includes("hello") && bodyText.includes("red→green"), `Unexpected drawer body: ${bodyText}`);
    assert.equal(errs.length, 0, `Unexpected browser errors: ${errs.join("; ")}`);
  } finally {
    await browser.close();
    await new Promise((r) => srv.server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v2.3.1 stageProgress emits per-stage percentages across recon/probe/polish cards", () => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-stage-prog-"));
  try {
    const live = new LiveProgressTracker(dir, { enabled: true, title: "Stage Progress", registry: false });
    live.stageStart("probe", "m2..m3");
    live.stageProgress("probe", { pct: 48, message: "m2 (1/2) · 3/6 targets", currentItem: "m2 · S2" });
    live.stageStart("polish", "Building polish plan");
    live.stageProgress("polish", { pct: 62, message: "Encoding 68% (12.0s/18.0s)" });
    const st = JSON.parse(readFileSync(live.statePath, "utf8"));
    assert.equal(st.stages.probe.pct, 48);
    assert.equal(st.stages.polish.pct, 62);
    const html = readFileSync(live.htmlPath, "utf8");
    assert.ok(html.includes("stage-bar"));
    assert.ok(html.includes("Encoding 68%"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v2.3.2 preserves refuted->proven across re-run and tracks stageHistory loop-backs", () => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-v232-"));
  try {
    const live = new LiveProgressTracker(dir, { enabled: true, title: "Loop History", registry: false });
    live.stageStart("run", "Round 1");
    live.recordAssertion({ id: "B179", scenarioId: "S1", fact: "Link clickable", passed: true, falsifiability: "declared" });
    live.stageEnd("run", "done", "1 pass");

    live.stageStart("probe", "Round 1 probe");
    live.recordProbeMutation("m3", { falsifiedAssertions: [], survivedAssertions: ["B179"] });
    live.stageEnd("probe", "failed", "1 refuted");

    live.stageStart("polish", "Round 1 polish");
    live.stageEnd("polish", "done", "10s->8s");

    // Loop back to run (Round 2) — recordAssertion passes "declared" which must NOT clobber "refuted"!
    live.stageStart("run", "Round 2");
    live.recordAssertion({ id: "B179", scenarioId: "S1", fact: "Link clickable", passed: true, falsifiability: "declared" });
    live.stageEnd("run", "done", "1 pass");

    // Round 2 probe falsifies B179 -> must emit refuted_to_proven & set fixed = true!
    live.stageStart("probe", "Round 2 probe");
    live.recordProbeMutation("m3", { falsifiedAssertions: ["B179"], survivedAssertions: [] });
    live.stageEnd("probe", "done", "1 proven");

    const st = JSON.parse(readFileSync(live.statePath, "utf8"));
    assert.equal(st.assertions.B179.falsifiability, "proven");
    assert.equal(st.assertions.B179.fixed, true);
    assert.ok(st.transitions.some((t) => t.id === "B179" && t.change === "refuted_to_proven"));
    assert.equal(st.stages.run.visits, 2);
    assert.equal(st.stages.probe.visits, 2);
    assert.deepEqual(st.stageHistory.map((h) => h.stage), ["run", "probe", "polish", "run", "probe"]);

    const html = readFileSync(live.htmlPath, "utf8");
    assert.ok(html.includes("stageHistoryBar"));
    assert.ok(html.includes("shotFallback"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v2.4.1 probe --only merges targeted results and resolveExistingVideo falls back cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-v241-"));
  const srv = http.createServer((_, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end('<!doctype html><html><body><div data-testid="a">Alpha</div><div data-testid="b">Beta</div></body></html>');
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();

  try {
    // 1. resolveExistingVideo falls back from deleted polished.mp4 -> recording.mp4 -> segments/main
    writeFileSync(join(dir, "recording.mp4"), "fake");
    const fb1 = resolveExistingVideo(dir, { videoFile: "polished.mp4", rawVideoFile: "recording.mp4" });
    assert.equal(fb1.videoFile, "recording.mp4");
    assert.equal(fb1.missing, false);
    assert.ok(fb1.warning?.includes("polished.mp4"));

    rmSync(join(dir, "recording.mp4"));
    mkdirSync(join(dir, "segments/main"), { recursive: true });
    writeFileSync(join(dir, "segments/main/seg_0001_000.mp4"), "fake");
    writeFileSync(
      join(dir, "segments/main/manifest.json"),
      JSON.stringify({ segments: [{ file: "segments/main/seg_0001_000.mp4" }] }),
    );
    const fb2 = resolveExistingVideo(dir, { videoFile: "polished.mp4" });
    assert.equal(fb2.videoFile, "segments/main/seg_0001_000.mp4");
    assert.equal(fb2.missing, false);

    // 2. probe --only merges cleanly into existing probes.json without clobbering untouched assertions
    writeFileSync(
      join(dir, "probes.json"),
      JSON.stringify({
        version: 2,
        mutations: {
          m3: {
            mutation: "m3",
            status: "executed",
            targetedAssertions: ["A1"],
            falsifiedAssertions: ["A1"],
            survivedAssertions: [],
          },
        },
        assertions: {
          A1: { falsifiability: "proven", falsifiedBy: ["m3"] },
        },
        summary: { proven: 1, refuted: 0, declared: 0 },
      }),
    );

    const spec = {
      id: "spec-only",
      title: "Targeted Probe Spec",
      given: [{ action: "goto", url: `http://127.0.0.1:${port}/` }],
      scenarios: [
        {
          id: "S1",
          title: "It checks both elements",
          steps: [
            {
              id: "S1.1",
              expect: [
                { id: "A1", kind: "dom", locator: { testId: "a" }, matcher: "textEquals", value: "Alpha", falsifiableBy: "m3" },
                { id: "B2", kind: "dom", locator: { testId: "b" }, matcher: "textEquals", value: "Beta", falsifiableBy: "m3" },
              ],
            },
          ],
        },
      ],
    };

    const { probes } = await runProbes({
      spec,
      specHash: "sha256:only",
      outDir: dir,
      onlyAssertionIds: ["B2"],
    });
    assert.equal(probes.assertions.A1.falsifiability, "proven");
    assert.equal(probes.assertions.B2.falsifiability, "proven");
    assert.equal(probes.summary.proven, 2);
    assert.equal(probes.summary.refuted, 0);
    assert.deepEqual(probes.lastOnlyAssertionIds, ["B2"]);
  } finally {
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v2.5 persistent artifacts default dir, save --zip exclusion, and Hub export.zip endpoint", async () => {
  const prevArt = process.env.E2E_ACCEPT_ARTIFACTS_DIR;
  const prevHome = process.env.E2E_ACCEPT_HOME;
  const prevReg = process.env.E2E_LIVE_REGISTRY;
  const home = mkdtempSync(join(tmpdir(), "e2e-v25-home-"));
  const artRoot = join(home, "artifacts");
  process.env.E2E_ACCEPT_HOME = home;
  process.env.E2E_ACCEPT_ARTIFACTS_DIR = artRoot;
  process.env.E2E_LIVE_REGISTRY = "1";

  try {
    assert.equal(getArtifactsRoot(), artRoot);
    const outDir = createDefaultOutDir("demo-app");
    assert.ok(outDir.startsWith(join(artRoot, "demo-app")));
    mkdirSync(join(outDir, "shots"), { recursive: true });
    mkdirSync(join(outDir, "segments/main"), { recursive: true });
    writeFileSync(join(outDir, "report.html"), "<html>ok</html>");
    writeFileSync(join(outDir, "polished.mp4"), "POLISHED");
    writeFileSync(join(outDir, "recording.mp4"), "RAW");
    writeFileSync(join(outDir, "shots/A1.png"), "PNG");
    writeFileSync(join(outDir, "segments/main/seg_0001_000.mp4"), "SEG");

    const live = new LiveProgressTracker(outDir, { enabled: true, title: "Persistent Export Run", repo: "demo-app" });

    // 1. Lean zip export excludes raw video & segments by default
    const savedZip = saveRunArtifacts({ dir: outDir, to: join(home, "out.zip"), zip: true });
    assert.equal(savedZip.mode, "zip");
    assert.equal(savedZip.excludedSegments, true);
    assert.equal(existsSync(savedZip.outputPath), true);
    assert.ok(savedZip.archiveBytes > 22);

    // Verify PK magic signature
    const buf = readFileSync(savedZip.outputPath);
    assert.deepEqual([...buf.subarray(0, 2)], [0x50, 0x4b]);

    // 2. Hub serves /runs/<runId>/export.zip cleanly and renders Copy/Reveal/Export actions
    const hub = await startLiveServer({ port: 0, useServerFile: false });
    try {
      const zipRes = await fetch(`${hub.url}runs/${live.runId}/export.zip`);
      assert.equal(zipRes.status, 200);
      assert.equal(zipRes.headers.get("content-type"), "application/zip");
      const dl = Buffer.from(await zipRes.arrayBuffer());
      assert.deepEqual([...dl.subarray(0, 2)], [0x50, 0x4b]);

      const hubHtml = await (await fetch(hub.url)).text();
      assert.ok(hubHtml.includes("Export .zip") && hubHtml.includes("Copy path") && hubHtml.includes("Reveal"));

      const detailHtml = await (await fetch(`${hub.url}runs/${live.runId}/live-report.html`)).text();
      assert.ok(detailHtml.includes("exportZipBtn") && detailHtml.includes("revealBtn") && detailHtml.includes("copyPathBtn"));
    } finally {
      await new Promise((r) => hub.server.close(r));
    }
  } finally {
    if (prevArt === undefined) delete process.env.E2E_ACCEPT_ARTIFACTS_DIR;
    else process.env.E2E_ACCEPT_ARTIFACTS_DIR = prevArt;
    if (prevHome === undefined) delete process.env.E2E_ACCEPT_HOME;
    else process.env.E2E_ACCEPT_HOME = prevHome;
    if (prevReg === undefined) delete process.env.E2E_LIVE_REGISTRY;
    else process.env.E2E_LIVE_REGISTRY = prevReg;
    rmSync(home, { recursive: true, force: true });
  }
});

test("Full hermetic E2E smoke pipeline reaches PASS (exitCode 0) with polished video & HTML report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-full-smoke-"));
  try {
    const out = await runSmoke({ outDir: dir, polish: true, headless: true });
    assert.equal(out.verdict, "PASS");
    assert.equal(out.exitCode, 0);
    assert.equal(out.coverage.ratio, 1);
    assert.equal(out.probeSummary.refuted, 0);
    assert.ok(out.probeSummary.proven >= 8);
    assert.equal(existsSync(out.htmlPath), true);
    if (out.polished) {
      assert.equal(existsSync(out.polished.video), true);
      assert.ok(out.polished.editedDurationMs < out.polished.rawDurationMs);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

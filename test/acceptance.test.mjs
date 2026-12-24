import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  adjudicate,
  appendVerifierGapsToContract,
  buildBlindEvidenceBundle,
  buildPolishPlan,
  computeContractHash,
  createContract,
  executeSpec,
  mapVideoMsToEditedMs,
  renderFastForwardBadgePng,
  runProbes,
  validateContract,
  validateSpec,
} from "../src/index.mjs";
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

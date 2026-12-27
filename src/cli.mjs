/**
 * CLI Router for `@lumenopen/e2e-acceptance` (`e2e-accept`).
 *
 * Commands:
 *   doctor               Check Node >= 22, playwright-core, Chromium, ffmpeg, ffprobe
 *   contract             Generate & freeze contract.json (with 16-dimension policy & 30-item checklist)
 *   plan                 Scaffold declarative scenario.spec.mjs from contract.json (or validate existing --spec)
 *   recon                Non-recording browser recon to discover testIds, controls, API routes -> recon.json
 *   run                  Deterministically execute spec + record annotated video + collect evidence
 *   probe                Execute negative-control mutations (m1..m4) -> probes.json
 *   verifier             Generate blind-review bundle for host subagent (`--mode bundle`) or call LLM API (`--mode api`)
 *   polish               Self-contained native FFmpeg post-processor (4x idle speedup, zoom, #111318 redactions, timestamp remap)
 *   judge                Run 8-gate deterministic adjudication -> verdict.json (exits 0=PASS, 1=FAIL, 2=INCONCLUSIVE)
 *   report               Render standalone interactive report.html from report.json + verdict.json + contract.json
 *   progress             Show or serve opt-in live-report.html dashboard (`--serve [--port 0]`)
 *   verify-all           Full pipeline convenience command: run -> probe -> [api verifier] -> [polish] -> judge -> report
 *   smoke                Run anti-slacking meta-tests + hermetic E2E pipeline self-test
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { saveRunArtifacts } from "./archive.mjs";
import { runDoctor } from "./browser.mjs";
import {
  appendVerifierGapsToContract,
  createContract,
  loadContract,
  saveContract,
} from "./contract.mjs";
import { installSkill } from "./install-skill.mjs";
import { adjudicate } from "./gates.mjs";
import {
  DEFAULT_STALE_MS,
  LiveProgressTracker,
  createDefaultOutDir,
  getArtifactsRoot,
  isLiveEnabled,
  listRegisteredRuns,
  startLiveServer,
} from "./live.mjs";
import { polishRecordingAsync } from "./polish.mjs";
import { applyProbesToReport, runProbes } from "./probe.mjs";
import { executeSpec, runRecon } from "./recorder.mjs";
import { renderReportHtml, resolveExistingVideo } from "./report-html.mjs";
import { runSmoke } from "./smoke.mjs";
import { generatePlanTemplate, loadSpec } from "./spec-loader.mjs";
import {
  loadVerifierFile,
  runApiVerifier,
  writeBlindVerifierBundle,
} from "./verifier.mjs";

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  const multiFlags = {};

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      if (eq > 0) {
        const k = tok.slice(2, eq);
        const v = tok.slice(eq + 1);
        flags[k] = v;
        (multiFlags[k] ||= []).push(v);
      } else {
        const k = tok.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[k] = next;
          (multiFlags[k] ||= []).push(next);
          i++;
        } else {
          flags[k] = true;
        }
      }
    } else {
      positionals.push(tok);
    }
  }
  return { cmd: positionals[0] || "help", positionals: positionals.slice(1), flags, multiFlags };
}

function printJson(obj) {
  console.log(JSON.stringify(obj, null, 2));
}

function makeLive(outDir, flags, title = null) {
  return new LiveProgressTracker(outDir, { enabled: isLiveEnabled(flags), title });
}

function liveMeta(live) {
  if (!live?.enabled) return {};
  const url = live.getLiveUrl();
  return {
    liveReportPath: live.htmlPath,
    runId: live.runId,
    ...(url ? { liveUrl: url } : {}),
  };
}

function parseOptionalNumber(val, fallback) {
  if (val === undefined || val === true || val === null || val === "") return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export async function runCli(argv) {
  const { cmd, positionals, flags, multiFlags } = parseArgs(argv);

  if (cmd === "install-skill") {
    const usage = "e2e-accept install-skill [--dry-run] [--dir <skills-directory>]";
    if (flags.help) return console.log(usage);
    if (positionals.length || Object.keys(flags).some(k => !["dir", "dry-run"].includes(k)) ||
        (flags.dir !== undefined && (typeof flags.dir !== "string" || !flags.dir.trim())) ||
        (multiFlags.dir?.length ?? 0) > 1 || (flags["dry-run"] ?? true) !== true) {
      console.error(usage);
      process.exitCode = 1;
      return;
    }
    try {
      const report = installSkill({ dir: flags.dir, dryRun: flags["dry-run"] });
      printJson(report);
      if (report.results.some(item => item.error)) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === "doctor") {
    const status = await runDoctor();
    printJson(status);
    process.exit(status.ready ? 0 : 1);
  }

  if (cmd === "contract") {
    const cwdForRepo = flags.cwd ? resolve(String(flags.cwd)) : process.cwd();
    const outDir = resolve(String(flags.out || createDefaultOutDir(basename(cwdForRepo))));
    mkdirSync(outDir, { recursive: true });
    let requirements = null;
    if (flags["requirements-json"]) {
      requirements = JSON.parse(readFileSync(resolve(String(flags["requirements-json"])), "utf8"));
    }
    const nonGoals = (multiFlags["non-goal"] || []).map((entry, idx) => {
      const sep = entry.indexOf(":");
      return sep > 0
        ? { id: `N${idx + 1}`, text: entry.slice(0, sep).trim(), reason: entry.slice(sep + 1).trim() }
        : { id: `N${idx + 1}`, text: entry.trim(), reason: "Declared non-goal" };
    });

    const contract = createContract({
      id: flags.id ? String(flags.id) : undefined,
      request: flags.request ? String(flags.request) : positionals.join(" "),
      requirements,
      nonGoals,
      cwd: flags.cwd ? resolve(String(flags.cwd)) : process.cwd(),
      baseRef: flags.base ? String(flags.base) : null,
      pr: flags.pr ? Number(flags.pr) : null,
      autoPolicy: flags["no-auto-policy"] !== true,
    });

    if (contract.requirements.length === 0) {
      console.error("Error: 0 requirements derived. Pass `--request \"...\"` or `--requirements-json <file>`.");
      process.exit(2);
    }

    const contractPath = flags.out?.endsWith(".json")
      ? resolve(String(flags.out))
      : join(outDir, "contract.json");
    saveContract(contractPath, contract);
    const live = makeLive(dirname(contractPath), flags);
    if (live.enabled) {
      live.stageStart("contract", "Freezing requirement contract");
      live.setContract(contract);
      live.stageEnd(
        "contract",
        "done",
        `${contract.requirements.filter((r) => r.priority === "must").length}/${contract.requirements.length} must`,
      );
    }
    printJson({
      contractPath,
      id: contract.id,
      hash: contract.hash,
      mustCount: contract.requirements.filter((r) => r.priority === "must").length,
      totalRequirements: contract.requirements.length,
      ...liveMeta(live),
    });
    process.exit(0);
  }

  if (cmd === "plan") {
    const contractPath = flags.contract || positionals[0];
    if (!contractPath) {
      console.error("Usage: e2e-accept plan --contract <contract.json> [--recon <recon.json>] [--spec <existing.mjs>] [--out <dir>] [--live]");
      process.exit(2);
    }
    const loaded = loadContract(String(contractPath));
    if (!loaded.valid) {
      console.error(`Invalid contract:\n  - ${loaded.errors.join("\n  - ")}`);
      process.exit(2);
    }

    // If --spec is passed, run Gate G1 static validation against contract
    if (flags.spec) {
      const liveDir = flags.out ? resolve(String(flags.out)) : dirname(resolve(String(contractPath)));
      const live = makeLive(liveDir, flags);
      if (live.enabled) {
        live.setContract(loaded.contract);
        live.stageStart("plan", "Validating declarative spec");
      }
      const specRes = await loadSpec(String(flags.spec), loaded.contract, {
        allowPartial: Boolean(flags["allow-partial"]),
      });
      if (live.enabled) {
        if (specRes.spec?.title) live.setTitle(specRes.spec.title);
        if (specRes.spec?.scenarios) live.seedScenarios(specRes.spec.scenarios);
        live.stageEnd("plan", specRes.valid ? "done" : "failed", specRes.valid ? "Spec valid" : `${specRes.errors.length} error(s)`);
      }
      printJson({
        valid: specRes.valid,
        specHash: specRes.specHash,
        stats: specRes.stats,
        errors: specRes.errors,
        warnings: specRes.warnings,
        ...liveMeta(live),
      });
      process.exit(specRes.valid ? 0 : 2);
    }

    const recon = flags.recon && existsSync(resolve(String(flags.recon)))
      ? JSON.parse(readFileSync(resolve(String(flags.recon)), "utf8"))
      : null;
    const outDir = resolve(String(flags.out || dirname(resolve(String(contractPath)))));
    mkdirSync(outDir, { recursive: true });
    const specOutPath = flags.out?.endsWith(".mjs")
      ? resolve(String(flags.out))
      : join(outDir, "scenario.spec.mjs");
    writeFileSync(specOutPath, generatePlanTemplate(loaded.contract, recon));
    const live = makeLive(dirname(specOutPath), flags);
    if (live.enabled) {
      live.setContract(loaded.contract);
      live.stageStart("plan", "Scaffolding spec template");
      live.stageEnd("plan", "done", basename(specOutPath));
    }
    printJson({
      specPath: specOutPath,
      contractHash: loaded.contract.hash,
      ...liveMeta(live),
    });
    process.exit(0);
  }

  if (cmd === "recon") {
    const url = flags.url || positionals[0];
    if (!url) {
      console.error("Usage: e2e-accept recon --url <http://127.0.0.1:PORT> [--out <dir|recon.json>] [--live]");
      process.exit(2);
    }
    const outArg = String(flags.out || ".");
    const outPath = outArg.endsWith(".json")
      ? resolve(outArg)
      : join(resolve(outArg), "recon.json");
    mkdirSync(dirname(outPath), { recursive: true });
    const live = makeLive(dirname(outPath), flags);
    if (live.enabled) live.stageStart("recon", `Exploring ${url}`);
    const recon = await runRecon({
      url: String(url),
      outPath,
      headless: flags.headed !== true,
      timeoutMs: Number(flags.timeout) || 15000,
      onProgress: live.enabled
        ? ({ pct, message, currentItem }) => live.stageProgress("recon", { pct, message, currentItem })
        : null,
    });
    if (live.enabled) {
      live.stageEnd(
        "recon",
        "done",
        `${recon.discoveredTestIds.length} testIds, ${recon.observedApiCalls.length} APIs`,
      );
    }
    printJson({
      reconPath: outPath,
      pageTitle: recon.pageTitle,
      discoveredTestIds: recon.discoveredTestIds.length,
      interactiveElements: recon.interactiveElements.length,
      observedApiCalls: recon.observedApiCalls.length,
      initialConsoleErrors: recon.initialConsoleErrors.length,
      ...liveMeta(live),
    });
    process.exit(0);
  }

  if (cmd === "run") {
    const specPath = flags.spec || positionals[0];
    const contractPath = flags.contract;
    if (!specPath || !contractPath) {
      console.error("Usage: e2e-accept run --spec <scenario.spec.mjs> --contract <contract.json> --out <dir> [--polish] [--max-zooms N] [--crf N] [--live] [--allow-partial]");
      process.exit(2);
    }
    const outDir = resolve(String(flags.out || createDefaultOutDir(basename(dirname(resolve(String(contractPath)))))));
    mkdirSync(outDir, { recursive: true });

    const contractRes = loadContract(String(contractPath));
    if (!contractRes.valid) {
      console.error(`Gate G0 failed — invalid or unfrozen contract:\n  - ${contractRes.errors.join("\n  - ")}`);
      process.exit(2);
    }

    const specRes = await loadSpec(String(specPath), contractRes.contract, {
      allowPartial: Boolean(flags["allow-partial"]),
    });
    if (!specRes.valid) {
      console.error(`Spec static check failed:\n  - ${specRes.errors.join("\n  - ")}`);
      process.exit(2);
    }

    const live = makeLive(outDir, flags, specRes.spec.title);
    if (live.enabled) {
      live.setContract(contractRes.contract);
      live.stageStart("run", `Executing ${(specRes.spec.scenarios || []).length} scenarios`);
    }

    const execOut = await executeSpec({
      spec: specRes.spec,
      specHash: specRes.specHash,
      contract: contractRes.contract,
      outDir,
      recordVideo: flags["no-video"] !== true,
      recordMode: flags["record-mode"] ? String(flags["record-mode"]) : "segmented",
      segmentSec: parseOptionalNumber(flags["segment-sec"], 10),
      recordFps: parseOptionalNumber(flags["record-fps"], 12),
      captureArtifacts: true,
      liveTracker: live.enabled ? live : null,
      headless: flags.headed !== true,
    });

    if (live.enabled) {
      if (execOut.videoPath) live.setVideo(basename(execOut.videoPath));
      live.stageEnd(
        "run",
        execOut.report.failed > 0 ? "failed" : "done",
        `${execOut.report.passed} pass / ${execOut.report.failed} fail`,
      );
    }

    let reportObj = execOut.report;
    let polishInfo = null;
    if (flags.polish && execOut.videoPath) {
      if (live.enabled) live.stageStart("polish", "Building polish plan");
      polishInfo = await polishRecordingAsync({
        dir: outDir,
        idleSpeed: parseOptionalNumber(flags["idle-speed"], 4.0),
        enableZoom: flags["no-zoom"] !== true,
        zoomFactor: parseOptionalNumber(flags.zoom, 1.35),
        maxZooms: parseOptionalNumber(flags["max-zooms"], 12),
        minZoomGapMs: parseOptionalNumber(flags["min-zoom-gap"], 2500),
        crf: parseOptionalNumber(flags.crf, 25),
        onProgress: live.enabled
          ? ({ pct, message }) => live.stageProgress("polish", { pct, message, currentItem: message, minFlushMs: 250 })
          : null,
      });
      if (polishInfo.updatedReport) reportObj = polishInfo.updatedReport;
      if (live.enabled) {
        if (polishInfo.polishedVideo) live.setVideo(basename(polishInfo.polishedVideo));
        live.stageEnd("polish", "done", `${polishInfo.zoomsApplied} zoom(s), ${Math.round(polishInfo.editedDurationMs / 1000)}s`);
      }
    }

    const profile = flags.profile === "quick" ? "quick" : "full";
    const verdict = adjudicate({
      contract: contractRes.contract,
      report: reportObj,
      profile,
    });
    const verdictPath = join(outDir, "verdict.json");
    const htmlPath = join(outDir, "report.html");
    writeFileSync(verdictPath, `${JSON.stringify(verdict, null, 2)}\n`);
    writeFileSync(
      htmlPath,
      renderReportHtml({
        report: reportObj,
        verdict,
        contract: contractRes.contract,
      }),
    );

    printJson({
      title: reportObj.title,
      passed: reportObj.passed,
      failed: reportObj.failed,
      provisionalVerdict: verdict.verdict,
      coverage: verdict.coverage,
      qualitySignals: verdict.qualitySignals,
      videoPath: polishInfo ? polishInfo.polishedVideo : execOut.videoPath,
      reportJsonPath: execOut.reportJsonPath,
      verdictPath,
      htmlPath,
      ...liveMeta(live),
    });

    if (reportObj.failed > 0) process.exit(1);
    if (flags.strict || flags.gate) process.exit(verdict.exitCode);
    process.exit(0);
  }

  if (cmd === "probe") {
    const specPath = flags.spec || positionals[0];
    if (!specPath) {
      console.error("Usage: e2e-accept probe --spec <scenario.spec.mjs> [--contract <contract.json>] [--mutations m1,m2,m3,m4] [--base-url <url>] [--live] --out <dir>");
      process.exit(2);
    }
    const outDir = resolve(String(flags.out || "."));
    mkdirSync(outDir, { recursive: true });
    const contract = flags.contract
      ? loadContract(String(flags.contract)).contract
      : existsSync(join(outDir, "contract.json"))
        ? loadContract(join(outDir, "contract.json")).contract
        : null;

    const specRes = await loadSpec(String(specPath), contract, { allowPartial: true });
    if (!specRes.valid) {
      console.error(`Spec static check failed:\n  - ${specRes.errors.join("\n  - ")}`);
      process.exit(2);
    }

    const mutations = flags.mutations
      ? String(flags.mutations).split(",").map((s) => s.trim()).filter(Boolean)
      : null;
    const onlyAssertionIds = flags.only
      ? String(flags.only).split(",").map((s) => s.trim()).filter(Boolean)
      : null;

    const live = makeLive(outDir, flags, specRes.spec.title);
    if (live.enabled) {
      if (contract) live.setContract(contract);
      live.stageStart(
        "probe",
        onlyAssertionIds
          ? `Targeted probe (--only ${onlyAssertionIds.join(",")})`
          : `Running mutation probes (${(mutations || ["auto"]).join(",")})`,
      );
    }

    const { probes, probesPath } = await runProbes({
      spec: specRes.spec,
      specHash: specRes.specHash,
      contract,
      outDir,
      mutations,
      onlyAssertionIds,
      baseUrl: flags["base-url"] ? String(flags["base-url"]) : null,
      noCache: Boolean(flags["no-cache"]),
      liveTracker: live.enabled ? live : null,
      headless: flags.headed !== true,
    });

    if (live.enabled) {
      live.stageEnd(
        "probe",
        probes.summary.refuted > 0 ? "failed" : "done",
        `${probes.summary.proven} proven, ${probes.summary.refuted} refuted`,
      );
    }

    printJson({
      probesPath,
      summary: probes.summary,
      mutations: Object.fromEntries(
        Object.entries(probes.mutations).map(([k, v]) => [
          k,
          {
            status: v.status,
            falsified: v.falsifiedAssertions,
            survived: v.survivedAssertions,
            durationMs: v.durationMs,
            scenariosExecuted: v.scenariosExecuted,
            scenariosTotal: v.scenariosTotal,
          },
        ]),
      ),
      ...liveMeta(live),
    });
    process.exit(0);
  }

  if (cmd === "verifier") {
    const outDir = resolve(String(flags.out || flags.dir || "."));
    const contractPath = flags.contract || join(outDir, "contract.json");
    const reportPath = flags.report || join(outDir, "report.json");
    const probesPath = flags.probes || join(outDir, "probes.json");

    if (!existsSync(resolve(String(contractPath))) || !existsSync(resolve(String(reportPath)))) {
      console.error("Usage: e2e-accept verifier --dir <outDir> [--mode bundle|api|validate] [--model <name>] [--live]");
      process.exit(2);
    }

    const { contract } = loadContract(String(contractPath));
    const report = JSON.parse(readFileSync(resolve(String(reportPath)), "utf8"));
    const probes = existsSync(resolve(String(probesPath)))
      ? JSON.parse(readFileSync(resolve(String(probesPath)), "utf8"))
      : null;
    if (probes) applyProbesToReport(report, probes);

    const live = makeLive(outDir, flags, report.title);
    const mode = String(flags.mode || (process.env.E2E_VERIFIER_API_KEY ? "api" : "bundle"));
    if (mode === "validate") {
      const vPath = flags.file || join(outDir, "verifier.json");
      const loaded = loadVerifierFile(String(vPath));
      if (live.enabled) {
        live.stageEnd(
          "verifier",
          loaded.valid ? "done" : "failed",
          loaded.valid ? `${loaded.verifier.gaps?.length || 0} gap(s)` : "Invalid verifier JSON",
        );
      }
      printJson(loaded);
      process.exit(loaded.valid ? 0 : 2);
    }

    if (mode === "api") {
      if (live.enabled) live.stageStart("verifier", "Calling blind verifier API");
      const res = await runApiVerifier({
        contract,
        report,
        probes,
        outDir,
        model: flags.model ? String(flags.model) : undefined,
        baseUrl: flags["base-url"] ? String(flags["base-url"]) : undefined,
        apiKey: flags["api-key"] ? String(flags["api-key"]) : undefined,
        noCache: Boolean(flags["no-cache"]),
      });
      if (live.enabled) {
        live.stageEnd("verifier", "done", `${res.gaps.length} gap(s), ${res.suspicious.length} suspicious`);
      }
      printJson({
        verifierJsonPath: join(outDir, "verifier.json"),
        reviewer: res.reviewer,
        gaps: res.gaps.length,
        suspicious: res.suspicious.length,
        ...liveMeta(live),
      });
      process.exit(0);
    }

    if (live.enabled) live.stageStart("verifier", "Preparing blind verifier bundle");
    const bundleOut = writeBlindVerifierBundle({ contract, report, probes, outDir });
    if (live.enabled) {
      live.stageEnd("verifier", "running", "Awaiting blind subagent verifier.json");
    }
    printJson({
      mode: "bundle",
      bundlePath: bundleOut.bundlePath,
      promptPath: bundleOut.promptPath,
      expectedOutputPath: bundleOut.targetJsonPath,
      instruction:
        "Dispatch an independent blind subagent (without access to scenario.spec.mjs) to read verifier-prompt.md and write verifier.json, then run `e2e-accept judge`.",
      ...liveMeta(live),
    });
    process.exit(0);
  }

  if (cmd === "polish") {
    const outDir = resolve(String(flags.dir || flags.out || positionals[0] || "."));
    const extraRedactions = (multiFlags.redact || []).map((r) => {
      const [x, y, width, height] = String(r).split(",").map(Number);
      return { rect: { x, y, width, height } };
    });

    const live = makeLive(outDir, flags);
    if (live.enabled) live.stageStart("polish", "Building polish plan");

    const res = await polishRecordingAsync({
      dir: outDir,
      videoIn: flags.video ? String(flags.video) : null,
      videoOut: flags["video-out"] ? String(flags["video-out"]) : null,
      format: flags.format ? String(flags.format) : "mp4",
      fps: parseOptionalNumber(flags.fps, 30),
      crf: parseOptionalNumber(flags.crf, 25),
      idleSpeed: parseOptionalNumber(flags["idle-speed"], 4.0),
      enableZoom: flags["no-zoom"] !== true,
      zoomFactor: parseOptionalNumber(flags.zoom, 1.35),
      maxZooms: parseOptionalNumber(flags["max-zooms"], 12),
      minZoomGapMs: parseOptionalNumber(flags["min-zoom-gap"], 2500),
      extraRedactions,
      planPath: flags.plan ? String(flags.plan) : null,
      onProgress: live.enabled
        ? ({ pct, message }) => live.stageProgress("polish", { pct, message, currentItem: message, minFlushMs: 250 })
        : null,
    });

    if (live.enabled) {
      if (res.polishedVideo) live.setVideo(basename(res.polishedVideo));
      live.stageEnd(
        "polish",
        "done",
        `${res.zoomsApplied} zoom(s), ${Math.round(res.rawDurationMs / 1000)}s→${Math.round(res.editedDurationMs / 1000)}s`,
      );
    }

    // Re-render report.html if report.json exists in outDir
    const reportPath = join(outDir, "report.json");
    const verdictPath = join(outDir, "verdict.json");
    const contractPath = join(outDir, "contract.json");
    if (existsSync(reportPath)) {
      const report = JSON.parse(readFileSync(reportPath, "utf8"));
      const verdict = existsSync(verdictPath) ? JSON.parse(readFileSync(verdictPath, "utf8")) : null;
      const contract = existsSync(contractPath) ? JSON.parse(readFileSync(contractPath, "utf8")) : null;
      writeFileSync(
        join(outDir, "report.html"),
        renderReportHtml({ report, verdict, contract }),
      );
    }

    printJson({
      polishedVideo: res.polishedVideo,
      rawDurationMs: res.rawDurationMs,
      editedDurationMs: res.editedDurationMs,
      idleAccelerated: res.idleAccelerated,
      zoomsApplied: res.zoomsApplied,
      redactionsApplied: res.redactionsApplied,
      freezeCheck: res.freezeCheck,
      ...liveMeta(live),
    });
    process.exit(0);
  }

  if (cmd === "judge") {
    const outDir = resolve(String(flags.dir || flags.out || "."));
    const contractPath = resolve(String(flags.contract || join(outDir, "contract.json")));
    const reportPath = resolve(String(flags.report || join(outDir, "report.json")));
    const probesPath = resolve(String(flags.probes || join(outDir, "probes.json")));
    const verifierArg = flags.verifier;

    if (!existsSync(contractPath) || !existsSync(reportPath)) {
      console.error("Usage: e2e-accept judge --dir <outDir> [--verifier <verifier.json|api|none>] [--prev-report <old-report.json>] [--live]");
      process.exit(2);
    }

    let { contract } = loadContract(contractPath);
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    const probes = existsSync(probesPath) ? JSON.parse(readFileSync(probesPath, "utf8")) : null;
    const live = makeLive(outDir, flags, report.title);
    if (live.enabled) {
      live.setContract(contract);
      live.stageStart("judge", "Running 8-gate deterministic adjudication");
    }

    let verifier = null;
    const defaultVerifierFile = join(outDir, "verifier.json");
    if (verifierArg === "none") {
      verifier = { status: "skipped", reason: "Verifier explicitly disabled via --verifier none (verdict capped at INCONCLUSIVE)." };
    } else if (verifierArg === "api") {
      verifier = await runApiVerifier({ contract, report, probes, outDir });
    } else if (verifierArg && existsSync(resolve(String(verifierArg)))) {
      const loaded = loadVerifierFile(String(verifierArg));
      if (!loaded.valid) {
        console.error(`Invalid verifier JSON: ${loaded.errors.join("; ")}`);
        process.exit(2);
      }
      verifier = loaded.verifier;
    } else if (existsSync(defaultVerifierFile)) {
      const loaded = loadVerifierFile(defaultVerifierFile);
      if (loaded.valid) verifier = loaded.verifier;
    }

    // If verifier raised gaps on `must` requirements, append them to contract per §4.2
    if (verifier?.gaps?.length) {
      const appended = appendVerifierGapsToContract(contract, verifier.gaps);
      if (appended.updated) {
        contract = appended.contract;
        writeFileSync(contractPath, `${JSON.stringify(contract, null, 2)}\n`);
      }
    }

    const previousReports = (multiFlags["prev-report"] || [])
      .filter((p) => existsSync(resolve(p)))
      .map((p) => JSON.parse(readFileSync(resolve(p), "utf8")));

    const profile = flags.profile === "quick" ? "quick" : "full";
    const verdict = adjudicate({
      contract,
      report,
      probes,
      verifier,
      previousReports,
      profile,
    });

    const verdictPath = join(outDir, "verdict.json");
    const htmlPath = join(outDir, "report.html");
    const resolvedVid = resolveExistingVideo(outDir, report, flags.video ? String(flags.video) : null);
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(verdictPath, `${JSON.stringify(verdict, null, 2)}\n`);
    writeFileSync(htmlPath, renderReportHtml({ report, verdict, contract, videoFilename: resolvedVid.videoFile }));

    if (live.enabled) {
      if (!resolvedVid.missing) live.setVideo(resolvedVid.videoFile);
      live.setFinalVerdict(verdict, { hasFinalReport: true });
    }

    printJson({
      verdict: verdict.verdict,
      exitCode: verdict.exitCode,
      coverage: verdict.coverage,
      counts: verdict.counts,
      qualitySignals: verdict.qualitySignals,
      reviewerNeedsToSee: verdict.reviewerNeedsToSee,
      ...(resolvedVid.warning ? { videoWarning: resolvedVid.warning } : {}),
      verdictPath,
      htmlPath,
      ...liveMeta(live),
    });
    process.exit(verdict.exitCode);
  }

  if (cmd === "report" || cmd === "render") {
    const outDir = resolve(String(flags.dir || dirname(resolve(String(positionals[0] || "./report.json")))));
    const reportPath = positionals[0] ? resolve(String(positionals[0])) : join(outDir, "report.json");
    if (!existsSync(reportPath)) {
      console.error("Usage: e2e-accept report --dir <outDir> [--video <file>] [--out <report.html>]");
      process.exit(2);
    }
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    const verdictPath = join(dirname(reportPath), "verdict.json");
    const contractPath = join(dirname(reportPath), "contract.json");
    const verdict = existsSync(verdictPath) ? JSON.parse(readFileSync(verdictPath, "utf8")) : null;
    const contract = existsSync(contractPath) ? JSON.parse(readFileSync(contractPath, "utf8")) : null;
    const reportDir = dirname(reportPath);
    const resolvedVid = resolveExistingVideo(reportDir, report, flags.video ? String(flags.video) : null);
    const htmlOut = flags.out ? resolve(String(flags.out)) : join(reportDir, "report.html");
    writeFileSync(htmlOut, renderReportHtml({ report, verdict, contract, videoFilename: resolvedVid.videoFile }));
    printJson({
      htmlPath: htmlOut,
      videoFile: resolvedVid.videoFile,
      ...(resolvedVid.warning ? { videoWarning: resolvedVid.warning } : {}),
      verdict: verdict?.verdict || "UNADJUDICATED",
    });
    process.exit(0);
  }

  if (cmd === "progress") {
    const staleMin = parseOptionalNumber(flags["stale-min"], Math.round(DEFAULT_STALE_MS / 60000));
    const staleMs = Math.max(60000, staleMin * 60000);
    if (flags.list) {
      const runs = listRegisteredRuns({ staleMs });
      printJson({ count: runs.length, staleMinutes: staleMin, runs });
      process.exit(0);
    }

    const explicitDir = flags.dir || flags.out || positionals[0] || null;
    if (flags.serve) {
      const port = parseOptionalNumber(flags.port, 0);
      const host = String(flags.host || "127.0.0.1");
      let targetDir = null;
      if (explicitDir) {
        targetDir = resolve(String(explicitDir));
        mkdirSync(targetDir, { recursive: true });
        new LiveProgressTracker(targetDir, { enabled: true });
      }
      const { server, url, port: boundPort, mode } = await startLiveServer({
        dir: targetDir,
        port,
        host,
        staleMs,
      });
      printJson({
        mode,
        url,
        port: boundPort,
        staleMinutes: staleMin,
        ...(targetDir
          ? {
              dir: targetDir,
              htmlPath: join(targetDir, "live-report.html"),
              statePath: join(targetDir, "live-state.json"),
              historyPath: join(targetDir, "live-history.jsonl"),
            }
          : { activeRuns: listRegisteredRuns({ staleMs }).length }),
      });
      await new Promise((resolveDone) => {
        const stop = () => server.close(() => resolveDone());
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
      process.exit(0);
    }

    if (!explicitDir) {
      const runs = listRegisteredRuns({ staleMs });
      printJson({ count: runs.length, staleMinutes: staleMin, runs });
      process.exit(0);
    }
    const outDir = resolve(String(explicitDir));
    mkdirSync(outDir, { recursive: true });
    const live = new LiveProgressTracker(outDir, { enabled: true });
    printJson({
      ...liveMeta(live),
      statePath: live.statePath,
      historyPath: live.historyPath,
    });
    process.exit(0);
  }

  if (cmd === "verify-all") {
    const specPath = flags.spec || positionals[0];
    const contractPath = flags.contract;
    if (!specPath || !contractPath) {
      console.error("Usage: e2e-accept verify-all --spec <scenario.spec.mjs> --contract <contract.json> --out <dir> [--polish] [--max-zooms N] [--crf N] [--live] [--verifier api|bundle|none]");
      process.exit(2);
    }
    const outDir = resolve(String(flags.out || createDefaultOutDir(basename(dirname(resolve(String(contractPath)))))));
    mkdirSync(outDir, { recursive: true });

    const contractRes = loadContract(String(contractPath));
    if (!contractRes.valid) {
      console.error(`Invalid contract:\n  - ${contractRes.errors.join("\n  - ")}`);
      process.exit(2);
    }
    let contract = contractRes.contract;
    saveContract(join(outDir, "contract.json"), contract);

    const specRes = await loadSpec(String(specPath), contract, {
      allowPartial: Boolean(flags["allow-partial"]),
    });
    if (!specRes.valid) {
      console.error(`Invalid spec:\n  - ${specRes.errors.join("\n  - ")}`);
      process.exit(2);
    }

    const live = makeLive(outDir, flags, specRes.spec.title);
    if (live.enabled) {
      live.setContract(contract);
      live.stageStart("run", `Executing ${(specRes.spec.scenarios || []).length} scenarios`);
    }

    const execOut = await executeSpec({
      spec: specRes.spec,
      specHash: specRes.specHash,
      contract,
      outDir,
      recordVideo: true,
      recordMode: flags["record-mode"] ? String(flags["record-mode"]) : "segmented",
      segmentSec: parseOptionalNumber(flags["segment-sec"], 10),
      recordFps: parseOptionalNumber(flags["record-fps"], 12),
      captureArtifacts: true,
      liveTracker: live.enabled ? live : null,
      headless: flags.headed !== true,
    });
    let report = execOut.report;
    if (live.enabled) {
      if (execOut.videoPath) live.setVideo(basename(execOut.videoPath));
      live.stageEnd("run", report.failed > 0 ? "failed" : "done", `${report.passed} pass / ${report.failed} fail`);
      live.stageStart("probe", "Running mutation probes");
    }

    const { probes } = await runProbes({
      spec: specRes.spec,
      specHash: specRes.specHash,
      contract,
      outDir,
      baseUrl: flags["base-url"] ? String(flags["base-url"]) : null,
      liveTracker: live.enabled ? live : null,
      headless: flags.headed !== true,
    });
    applyProbesToReport(report, probes);
    if (live.enabled) {
      live.stageEnd("probe", probes.summary.refuted > 0 ? "failed" : "done", `${probes.summary.proven} proven, ${probes.summary.refuted} refuted`);
    }

    if (flags.polish && execOut.videoPath) {
      if (live.enabled) live.stageStart("polish", "Building polish plan");
      const pol = await polishRecordingAsync({
        dir: outDir,
        idleSpeed: parseOptionalNumber(flags["idle-speed"], 4.0),
        enableZoom: flags["no-zoom"] !== true,
        zoomFactor: parseOptionalNumber(flags.zoom, 1.35),
        maxZooms: parseOptionalNumber(flags["max-zooms"], 12),
        minZoomGapMs: parseOptionalNumber(flags["min-zoom-gap"], 2500),
        crf: parseOptionalNumber(flags.crf, 25),
        onProgress: live.enabled
          ? ({ pct, message }) => live.stageProgress("polish", { pct, message, currentItem: message, minFlushMs: 250 })
          : null,
      });
      if (pol.updatedReport) report = pol.updatedReport;
      if (live.enabled) {
        if (pol.polishedVideo) live.setVideo(basename(pol.polishedVideo));
        live.stageEnd("polish", "done", `${pol.zoomsApplied} zoom(s), ${Math.round(pol.editedDurationMs / 1000)}s`);
      }
    }

    let verifier = null;
    if (flags.verifier === "api" || (!flags.verifier && process.env.E2E_VERIFIER_API_KEY)) {
      if (live.enabled) live.stageStart("verifier", "Calling blind verifier API");
      verifier = await runApiVerifier({ contract, report, probes, outDir });
      if (live.enabled) live.stageEnd("verifier", "done", `${verifier.gaps.length} gap(s)`);
    } else if (flags.verifier && existsSync(resolve(String(flags.verifier)))) {
      verifier = loadVerifierFile(String(flags.verifier)).verifier;
      if (live.enabled) live.stageEnd("verifier", "done", `${verifier?.gaps?.length || 0} gap(s)`);
    } else {
      writeBlindVerifierBundle({ contract, report, probes, outDir });
      if (live.enabled) live.stageEnd("verifier", "running", "Bundle written; awaiting blind review");
    }

    if (verifier?.gaps?.length) {
      const appended = appendVerifierGapsToContract(contract, verifier.gaps);
      if (appended.updated) {
        contract = appended.contract;
        writeFileSync(join(outDir, "contract.json"), `${JSON.stringify(contract, null, 2)}\n`);
      }
    }

    if (live.enabled) live.stageStart("judge", "Running 8-gate adjudication");
    const verdict = adjudicate({ contract, report, probes, verifier });
    writeFileSync(join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(outDir, "verdict.json"), `${JSON.stringify(verdict, null, 2)}\n`);
    const htmlPath = join(outDir, "report.html");
    writeFileSync(htmlPath, renderReportHtml({ report, verdict, contract }));
    if (live.enabled) live.setFinalVerdict(verdict, { hasFinalReport: true });

    printJson({
      verdict: verdict.verdict,
      exitCode: verdict.exitCode,
      coverage: verdict.coverage,
      counts: verdict.counts,
      qualitySignals: verdict.qualitySignals,
      htmlPath,
      ...liveMeta(live),
    });
    process.exit(verdict.exitCode);
  }

  if (cmd === "save") {
    const srcDir = resolve(String(flags.dir || flags.from || positionals[0] || ""));
    if (!srcDir || !flags.dir && !flags.from && !positionals[0]) {
      console.error("Usage: e2e-accept save --dir <runOutDir> [--to <destPath>] [--zip] [--include-segments] [--include-raw]");
      process.exit(2);
    }
    const savedRoot = join(getArtifactsRoot(), flags.zip ? "exports" : "saved");
    const res = saveRunArtifacts({
      dir: srcDir,
      to: flags.to ? String(flags.to) : null,
      zip: Boolean(flags.zip),
      includeSegments: Boolean(flags["include-segments"]),
      includeRawVideo: Boolean(flags["include-raw"]),
      defaultRoot: savedRoot,
    });
    printJson(res);
    process.exit(0);
  }

  if (cmd === "smoke") {
    const outDir = resolve(String(flags.out || mkdtempSync(join(tmpdir(), "e2e-accept-smoke-"))));
    const result = await runSmoke({
      outDir,
      polish: flags["no-polish"] !== true,
      headless: flags.headed !== true,
    });
    printJson(result);
    process.exit(result.exitCode);
  }

  console.log(`@lumenopen/e2e-acceptance v2.3 CLI (e2e-accept)

6-Stage Anti-Slacking E2E Acceptance Pipeline:
  e2e-accept install-skill [--dry-run] [--dir <skills-directory>]
  e2e-accept doctor
  e2e-accept contract   --request "<requirements>" [--cwd <repo>] [--pr <n>] --out <dir>
  e2e-accept plan       --contract <dir>/contract.json [--recon <dir>/recon.json] --out <dir>
  e2e-accept recon      --url <http://127.0.0.1:PORT> --out <dir>
  e2e-accept run        --spec <dir>/scenario.spec.mjs --contract <dir>/contract.json --out <dir> [--polish]
  e2e-accept probe      --spec <dir>/scenario.spec.mjs --out <dir> [--mutations m1,m2] [--only A1,A2] [--base-url <url>]
  e2e-accept verifier   --dir <dir> [--mode bundle|api|validate]
  e2e-accept polish     --dir <dir> [--idle-speed 4] [--zoom 1.35] [--max-zooms 12] [--crf 25] [--format mp4|webm|gif]
  e2e-accept judge      --dir <dir> [--verifier <verifier.json|api|none>] [--prev-report <old.json>]
  e2e-accept report     --dir <dir> [--video <file>]
  e2e-accept progress   [--serve] [--port 0] [--list] [--dir <dir>] [--stale-min 60]
  e2e-accept save       --dir <dir> [--to <path>] [--zip] [--include-segments] [--include-raw]
  e2e-accept verify-all --spec <spec.mjs> --contract <contract.json> --out <dir> [--polish]
  e2e-accept smoke      [--out <dir>]

Options:
  E2E_ACCEPT_ARTIFACTS_DIR  Default durable artifacts root (default: ~/.e2e-acceptance/artifacts)
  --only <A1,A2>          Re-probe only the listed assertion IDs and merge into existing probes.json
  --record-mode <mode>    segmented (default, page.screencast + 10s MP4 chunks) | legacy (context.recordVideo)
  --segment-sec <N>       Segment length in seconds for segmented recording (default: 10)
  --record-fps <N>        Capture FPS for segmented recording (default: 12)
  --no-live / E2E_LIVE=0  Disable default-on live dashboard & run registry writes
  --stale-min <N>         Mark idle running runs as stale after N minutes (default: 60)
  --max-zooms <N>         Cap camera zoom windows in polish (default: 12; prioritizes fail/refuted/negative/error)
  --min-zoom-gap <ms>     Minimum gap between zoom windows in polish (default: 2500)
  --crf <N>               H.264 CRF quality factor in polish (default: 25)

Exit Codes (judge / verify-all):
  0 = PASS (0 failed assertions + all 8 gates satisfied + 100% must coverage proven)
  1 = FAIL (1 or more assertions failed)
  2 = INCONCLUSIVE (uncovered must requirement, unproven/refuted assertion, or verifier gap)
`);
}

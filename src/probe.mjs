/**
 * Negative-Control Falsifiability Engine (`probe`, v2).
 *
 * An assertion that passes only proves it is currently green — not that it tests real behavior.
 * `runProbes` executes the same declarative spec under controlled fault mutations (without recording video)
 * to prove each assertion turns RED when its target behavior breaks:
 *
 *   - m1: Base version / baseline server (`--base-url` or `spec.probeConfig.m1.baseUrl`)
 *   - m2: Network / API route fault injection (HTTP 500 + error response / simulated failure)
 *   - m3: Targeted DOM mutation (hides/empties matched DOM elements; vacuous or typo-locator assertions stay green -> `refuted`)
 *   - m4: Empty dataset seed (`emptySeedBody` + empty JSON collection responses)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { executeSpec } from "./recorder.mjs";

function loadProbeCache(outDir) {
  const p = join(outDir, ".probe-cache.json");
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return {};
  }
}

function saveProbeCache(outDir, cache) {
  const p = join(outDir, ".probe-cache.json");
  writeFileSync(p, `${JSON.stringify(cache, null, 2)}\n`);
}

function collectExpectationsByMutation(spec) {
  const byMut = new Map();
  for (const sc of spec.scenarios || []) {
    for (const st of sc.steps || []) {
      for (const exp of st.expect || []) {
        const m = exp.falsifiableBy;
        if (!m) continue;
        if (!byMut.has(m)) byMut.set(m, []);
        byMut.get(m).push(exp);
      }
    }
  }
  return byMut;
}

function buildM2Pattern(targetExps, spec) {
  if (spec.probeConfig?.m2?.urlPattern) {
    return new RegExp(spec.probeConfig.m2.urlPattern);
  }
  const patterns = [];
  for (const exp of targetExps) {
    if (exp.request?.urlIncludes) {
      patterns.push(exp.request.urlIncludes.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    } else if (exp.request?.url) {
      const u = exp.request.url;
      if (u instanceof RegExp) patterns.push(u.source);
      else if (typeof u === "string") {
        const stripped = u.startsWith("/") && u.lastIndexOf("/") > 0 ? u.slice(1, u.lastIndexOf("/")) : u;
        patterns.push(stripped);
      }
    }
  }
  patterns.push("/api/");
  return new RegExp(patterns.join("|"), "i");
}

export async function runProbes({
  spec,
  specHash = "unhashed",
  contract = null,
  outDir,
  mutations = null,
  onlyAssertionIds = null,
  baseUrl = null,
  noCache = false,
  liveTracker = null,
  headless = true,
}) {
  const onlySet = Array.isArray(onlyAssertionIds) && onlyAssertionIds.length > 0
    ? new Set(onlyAssertionIds.map((s) => String(s).trim()).filter(Boolean))
    : null;
  const byMut = collectExpectationsByMutation(spec);
  const requestedMutations = mutations?.length
    ? mutations
    : [...byMut.keys()].filter((m) => !onlySet || (byMut.get(m) || []).some((t) => onlySet.has(t.id)));

  const probesPath = join(outDir, "probes.json");
  const existingProbes = onlySet && existsSync(probesPath)
    ? (() => {
        try { return JSON.parse(readFileSync(probesPath, "utf8")); } catch { return null; }
      })()
    : null;

  const totalScenarios = (spec.scenarios || []).length;
  const totalMutations = Math.max(1, requestedMutations.length);
  const cache = noCache ? {} : loadProbeCache(outDir);
  const mutationResults = {};

  for (let mIdx = 0; mIdx < requestedMutations.length; mIdx++) {
    const mut = requestedMutations[mIdx];
    const allMutTargets = byMut.get(mut) || [];
    const targets = onlySet ? allMutTargets.filter((t) => onlySet.has(t.id)) : allMutTargets;
    const targetIds = targets.map((t) => t.id);
    const targetSet = new Set(targetIds);
    const seenTargetIds = new Set();
    const tMutStart = Date.now();
    const reportMutProgress = ({ assertion = null, scenarioId = "" } = {}, force = false) => {
      if (!liveTracker?.stageProgress) return;
      if (assertion?.id && targetSet.has(assertion.id)) {
        seenTargetIds.add(assertion.id);
      }
      const frac = targetIds.length > 0 ? seenTargetIds.size / targetIds.length : 1;
      const pct = Math.round(((mIdx + frac) / totalMutations) * 100);
      const elapsedSec = Math.round((Date.now() - tMutStart) / 1000);
      liveTracker.stageProgress("probe", {
        pct,
        message: `${mut} (${mIdx + 1}/${totalMutations}) · ${seenTargetIds.size}/${targetIds.length} targets`,
        currentItem: `${mut} (${mIdx + 1}/${totalMutations})${scenarioId ? ` · ${scenarioId}` : ""} · ${seenTargetIds.size}/${targetIds.length} targets · ${elapsedSec}s`,
        minFlushMs: force ? 0 : 350,
      });
    };

    if (targetIds.length === 0) {
      mutationResults[mut] = {
        mutation: mut,
        status: "skipped",
        reason: `No assertions declare falsifiableBy="${mut}".`,
        targetedAssertions: [],
        falsifiedAssertions: [],
        survivedAssertions: [],
        durationMs: 0,
        scenariosExecuted: 0,
        scenariosTotal: totalScenarios,
      };
      reportMutProgress({}, true);
      continue;
    }
    const resolvedBaseUrl = baseUrl || spec.probeConfig?.m1?.baseUrl || null;
    const cacheKey = onlySet
      ? `${specHash}::${mut}::only=${[...onlySet].sort().join(",")}::${mut === "m1" ? resolvedBaseUrl || "none" : "std"}`
      : `${specHash}::${mut}::${mut === "m1" ? resolvedBaseUrl || "none" : "std"}`;

    if (!noCache && !onlySet && cache[cacheKey]) {
      mutationResults[mut] = { ...cache[cacheKey], cached: true };
      if (liveTracker) liveTracker.recordProbeMutation(mut, mutationResults[mut]);
      reportMutProgress({}, true);
      continue;
    }

    reportMutProgress({}, true);
    if (mut === "m1") {
      if (!resolvedBaseUrl) {
        mutationResults.m1 = {
          mutation: "m1",
          status: "skipped",
          reason: "No --base-url or spec.probeConfig.m1.baseUrl supplied for baseline comparison.",
          targetedAssertions: targetIds,
          falsifiedAssertions: [],
          survivedAssertions: [],
          durationMs: 0,
          scenariosExecuted: 0,
          scenariosTotal: totalScenarios,
        };
        continue;
      }
      const res = await executeSpec({
        spec,
        specHash,
        contract,
        outDir,
        recordVideo: false,
        captureArtifacts: false,
        baseUrlOverride: resolvedBaseUrl,
        stopAfterAssertionIds: targetIds,
        onAssertionChecked: reportMutProgress,
        headless,
      });
      const falsified = [];
      const survived = [];
      for (const id of targetIds) {
        const found = res.report.assertions.find((a) => a.id === id);
        if (found && !found.passed) falsified.push(id);
        else survived.push(id);
      }
      mutationResults.m1 = {
        mutation: "m1",
        status: "executed",
        baseUrl: resolvedBaseUrl,
        targetedAssertions: targetIds,
        falsifiedAssertions: falsified,
        survivedAssertions: survived,
        durationMs: Date.now() - tMutStart,
        scenariosExecuted: res.report.scenarios.length,
        scenariosTotal: totalScenarios,
      };
      cache[cacheKey] = mutationResults.m1;
      if (liveTracker) liveTracker.recordProbeMutation("m1", mutationResults.m1);
      continue;
    }

    if (mut === "m2") {
      const urlRegex = buildM2Pattern(targets, spec);
      const hasIntegrityTargets = targets.some((t) => t.kind === "integrity");
      const res = await executeSpec({
        spec,
        specHash,
        contract,
        outDir,
        recordVideo: false,
        captureArtifacts: false,
        stopAfterAssertionIds: targetIds,
        onAssertionChecked: reportMutProgress,
        headless,
        contextSetup: async ({ context }) => {
          if (hasIntegrityTargets) {
            await context.addInitScript(() => {
              window.addEventListener("DOMContentLoaded", () => {
                console.error("[e2e-probe:m2] Injected fault to verify integrity assertion sensitivity");
              });
            });
          }
          await context.route(urlRegex, async (route) => {
            const req = route.request();
            // Do not block top-level HTML document navigation
            if (req.resourceType() === "document") {
              await route.continue();
              return;
            }
            await route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ error: "Injected probe m2 HTTP 500 fault" }),
            });
          });
        },
      });
      const falsified = [];
      const survived = [];
      for (const id of targetIds) {
        const found = res.report.assertions.find((a) => a.id === id);
        if (found && !found.passed) falsified.push(id);
        else survived.push(id);
      }
      mutationResults.m2 = {
        mutation: "m2",
        status: "executed",
        urlPattern: urlRegex.source,
        targetedAssertions: targetIds,
        falsifiedAssertions: falsified,
        survivedAssertions: survived,
        durationMs: Date.now() - tMutStart,
        scenariosExecuted: res.report.scenarios.length,
        scenariosTotal: totalScenarios,
      };
      cache[cacheKey] = mutationResults.m2;
      if (liveTracker) liveTracker.recordProbeMutation("m2", mutationResults.m2);
      continue;
    }

    if (mut === "m3") {
      const targetIdSet = new Set(targetIds);
      const res = await executeSpec({
        spec,
        specHash,
        contract,
        outDir,
        recordVideo: false,
        captureArtifacts: false,
        stopAfterAssertionIds: targetIds,
        onAssertionChecked: reportMutProgress,
        headless,
        beforeExpectHook: async ({ page, exp, resolveLocator }) => {
          if (!targetIdSet.has(exp.id)) return;
          if (exp.kind === "privacy" && exp.matcher === "secretAbsent") {
            await page.evaluate(() => {
              const leak = document.createElement("span");
              leak.id = "__probe_m3_secret_canary__";
              leak.textContent = "sk-probeM3CanarySecretToken1234567890";
              document.body.appendChild(leak);
            });
            return;
          }
          if (exp.matcher === "noOverflowX") {
            await page.evaluate(() => {
              const bar = document.createElement("div");
              bar.style.cssText = "position:absolute;left:0;top:0;width:9999px;height:4px;";
              document.body.appendChild(bar);
            });
            return;
          }
          if (!exp.locator) return;
          const loc = resolveLocator(page, exp.locator);
          const count = await loc.count();
          if (count === 0) {
            // Vacuous locator (e.g. typo selector with `hidden` matcher) — nothing exists to mutate!
            return;
          }
          if (exp.matcher === "hidden") {
            // Force a genuinely present hidden element to become visible; if assertion turns red -> proven!
            await loc.first().evaluate((el) => {
              el.hidden = false;
              el.style.setProperty("display", "block", "important");
              el.style.setProperty("visibility", "visible", "important");
              el.style.setProperty("opacity", "1", "important");
              if (!el.textContent) el.textContent = "__probe_m3_unhidden__";
            });
          } else {
            await loc.first().evaluate((el) => {
              el.setAttribute("aria-label", "");
              el.removeAttribute("title");
              el.removeAttribute("placeholder");
              el.setAttribute("class", "__probe_m3_stripped__");
              if ("value" in el) {
                el.value = "__probe_m3_corrupted__";
              }
              el.textContent = "";
              el.style.setProperty("display", "none", "important");
            });
          }
        },
      });
      const falsified = [];
      const survived = [];
      for (const id of targetIds) {
        const found = res.report.assertions.find((a) => a.id === id);
        if (found && !found.passed) falsified.push(id);
        else survived.push(id);
      }
      mutationResults.m3 = {
        mutation: "m3",
        status: "executed",
        targetedAssertions: targetIds,
        falsifiedAssertions: falsified,
        survivedAssertions: survived,
        durationMs: Date.now() - tMutStart,
        scenariosExecuted: res.report.scenarios.length,
        scenariosTotal: totalScenarios,
      };
      cache[cacheKey] = mutationResults.m3;
      if (liveTracker) liveTracker.recordProbeMutation("m3", mutationResults.m3);
      continue;
    }

    if (mut === "m4") {
      const apiRegex = spec.probeConfig?.m4?.urlPattern
        ? new RegExp(spec.probeConfig.m4.urlPattern)
        : /\/api\//i;
      const res = await executeSpec({
        spec,
        specHash,
        contract,
        outDir,
        recordVideo: false,
        captureArtifacts: false,
        stopAfterAssertionIds: targetIds,
        onAssertionChecked: reportMutProgress,
        seedMode: "empty",
        headless,
        contextSetup: async ({ context }) => {
          await context.route(apiRegex, async (route) => {
            const req = route.request();
            if (req.method().toUpperCase() !== "GET" || req.resourceType() === "document") {
              await route.continue();
              return;
            }
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ items: [], data: [], runs: [], list: [], total: 0 }),
            });
          });
        },
      });
      const falsified = [];
      const survived = [];
      for (const id of targetIds) {
        const found = res.report.assertions.find((a) => a.id === id);
        if (found && !found.passed) falsified.push(id);
        else survived.push(id);
      }
      mutationResults.m4 = {
        mutation: "m4",
        status: "executed",
        targetedAssertions: targetIds,
        falsifiedAssertions: falsified,
        survivedAssertions: survived,
        durationMs: Date.now() - tMutStart,
        scenariosExecuted: res.report.scenarios.length,
        scenariosTotal: totalScenarios,
      };
      cache[cacheKey] = mutationResults.m4;
      if (liveTracker) liveTracker.recordProbeMutation("m4", mutationResults.m4);
    }
  }

  if (!noCache) {
    saveProbeCache(outDir, cache);
  }

  // Compute per-assertion falsifiability status (`declared` -> `proven` | `refuted`)
  // When running in `--only` mode, merge cleanly into the existing probes.json so untouched assertions stay intact.
  const assertionStatus = existingProbes?.assertions ? structuredClone(existingProbes.assertions) : {};
  const mergedMutations = existingProbes?.mutations ? structuredClone(existingProbes.mutations) : {};

  if (onlySet) {
    for (const id of onlySet) {
      delete assertionStatus[id];
    }
  }

  for (const [mut, info] of Object.entries(mutationResults)) {
    if (onlySet && mergedMutations[mut]?.status === "executed") {
      const prevInfo = mergedMutations[mut];
      const keep = (arr = []) => arr.filter((id) => !onlySet.has(id));
      mergedMutations[mut] = {
        ...prevInfo,
        targetedAssertions: [...new Set([...keep(prevInfo.targetedAssertions), ...(info.targetedAssertions || [])])],
        falsifiedAssertions: [...new Set([...keep(prevInfo.falsifiedAssertions), ...(info.falsifiedAssertions || [])])],
        survivedAssertions: [...new Set([...keep(prevInfo.survivedAssertions), ...(info.survivedAssertions || [])])],
        lastOnlyRun: {
          onlyAssertionIds: [...onlySet],
          durationMs: info.durationMs,
          scenariosExecuted: info.scenariosExecuted,
          scenariosTotal: info.scenariosTotal,
        },
      };
    } else {
      mergedMutations[mut] = info;
    }

    if (info.status !== "executed") {
      for (const id of info.targetedAssertions || []) {
        assertionStatus[id] = {
          falsifiability: "declared",
          falsifiedBy: [],
          note: info.reason || `Mutation ${mut} was skipped`,
        };
      }
      continue;
    }
    for (const id of info.falsifiedAssertions || []) {
      const prev = assertionStatus[id]?.falsifiedBy || [];
      assertionStatus[id] = {
        falsifiability: "proven",
        falsifiedBy: [...new Set([...prev, mut])],
      };
    }
    for (const id of info.survivedAssertions || []) {
      if (assertionStatus[id]?.falsifiability === "proven") continue;
      assertionStatus[id] = {
        falsifiability: "refuted",
        falsifiedBy: [],
        refutedUnder: mut,
        suggestion:
          "Assertion stayed green even when target behavior was mutated. Tighten locator, check real backend value instead of static copy, or pick a matching mutation.",
      };
    }
  }

  const probesReport = {
    version: 2,
    probedAt: new Date().toISOString(),
    specId: spec.id,
    specHash,
    ...(onlySet ? { lastOnlyAssertionIds: [...onlySet] } : {}),
    mutations: mergedMutations,
    assertions: assertionStatus,
    summary: {
      proven: Object.values(assertionStatus).filter((a) => a.falsifiability === "proven").length,
      refuted: Object.values(assertionStatus).filter((a) => a.falsifiability === "refuted").length,
      declared: Object.values(assertionStatus).filter((a) => a.falsifiability === "declared").length,
    },
  };

  writeFileSync(probesPath, `${JSON.stringify(probesReport, null, 2)}\n`);

  // Backfill report.json if present in outDir
  const reportPath = join(outDir, "report.json");
  if (existsSync(reportPath)) {
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    applyProbesToReport(report, probesReport);
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  }

  return { probes: probesReport, probesPath };
}

export function applyProbesToReport(report, probes) {
  if (!report || !probes?.assertions) return report;
  const updateList = (list = []) => {
    for (const a of list) {
      const st = probes.assertions[a.id];
      if (st) {
        a.falsifiability = st.falsifiability;
        a.falsifiedBy = st.falsifiedBy || [];
        if (st.suggestion) a.falsifiabilityNote = st.suggestion;
      }
    }
  };
  updateList(report.assertions);
  for (const sc of report.scenarios || []) {
    updateList(sc.assertions);
    for (const step of sc.steps || []) {
      updateList(step.assertions);
    }
  }
  return report;
}

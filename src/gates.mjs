/**
 * Deterministic 8-Gate Adjudication Engine (`gates.mjs`, v2).
 *
 * Separates execution from judgment: models only submit evidence; this pure rule engine
 * computes `PASS` (exit 0), `FAIL` (exit 1), or `INCONCLUSIVE` (exit 2), along with
 * the requirement × dimension coverage matrix, top reviewer action items, and multi-run history diff.
 */
import { DIMENSION_POLICIES, validateContract } from "./contract.mjs";
import { applyProbesToReport } from "./probe.mjs";

function inferAssertionDimensions(assertion) {
  const dims = new Set();
  if (assertion.dimension) dims.add(assertion.dimension);
  switch (assertion.kind) {
    case "integrity":
      dims.add("integrity");
      break;
    case "state":
      dims.add("persistence");
      break;
    case "privacy":
      dims.add("privacy");
      break;
    case "a11y":
      dims.add("a11y");
      break;
    case "dom":
    case "net":
      if (!assertion.dimension) dims.add("happy");
      break;
    default:
      break;
  }
  return [...dims];
}

function normalizeAssertions(report) {
  if (Array.isArray(report?.assertions) && report.assertions.length > 0) {
    return report.assertions;
  }
  // Support legacy v1 `steps[].assertions[]` reports by normalizing them (they will fail G2/G3 as intended!)
  const out = [];
  let idx = 1;
  for (const st of report?.steps || report?.scenarios || []) {
    for (const a of st.assertions || []) {
      out.push({
        id: a.id || `LEGACY_${idx++}`,
        scenarioId: st.id || `S${idx}`,
        covers: a.covers || [],
        dimension: a.dimension || null,
        kind: a.kind || "legacy",
        fact: a.fact || "",
        passed: Boolean(a.passed),
        actual: a.actual,
        screenshot: a.screenshot || null,
        synthetic: Boolean(a.synthetic),
        flaky: Boolean(a.flaky),
        falsifiability: a.falsifiability || "not-declared",
      });
    }
  }
  return out;
}

export function computeHistoryDiff(currentReport, previousReports = []) {
  const sameContract = previousReports.filter(
    (r) => r && currentReport?.contractHash && r.contractHash === currentReport.contractHash,
  );
  if (sameContract.length === 0) return null;

  const prev = sameContract.at(-1);
  const prevMap = new Map(normalizeAssertions(prev).map((a) => [a.id, a]));
  const currList = normalizeAssertions(currentReport);
  const currIds = new Set(currList.map((a) => a.id));

  const transitions = [];
  for (const curr of currList) {
    const old = prevMap.get(curr.id);
    if (!old) {
      transitions.push({ id: curr.id, fact: curr.fact, change: "added", nowPassed: curr.passed });
    } else if (!old.passed && curr.passed) {
      transitions.push({ id: curr.id, fact: curr.fact, change: "red_to_green", nowPassed: true });
    } else if (old.passed && !curr.passed) {
      transitions.push({ id: curr.id, fact: curr.fact, change: "green_to_red", nowPassed: false });
    } else {
      transitions.push({
        id: curr.id,
        fact: curr.fact,
        change: curr.passed ? "still_green" : "still_red",
        nowPassed: curr.passed,
      });
    }
  }
  for (const [oldId, old] of prevMap.entries()) {
    if (!currIds.has(oldId)) {
      transitions.push({ id: oldId, fact: old.fact, change: "removed", nowPassed: null });
    }
  }

  return {
    previousCreatedAt: prev.createdAt || null,
    totalRunsCompared: sameContract.length + 1,
    summary: {
      redToGreen: transitions.filter((t) => t.change === "red_to_green").length,
      greenToRed: transitions.filter((t) => t.change === "green_to_red").length,
      added: transitions.filter((t) => t.change === "added").length,
      removed: transitions.filter((t) => t.change === "removed").length,
    },
    transitions,
  };
}

export function adjudicate({
  contract,
  report,
  probes = null,
  verifier = null,
  previousReports = [],
  profile = "full",
}) {
  if (probes && report) {
    applyProbesToReport(report, probes);
  }

  const assertions = normalizeAssertions(report);
  const scenarios = report?.scenarios || report?.steps || [];
  const gates = {};

  // --- G0: Frozen Valid Contract ---
  const contractValidation = validateContract(contract);
  const hashMatches = Boolean(
    contract?.hash &&
      (!report?.contractHash || report.contractHash === contract.hash) &&
      !contract.contractChanged,
  );
  gates.G0_contract_frozen = {
    passed: contractValidation.valid && hashMatches,
    details: !contractValidation.valid
      ? contractValidation.errors
      : !hashMatches
        ? [
            contract.contractChanged
              ? `Contract changed after verifier appended must gap(s) (previous=${contract.previousHash}, current=${contract.hash}).`
              : `Report contractHash (${report?.contractHash}) does not match frozen contract.hash (${contract?.hash}).`,
          ]
        : [],
  };

  // --- G2: Mandatory Concrete Evidence & Zero Vacuous Scenarios ---
  const evidenceViolations = [];
  if (assertions.length === 0) {
    evidenceViolations.push("Zero assertions were executed across the entire run.");
  }
  for (const sc of scenarios) {
    const scAsserts = sc.assertions || [];
    if (sc.inconclusive || scAsserts.length === 0) {
      evidenceViolations.push(`Scenario "${sc.id || sc.title}" executed zero assertions (inconclusive).`);
    }
  }
  const validEvidenceIds = new Set();
  for (const a of assertions) {
    const issues = [];
    if (a.kind === "legacy") {
      issues.push("legacy self-certified boolean assertion");
    }
    if (a.actual === undefined) {
      issues.push("missing observed `actual` value");
    }
    if (!a.screenshot) {
      issues.push("missing automatic assertion screenshot");
    }
    if (issues.length > 0) {
      evidenceViolations.push(`Assertion "${a.id}": ${issues.join(", ")}.`);
    } else {
      validEvidenceIds.add(a.id);
    }
  }
  gates.G2_evidence_required = {
    passed: evidenceViolations.length === 0,
    details: evidenceViolations,
  };

  // --- G7: No Silent Retries / Flaky Clean Pass ---
  const flakyAssertions = assertions.filter((a) => a.flaky).map((a) => a.id);
  gates.G7_no_flaky_pass = {
    passed: flakyAssertions.length === 0,
    details: flakyAssertions.length
      ? [`Assertions passed only after retry (marked flaky): ${flakyAssertions.join(", ")}.`]
      : [],
  };

  // --- G3: Falsifiability Proven ---
  const refutedAssertions = assertions.filter((a) => a.falsifiability === "refuted");
  const unprovenAssertions = assertions.filter(
    (a) => !a.synthetic && a.falsifiability !== "proven" && a.falsifiability !== "refuted",
  );
  const g3Details = [];
  if (!probes) {
    g3Details.push(
      profile === "quick"
        ? "Probe stage skipped under --profile quick; falsifiability remains unproven (verdict capped at INCONCLUSIVE)."
        : "Probe stage (`e2e-accept probe`) has not been executed; 0 assertions are falsifiability-proven.",
    );
  }
  if (refutedAssertions.length > 0) {
    g3Details.push(
      `Refuted (vacuous) assertions stayed green under mutation: ${refutedAssertions.map((a) => a.id).join(", ")}.`,
    );
  }
  if (unprovenAssertions.length > 0) {
    g3Details.push(
      `Unproven assertions (not yet falsified by probe): ${unprovenAssertions.map((a) => a.id).join(", ")}.`,
    );
  }
  gates.G3_falsifiability_proven = {
    passed: Boolean(probes) && refutedAssertions.length === 0 && unprovenAssertions.length === 0,
    details: g3Details,
  };

  // --- G1: Must Requirement Coverage (Only non-synthetic, non-flaky, valid-evidence, proven passing assertions count!) ---
  const requirements = contract?.requirements || [];
  const mustReqs = requirements.filter((r) => r.priority === "must");
  const coveredMustIds = [];
  const uncoveredMustIds = [];
  const executionCoveredMustIds = []; // Passing + valid evidence, even if probe not yet run

  for (const req of mustReqs) {
    const matchingValid = assertions.filter(
      (a) =>
        a.passed &&
        !a.synthetic &&
        !a.flaky &&
        validEvidenceIds.has(a.id) &&
        Array.isArray(a.covers) &&
        a.covers.includes(req.id),
    );
    const reqDims = Array.isArray(req.dimensions) && req.dimensions.length ? req.dimensions : ["happy"];
    const allReqDimsExecuted = reqDims.every((dim) =>
      matchingValid.some((a) => inferAssertionDimensions(a).includes(dim)),
    );
    if (matchingValid.length > 0 && allReqDimsExecuted) {
      executionCoveredMustIds.push(req.id);
    }
    const matchingProven = matchingValid.filter((a) => a.falsifiability === "proven");
    const allReqDimsProven = reqDims.every((dim) =>
      matchingProven.some((a) => inferAssertionDimensions(a).includes(dim)),
    );
    const hasRefutedOnReq = assertions.some(
      (a) => Array.isArray(a.covers) && a.covers.includes(req.id) && a.falsifiability === "refuted",
    );
    if (matchingProven.length > 0 && allReqDimsProven && !hasRefutedOnReq) {
      coveredMustIds.push(req.id);
    } else {
      uncoveredMustIds.push(req.id);
    }
  }

  gates.G1_must_coverage = {
    passed: mustReqs.length > 0 && uncoveredMustIds.length === 0,
    details:
      mustReqs.length === 0
        ? ["Contract defines 0 must requirements."]
        : uncoveredMustIds.map((id) => {
            const hasUnproven = executionCoveredMustIds.includes(id);
            return hasUnproven
              ? `Must requirement ${id} has passing assertion(s), but none are falsifiability-proven yet.`
              : `Must requirement ${id} has zero passing, non-synthetic evidence-backed assertions.`;
          }),
  };

  // --- G4: Dimension Policy Baseline & Coverage Matrix ---
  const activeDims = new Set(contract?.requiredGlobalDimensions || ["integrity"]);
  for (const r of requirements) {
    for (const d of r.dimensions || []) activeDims.add(d);
  }
  const dimensionColumns = [...activeDims];
  const matrix = [];
  const missingDimensions = [];

  for (const req of requirements) {
    const cells = {};
    for (const dim of dimensionColumns) {
      const requiredForReq = (req.dimensions || []).includes(dim);
      const matching = assertions.filter(
        (a) =>
          Array.isArray(a.covers) &&
          a.covers.includes(req.id) &&
          inferAssertionDimensions(a).includes(dim),
      );
      let status = "not_applicable";
      if (matching.length > 0) {
        if (matching.some((a) => !a.passed)) status = "failed";
        else if (matching.some((a) => a.falsifiability === "refuted")) status = "refuted";
        else if (matching.some((a) => a.passed && !a.synthetic && a.falsifiability === "proven"))
          status = "proven";
        else if (matching.some((a) => a.passed)) status = "passed_unproven";
      } else if (requiredForReq) {
        status = "missing";
        if (req.priority === "must") {
          missingDimensions.push({
            requirementId: req.id,
            dimension: dim,
            whyRequired: DIMENSION_POLICIES[dim]?.whenRequired || "Declared on requirement",
            howToProve: DIMENSION_POLICIES[dim]?.proof || "Add an assertion for this dimension",
          });
        }
      }
      cells[dim] = {
        required: requiredForReq,
        status,
        assertionIds: matching.map((a) => a.id),
      };
    }
    matrix.push({
      requirementId: req.id,
      text: req.text,
      priority: req.priority,
      source: req.source,
      cells,
    });
  }

  // Global mandatory dimensions (e.g. `integrity`)
  for (const gDim of contract?.requiredGlobalDimensions || ["integrity"]) {
    const globalMatches = assertions.filter(
      (a) => a.passed && !a.synthetic && inferAssertionDimensions(a).includes(gDim),
    );
    const runtimeErrors =
      gDim === "integrity"
        ? (report?.integritySummary?.consoleErrors || 0) +
          (report?.integritySummary?.pageErrors || 0) +
          (report?.integritySummary?.failedRequests || 0)
        : 0;
    if (globalMatches.length === 0) {
      missingDimensions.push({
        requirementId: "GLOBAL",
        dimension: gDim,
        whyRequired: DIMENSION_POLICIES[gDim]?.whenRequired || "Global mandatory dimension",
        howToProve: DIMENSION_POLICIES[gDim]?.proof || "Include an integrity assertion",
      });
    } else if (runtimeErrors > 0) {
      missingDimensions.push({
        requirementId: "GLOBAL",
        dimension: "integrity",
        whyRequired: "Runtime emitted unexpected console/page/network errors",
        howToProve: `Fix ${runtimeErrors} recorded runtime error(s) in console.jsonl`,
      });
    }
  }

  gates.G4_dimension_baseline = {
    passed: missingDimensions.length === 0,
    details: missingDimensions.map(
      (m) => `${m.requirementId} missing dimension "${m.dimension}" (${m.howToProve})`,
    ),
  };

  // --- G5: Independent Blind Verifier ---
  const mustIdSet = new Set(mustReqs.map((r) => r.id));
  const verifierRan = Boolean(verifier && verifier.status === "completed");
  const activeMustGaps = (verifier?.gaps || []).filter(
    (g) => g && !g.dismissed && mustIdSet.has(g.requirementId),
  );
  const vacuousSuspicious = (verifier?.suspicious || []).filter((s) => s && s.vacuous);
  const g5Details = [];
  if (!verifierRan) {
    g5Details.push(
      verifier?.reason ||
        "Independent blind verifier has not completed (`e2e-accept verifier`); verdict capped at INCONCLUSIVE.",
    );
  }
  for (const g of activeMustGaps) {
    g5Details.push(
      `Verifier gap on ${g.requirementId} (${g.dimension || "general"}): ${g.why}`,
    );
  }
  for (const s of vacuousSuspicious) {
    g5Details.push(`Verifier flagged assertion ${s.assertionId} as vacuous: ${s.reason}`);
  }
  gates.G5_independent_verifier = {
    passed: verifierRan && activeMustGaps.length === 0 && vacuousSuspicious.length === 0,
    details: g5Details,
  };

  // --- G6: Structured Unverified Scope ---
  const rawUnverified = Array.isArray(report?.unverified) ? report.unverified : [];
  const g6Details = [];
  const unverifiedIds = new Set();
  for (let i = 0; i < rawUnverified.length; i++) {
    const item = rawUnverified[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      g6Details.push(
        `unverified[${i}] must be a structured object \`{ requirementId | nonGoalId, reason }\`, got free-form string.`,
      );
    } else {
      const refId = item.requirementId || item.nonGoalId;
      if (!refId || !item.reason) {
        g6Details.push(`unverified[${i}] must specify both \`requirementId\` (or \`nonGoalId\`) and \`reason\`.`);
      } else {
        unverifiedIds.add(refId);
      }
    }
  }
  // Every must requirement without any execution coverage must be explicitly listed in unverified
  for (const req of mustReqs) {
    if (!executionCoveredMustIds.includes(req.id) && !unverifiedIds.has(req.id)) {
      g6Details.push(
        `Uncovered must requirement ${req.id} was omitted from \`unverified\` (silent scope reduction is forbidden).`,
      );
    }
  }
  gates.G6_structured_unverified = {
    passed: g6Details.length === 0,
    details: g6Details,
  };

  // --- Final Verdict & G8 Exit Code (100% deterministic) ---
  const hardFailures = assertions.filter((a) => !a.flaky && !a.passed);
  const scenarioHardFail = scenarios.some((s) => s.status === "fail");
  const allGatesPassed = Object.values(gates).every((g) => g.passed);

  let verdict = "PASS";
  let exitCode = 0;
  if (hardFailures.length > 0 || scenarioHardFail) {
    verdict = "FAIL";
    exitCode = 1;
  } else if (!allGatesPassed) {
    verdict = "INCONCLUSIVE";
    exitCode = 2;
  }

  gates.G8_exit_code = {
    passed: exitCode === 0,
    exitCode,
    details: [`Verdict=${verdict} -> exit(${exitCode})`],
  };

  // Top 3 "What Reviewer Still Needs to Inspect" banners
  const reviewerNeedsToSee = [];
  if (hardFailures.length > 0) {
    reviewerNeedsToSee.push({
      category: "failing_assertions",
      severity: "danger",
      text: `${hardFailures.length} assertion(s) failed: ${hardFailures.map((a) => `${a.id} (${a.fact})`).slice(0, 3).join("; ")}`,
    });
  }
  if (uncoveredMustIds.length > 0) {
    reviewerNeedsToSee.push({
      category: "uncovered_must",
      severity: "warning",
      text: `${uncoveredMustIds.length} must requirement(s) lack proven coverage: ${uncoveredMustIds.join(", ")}`,
    });
  }
  if (refutedAssertions.length > 0 || unprovenAssertions.length > 0) {
    const parts = [];
    if (refutedAssertions.length)
      parts.push(`${refutedAssertions.length} refuted (${refutedAssertions.map((a) => a.id).join(", ")})`);
    if (unprovenAssertions.length)
      parts.push(`${unprovenAssertions.length} unproven (${unprovenAssertions.map((a) => a.id).join(", ")})`);
    reviewerNeedsToSee.push({
      category: "falsifiability",
      severity: refutedAssertions.length ? "danger" : "warning",
      text: `Falsifiability check: ${parts.join(" · ")}`,
    });
  }
  if (missingDimensions.length > 0 && reviewerNeedsToSee.length < 3) {
    reviewerNeedsToSee.push({
      category: "missing_dimensions",
      severity: "warning",
      text: `${missingDimensions.length} required test dimension(s) missing: ${missingDimensions.slice(0, 3).map((m) => `${m.requirementId}:${m.dimension}`).join(", ")}`,
    });
  }
  if ((!verifierRan || activeMustGaps.length > 0 || rawUnverified.length > 0) && reviewerNeedsToSee.length < 3) {
    const items = [];
    if (!verifierRan) items.push("blind verifier not run");
    if (activeMustGaps.length) items.push(`${activeMustGaps.length} verifier gap(s)`);
    if (rawUnverified.length) items.push(`${rawUnverified.length} unverified item(s)`);
    reviewerNeedsToSee.push({
      category: "review_and_unverified",
      severity: "info",
      text: `Remaining scope & review: ${items.join(" · ")}`,
    });
  }

  const totalMust = mustReqs.length;
  const coveredMust = coveredMustIds.length;
  const ratio = totalMust > 0 ? Math.round((coveredMust / totalMust) * 1000) / 1000 : 0;

  // --- Anti-blind-spot quality signals (surfaced in verdict, blind verifier & live UI) ---
  const domAsserts = assertions.filter((a) => a.kind === "dom");
  const textIncludesCount = domAsserts.filter((a) => a.matcher === "textIncludes").length;
  const textIncludesRatio = domAsserts.length > 0 ? Math.round((textIncludesCount / domAsserts.length) * 1000) / 1000 : 0;
  const nonHappyCount = assertions.filter((a) => {
    const dims = inferAssertionDimensions(a);
    return dims.some((d) => d !== "happy" && d !== "integrity");
  }).length;
  const nonHappyRatio = assertions.length > 0 ? Math.round((nonHappyCount / assertions.length) * 1000) / 1000 : 0;
  const provenList = assertions.filter((a) => a.falsifiability === "proven");
  const m3OnlyCount = provenList.filter(
    (a) => Array.isArray(a.falsifiedBy) && a.falsifiedBy.length === 1 && a.falsifiedBy[0] === "m3",
  ).length;
  const m3DominanceRatio = provenList.length > 0 ? Math.round((m3OnlyCount / provenList.length) * 1000) / 1000 : 0;
  const signalWarnings = [];
  if (domAsserts.length >= 6 && textIncludesRatio > 0.45) {
    signalWarnings.push(
      `High textIncludes ratio (${Math.round(textIncludesRatio * 100)}% of DOM assertions). Prefer stronger exact/value/ref/net/state checks where possible.`,
    );
  }
  if (mustReqs.length >= 3 && assertions.length >= 6 && nonHappyRatio < 0.15) {
    signalWarnings.push(
      `Low non-happy assertion ratio (${Math.round(nonHappyRatio * 100)}%). Add negative, empty, boundary, error, concurrency, or persistence checks.`,
    );
  }
  if (contract?.subject?.baseCommit && provenList.length >= 6 && m3DominanceRatio > 0.85) {
    signalWarnings.push(
      `m3 DOM mutation accounts for ${Math.round(m3DominanceRatio * 100)}% of proven assertions despite baseCommit=${contract.subject.baseCommit}. Consider verifying new behavior with m1 baseline probes.`,
    );
  }
  const qualitySignals = {
    textIncludesCount,
    textIncludesRatio,
    nonHappyCount,
    nonHappyRatio,
    m3OnlyCount,
    m3DominanceRatio,
    warnings: signalWarnings,
  };

  return {
    version: 2,
    adjudicatedAt: new Date().toISOString(),
    profile,
    verdict,
    exitCode,
    contractId: contract?.id || null,
    contractHash: contract?.hash || null,
    coverage: {
      coveredMust,
      executionCoveredMust: executionCoveredMustIds.length,
      totalMust,
      ratio,
      percent: Math.round(ratio * 100),
      coveredMustIds,
      uncoveredMustIds,
      missingDimensions,
    },
    counts: {
      totalAssertions: assertions.length,
      passed: assertions.filter((a) => a.passed).length,
      failed: hardFailures.length,
      flaky: flakyAssertions.length,
      synthetic: assertions.filter((a) => a.synthetic).length,
      proven: assertions.filter((a) => a.falsifiability === "proven").length,
      refuted: refutedAssertions.length,
      unproven: unprovenAssertions.length,
    },
    qualitySignals,
    reviewerNeedsToSee: reviewerNeedsToSee.slice(0, 3),
    gates,
    matrix,
    verifier: verifier || { status: "not_run" },
    history: computeHistoryDiff(report, previousReports),
  };
}

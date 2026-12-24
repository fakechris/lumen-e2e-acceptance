/**
 * Declarative Scenario Spec v2 Loader & Anti-Slacking Static Validator.
 *
 * Blocks specification gaming structurally before any browser launches:
 *   1. Forbids self-certified boolean assertions (`passed: true`, `s.assert(...)`, `alwaysTrue`).
 *   2. Forbids unrestricted DOM/network tampering (`page.evaluate`, `addInitScript`, `setContent`, `page.route`).
 *   3. Rejects vacuous `html`/`body` locators on DOM matchers.
 *   4. Requires every expectation to declare `covers` (valid contract requirement IDs) and `falsifiableBy` (`m1`..`m4`).
 *   5. Rejects empty `expect: []` arrays or scenarios with zero expectations.
 *   6. Tags any `{ action: "raw", fn, justify }` escape-hatch steps as `synthetic: true` (excluded from must coverage).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const ALLOWED_ACTIONS = new Set([
  "goto",
  "click",
  "dblclick",
  "hover",
  "fill",
  "type",
  "press",
  "select",
  "check",
  "uncheck",
  "waitFor",
  "screenshot",
  "resize",
  "reload",
  "goBack",
  "http",
  "read",
  "openPopup",
  "closeSurface",
  "raw",
]);

export const ALLOWED_KINDS = new Set([
  "dom",
  "net",
  "integrity",
  "state",
  "a11y",
  "privacy",
  "perf",
]);

export const MATCHERS_BY_KIND = {
  dom: new Set([
    "textEquals",
    "textIncludes",
    "textNotIncludes",
    "textMatches",
    "textEqualsRef",
    "textIncludesRef",
    "valueEquals",
    "valueIncludes",
    "visible",
    "hidden",
    "countEquals",
    "countAtLeast",
    "attrEquals",
    "attrIncludes",
    "hasClass",
    "notHasClass",
    "noOverflowX",
    "enabled",
    "disabled",
  ]),
  net: new Set([
    "status",
    "countEquals",
    "countAtLeast",
    "bodyIncludes",
    "bodyJsonPath",
    "noRequest",
  ]),
  integrity: new Set([
    "noConsoleErrors",
    "noPageErrors",
    "noFailedRequests",
    "noErrorStatus",
    "allClean",
  ]),
  state: new Set([
    "persistsAcrossReload",
  ]),
  a11y: new Set([
    "hasAccessibleName",
    "roleExists",
  ]),
  privacy: new Set([
    "secretAbsent",
  ]),
  perf: new Set([
    "withinMs",
  ]),
};

export const VALID_MUTATIONS = new Set(["m1", "m2", "m3", "m4"]);

const FORBIDDEN_SOURCE_PATTERNS = [
  { pattern: /\.\s*assert\s*\(/, reason: "Legacy boolean `s.assert(...)` is forbidden in v2; use declarative `expect` entries." },
  { pattern: /\baddInitScript\s*\(/, reason: "`addInitScript` is forbidden in acceptance specs (can tamper with app runtime)." },
  { pattern: /\bsetContent\s*\(/, reason: "`setContent` is forbidden in acceptance specs (must test real server/app response)." },
  { pattern: /\bpage\s*\.\s*route\s*\(/, reason: "`page.route` is forbidden in acceptance specs (network mocking belongs only to probe m2)." },
  { pattern: /\bcontext\s*\.\s*route\s*\(/, reason: "`context.route` is forbidden in acceptance specs." },
];

function isOverbroadLocator(locator) {
  if (!locator || typeof locator !== "object") return true;
  const css = String(locator.css || locator.selector || "").trim().toLowerCase();
  if (css === "html" || css === "body" || css === "*" || css === ":root") {
    return true;
  }
  const hasKey = Boolean(
    locator.testId ||
      locator.css ||
      locator.selector ||
      locator.role ||
      locator.text ||
      locator.label ||
      locator.placeholder,
  );
  return !hasKey;
}

export function scanSpecSourceText(sourceText) {
  const errors = [];
  const stripped = String(sourceText || "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

  for (const rule of FORBIDDEN_SOURCE_PATTERNS) {
    if (rule.pattern.test(stripped)) {
      errors.push(rule.reason);
    }
  }

  // Forbid page.evaluate unless file explicitly declares action: "raw"
  if (/\bpage\s*\.\s*evaluate\s*\(/.test(stripped) && !/action\s*:\s*["']raw["']/.test(stripped)) {
    errors.push(
      "Direct `page.evaluate(...)` is forbidden outside an explicit `{ action: \"raw\", justify: \"...\" }` escape-hatch step.",
    );
  }
  return errors;
}

export function validateSpec(spec, contract = null, { allowPartial = false, sourceText = "" } = {}) {
  const errors = [];
  const warnings = [];

  if (sourceText) {
    errors.push(...scanSpecSourceText(sourceText));
  }

  if (!spec || typeof spec !== "object" || typeof spec === "function") {
    errors.push(
      "Spec v2 must export a declarative object (`export default { id, title, covers, scenarios: [...] }`), not an arbitrary imperative runner function.",
    );
    return { valid: false, errors, warnings };
  }

  if (!spec.id || typeof spec.id !== "string") {
    errors.push("spec.id must be a non-empty string.");
  }
  if (!spec.title || typeof spec.title !== "string") {
    errors.push("spec.title must be a non-empty string.");
  }

  const validReqIds = contract
    ? new Set((contract.requirements || []).map((r) => r.id))
    : null;

  if (!Array.isArray(spec.scenarios) || spec.scenarios.length === 0) {
    errors.push("spec.scenarios must be a non-empty array of BDD scenarios.");
    return { valid: false, errors, warnings };
  }

  // Validate `given` setup actions
  if (spec.given !== undefined) {
    if (!Array.isArray(spec.given)) {
      errors.push("spec.given must be an array of setup actions when provided.");
    } else {
      spec.given.forEach((act, idx) => {
        if (!act || !ALLOWED_ACTIONS.has(act.action)) {
          errors.push(`spec.given[${idx}] uses disallowed or missing action "${act?.action}".`);
        }
        if (act?.action === "http" && act.fixture !== true) {
          errors.push(`spec.given[${idx}] action "http" must explicitly set \`fixture: true\`.`);
        }
      });
    }
  }

  const assertionIds = new Set();
  const scenarioIds = new Set();
  const nonSyntheticCoveredReqs = new Set();

  for (const scenario of spec.scenarios) {
    if (!scenario?.id || typeof scenario.id !== "string") {
      errors.push("Every scenario must have a string `id` (e.g. \"S1\").");
      continue;
    }
    if (scenarioIds.has(scenario.id)) {
      errors.push(`Duplicate scenario id "${scenario.id}".`);
    }
    scenarioIds.add(scenario.id);

    if (!scenario.title || typeof scenario.title !== "string") {
      errors.push(`Scenario "${scenario.id}" must have a non-empty title.`);
    } else if (!/^It should\b/i.test(scenario.title.trim())) {
      warnings.push(`Scenario "${scenario.id}" title should start with "It should <observable outcome>".`);
    }

    if (!Array.isArray(scenario.covers) || scenario.covers.length === 0) {
      errors.push(`Scenario "${scenario.id}" must declare non-empty \`covers: ["R1", ...]\`.`);
    } else if (validReqIds) {
      for (const reqId of scenario.covers) {
        if (!validReqIds.has(reqId)) {
          errors.push(`Scenario "${scenario.id}" covers unknown requirement id "${reqId}".`);
        }
      }
    }

    if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) {
      errors.push(`Scenario "${scenario.id}" must contain at least one step.`);
      continue;
    }

    let scenarioExpectCount = 0;

    for (const step of scenario.steps) {
      const stepLabel = `${scenario.id}/${step?.id || "?"}`;
      if (!step?.id || typeof step.id !== "string") {
        errors.push(`Every step in scenario "${scenario.id}" must have a string \`id\`.`);
      }

      if (step.do !== undefined) {
        const act = step.do;
        if (!act || !ALLOWED_ACTIONS.has(act.action)) {
          errors.push(`Step "${stepLabel}" uses disallowed action "${act?.action}".`);
        }
        if (act?.action === "http") {
          errors.push(`Step "${stepLabel}" cannot use "http" inside a scenario step (seed HTTP fixtures belong only in \`given\` with \`fixture: true\`).`);
        }
        if (act?.action === "raw") {
          if (typeof act.fn !== "function") {
            errors.push(`Step "${stepLabel}" raw action must provide \`fn: async ({ page }) => ...\`.`);
          }
          if (!act.justify || typeof act.justify !== "string" || act.justify.trim().length < 8) {
            errors.push(`Step "${stepLabel}" raw escape hatch must include a meaningful \`justify\` reason (>= 8 chars).`);
          }
          warnings.push(`Step "${stepLabel}" uses \`raw\` escape hatch; its assertions will be marked synthetic and excluded from must coverage.`);
        }
      }

      if (step.expect !== undefined) {
        if (!Array.isArray(step.expect) || step.expect.length === 0) {
          errors.push(`Step "${stepLabel}" declared an empty \`expect: []\` array (vacuous steps are forbidden).`);
          continue;
        }
        const stepIsSynthetic = step.do?.action === "raw";

        for (const exp of step.expect) {
          scenarioExpectCount++;
          const expLabel = `${stepLabel}/${exp?.id || "?"}`;
          if (!exp?.id || typeof exp.id !== "string") {
            errors.push(`Expectation in "${stepLabel}" is missing string \`id\` (e.g. "A1").`);
          } else if (assertionIds.has(exp.id)) {
            errors.push(`Duplicate expectation id "${exp.id}".`);
          } else {
            assertionIds.add(exp.id);
          }

          if ("passed" in exp) {
            errors.push(`Expectation "${expLabel}" contains forbidden literal \`passed\` property. Pass/fail is computed solely by the runner.`);
          }

          if (!ALLOWED_KINDS.has(exp.kind)) {
            errors.push(`Expectation "${expLabel}" has invalid kind "${exp.kind}" (allowed: ${[...ALLOWED_KINDS].join(", ")}).`);
          } else {
            const allowedMatchers = MATCHERS_BY_KIND[exp.kind];
            if (!allowedMatchers.has(exp.matcher)) {
              errors.push(
                `Expectation "${expLabel}" uses invalid matcher "${exp.matcher}" for kind "${exp.kind}" (allowed: ${[...allowedMatchers].join(", ")}).`,
              );
            }
          }

          if (exp.matcher === "alwaysTrue" || (typeof exp.value === "boolean" && !["visible", "hidden", "enabled", "disabled"].includes(exp.matcher))) {
            errors.push(`Expectation "${expLabel}" uses a boolean literal expectation value; provide observable expected text/number/pattern.`);
          }

          if (exp.kind === "dom" || exp.kind === "a11y" || exp.kind === "state") {
            if (exp.matcher !== "noOverflowX" && isOverbroadLocator(exp.locator)) {
              errors.push(
                `Expectation "${expLabel}" has missing or overbroad locator (html/body/* are rejected; target a specific component via testId, role, label, text, or scoped css).`,
              );
            }
          }

          if (exp.kind === "net" && (!exp.request || (!exp.request.url && !exp.request.urlIncludes))) {
            errors.push(`Expectation "${expLabel}" (kind="net") must specify \`request: { method?, url | urlIncludes }\`.`);
          }

          if (!Array.isArray(exp.covers) || exp.covers.length === 0) {
            errors.push(`Expectation "${expLabel}" must declare non-empty \`covers: ["R1", ...]\`.`);
          } else {
            for (const reqId of exp.covers) {
              if (validReqIds && !validReqIds.has(reqId)) {
                errors.push(`Expectation "${expLabel}" covers unknown requirement id "${reqId}".`);
              }
              if (!stepIsSynthetic && !exp.synthetic) {
                nonSyntheticCoveredReqs.add(reqId);
              }
            }
          }

          if (!exp.falsifiableBy || !VALID_MUTATIONS.has(exp.falsifiableBy)) {
            errors.push(
              `Expectation "${expLabel}" must declare \`falsifiableBy\` from ${[...VALID_MUTATIONS].join("|")}.`,
            );
          }
        }
      }
    }

    if (scenarioExpectCount === 0) {
      errors.push(`Scenario "${scenario.id}" has zero \`expect\` assertions across all steps.`);
    }
  }

  // Gate G1 static pre-check against contract `must` requirements
  if (contract && Array.isArray(contract.requirements)) {
    const uncoveredMust = contract.requirements
      .filter((r) => r.priority === "must" && !nonSyntheticCoveredReqs.has(r.id))
      .map((r) => r.id);

    if (uncoveredMust.length > 0) {
      const msg = `Spec leaves must requirement(s) uncovered by non-synthetic expectations: ${uncoveredMust.join(", ")}.`;
      if (allowPartial) {
        warnings.push(`${msg} (--allow-partial active; verdict will be capped at INCONCLUSIVE).`);
      } else {
        errors.push(`${msg} Pass --allow-partial only for incremental debugging.`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    stats: {
      scenarios: spec.scenarios.length,
      assertions: assertionIds.size,
      coveredRequirements: [...nonSyntheticCoveredReqs],
    },
  };
}

export function computeSpecHash(sourceText, spec) {
  const payload = sourceText || JSON.stringify(spec);
  return `sha256:${createHash("sha256").update(payload).digest("hex")}`;
}

export async function loadSpec(specPath, contract = null, opts = {}) {
  const abs = resolve(specPath);
  const sourceText = readFileSync(abs, "utf8");
  let spec;
  if (abs.endsWith(".json")) {
    spec = JSON.parse(sourceText);
  } else {
    const mod = await import(`${pathToFileURL(abs).href}?t=${Date.now()}`);
    spec = mod.default ?? mod;
  }
  const validation = validateSpec(spec, contract, { ...opts, sourceText });
  const specHash = computeSpecHash(sourceText, spec);
  return {
    spec,
    specHash,
    sourceText,
    ...validation,
  };
}

export function generatePlanTemplate(contract, recon = null) {
  const baseUrl = recon?.baseUrl || "http://127.0.0.1:3000/";
  const mustReqs = (contract.requirements || []).filter((r) => r.priority === "must");
  const allCoverIds = (contract.requirements || []).map((r) => r.id);

  const scenarios = (mustReqs.length ? mustReqs : contract.requirements || []).map((req, idx) => {
    const sId = `S${idx + 1}`;
    const aDomId = `A${idx * 2 + 1}`;
    const aIntId = `A${idx * 2 + 2}`;
    return {
      id: sId,
      title: `It should satisfy ${req.id}: ${req.text}`,
      covers: [req.id],
      dimensions: req.dimensions || ["happy"],
      steps: [
        {
          id: `${sId}.1`,
          do: {
            action: "click",
            target: { testId: `todo-${req.id.toLowerCase()}-trigger` },
          },
          expect: [
            {
              id: aDomId,
              covers: [req.id],
              dimension: (req.dimensions || ["happy"])[0] || "happy",
              kind: "dom",
              locator: { testId: `todo-${req.id.toLowerCase()}-result` },
              matcher: "visible",
              falsifiableBy: contract.subject?.baseCommit ? "m1" : "m3",
              fact: `${req.id} primary UI outcome is visible`,
            },
            {
              id: aIntId,
              covers: [req.id],
              dimension: "integrity",
              kind: "integrity",
              matcher: "allClean",
              falsifiableBy: "m2",
              fact: `${req.id} executes with zero console, page, or network errors`,
            },
          ],
        },
      ],
    };
  });

  const specObj = {
    id: `spec-${contract.id}`,
    title: `${contract.subject?.repo || "App"} E2E Acceptance`,
    contractHash: contract.hash,
    covers: allCoverIds,
    viewport: { width: 1360, height: 860 },
    metadata: {
      repo: contract.subject?.repo || "",
      commit: contract.subject?.commit || "",
    },
    given: [
      { action: "goto", url: baseUrl },
    ],
    scenarios,
  };

  return `// Generated by e2e-accept plan for contract ${contract.id} (${contract.hash.slice(0, 19)}…)
// Replace placeholder testIds/matchers using selectors discovered during \`e2e-accept recon\`.
export default ${JSON.stringify(specObj, null, 2)};
`;
}

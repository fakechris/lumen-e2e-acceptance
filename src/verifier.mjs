/**
 * Independent Blind Verifier (`verifier.mjs`, v2) — Dual Mode:
 *
 *   1. `bundle` mode (Zero extra API keys):
 *      Emits `verifier-bundle.json` and `verifier-prompt.md` stripped of all scenario spec code,
 *      model notes, and self-justifications. The host Coding Agent dispatches an isolated blind
 *      subagent (preferably a different model family) that reads ONLY the bundle + screenshots
 *      and writes `verifier.json`, which `validateVerifierResult` verifies.
 *
 *   2. `api` mode (Headless CI / OpenAI-compatible HTTP endpoint):
 *      Calls `${baseUrl}/chat/completions` directly using Node built-in `fetch`, caches by
 *      `(contractHash, evidenceHash)`, and writes `verifier.json`.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DIMENSION_POLICIES } from "./contract.mjs";

export function buildBlindEvidenceBundle({ contract, report, probes = null }) {
  // Deliberately EXCLUDE spec source code, `report.notes`, and `report.unverified` excuses
  const sanitizedAssertions = (report.assertions || []).map((a) => ({
    id: a.id,
    scenarioId: a.scenarioId,
    stepId: a.stepId,
    surface: a.surface || "main",
    covers: a.covers,
    dimension: a.dimension,
    kind: a.kind,
    locator: a.locator,
    matchCount: a.matchCount,
    matcher: a.matcher,
    expected: a.expected,
    actual: a.actual,
    passed: a.passed,
    synthetic: a.synthetic,
    falsifiability: a.falsifiability,
    falsifiedBy: a.falsifiedBy,
    screenshot: a.screenshot,
    networkRef: a.networkRef,
  }));

  const domAsserts = sanitizedAssertions.filter((a) => a.kind === "dom");
  const textIncludesCount = domAsserts.filter((a) => a.matcher === "textIncludes").length;
  const textIncludesRatio = domAsserts.length > 0 ? Math.round((textIncludesCount / domAsserts.length) * 1000) / 1000 : 0;
  const m3OnlyCount = sanitizedAssertions.filter(
    (a) => a.falsifiability === "proven" && Array.isArray(a.falsifiedBy) && a.falsifiedBy.length === 1 && a.falsifiedBy[0] === "m3",
  ).length;
  const provenCount = sanitizedAssertions.filter((a) => a.falsifiability === "proven").length;

  const payload = {
    contract: {
      id: contract.id,
      hash: contract.hash,
      subject: contract.subject,
      requiredGlobalDimensions: contract.requiredGlobalDimensions,
      requirements: contract.requirements,
      nonGoals: contract.nonGoals,
    },
    dimensionPolicies: Object.values(DIMENSION_POLICIES).map((p) => ({
      id: p.id,
      whenRequired: p.whenRequired,
      proof: p.proof,
    })),
    observedEvidence: {
      integritySummary: report.integritySummary || {},
      assertions: sanitizedAssertions,
      probeSummary: probes?.summary || null,
      qualitySignals: {
        totalAssertions: sanitizedAssertions.length,
        textIncludesRatio,
        m3OnlyOfProvenRatio: provenCount > 0 ? Math.round((m3OnlyCount / provenCount) * 1000) / 1000 : 0,
      },
    },
  };

  const evidenceHash = `sha256:${createHash("sha256").update(JSON.stringify(payload)).digest("hex")}`;
  return { ...payload, evidenceHash };
}

export function buildBlindVerifierPrompt(bundle, outJsonPath = "verifier.json") {
  return `# Independent Blind Acceptance Review

You are an adversarial, skeptical acceptance reviewer.
You are intentionally **blinded** from the test script source code and the author's summary notes.
Judge solely from the frozen requirement contract and the raw captured evidence below.

## Review Tasks

For every \`must\` (and \`should\`) requirement in \`contract.requirements\`:
1. **Sufficiency**: Does the observed \`actual\` value, \`locator\`, \`matcher\`, and \`falsifiability\` genuinely prove the requirement is satisfied? Could the assertion pass even when the requirement is broken?
2. **Missing Dimensions**: Against \`dimensionPolicies\`, which required dimensions (e.g., \`negative\`, \`empty\`, \`error\`, \`persistence\`, \`data-fidelity\`, \`integrity\`) are missing?
3. **Vacuous / Suspicious Assertions**: Flag any assertion whose locator is overly broad, whose \`actual\` and \`expected\` do not semantically prove the claim, or that only checked UI chrome without verifying real data.
4. **Blind-Spot Audit**: Scrutinize \`observedEvidence.qualitySignals\`. If \`textIncludes\` dominates DOM checks, or if high-risk flows (forms, amounts, lists, state transitions) skipped \`empty\`, \`boundary\`, \`error\`, \`concurrency\`, \`responsive\`, or \`permission\`, or if \`m3\` dominates when \`baseCommit\` exists, raise concrete gaps.

## Required Output Format

Return **strictly valid JSON** (and if running as a subagent with file access, write it to \`${outJsonPath}\`):

\`\`\`json
{
  "status": "completed",
  "reviewer": "<your-model-or-role-name>",
  "gaps": [
    {
      "requirementId": "R1",
      "dimension": "data-fidelity",
      "why": "Explain why current evidence is insufficient",
      "suggestedCheck": "Concrete observable check to add"
    }
  ],
  "suspicious": [
    {
      "assertionId": "A1",
      "vacuous": false,
      "reason": "Why this assertion looks weak or vacuous"
    }
  ]
}
\`\`\`

If all \`must\` requirements and required dimensions are rigorously proven with zero gaps, return \`"gaps": []\` and \`"suspicious": []\`.

## Blind Evidence Packet

\`\`\`json
${JSON.stringify(bundle, null, 2)}
\`\`\`
`;
}

export function validateVerifierResult(data) {
  const errors = [];
  if (!data || typeof data !== "object") {
    return { valid: false, errors: ["Verifier output must be a JSON object."] };
  }
  if (!["completed", "skipped"].includes(data.status)) {
    errors.push(`verifier.status must be "completed" or "skipped", got ${JSON.stringify(data.status)}.`);
  }
  if (!Array.isArray(data.gaps)) {
    errors.push("verifier.gaps must be an array.");
  } else {
    data.gaps.forEach((g, idx) => {
      if (!g?.requirementId || !g?.why) {
        errors.push(`verifier.gaps[${idx}] must contain \`requirementId\` and \`why\`.`);
      }
    });
  }
  if (!Array.isArray(data.suspicious)) {
    errors.push("verifier.suspicious must be an array.");
  } else {
    data.suspicious.forEach((s, idx) => {
      if (!s?.assertionId || !s?.reason) {
        errors.push(`verifier.suspicious[${idx}] must contain \`assertionId\` and \`reason\`.`);
      }
    });
  }
  return { valid: errors.length === 0, errors };
}

export function writeBlindVerifierBundle({ contract, report, probes, outDir }) {
  const bundle = buildBlindEvidenceBundle({ contract, report, probes });
  const bundlePath = join(outDir, "verifier-bundle.json");
  const promptPath = join(outDir, "verifier-prompt.md");
  const targetJsonPath = join(outDir, "verifier.json");
  writeFileSync(bundlePath, `${JSON.stringify(bundle, null, 2)}\n`);
  writeFileSync(promptPath, buildBlindVerifierPrompt(bundle, targetJsonPath));
  return { bundle, bundlePath, promptPath, targetJsonPath };
}

export async function runApiVerifier({
  contract,
  report,
  probes = null,
  outDir,
  apiKey = process.env.E2E_VERIFIER_API_KEY || process.env.OPENAI_API_KEY,
  baseUrl = process.env.E2E_VERIFIER_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
  model = process.env.E2E_VERIFIER_MODEL || "gpt-4.1-mini",
  noCache = false,
}) {
  if (!apiKey) {
    throw new Error(
      "API verifier requires E2E_VERIFIER_API_KEY (or OPENAI_API_KEY), or use `--mode bundle` to run blind review via a host subagent.",
    );
  }

  const bundle = buildBlindEvidenceBundle({ contract, report, probes });
  const cachePath = join(outDir, ".verifier-cache.json");
  const cacheKey = `${contract.hash}::${bundle.evidenceHash}::${model}`;

  if (!noCache && existsSync(cachePath)) {
    try {
      const cache = JSON.parse(readFileSync(cachePath, "utf8"));
      if (cache[cacheKey]) {
        const cachedOut = { ...cache[cacheKey], cached: true };
        writeFileSync(join(outDir, "verifier.json"), `${JSON.stringify(cachedOut, null, 2)}\n`);
        return cachedOut;
      }
    } catch {
      // Proceed with fresh API call
    }
  }

  const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const prompt = buildBlindVerifierPrompt(bundle, "verifier.json");
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: "You are a strict blind software acceptance verifier. Output valid JSON only.",
        },
        {
          role: "user",
          content: prompt,
        },
      ],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Verifier API HTTP ${response.status}: ${errText.slice(0, 400)}`);
  }

  const body = await response.json();
  const rawContent = body.choices?.[0]?.message?.content || "{}";
  const cleaned = rawContent
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned);
  const result = {
    status: "completed",
    mode: "api",
    reviewer: model,
    verifiedAt: new Date().toISOString(),
    evidenceHash: bundle.evidenceHash,
    gaps: Array.isArray(parsed.gaps) ? parsed.gaps : [],
    suspicious: Array.isArray(parsed.suspicious) ? parsed.suspicious : [],
  };

  const check = validateVerifierResult(result);
  if (!check.valid) {
    throw new Error(`Verifier API returned malformed schema: ${check.errors.join("; ")}`);
  }

  writeFileSync(join(outDir, "verifier.json"), `${JSON.stringify(result, null, 2)}\n`);
  try {
    const existingCache = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, "utf8")) : {};
    existingCache[cacheKey] = result;
    writeFileSync(cachePath, `${JSON.stringify(existingCache, null, 2)}\n`);
  } catch {
    // Non-fatal cache write error
  }
  return result;
}

export function loadVerifierFile(path) {
  const abs = resolve(path);
  const raw = JSON.parse(readFileSync(abs, "utf8"));
  const normalized = {
    status: raw.status || "completed",
    mode: raw.mode || "subagent",
    reviewer: raw.reviewer || "blind-subagent",
    verifiedAt: raw.verifiedAt || new Date().toISOString(),
    gaps: Array.isArray(raw.gaps) ? raw.gaps : [],
    suspicious: Array.isArray(raw.suspicious) ? raw.suspicious : [],
  };
  const check = validateVerifierResult(normalized);
  return { verifier: normalized, ...check };
}

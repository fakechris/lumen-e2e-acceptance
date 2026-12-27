---
name: e2e-acceptance
description: "Run full real-UI E2E acceptance with independent functional random walks, consistency and recovery checks, annotated video, mutation falsifiability probes, blind review, and an interactive HTML report. Use before merging, releasing, or signing off user-facing UI changes. Separate user journey mode is off by default and requires an explicit user request."
---

# Real-UI E2E Acceptance (v2)

Verify user-facing behavior end-to-end on a real isolated application instance with structural anti-slacking gates: frozen requirement contracts, declarative evidence-backed expectations, negative-control mutation probes, blind verification, self-contained FFmpeg video post-production, and a dual-layer interactive HTML report.

## Choose the mode before recon or setup

- **Default** — Follow the requested BDD or standard acceptance scope. Full acceptance includes functional random walks. Never load or run user journey mode automatically, require its artifacts or count its absence as a gap.
- **User journey mode is off by default.** Only enable it when the user explicitly asks to run that mode for this task (e.g. “启用用户旅程模式” or “run User Journey Mode”). A mention, a question, or constraints such as “像真实用户一样”, “无种子数据”, onboarding or mock services do not activate it. Honor those constraints within the requested workflow.
- **Explicit opt-in** — Run [user-journey.md](references/user-journey.md) alone. Do not start BDD automatically. Only if the user explicitly requests both, execute each independently with separate environments, artifacts and verdicts.

Journey-only is a host workflow. Apply isolation, privacy, external boundaries and durable storage below. Freeze goals in `journeys/scope.md`, follow the journey protocol and return `journeys/summary.md` with its scoped verdict. Stop there. CLI contracts, BDD, mutation probes, seeded walks and CLI verdicts belong to full acceptance. There is no journey CLI flag.

## CLI Resolution

Use the first command available below and assign it to `E2E_ACCEPT` for all subsequent steps:

1. `e2e-accept` (if installed globally via `npm install -g @lumenopen/e2e-acceptance`)
2. `npx -y @lumenopen/e2e-acceptance` (zero-install published CLI; works everywhere with Node ≥ 22)
3. `node <this-skill-dir>/scripts/e2e-accept.mjs` (auto-routes to local repo `src/cli.mjs`, PATH `e2e-accept`, or `npx -y @lumenopen/e2e-acceptance`)

Do **not** fall back to legacy v1 `tools/e2e-acceptance` scripts found in other repositories — they lack v2 contracts, mutation probes, and gates.

## Full Acceptance Rules

1. **Isolate the runtime environment.** Start the application under a fresh temporary directory (`mktemp -d`), dedicated storage/database/profile variables, and an unused loopback port. Never touch the user's live data directory, production database, or active session.
2. **Test the real path.** Run the real server, real database migrations, and real provider integrations whenever local/staging credentials exist. Never stub or monkey-patch the core behavior under test just to get a green recording.
3. **Respect external boundaries.** Never post to real external channels (Slack, DingTalk, Feishu, email, GitHub/GitLab PR comments, production webhooks) without explicit user approval. Record skipped external channels in `contract.nonGoals` and `spec.unverified` as `{ nonGoalId, reason }`.
4. **Freeze the contract before writing scenarios.** Never skip `contract` or shrink `must` requirements mid-run to make coverage look 100%. Every `must` clause and user-visible changed file must be represented.
5. **No self-certified assertions or DOM tampering.** Never use boolean assertions, `body`/`html` vacuous locators, or `page.evaluate` / `page.route` to fake UI states. Pass/fail is computed solely by the runner from live DOM, network, state, a11y, privacy, and console/error evidence.
6. **Time never restricts coverage.** Include every `must` scenario and required dimension (no artificial 3–5 scenario cap). Use `polish` to fast-forward long async waits (`4x`) rather than dropping slow scenarios.
7. **Never hide failures; re-run full contract after fixes.** Keep red segments and 3s failure clips intact as diagnostic proof. After fixing defects, re-run the entire spec under the **same** frozen `contract.hash` (`--prev-report` for history diff) until `0 failed` and `verdict === "PASS"`.
8. **Black-box independence.** Derive `contract.json` and `scenario.spec.mjs` strictly from the user request, `git diff`, product UI (`recon`), and domain requirements — do **not** read or mirror existing repo unit/integration test files (`*_test.go`, `*.test.ts`, `*.spec.ts`, `test_*.py`) when inventing acceptance scenarios. Reusing the author's test cases reproduces the author's blind spots.
9. **Full acceptance needs five layers.** Verify requirements with BDD, explore independently, cross-check persisted state, exercise faults and recovery, then reproduce and regress findings. Record evidence or a specific applicability decision for each layer. Missing access, time or tooling leaves applicable work unverified. Never count recon, mutation probes or blind review as functional walks.

## Live Multi-Run Progress Hub (Default On)

Each instrumented CLI stage writes `live-report.html` / `live-state.json` / `live-history.jsonl` into `--out` and registers a lock-free per-run card in `~/.e2e-acceptance/runs/<runId>.json` (`runId = sha256(resolve(outDir)).slice(0, 12)`). Multiple agents running concurrently never collide. Opt out with `--no-live` or `E2E_LIVE=0` (`CI=true` skips the global registry automatically).

```bash
# Watch all concurrent & recent runs (no --dir needed; 60m stale threshold):
$E2E_ACCEPT progress --serve --port 0
# Or inspect runs in the terminal:
$E2E_ACCEPT progress --list
```

If any CLI command outputs `liveUrl` (an active local Hub server is running), share that URL with the user. Recording defaults to crash-resilient **segmented `page.screencast` MP4 chunks** (`segments/<surface>/` + `manifest.json`, 10s chunks, real-clock paced, auto-restarting FFmpeg with gap tracking if killed; `--record-mode legacy` opts back into `context.recordVideo`). Click any **Scenarios & Todo** item in `live-report.html` to open its live-updating detail drawer (keeps updating in the background without closing), and watch finalized 10s video segments as they arrive.

## Durable Artifact Storage & Export (Default Persistent)

Keep ephemeral isolated app runtime (temp DB/home/ports) inside `mktemp -d`, **not** your acceptance evidence. When `--out` is omitted on `contract`/`run`/`verify-all`, artifacts are stored persistently under `~/.e2e-acceptance/artifacts/<repo>/<timestamp>-<short>/` (override via `E2E_ACCEPT_ARTIFACTS_DIR` or `--out`). Use an explicit persistent directory (never `/tmp/accept-run` when the user may want to keep or revisit reports):

```bash
OUT="$HOME/.e2e-acceptance/artifacts/$(basename "$PWD")/$(date +%Y%m%d-%H%M%S)"
# Save or zip any finished run (also works for legacy /tmp runs):
$E2E_ACCEPT save --dir "$OUT" --zip
```

In the Live Hub and `live-report.html`, users can click **Copy path**, **Reveal folder** (loopback Finder/file-manager open), or **Export .zip** directly.

## 7-Stage Acceptance Workflow

### 1. Toolchain Check & Isolated App Startup

```bash
$E2E_ACCEPT doctor
```

Confirm `node >= 22`, `playwright-core`, and Chromium launch cleanly (`ffmpeg`/`ffprobe` enable MP4 transcoding, calibrated `videoOffsetMs`, 3s failure clips, and native `polish`). Start the target app in an isolated temp directory and loopback port **before** recording.

### 2. Freeze Requirement Contract (`G0`)

Derive `contract.json` from the user request and `git diff`, applying the 16-dimension policy table and 30-scenario anti-omission checklist (see [contract-and-checklist.md](references/contract-and-checklist.md)):

```bash
$E2E_ACCEPT contract \
  --request "<full user acceptance scope>" \
  --cwd /path/to/repo \
  --non-goal "Live Slack webhook:No external post without approval" \
  --out /tmp/accept-run
```

Inspect `/tmp/accept-run/contract.json`, refine `requirements[]` (`must` | `should`, `dimensions[]`) so every user-facing verb and diff surface is covered, and re-save if edited before proceeding.

### 3. Recon (Unrecorded Exploration)

Keep trial-and-error selector discovery, auth bootstrapping, and API inspection **outside** the video recording:

```bash
$E2E_ACCEPT recon --url http://127.0.0.1:PORT --out /tmp/accept-run
```

### 4. Author & Statically Validate Declarative Spec (`G1`, `G2`)

Scaffold or author `/tmp/accept-run/scenario.spec.mjs` using the declarative DSL (see [spec-dsl-and-matchers.md](references/spec-dsl-and-matchers.md)), then run static anti-slacking checks:

```bash
$E2E_ACCEPT plan --contract /tmp/accept-run/contract.json --recon /tmp/accept-run/recon.json --out /tmp/accept-run
# Edit scenario.spec.mjs with real locators, expected values, covers, and falsifiableBy ("m1".."m4"), then validate:
$E2E_ACCEPT plan --contract /tmp/accept-run/contract.json --spec /tmp/accept-run/scenario.spec.mjs
```

### 5. Requirement BDD Run, Mutation Probes & Native Video Polish (`G3`, `G4`, `G7`)

Execute the recording, prove assertions turn red under negative-control mutations (`m1` base URL, `m2` route 500 fault, `m3` DOM corruption, `m4` empty seed), and run the built-in native FFmpeg post-processor (`4x` idle speedup, target zoom, `#111318` chroma-safe privacy masks, automatic timestamp remapping):

```bash
$E2E_ACCEPT run    --spec /tmp/accept-run/scenario.spec.mjs --contract /tmp/accept-run/contract.json --out /tmp/accept-run
$E2E_ACCEPT probe  --spec /tmp/accept-run/scenario.spec.mjs --contract /tmp/accept-run/contract.json --out /tmp/accept-run
$E2E_ACCEPT polish --dir /tmp/accept-run --idle-speed 4 --zoom 1.35 --max-zooms 12 --crf 25
```

If any assertion fails during `run` (`exit 1`) or survives mutation during `probe` (`refuted`), fix the app bug or tighten the vacuous assertion before claiming completion.

Operational efficiency & artifact safety:
- When tweaking only 1–2 assertions after a full probe, run `$E2E_ACCEPT probe --only A1,A2 --spec ... --out ...` (or narrow `--mutations m3`) to merge cleanly into `probes.json` in seconds — do **not** blindly pass `--no-cache` to re-run every mutation across the whole spec.
- Do not delete `polished.mp4`, `recording.mp4`, `segments/`, or `supplementary/` during mid-session cleanup; use a fresh `--out` directory if starting over.
- If you reassign an assertion from `m3` to `m1` to avoid a DOM timing flake, state the reason explicitly so the blind verifier can confirm the baseline genuinely lacks the behavior.

### 6. Independent Functional Random Walks, Consistency, Faults & Regression

**Required for full acceptance, even after a green BDD run.** Read and follow [functional-walk.md](references/functional-walk.md). The host runs this stage separately from the CLI. Keep artifacts under the same persistent output directory.

- **Explore** with three fresh-context subagents by default, each driving a real isolated browser. Give them user goals and different starting areas, never the test plan or parent history. Draw the next action from live UI choices using a recorded seed. Follow related features across menus and unexpected operation orders. Prove user outcomes and identify paths absent from BDD.
- **Check consistency** across UI, API, read-only SQL and app restart for applicable environments. Correlate observations by object identity.
- **Exercise recovery** under applicable database outages, rejected writes, slow networks and concurrent conflicts only in disposable isolated environments. Restore and verify health.
- **Reproduce and regress** with the original trace and seed, a minimized reproduction and a fresh walk after fixes. Preserve failures and the frozen contract.

Write `walks/summary.md` with per-environment results and evidence links. Keep this material out of the blind verifier input.

### 7. Independent Blind Verifier & Final Gate Judgment (`G5`, `G6`, `G8`)

Run blind verification (see [verifier-and-polish.md](references/verifier-and-polish.md)):
- **Host subagent mode (default, zero API keys)**: Run `$E2E_ACCEPT verifier --dir /tmp/accept-run --mode bundle`, spawn an isolated read-only subagent given **only** `/tmp/accept-run/verifier-prompt.md` and `/tmp/accept-run/shots/` (never `scenario.spec.mjs`), and write its JSON verdict to `/tmp/accept-run/verifier.json`.
- **Headless API mode (CI)**: Set `E2E_VERIFIER_API_KEY` and run `$E2E_ACCEPT verifier --dir /tmp/accept-run --mode api`.

Compute the deterministic BDD verdict and render `report.html`:

```bash
$E2E_ACCEPT judge --dir /tmp/accept-run
# Exit codes: 0 = PASS, 1 = FAIL, 2 = INCONCLUSIVE
```

*(For quick local iteration on trivial tweaks where `INCONCLUSIVE` is acceptable, pass `--profile quick` to `run` and `judge`.)*

## Full Acceptance Reporting Format

Give an **overall** result alongside the **CLI** verdict. `judge`, `verify-all` and `report.html` do not evaluate the host walks. Never edit their verdicts. Overall FAIL if the CLI fails or any confirmed defect remains. Otherwise INCONCLUSIVE if the CLI is inconclusive, required exploration is missing, or applicable checks, suspected issues or recovery remain unresolved. PASS only with CLI PASS and evidence for all applicable layers.

- **Five layers**: For each give PASS, FAIL, INCONCLUSIVE or justified N/A. Include environments, actual explorer count, novel paths, seeds, mismatches, fault recovery, replay status and a link to `walks/summary.md`.
- **CLI Verdict & Coverage**: `PASS | FAIL | INCONCLUSIVE` · `coveredMust / totalMust` · `proven / totalAssertions` · commit SHA
- **Defects or Gate Gaps**: Any failed assertions, `refuted` vacuous checks, missing dimensions, or blind-verifier gaps with exact observed `actual` values
- **Unverified Scope**: Structured `{ requirementId | nonGoalId, reason }` items
- **Artifacts**: Links to `report.html`, `polished.mp4` (or `recording.mp4`), `verdict.json`, and `live-report.html` (if `--live` / `E2E_LIVE=1` was enabled)

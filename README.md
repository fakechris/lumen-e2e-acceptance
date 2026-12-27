<div align="center">

<img src="./assets/logo.svg" alt="Lumen E2E Acceptance" width="96" height="96" />

# Lumen E2E Acceptance

**Stop letting coding agents rubber-stamp their own UI work.**

[![CI](https://github.com/fakechris/lumen-e2e-acceptance/actions/workflows/ci.yml/badge.svg)](https://github.com/fakechris/lumen-e2e-acceptance/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/%40lumenopen%2Fe2e-acceptance?color=0ea5e9)](https://www.npmjs.com/package/@lumenopen/e2e-acceptance)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022-38bdf8.svg)](https://nodejs.org)
[![Agents](https://img.shields.io/badge/Skill-Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity%20%7C%20OpenClaw-818cf8.svg)](#installation)

English | [简体中文](./README.zh-CN.md)

</div>

---

**`@lumenopen/e2e-acceptance`** is a self-contained **Agent Skill + CLI** for **Claude Code, Codex, Cursor, Antigravity, and OpenClaw** that turns real-UI verification from *"the model says it passed"* into *"the system proved every assertion could fail, captured raw DOM/network/screenshot evidence, and satisfied every frozen `must` requirement."*

No external video-editing plugins (like `open-capture`), no SaaS cloud runners, and only **one** runtime npm dependency (`playwright-core`). Everything — frozen SHA-256 requirement contracts, anti-slacking declarative specs, negative-control mutation probes (`m1..m4`), dual-mode blind review, native FFmpeg video post-production (`4x` idle fast-forward, camera zoom, `#111318` chroma-safe redactions), and a single-file interactive `report.html` — runs **100% locally**.

---

## See It in Action

### 1. Interactive Dual-Layer Acceptance Report (`report.html`)

Single-file offline viewer pairing calibrated video playback (and multi-window `popup-1` surfaces) with scenario segments, assertion-level frame ticks, expected-vs-actual diffs, correlated HTTP payloads, coverage matrices, and blind-verifier findings:

![Interactive Dual-Layer Acceptance Report](./assets/report-preview.png)

### 2. Live Browser HUD & Chroma-Safe Privacy Masking

Injected automatically during recording: top-left requirement HUD (`R3 · S3 (3/3) · A5`), top-center BDD scenario pill, top-right live assertion toast (`✓` / `✕`), glowing synthetic cursor + click ripples, and `#111318` privacy masks stamped before frames are encoded:

![Live Browser HUD and Privacy Redaction](./assets/hud-frame.png)

---

## Highlights

- **Anti-Slacking by Structure, Not Prompting**: Statically blocks boolean `assert(..., true)`, `passed: true` literals, vacuous `html`/`body` selectors, and `page.evaluate` / `page.route` tampering before Chromium even launches.
- **Negative-Control Falsifiability (`probe`)**: Runs your spec under controlled mutations (`m1` baseline server, `m2` HTTP 500 fault, `m3` DOM/secret corruption, `m4` empty dataset). Only assertions proven to turn **red** (`proven`) count toward `must` coverage; vacuous assertions that stay green are flagged `refuted`.
- **Dual-Mode Blind Verifier**: Generates a sanitized `verifier-bundle.json` (stripped of test code and author excuses) so your host agent can spawn an isolated blind subagent with **zero extra API keys** — or call any OpenAI-compatible model in headless CI.
- **100% Self-Contained Native Video Polish**: Built-in Node `zlib` RGBA PNG badge encoder (`>> 4x FAST`) + piecewise FFmpeg `trim/setpts/crop/scale` fast-forwards `>2.2s` async/LLM waits, zooms onto active controls, pads `#111318` privacy redactions for `yuv420p` chroma safety, and remaps every `videoAtMs` tick in `report.html` with millisecond precision.
- **Multi-Surface & Failure Forensics**: Automatically tracks OAuth/audit popups (`main`, `popup-1`, …) and slices 3-second MP4 clips (`failures/<id>.mp4`) around any failing assertion.
- **Anti-Blind-Spot Quality Signals & Black-Box Rule (v2.1)**: Unions manual `dimensions` with auto-inferred policy dimensions (requiring explicit `dimensionWaivers` to drop any), flags weak `textIncludes` / low non-happy / `m3`-only dominance ratios in `qualitySignals`, keeps probe runs fast via early-exit `stopAfterAssertionIds`, caps polish zooms (`--max-zooms 12`, `--crf 25`), and forbids mirroring existing repo unit tests.
- **Default-On Multi-Agent Live Progress Hub (v2.2–v2.3)**: Every stage automatically writes `live-report.html` / `live-state.json` / `live-history.jsonl` and registers its own lock-free card at `~/.e2e-acceptance/runs/<runId>.json` (opt out via `--no-live` or `E2E_LIVE=0`; `CI=true` skips the global registry). Run `e2e-accept progress --serve` (no `--dir` needed!) to watch **all concurrent runs** across repos, click any **Scenarios & Todo** row to open a **live-updating detail drawer** (expected/actual diffs, screenshots, `red → green` badges — never closes on refresh!), and play finalized 10s MP4 segments as they arrive.
- **Crash-Resilient Segmented Screencast Recording (v2.3)**: Uses Playwright's public `page.screencast` API (requires `playwright-core >= 1.64`) + FFmpeg 10s MP4 segments (`segments/<surface>/manifest.json`) without recreating `BrowserContext` (preserving SPA state, SSE, WebSocket connections). Real-clock frame pacing preserves accurate duration on static pages; if FFmpeg crashes or is killed, completed segments stay playable, gaps are logged, the encoder auto-restarts, and acceptance never aborts. Derived `recording.mp4` is stitched via lossless stream copy (`-c copy`), and 3s failure clips slice directly across segment boundaries. (`--record-mode legacy` restores `context.recordVideo`.)

---

## Installation

### Prerequisites

- **Node.js** `>= 22`
- **Chromium** or Google Chrome (auto-discovered from Playwright cache or system Chrome; or install via `npx playwright-core install chromium`)
- **FFmpeg & ffprobe** *(recommended, optional)* for H.264 `.mp4` / `.gif` export, exact `videoOffsetMs` sync, 3s failure clips, and native `polish` (`brew install ffmpeg` on macOS, `sudo apt install ffmpeg` on Linux)

---

### Option 1: Global npm install with linked skill updates (recommended)

```bash
npm install -g @lumenopen/e2e-acceptance@latest
e2e-accept install-skill --dry-run
e2e-accept install-skill
```

On first install or migration, preview the targets before running the third command. It links `e2e-acceptance` to the skill bundled with the running package in each existing root among `~/.skills`, `~/.agents/skills`, `~/.codex/skills`, `~/.claude/skills`, `~/.cursor/skills` and `~/.openclaw/skills`. Shared roots are deduplicated by real path. With no detected roots it uses `~/.agents/skills`.

To limit installation to one root, replace the third command with `e2e-accept install-skill --dir "$HOME/.skills"`. Supply the parent containing your skills. Existing directories or links move to `~/.skill-backups/` first. See `backup` in the output. A previous link is saved as a link. Correct links are left alone. To restore, verify the destination is still the installed link, remove only that link and move the backup back into place.

**For future updates repeat only the first command** while the global npm path stays the same. After switching nvm Node versions or global prefixes, install again and rerun `install-skill`. Avoid linking temporary npx installs. Open a fresh agent session to load updated instructions. Independent copies, project installs and marketplace plugins retain their own update channels.

### Option 2: Standalone installation via the skills CLI

```bash
npx skills add fakechris/lumen-e2e-acceptance
```

### Option 3: Host-Specific Plugin / Skill Setup

#### Claude Code (Plugin Marketplace)

```bash
/plugin marketplace add fakechris/lumen-e2e-acceptance
/plugin install e2e-acceptance@lumen-e2e-acceptance
```

#### Codex (Project-Level or User-Level)

```bash
# User-level shared store
git clone https://github.com/fakechris/lumen-e2e-acceptance.git ~/.lumen-e2e-acceptance
(cd ~/.lumen-e2e-acceptance && npm install)
mkdir -p ~/.agents/skills
ln -sfn ~/.lumen-e2e-acceptance/skills/e2e-acceptance ~/.agents/skills/e2e-acceptance

# Or project-level (.agents/skills/e2e-acceptance)
mkdir -p .agents/skills
ln -sfn ~/.lumen-e2e-acceptance/skills/e2e-acceptance .agents/skills/e2e-acceptance
```

#### Cursor

Import `https://github.com/fakechris/lumen-e2e-acceptance` in **Cursor Settings → Plugins → Import** (reads `.cursor-plugin/plugin.json`), or symlink `skills/e2e-acceptance` into `~/.cursor/skills/e2e-acceptance`.

#### Antigravity

```bash
mkdir -p ~/.gemini/config/plugins
ln -sfn /path/to/lumen-e2e-acceptance ~/.gemini/config/plugins/e2e-acceptance
```

#### Standalone CLI (`e2e-accept`)

```bash
# Install from npm
npm install -g @lumenopen/e2e-acceptance

# Or run directly without global install
npx @lumenopen/e2e-acceptance doctor
npx @lumenopen/e2e-acceptance smoke --out /tmp/e2e-smoke
```

---

## Usage: Talk to Your Agent Naturally

User Journey Mode is off by default and requires an explicit user request to run it. BDD, full acceptance, random walks and no-fixture constraints never trigger it automatically. When both modes are explicitly requested, run and report them independently.

| You say | What `e2e-acceptance` does |
| :--- | :--- |
| *"Run User Journey Mode from a clean install without fixtures. Have an admin and a new member finish their first assignment and resume it later. Mock mail and model services if needed."* | Operators act on goals using only the visible UI. The recipient needs an actual invitation. A separate verifier checks state read-only. The host records simulated boundaries, blockers and a scoped verdict in `journeys/summary.md`. |
| *"Run full E2E acceptance on my branch before we merge"* | Boots an isolated temp app instance, freezes `contract.json` from your prompt + `git diff`, runs `recon`, executes declarative `scenario.spec.mjs`, proves assertions with `probe`, polishes the video, explores independently, checks consistency, recovery and regression, runs a blind verifier subagent, and hands you `report.html`. |
| *"Verify the checkout flow including reload persistence, empty cart, and 500 error recovery"* | Enforces `happy`, `persistence`, `empty`, `error`, and `integrity` dimensions in Gate `G4`; fails adjudication (`INCONCLUSIVE`, exit `2`) if any required dimension is skipped. |
| *"Record an acceptance report for this OAuth popup login and redact tokens"* | Tracks `main` + `popup-1` surfaces simultaneously, masks `[data-redact]` / password inputs with `#111318`, scans DOM/URL/console via `privacy.secretAbsent`, and fast-forwards slow callbacks `4x`. |
| *"Fix the failing assertion and prove the regression is gone"* | Re-runs the full frozen `contractHash` against `--prev-report`, showing `red → green` transitions in the **History** tab of `report.html`. |

---

## Why v2? Making Specification Gaming Structurally Impossible

When an LLM writes imperative browser checks under context pressure, **"test 3 easy happy paths + write `assert('ok', true)` + dump hard flows into `unverified`"** is the rational path of least resistance. v2 changes the incentive structure:

| v1 Failure Mode | v2 Structural Mechanism |
| :--- | :--- |
| Model self-certifies `s.assert(fact, true)` | **Runner-computed `expect`**: reads raw `actual`, `matchCount`, auto-screenshot (`shots/<id>.png`), DOM snapshot (`dom/<id>.html`), and HTTP logs. |
| Arbitrary "3–5 scenarios / 45–90s" cap drops slow flows | **Frozen SHA-256 Contract (`G0`, `G1`)**: every `must` clause & policy dimension must be covered; long waits are `4x` accelerated in `polish`. |
| Passing assertion is vacuous (e.g., typo selector with `hidden`) | **Negative-Control Probes (`G3`)**: `m1..m4` mutations prove every assertion turns red when behavior breaks (`proven` vs `refuted`). |
| Same agent writes the test and summarizes its own pass | **Blind Verifier (`G5`) + Deterministic Rule Engine (`G8`)**: blinded reviewer inspects evidence without spec code; exit codes `0=PASS`, `1=FAIL`, `2=INCONCLUSIVE`. |
| External post-editing breaks report timeline seeking | **Native FFmpeg Polish Engine**: piecewise `sourceMs → editedMs` remapping keeps every assertion tick aligned to the exact edited frame. |

---

## Seven-stage acceptance workflow

Full acceptance has five layers. Start with requirement BDD. By default three independent subagents drive separate real browsers and choose related actions from the live UI without seeing the scenarios. Compare UI, API, SQL and post-restart state per applicable environment. Exercise recovery from outages, rejected writes, slow networks and conflicts. Reproduce defects and verify fixes with seeds and action traces.

The host saves exploration evidence in `walks/summary.md`. The steps below show individual operations. `judge` and `verify-all` only adjudicate CLI gates. Confirmed open defects fail overall acceptance and missing applicable evidence prevents a pass.


```text
contract ──(G0 Frozen SHA-256)──► contract.json (16-dim policy + 30-item checklist)
recon    ──(Unrecorded)─────────► recon.json (discovers testIds, roles, XHR/fetch routes)
plan     ──(G1 Static AST/DSL)──► scenario.spec.mjs (blocks evaluate/route/boolean passed)
run      ──(G2/G4/G7 Evidence)──► recording.mp4 + report.json + shots/ + dom/ + net/ + failures/
probe    ──(G3 Falsifiability)──► probes.json (m1..m4: declared → proven | refuted)
polish   ──(Native FFmpeg)──────► polished.mp4 (4x idle speedup + zoom + #111318 redactions)
host exploration & checks ──────► walks/summary.md + traces
verifier + judge ─(G5/G6/G8)────► verdict.json + offline interactive report.html
```

| Gate | Rule Enforced | If Unsatisfied |
| :--- | :--- | :--- |
| **`G0`** Contract Frozen | `contract.json` exists with valid SHA-256 `hash` matching `report.contractHash` | Refuses to pass (`INCONCLUSIVE`) |
| **`G1`** Must Coverage | Every `must` requirement has `>= 1` passing, non-synthetic, `proven` assertion across its required dimensions | `INCONCLUSIVE`, lists uncovered IDs |
| **`G2`** Concrete Evidence | Every assertion records raw `actual` + automatic screenshot; zero 0-assertion scenarios | Excluded from valid coverage |
| **`G3`** Falsifiability | Zero `refuted` assertions and all `must` assertions `proven` by `m1..m4` probes | `INCONCLUSIVE`, highlights vacuous checks |
| **`G4`** Dimension Baseline | Required policy dimensions (`happy`, `negative`, `persistence`, `data-fidelity`, global `integrity`, etc.) satisfied | `INCONCLUSIVE`, flags missing `∅` cells |
| **`G5`** Blind Verifier | Blind subagent (or CI API) completed with `0` unresolved `must` gaps (`gaps` auto-append to contract) | `INCONCLUSIVE` |
| **`G6`** Structured Unverified | `unverified` uses `{ requirementId \| nonGoalId, reason }`; no silent `must` omission | Blocks `PASS` |
| **`G7`** No Silent Flaky Pass | Retry-only passes marked `flaky: true` and excluded from clean `must` coverage | `INCONCLUSIVE` |
| **`G8`** Deterministic Exit | Any assertion failed → **`FAIL` (`1`)**; any gate unsatisfied → **`INCONCLUSIVE` (`2`)**; else → **`PASS` (`0`)** | Hard CI / orchestrator gate |

---

## Bundled Skill & References

Following progressive-disclosure skill design, core routing and hard boundaries live in `SKILL.md` while detailed schemas load on demand:

| File | Description |
| :--- | :--- |
| [`skills/e2e-acceptance/SKILL.md`](./skills/e2e-acceptance/SKILL.md) | Main skill entrypoint: hard isolation rules, 7-stage workflow, and reporting contract. |
| [`references/contract-and-checklist.md`](./skills/e2e-acceptance/references/contract-and-checklist.md) | `contract.json` v2 schema, 16-dimension policy table, and 30-scenario anti-omission checklist. |
| [`references/spec-dsl-and-matchers.md`](./skills/e2e-acceptance/references/spec-dsl-and-matchers.md) | Declarative actions, scoped locators, 7 expectation kinds (`dom`, `net`, `integrity`, `state`, `a11y`, `privacy`, `perf`), `raw` escape hatch, and `m1..m4` mutations. |
| [`references/user-journey.md`](./skills/e2e-acceptance/references/user-journey.md) | Host-run user journeys, role handoffs, simulation boundaries and independent verification. |
| [`references/functional-walk.md`](./skills/e2e-acceptance/references/functional-walk.md) | Independent exploration, state consistency, recovery and replay protocol. |
| [`references/verifier-and-polish.md`](./skills/e2e-acceptance/references/verifier-and-polish.md) | Zero-key host subagent blind review protocol, CI OpenAI-compatible API mode, and native FFmpeg video polish options. |

---

## CLI Reference (`e2e-accept`)

```bash
# Check Node >= 22, playwright-core, Chromium binary, and FFmpeg filters
e2e-accept install-skill [--dry-run] [--dir <skills-directory>]
e2e-accept doctor

# Run built-in anti-slacking meta-tests + full hermetic E2E pipeline smoke check
e2e-accept smoke --out /tmp/e2e-smoke

# Step-by-step pipeline
e2e-accept contract --request "<scope>" --cwd /path/to/app --out /tmp/acc
e2e-accept recon    --url http://127.0.0.1:3000 --out /tmp/acc
e2e-accept plan     --contract /tmp/acc/contract.json --recon /tmp/acc/recon.json --out /tmp/acc
e2e-accept plan     --contract /tmp/acc/contract.json --spec /tmp/acc/scenario.spec.mjs
e2e-accept run      --spec /tmp/acc/scenario.spec.mjs --contract /tmp/acc/contract.json --out /tmp/acc
e2e-accept probe    --spec /tmp/acc/scenario.spec.mjs --contract /tmp/acc/contract.json --out /tmp/acc
e2e-accept polish   --dir /tmp/acc --idle-speed 4 --zoom 1.35 --max-zooms 12 --crf 25 --format mp4
e2e-accept verifier --dir /tmp/acc --mode bundle   # or --mode api with E2E_VERIFIER_API_KEY
e2e-accept judge    --dir /tmp/acc                 # exits 0=PASS, 1=FAIL, 2=INCONCLUSIVE
e2e-accept progress --serve                        # live Multi-Run Hub (all concurrent runs; no --dir needed)
e2e-accept progress --list                         # terminal summary of active & recent runs
e2e-accept save     --dir <outDir> --zip           # archive evidence (also works for legacy /tmp runs)

# Or run the entire pipeline in one command
e2e-accept verify-all --spec /tmp/acc/scenario.spec.mjs --contract /tmp/acc/contract.json --out /tmp/acc --polish
```

### Output Evidence Bundle

```text
/tmp/acc/
├── contract.json            # Frozen v2 contract (SHA-256 hash, requirements, 30-item checklist)
├── recon.json               # Discovered testIds, interactive controls, and API endpoints
├── recording.mp4            # Raw annotated video (+ recording-popup-1.mp4 for multi-tab flows)
├── polished.mp4             # Native FFmpeg post-processed video (4x idle speedup, zoom, #111318 redaction)
├── shots/A1.png ...         # Automatic per-assertion screenshots
├── dom/A1.html ...          # Captured DOM outerHTML snippets at assertion timestamp
├── net/requests.jsonl       # Full HTTP status, duration, and body preview log
├── console.jsonl            # console.error, uncaught pageerror, and requestfailed stream
├── failures/A4.mp4          # Automatic 3-second failure clip around any failing assertion
├── probes.json              # Negative-control mutation results (m1..m4: proven vs refuted)
├── verifier-bundle.json     # Sanitized blind-review evidence packet (no spec source or excuses)
├── verdict.json             # 8-gate verdict, coverage matrix, reviewer callouts, and history diff
└── report.html              # Single-file offline interactive report
```

---

## Development & Testing

```bash
npm test
```

Runs the full `node --test` suite covering contract hash immutability, static anti-slacking rejection, blind-verifier bundle isolation, pure-Node RGBA PNG badge encoding, piecewise timeline remapping, `m3` vacuous typo-locator refutation, and the full headless Chromium + FFmpeg E2E smoke loop.

## Releasing

Publishing to npm is automated via **OIDC Trusted Publishing** (`.github/workflows/publish.yml`) with Sigstore provenance — no `NPM_TOKEN` or manual `npm publish` is needed:

1. Bump `version` in `package.json`, `plugin.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.codex-plugin/plugin.json`, and `.cursor-plugin/plugin.json`, then merge to `main`.
2. Publish a GitHub Release (`gh release create vX.Y.Z --generate-notes`) to publish `@lumenopen/e2e-acceptance` automatically.
3. If `CLAWHUB_TOKEN` is configured in repository secrets, the same workflow also publishes `./skills/e2e-acceptance` to ClawHub.

---

## License

[MIT](./LICENSE) © [LumenOpen](https://lumenopen.com) Contributors

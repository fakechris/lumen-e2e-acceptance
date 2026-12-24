# Independent Blind Verifier & Self-Contained Native Video Polish

## 1. Dual-Mode Independent Blind Verifier (`G5`)

Gate `G5` prevents single-agent confirmation bias ("writing weak tests and explaining away gaps").

### Mode A: Host Subagent Blind Review (Default — Zero Extra API Keys)

1. Generate the sanitized blind packet (contains **only** `contract.json`, dimension policies, and raw observed `actual` values/locators/screenshots/probe status — **excludes** `scenario.spec.mjs` source code and author `notes`):
   ```bash
   $E2E_ACCEPT verifier --dir /tmp/accept-run --mode bundle
   ```
2. Spawn a fresh read-only subagent (use a different model family when available). Pass it **only** `/tmp/accept-run/verifier-prompt.md` and `/tmp/accept-run/shots/`. Forbid it from reading `scenario.spec.mjs`.
3. Save the subagent's JSON output to `/tmp/accept-run/verifier.json` and validate its schema:
   ```bash
   $E2E_ACCEPT verifier --dir /tmp/accept-run --mode validate
   ```
4. Run `$E2E_ACCEPT judge --dir /tmp/accept-run`. Any `gaps` targeting `must` requirements automatically append `RV*` items to `contract.json` (`source: "verifier"`) and hold the verdict at `INCONCLUSIVE` until proven.

### Mode B: OpenAI-Compatible API Mode (Headless CI)

Configure `E2E_VERIFIER_API_KEY` (and optional `E2E_VERIFIER_BASE_URL`, `E2E_VERIFIER_MODEL`) to execute blind review automatically:

```bash
E2E_VERIFIER_API_KEY=... E2E_VERIFIER_MODEL=deepseek-chat \
  $E2E_ACCEPT verifier --dir /tmp/accept-run --mode api
```

### Anti-Blind-Spot `qualitySignals` (v2.1)

`adjudicate` and `verifier-bundle.json` include deterministic `qualitySignals`:
- `textIncludesRatio` (warns when `> 45%` of DOM checks rely on loose substring matching)
- `nonHappyRatio` (warns when `< 15%` of assertions cover non-happy/non-integrity dimensions)
- `m3DominanceRatio` (warns when `> 85%` of proven assertions only rely on `m3` DOM mutation despite a known `baseCommit`)

Blind reviewers are explicitly asked to audit these blind spots alongside contract gaps.

## 2. Self-Contained Native Video Polish (`e2e-accept polish`)

`@lumenopen/e2e-acceptance` builds its own video post-production pipeline directly on Node.js (`zlib` pure-Node RGBA PNG badge encoder) + `ffmpeg`/`ffprobe` — **zero external dependency on `open-capture` or third-party editors**:

```bash
$E2E_ACCEPT polish \
  --dir /tmp/accept-run \
  --idle-speed 4 \
  --zoom 1.35 \
  --max-zooms 12 \
  --min-zoom-gap 2500 \
  --crf 25 \
  --format mp4 \
  [--redact 1020,18,230,34]
```

What `polish` does automatically:
1. **Piecewise Idle Acceleration**: Any `waitFor` / navigation span `>= 2.2s` recorded in `timeline-events.json` is accelerated (`4x` default) via `trim` + `setpts`, overlaying a pure-Node generated `>> 4x FAST` RGBA badge (no `libfreetype` dependency required).
2. **Throttled Target Camera Zoom**: Compact assertion target bounding boxes (`rect`) receive smooth static-segment `crop` + `lanczos` `scale` framing (`1.35x` default), capped at `--max-zooms 12` (prioritizing failed → refuted → `data-fidelity`/`negative`/`error` → rest) with `--min-zoom-gap 2500` ms spacing and default `--crf 25` to prevent file bloat.
3. **Semantic Highlight & Chroma-Safe Redaction**: Draws `#22c55e` (pass) / `#ef4444` (fail) assertion target frames and stamps `>= 6px` padded, even-pixel-aligned `#111318` opaque privacy masks over `redactSelectors` and `--redact` coordinates (preventing `yuv420p` 2×2 chroma edge bleed).
4. **Freeze Quality Check**: Runs FFmpeg `freezedetect` on the rendered output to report any unexpected >4s frozen spans.
5. **Exact Bidirectional Timeline Remapping**: Piecewise-linearly remaps every scenario `[videoStartMs, videoEndMs]` and every assertion `videoAtMs` in `report.json` onto the edited `polished.mp4` timeline and re-renders `report.html`, so clicking any assertion tick seeks to the exact edited frame.

## 3. Opt-In Live Progress Dashboard (`--live` / `E2E_LIVE=1`)

Pass `--live` (or set `E2E_LIVE=1`) across `contract`, `recon`, `plan`, `run`, `probe`, `polish`, `verifier`, `judge`, or `verify-all` to incrementally write:
- `live-state.json` (atomic temp+rename snapshot)
- `live-history.jsonl` (append-only event & transition log)
- `live-report.html` (auto-refreshing while running via `file://`, or zero-flicker HTTP polling via `e2e-accept progress --dir <dir> --serve`)

Tracks stage status, overall progress bar, filterable scenario todo list (`All`/`Fail`/`Fixed`/`Todo`), `red→green` and `refuted→proven` recovery transitions, `qualitySignals` warnings, latest screenshot frame, and direct links to `report.html` and the recording.

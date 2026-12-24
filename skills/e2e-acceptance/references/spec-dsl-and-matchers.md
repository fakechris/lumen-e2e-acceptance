# Declarative Spec v2 DSL, Matchers & Falsifiability Mutations

## 1. Spec Structure (`scenario.spec.mjs`)

Specs export a declarative object. Imperative runner functions, `s.assert(..., true)`, `page.evaluate`, `addInitScript`, `setContent`, and `page.route` are statically rejected by `spec-loader.mjs`.

```js
export default {
  id: "spec-routine-console",
  title: "Routine Console Acceptance",
  contractHash: "sha256:...",
  covers: ["R1", "R2"],
  viewport: { width: 1360, height: 860 },
  redactSelectors: ['input[type="password"]', "[data-redact]"],
  unverified: [
    { nonGoalId: "N1", reason: "External webhook skipped per safety boundary" }
  ],

  given: [
    {
      action: "http",
      fixture: true,
      method: "POST",
      url: "http://127.0.0.1:7786/api/dev/seed",
      as: "seedData",
      body: { runs: [{ id: "r1", output: "real-run-42" }] },
      emptySeedBody: { runs: [] }
    },
    { action: "goto", url: "http://127.0.0.1:7786/" },
    { action: "waitFor", until: "dom", locator: { testId: "run-list" }, state: "visible" }
  ],

  scenarios: [
    {
      id: "S1",
      title: "It should render the seeded run output from the live API",
      covers: ["R1"],
      dimensions: ["happy", "data-fidelity", "integrity"],
      steps: [
        {
          id: "S1.1",
          do: { action: "click", target: { testId: "run-row-1" } },
          expect: [
            {
              id: "A1",
              covers: ["R1"],
              dimension: "happy",
              kind: "net",
              request: { method: "GET", urlIncludes: "/api/runs" },
              matcher: "status",
              value: 200,
              falsifiableBy: "m2",
              fact: "GET /api/runs succeeded with HTTP 200"
            },
            {
              id: "A2",
              covers: ["R1"],
              dimension: "data-fidelity",
              kind: "dom",
              locator: { testId: "detail-output" },
              matcher: "textEqualsRef",
              ref: "seedData",
              refPath: "runs.0.output",
              falsifiableBy: "m4",
              fact: "Detail panel matches exact API response payload"
            },
            {
              id: "A3",
              covers: ["R1"],
              dimension: "integrity",
              kind: "integrity",
              matcher: "allClean",
              falsifiableBy: "m2",
              fact: "Zero console errors, pageerrors, or failed requests"
            }
          ]
        }
      ]
    }
  ]
};
```

## 2. Allowed `do` / `given` Actions

- `goto`: `{ action: "goto", url, waitUntil?: "domcontentloaded" | "networkidle" }`
- `click` | `dblclick` | `hover`: `{ action: "click", target: Locator, surface?: "main" | "popup-1" }`
- `fill` | `type`: `{ action: "fill", target: Locator, value: "...", sensitive?: true }`
- `press`: `{ action: "press", key: "Enter" | "Escape" | "Meta+k", target?: Locator }`
- `select` | `check` | `uncheck`: `{ action: "select", target: Locator, value: "..." }`
- `waitFor`:
  - `{ action: "waitFor", until: "response", url: "/api/jobs", status?: 200, timeoutMs?: 30000 }`
  - `{ action: "waitFor", until: "dom", locator: Locator, state?: "visible" | "hidden" }`
  - `{ action: "waitFor", until: "popup", popupSurface?: "popup-1" }`
  - `{ action: "waitFor", until: "networkidle" }`
- `openPopup`: `{ action: "openPopup", target: Locator }` (clicks target and registers new window as `popup-1`, `popup-2`, ...)
- `closeSurface`: `{ action: "closeSurface", surface: "popup-1" }`
- `resize`: `{ action: "resize", width: 390, height: 844 }`
- `reload` | `goBack`: `{ action: "reload" }`
- `read`: `{ action: "read", locator: Locator, property?: "text" | "value" | "attr", attr?: "...", as: "varName" }`
- `http` (**allowed only in `given` with `fixture: true`**): `{ action: "http", fixture: true, method: "POST", url, body, emptySeedBody?, as?: "varName" }`
- `raw` (escape hatch): `{ action: "raw", fn: async ({ page, vars }) => { ... }, justify: "Why declarative actions cannot express this" }` — **Warning**: marks step expectations `synthetic: true` (excluded from `must` coverage in Gate `G1`).

## 3. Locators (`Locator`)

Overbroad `html`, `body`, `*`, or `:root` selectors are statically rejected. Supported keys:
- `{ testId: "submit-btn" }`
- `{ role: "button", name: "Save" }` (or regex string `"/Save|Submit/i"`)
- `{ label: "Email address" }`
- `{ placeholder: "Search..." }`
- `{ text: "Order confirmed", exact?: true }`
- `{ css: ".panel-card .status-badge" }`
- Modifiers: `hasText: "..."`, `nth: 0`

## 4. Expectation Kinds & Matchers

Every expectation automatically captures `actual`, `matchCount`, `shots/<id>.png`, and `dom/<id>.html`.

| `kind` | Matchers | Key Fields |
|---|---|---|
| `dom` | `textEquals`, `textIncludes`, `textNotIncludes`, `textMatches`, `textEqualsRef`, `textIncludesRef`, `valueEquals`, `valueIncludes`, `visible`, `hidden`, `countEquals`, `countAtLeast`, `attrEquals`, `attrIncludes`, `hasClass`, `notHasClass`, `enabled`, `disabled`, `noOverflowX` | `locator`, `value` (or `ref` + `refPath`), `attr` |
| `net` | `status`, `countEquals`, `countAtLeast`, `bodyIncludes`, `bodyJsonPath`, `noRequest` | `request: { method?, url? | urlIncludes?, sinceStep? }`, `value`, `jsonPath` |
| `integrity` | `allClean`, `noConsoleErrors`, `noPageErrors`, `noFailedRequests`, `noErrorStatus` | `scope?: "run" | "step"` |
| `state` | `persistsAcrossReload` | `locator`, `innerMatcher` (e.g. `"valueEquals"`), `value`, `waitAfterReload?` |
| `a11y` | `roleExists`, `hasAccessibleName` | `locator`, `value?` |
| `privacy` | `secretAbsent` | `patterns?: ["/custom-secret-regex/"]` |
| `perf` | `withinMs` | `value` (ms budget; soft diagnostic) |

## 5. Choosing `falsifiableBy` (`m1`..`m4`)

Every expectation must declare which negative-control mutation in `e2e-accept probe` will turn it RED:
- `m1` (**Baseline Server**): Runs the spec against `--base-url <old-worktree-url>`. Best for newly added PR behavior when a base commit instance is running.
- `m2` (**Network / Route Fault**): Returns HTTP 500 on matched API routes and injects a fault signal. Best for `kind: "net"`, `kind: "integrity"`, and async API-driven UI states.
- `m3` (**DOM / Secret Mutation**): Corrupts/hides the matched target element (or un-hides present hidden elements, adds horizontal overflow for `noOverflowX`, or injects a canary `sk-...` token for `privacy.secretAbsent`). Vacuous assertions or typo locators that still stay green are caught as `refuted`!
- `m4` (**Empty Seed**): Switches `given` `http` fixtures to `emptySeedBody` and returns empty collections on `GET /api/*`. Best for `data-fidelity` and list/detail rendering assertions.

# Contract v2 Schema, 16-Dimension Policy & 30-Scenario Checklist

## 1. `contract.json` Structure

`contract.json` freezes acceptance scope with a deterministic SHA-256 `hash` before any scenario code is written:

```json
{
  "version": 2,
  "id": "acc-20261223-checkout",
  "hash": "sha256:...",
  "subject": {
    "repo": "my-web-app",
    "commit": "40d98378",
    "baseCommit": "a1b2c3d4",
    "changedFiles": ["src/pages/Checkout.tsx", "src/api/orders.ts"]
  },
  "requiredGlobalDimensions": ["integrity"],
  "requirements": [
    {
      "id": "R1",
      "text": "Submit order and display real order ID returned by POST /api/orders",
      "source": "user_request",
      "priority": "must",
      "dimensions": ["happy", "data-fidelity"],
      "risk": "high"
    },
    {
      "id": "R2",
      "text": "Preserve coupon and shipping draft across validation error and page reload",
      "source": "pr_diff:src/pages/Checkout.tsx",
      "priority": "must",
      "dimensions": ["negative", "persistence"],
      "risk": "medium"
    }
  ],
  "nonGoals": [
    {
      "id": "N1",
      "text": "Real Stripe live-card charge",
      "reason": "Test environment uses local sandbox ledger only"
    }
  ]
}
```

If you edit `contract.json` manually during step 2 (before running `run`), re-freeze its hash by running a tiny Node one-liner or passing `--requirements-json` to `e2e-accept contract`:

```bash
node -e 'import("./src/contract.mjs").then(m => m.saveContract("/tmp/accept-run/contract.json", JSON.parse(fs.readFileSync("/tmp/accept-run/contract.json","utf8"))))'
```

## 2. 16-Dimension Policy Table

Every `must` requirement declares which dimensions apply. Gate `G4` checks that every declared dimension on a `must` requirement (plus global `integrity`) has at least one passing assertion:

| Dimension | When Required | Required Proof |
|---|---|---|
| `happy` | Every `must` requirement | Primary user interaction + concrete `dom` or `net` expectation |
| `integrity` | Global across all runs | `kind: "integrity"`, `matcher: "allClean"` (0 console/page/request errors or 5xx) |
| `data-fidelity` | Displaying backend/API/DB data | Compare rendered DOM against real API/seed value (`textEqualsRef` / `bodyJsonPath`), never static placeholders |
| `negative` | Forms, inputs, toggles, guards | Invalid/conflicting action shows guard/error UI and preserves prior valid state |
| `empty` | Lists, tables, feeds, search | Empty dataset renders explicit empty-state UI with zero runtime errors |
| `error` | Async calls, APIs, background jobs | HTTP 4xx/5xx or timeout renders honest error UI and recovery path |
| `boundary` | Lengths, counts, pagination | Overlong text or boundary count wraps/truncates/paginates cleanly |
| `persistence` | Saved state, drafts, preferences | `kind: "state"`, `matcher: "persistsAcrossReload"` proves survival across `page.reload()` |
| `concurrency` | Submit buttons, async mutations | Rapid repeat click triggers mutation once without duplicates |
| `permission` | Auth, roles, session expiry | Unauthenticated/unauthorized access is blocked and leaks zero protected data |
| `responsive` | Layout changes, mobile support | `resize` to `390x844` + `matcher: "noOverflowX"` and key control visibility |
| `i18n` | Localized copy / multi-language | Locale switch shows translated copy without raw i18n keys |
| `keyboard` | Modals, command palettes, forms | Real `press` (`Tab`, `Enter`, `Escape`) drives focus and submission |
| `a11y` | Interactive controls | `kind: "a11y"` (`roleExists`, `hasAccessibleName`) |
| `privacy` | Credentials, tokens, PII | `kind: "privacy"`, `matcher: "secretAbsent"` + `redactSelectors` mask |
| `regression` | Shared component edits | At least one expectation verifies adjacent existing flow still works |

## 3. 30-Scenario Anti-Omission Checklist

Review these 30 failure modes when finalizing `contract.json`:
1. **Primary (`C01–C05`)**: First-time empty->create->render; repeat idempotency; full create->run->inspect->history chain; deep-link load; mid-flow back/forward/reload.
2. **Data & State (`C06–C11`)**: Zero-item empty state; large list pagination/scroll; overlong text wrapping; special chars/emoji/XSS text rendering; reload/tab persistence; isolated temp HOME/DB.
3. **Errors & Boundaries (`C12–C18`)**: HTTP 4xx/5xx; disconnect/timeout; malformed/partial payload; rapid double-click/two-tab concurrency; logged-out/wrong-role guard; mid-session expiry; retry recovery.
4. **Interaction (`C19–C22`)**: Form validation (blank/whitespace/format); keyboard Tab/Enter/Escape/focus-trap; copy/export/download fidelity; multi-tab popup / OAuth callback (`openPopup` + `surface: "popup-1"`).
5. **Presentation (`C23–C26`)**: `390x844` narrow viewport (`noOverflowX`); locale switch; UTC vs local timestamp formatting; accessible roles/names.
6. **Security & Integrity (`C27–C30`)**: Secret/PII absence in DOM/URL/console; zero console/page/network errors; external channel non-goal safety; adjacent workflow regression.

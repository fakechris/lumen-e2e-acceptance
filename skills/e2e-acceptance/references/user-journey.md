# User journey mode

Disabled by default. Run only on an explicit user request for this mode. Standard acceptance, BDD and functional walks never activate it. Keep its results separate.

Host-run acceptance from a clean start. The unit of evidence is a person accomplishing a goal through the product, including any handoff to another person. A scripted replay can reproduce a finding later. It cannot establish first-use discoverability.

## Coordinator only — before anyone touches the product

1. Freeze a short `journeys/scope.md` under the persistent output directory. Record build, distribution channel, environments, roles, goals, observable outcomes, required real integrations, permitted simulations, safety limits and evidence needed. Use the user's intent and product promises. Do not prescribe navigation. Keep this document private from operators.
2. Allocate an isolated empty home, profile per person, storage and database per environment. Record the initial state without writing to it. Start at the normal public entry point for the distribution being tested. For an installable product give the person the installer and normal user-facing instructions. A developer-launched instance only proves the journey from that point. Record installation as unverified if it was required. For hosted products start signed out at the public landing page.
3. Provision infrastructure only. Normal migrations and shipped defaults may run. Document them. No fixture imports, pre-created product identities, login cookies, copied sessions, onboarding flags, injected tokens, prepared organizations, memberships, conversations, balances or resources. Do not delete shipped examples to manufacture an empty screen. Require the actors to create their own working data. Treat a returning session as valid only when created during this run.
4. Launch fresh-context operators with separate real browser or native UI sessions and a separate read-only verifier. Restrict tools by role where possible. Never fork coordinator history, expose test artifacts, or reuse an agent who has seen the routes. If isolation or delegation is unavailable, document the limitation. A solo walkthrough is useful evidence but cannot establish independent acceptance.

## Simulation boundary

Use real product code, authentication checks, workers and storage. A mock may replace an explicitly permitted external dependency at its normal service boundary. Record the endpoint alias, behavior, limitations and affected claims. Give actors only normal user inputs through safe channels. Never intercept product UI requests, synthesize success screens or write the expected result into the store.

| External substitute | What can be observed | What stays unverified |
| --- | --- | --- |
| Test identity provider with a visible sign-in page | Redirect, callback validation, first-account creation and session behavior in the app | Production provider login and policies |
| Local mail sink with a user-facing inbox | Delivery into that inbox and a recipient following the actual invitation | External delivery |
| Model endpoint returning synthetic responses and usage | Real app requests, accounting, budget enforcement and audit for those responses | Real inference, provider metering and charges |
| Simulated compute provider | App-side lifecycle requests and displayed status | Real execution, isolation, transfer of real files and resource destruction |

A requested real integration cannot be satisfied by its substitute. If the app itself provides the capability under test, keep it real. Collect evidence before any cleanup. Never incur charges, send outside messages or touch live user resources without authorization.

## Dispatch only this brief to each operator

> You are [person and prior knowledge]. You want [business outcome]. Begin at [installer, app icon or public entry]. You have [ordinary user inputs and access to your own inbox]. Stay within [safety and spending limits]. Use only what a person can see and do through the product and normal user-facing help. Decide your next move from the current screen. Record what you expected, what happened, where you hesitated and what you could or could not finish. Save redacted screen evidence in [private directory]. If stuck, try a plausible alternative from the interface, then report the obstacle without asking for the solution. Do not use source, tests, developer tools, hidden state, APIs, scripts or database access.

Allow single visible interactions via UI tools, including visible accessibility labels. For screen-only requests use rendered pixels and ordinary input only. No precomputed action menu, random draw, scripted navigation, hidden selectors, internal URLs or hints from the coordinator. Observe the new screen after each meaningful action. A person may use a link actually delivered to their inbox. Record the visible cue, action and result at decisions, handoffs, errors and completion. Avoid capturing credentials, invite URLs and personal data.

## Coordinate real handoffs

Adapt roles to the product. These are examples of separate goals, never a shared checklist or a fixed set of five agents.

| Person | Example goal |
| --- | --- |
| New individual | Produce a useful project deliverable and find it again when you come back to continue work. |
| First administrator | Enable a new colleague to work within a spending limit and later account for their usage. |
| Colleague | Use the invitation you receive to finish an assignment and leave the work accessible to your successor. |
| Successor | Continue the colleague's work without their credentials and retire the temporary resource when finished. |
| Curious newcomer | Find out what else you can do with your work and whether you can recover from changing your mind. |

Start independent journeys on separate clean instances. People collaborating on a goal share the same product instance and durable objects, never a browser profile. Start a dependent role when the real prerequisite arrives. If no invite arrives, preserve the blocked handoff and investigate separately. Never paste a database token, grant a membership or tell someone the missing route. Send tasks back to the original person when the outcome calls for it. Have them close and reopen the product and continue meaningful work on their own earlier data. Distinguish relaunch from an actual elapsed day.

For broad exploration, record discovered pages, nested menus, actions, dead ends and unvisited branches per role. Compare against any known inventory only after unaided exploration. If full menu coverage was requested, report missing branches explicitly. A guided follow-up must be labeled assisted. Do not credit it to the first attempt.

## Independent verification and decision

After the attempt, the verifier gets the frozen outcomes, redacted observations and object aliases. Correlate each actor's actions by environment, identity, object, revision and time with applicable read-only API, SQL, files or JSONL, audit and provider records. Check for partial writes, duplicates, unauthorized visibility, residual records and discrepancies after a return or permitted restart. Distinguish intentional retention from leaks. Never repair state, complete a step or coach an operator. A backend success cannot clear a visible failure.

Save `journeys/<environment>/<role>/events.jsonl` and redacted screenshots or video. Write `journeys/summary.md` with a row per goal and handoff:

| Goal and role | Starting state | Visible outcome and evidence | Independent evidence | Real or simulated dependencies | Finding and status |
| --- | --- | --- | --- | --- | --- |

- Record confusion, unexpected defaults, retries, missing feedback, abandonment and assistance even if the task eventually succeeds. Separate observed friction from confirmed defects and environment limitations.
- FAIL for a confirmed violation of a required outcome. INCONCLUSIVE for missing proof, skipped required steps, unsupported independence, seeded shortcuts, assistance on an unaided goal or a required real service replaced by a mock. Otherwise PASS for the scoped journey. Failures take precedence. Explicitly label a simulated pass and list unverified real-world claims.
- Preserve the first attempt. After a fix replay the symptom separately, then repeat the affected journey from a clean start with a fresh person. Never substitute an informed retry for first-use evidence.

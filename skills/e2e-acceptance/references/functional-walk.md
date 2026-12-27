# Independent functional walks and recovery checks

The host coordinates this work on the real application. Keep the BDD runner, explorers and blind verifier separate. Finish the requirement run first. A red BDD result still permits exploration of unaffected surfaces when safe. Record any blocked paths.

## Set up the run

Create `<out>/walks/summary.md` before dispatch. Record build, contract hash, user goals, actual environment matrix, allowed operations, applicable checks, time or transition budget, and one row per environment × assigned explorer. Include all requested configurations. Distribute environments across explorers and cover each one, even when there are more environments than agents. Do not infer coverage of another backend from a shared UI. Mark planned rows pending until evidence arrives.

Default to three fresh-context subagents when delegated work is allowed. Give them different starting areas or roles, independent seeds, browser profiles, synthetic records and artifact directories. Use separate app/DB instances for interfering writes, restarts or faults. Serialize on a resettable sandbox if necessary. Never share the BDD data set. If a host limits concurrency, run explorers in waves. If fresh agents are unavailable, perform separate browser walks yourself, disclose the loss of independence and mark the layer incomplete. Never invent agent results.

### Dispatch brief (fill in for each explorer)

> You are a user trying to accomplish [goal] with [role] on [isolated URL/environment]. Start near [entry area]. Use [synthetic data namespace], [seed], [budget], [allowed actions and safety boundaries] and save evidence in [private output directory]. Drive a real browser yourself. Discover options from the current UI. Follow the discovery loop below. Return a replayable trace, observed capability outcomes, suspicious behavior, blockers and redacted evidence paths. Do not fix the product.

Supply the discovery loop and evidence format with the brief. Do not fork parent history or share source, tests, diffs, scenario names, selectors, expected sequences, prior failures, BDD artifacts or other explorers' traces. Provide access through the isolated runtime, never embed secrets in the brief or logs. Collect traces before comparing results. The coordinator can inspect implementation details for corroboration **after** independent discovery.

## Discovery loop

1. Start from a visible entry point. State a user intent and the observable rule that should hold, based on product semantics, visible promises or domain constraints. Note ambiguous expectations as questions.
2. At each decision, inspect the live menus, controls, object state and available navigation. List safe, relevant actions in stable order. Prefer unseen transitions and adjacent capabilities that reuse the same object. Exclude irreversible actions on real data, external effects and out-of-scope paths.
3. Draw among those choices with a seeded generator. For example, use a nonzero unsigned 32-bit seed and advance with `s = (Math.imul(1664525, s) + 1013904223) >>> 0`, choosing index `Math.floor(s / 4294967296 * choices.length)`. Record the ordered choices and chosen index. Recompute choices after each action. Explain any deliberate detour to investigate a symptom.
4. Carry state across screens. Vary the order, interrupt or revisit an operation, then complete a useful task. Check the result through a second entry point. Ask what should survive, disappear, remain unique or stay inaccessible. Capture expected and actual values before moving on. A click, a 200 response or a clean console alone proves no capability.
5. Continue until the agreed budget or safe options are exhausted. Each explorer must demonstrate an unexpected combination and a checked user outcome, or document a gap. Compare with BDD only after collecting traces. If the walks only repeat scripted sequences, send a fresh explorer to another area with a new seed. Record the gap if no novel path can be exercised.

Append one record per transition to `walks/<environment>/<explorer>/trace.jsonl`. Include step, seed/state, starting screen and object alias, choices, index, action, synthetic inputs, timing or concurrency order, expected rule, actual state, and paths to redacted screenshots or network evidence. Record the initial fixture and generator version. A seed alone cannot reproduce a changing UI. Preserve the exact ordered actions too.

## Corroborate persistent state

For each in-scope backend and distinct persistent capability exercised, follow the **same synthetic object** through all applicable observations. Also investigate every suspected inconsistency. Capture before/after values and correlate by stable ID, tenant and revision.

| Observation | Evidence |
| --- | --- |
| UI | Visible value and count after the operation and after leaving and returning |
| API | Fresh authorized read of the same object, including relevant fields and status |
| SQL | Read-only query against the isolated database, with scoped row counts, values and related records |
| Restart | Restart the dedicated app against the same store, open a fresh session and repeat the reads. A page reload alone cannot prove durability. |

Respect documented consistency windows. Record timestamps and convergence, including stale reads. Never repair state with SQL. For a different storage model use the actual authoritative store and label it accurately. If a layer does not exist, explain why it is inapplicable. Missing access or an unsafe restart is an evidence gap for an applicable check.

## Exercise faults and recovery

Assess each risk below against the feature. Only inject faults on an authorized, disposable instance with a known restore procedure. Snapshot the baseline, bound the disruption, restore in a finally path and confirm health and data integrity before continuing. Stop on uncertain isolation or failed cleanup. Never disrupt shared services or alter shared credentials. Keep original failure evidence separate from negative-control probes.

| Risk | Controlled exercise | Check during failure and after restoration |
| --- | --- | --- |
| Database unavailable | Interrupt only the test instance's DB connection during a relevant operation | Honest error or pending state, no partial commit, successful recovery |
| Write denied | Use a dedicated read-only test identity for a write | No false success, persisted state unchanged, retry under normal access |
| Slow network | Throttle the isolated browser connection around submission | Pending and retry behavior, no lost input or duplicate effect |
| Concurrent conflict | Use two isolated sessions on one reserved synthetic object | Compare final revisions and user feedback with the product's conflict policy |

Verify the fault actually occurred. Recheck affected state across applicable layers after recovery. Record skipped risks individually with reasons. A mutation probe tests an assertion's sensitivity and cannot establish product recovery.

## Reproduce, regress and report

- Preserve the original trace and evidence. Reproduce from a clean fixture on the same build with the recorded inputs, timing and fault schedule. Minimize the sequence while retaining the failure. Record reproduction frequency and affected environments. A clear violation remains a failure even if intermittent. Unresolved suspicions remain open.
- After discovery, encode confirmed defects as focused regression checks. Keep the frozen requirements intact. Where the DSL cannot express the failure, retain a separate replay procedure. Demonstrate failure on the affected build when available. If fixes are in scope, replay the minimized and original walks on the fixed build, repeat affected consistency and fault checks, rerun the full BDD contract and try a fresh seed. Otherwise hand off the reproduction and mark regression pending.
- Complete `walks/summary.md` with one row per planned assignment, novel transitions beyond BDD, seed, capability and expected vs actual result, trace links, four-way comparisons, fault and cleanup results, defects and replay status. Include negative observations and precise gaps. Redact secrets and private data before saving. Report only sampled paths as explored.

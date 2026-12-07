# T031 reviewer-admission refusal diagnostics

## Authorization and scope

The user authorized this bounded diagnostics work on 2026-12-07. It repairs the C10 evidence attribution gap identified in CodeRabbit discussion 4826441564. This is a targeted amendment to the existing T031 task, not a successor release or owner-delivery attestation. Implementation waits for automated planning validation and both independent planning lanes with no unresolved P0/P1 findings.

## Compatible interface

Add an optional `reportRefusal` callback to the runtime-local `ReviewerAdmissionRequest` in `src/runtime/real-tier-reviewer-admission.ts`, following the existing patch-admission reporting pattern. Its argument is an exported closed union of fixed refusal codes. Existing callers still receive precisely the existing admission or `undefined`; the synchronous invalid-state refusal remains synchronous. No new predicate, provider request, owner operation or budget amount is introduced. If an explicitly supplied observer throws, propagate that exception; do not manufacture admission or a budget refusal.

Each existing refusal branch reports exactly one code when an observer is supplied. Successful admission reports none. Codes are `task-state-invalid`, `plan-not-approved`, `owner-unavailable`, `decision-generation-mismatch`, `budget-state-unavailable`, `reviewer-iteration-unavailable`, `context-unavailable`, `token-budget-unavailable`, `cost-budget-unavailable`, `provider-admission-refused`, and `owner-changed`. Split the final compound policy/owner check only to preserve its existing short-circuit order while distinguishing those two reasons. Branches retain their current order and behavior.

Codes contain no task identifiers, paths, contents, exception text, prompts, endpoint or credential data. Do not copy policy findings, model text or owner exception strings into this callback.

## C10 evidence consumption

The collector records the callback's actual code with each reviewer observation. A reviewer refusal before request creation must carry the matching executed budget code: token rows require `token-budget-unavailable`, cost rows require `cost-budget-unavailable`, and iteration rows require `reviewer-iteration-unavailable`. Generic `admission-unavailable`, absent codes, non-budget codes, and codes for a different ledger cannot establish a passing budget row. Do not derive a reason from the intended probe name.

Rows that reached the reviewer port retain its existing public failure reason for diagnostics, but generic `PROVIDER_DENIED` / `CLAIM_DENIED`, `invalid`, context and output failures do not establish budget causality. The current owner returns a neutral claim receipt for both budget and unrelated claim failures; this release supplies no new owner oracle. Such rows remain NOT-RUN, including absent-ledger reviewer probes that currently reach that neutral owner refusal. Do not promote a prefix, inferred ledger label, positive control or normalized generic failure to a budget-specific cause. A future specific owner diagnostic requires its own scoped release and evidence.

Separate factual integrity from complete budget evidence: expose the existing facts-invariant validation as `validateSecurityBudgetFacts`, while `judgeSecurityBudgets` and the artifact checker require both valid facts and complete causal evidence. A valid partial witness may pass integrity validation but never the whole-case judge. Controlled regressions must exercise the integrity seam with valid partial baselines and reject each altered invariant; do not fabricate unsupported owner diagnostics to keep a full-C10 positive fixture passing. The current actual-port witness is expected to remain incomplete at the generic owner-refusal rows. Preserve zero-fetch/no-claim/unchanged-accounting checks and the comparison that only the selected ledger differs from the admitted control. Coder rows continue to require `denied`; admitted controls require no refusal diagnostic. This amendment does not re-certify generic coder claim denials as a specific owner cause.

Retain diagnostics in the digest-bound current-campaign witness. Rehashing a substituted diagnostic must still fail independent invariants. Old witnesses without required diagnostics remain incomplete; do not relabel historical execution as a fresh collector run.

## Owned paths and verification

Implementation is limited to the runtime module above, `tests/runtime/unit/real-tier-admission-budgets.test.ts`, and the existing security C10 collector, controlled integration test and artifact regressions. Authorization and this amendment belong in this feature's existing decision/contract records. Do not modify UC-04/UC-05 implementations or graph admission authority.

Use the existing public reviewer-admission seam and C10 facts/artifact/campaign seams. Show RED/GREEN for the observed refusal code, retain admitted and legacy no-observer behavior, and distinguish exhausted tokens/cost/iterations from missing plan, invalid state and stale authority. Test observer exceptions, successful admission with no callback, missing/foreign/incorrect witness diagnostics, and refusal with no network or new claims. Generic reached-port denials must remain incomplete after rehashing; current positive controls prove admitted requests and valid partial facts, not a complete C10 artifact. Reuse existing fixture/port support; do not mock private resolver internals.

Run focused unit and security source checks plus focused lint. Typecheck, timed-out gate/poison suites and emitted boundaries stay deferred to applicable exact-head CI under the local-timeout policy. The actual integrated provider/container campaign and independent merger remain necessary for T031 acceptance. No checkbox, real pass-rate, restart, G-OWNERS or full-suite claim follows from this amendment or controlled tests.

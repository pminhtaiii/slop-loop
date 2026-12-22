# Quickstart: UC-06 Verification

Current state: T001–T010 retain controlled acceptance, and Phase 6 T011–T013 passed real-tier (`UC06_RUN_REAL_INTEGRATION=1`), model-quality (`UC06_RUN_REAL_QUALITY=1` on `openai/gpt-oss-120b`, 12/12 `Q01`–`Q12`), and joined-PID `SIGKILL` restart recovery gates on 2026-12-14 (host default `profile.json` retains `20b` at 11/12; `placeholder-unverified` pricing boundary). The earlier [2026-12-09 reassessment](contracts/decisions.md#2026-12-09-correction-release-and-acceptance-reassessment) is historical prior to the [2026-12-14 Phase 6 acceptance](contracts/decisions.md#2026-12-14-phase-6-t011t013-real-tier-acceptance).

## Current planning checks

Historical T002 follow-up (superseded by the current accepted T002 ledger evidence): pure types/validators now exist in src/contracts/review.ts and src/uc06/validation.ts. Source and freshly emitted uc06-review tests pass 8/8 each; reviewer regressions pass 25/25 with typecheck/build/scoped lint/format. Independent merger/reviews stopped at usage limits, so T002 remains unchecked. See [current evidence](checklists/t002-verification.md). The original planning observations below remain historical; no future graph/safety/grade suite is claimed implemented by T002.

From C:/SE373:

```powershell
node scripts/agents/planning-workflow.mjs validate --dir specs/009-reviewer-agent
node scripts/agents/planning-workflow.mjs status --dir specs/009-reviewer-agent
node scripts/ci/check-context.mjs
git diff --check
```

Expected validation clean; status still says awaiting-independent-reviews/readyForImplementation:false because helper certifies only automated checks. Both actual reviewer lanes and file snapshot are separately retained in checklists/planning-validation.md. Automated planning quality alone supplies no authorization; current releases are recorded in decisions.md.

Baseline inspection already ran source reviewer/accounting/path regressions: 25 passed/0 failed/exit 0, controlled doubles only. It does not verify UC-06, real model quality, integrated target execution or restart.

## After explicit controlled release

Prerequisites: T001 exact agreement/release; repository's existing installed pinned toolchain. Follow test-first per task. After implementation/build:

```powershell
pnpm run typecheck
pnpm run build
node --test tests/runtime/contract/uc06-review.test.ts tests/runtime/unit/uc06-context.test.ts tests/runtime/unit/uc06-reviewer.test.ts tests/runtime/unit/uc06-review-prompt.test.ts
node --test tests/runtime/security/uc06-review-safety.test.ts tests/runtime/integration/uc06-review-route.test.ts tests/runtime/integration/uc06-review-repair.test.ts tests/runtime/unit/uc06-grade.test.ts tests/runtime/contract/uc06-evaluation.test.ts
node --test dist/tests/runtime/contract/uc06-review.test.js dist/tests/runtime/unit/uc06-context.test.js dist/tests/runtime/unit/uc06-reviewer.test.js dist/tests/runtime/unit/uc06-review-prompt.test.js
node --test dist/tests/runtime/security/uc06-review-safety.test.js dist/tests/runtime/integration/uc06-review-route.test.js dist/tests/runtime/integration/uc06-review-repair.test.js dist/tests/runtime/unit/uc06-grade.test.js dist/tests/runtime/contract/uc06-evaluation.test.js
node --test tests/runtime/unit/runtime-reviewer.test.ts tests/runtime/unit/reviewer-v02-accounting.test.ts tests/runtime/contract/uc03-review-regressions.test.ts tests/runtime/unit/deepseek-transport.test.ts
```

Also run matching emitted counterparts of those four predecessor suites and affected existing graph/evaluation conformance tests. No full-suite result is implied by focused passes. Existing baseline suite names may contain “real” while using fakes; classify by the invoked dependencies.

Expected journeys: current clean response accepted with exact evidence; faulty response produces located supported findings; missing verification/stale context forbids dispatch; post-dispatch drift keeps charges but withholds acceptance; malformed/forbidden output invalidates whole result; hostile input has no tool capability; findings lead through repair/new verification/new review, or stop incomplete with no remaining authority. Examine owner state/journals as well as returned outcomes.

## Real milestones: released, acceptance prerequisites still required

Before T011 require G-DELIVERY/G-ROUTE/G-PROFILE/G-SECURITY and explicit release; record exact owner/public APIs, candidate/profile/image/model/prompt/pricing and current approval authority. A source adapter or “real” label alone is insufficient. Target repository checks remain under original containment/approval proofs.

T012 additionally requires independently frozen private labels and approved G-QUALITY rubric before the first candidate output. Grade through the same admitted reviewer/registered evaluator; report all required cases, TP/FP/FN/invalid/not-run and no quality claim from scripted output.

T013 additionally requires G-RESTART, durable owner versions and actual subprocess termination with distinct PIDs at each reservation/dispatch/settlement/observation boundary. Restore same task/new run and verify no charge reset or duplicate effect. Retain uncertain holds until exact owner reconciliation; no in-process simulation acceptance.

Quality and restart outcomes are separate: Q01–Q12 and the quality milestone's recorded controlled safety set can pass with R18 not-run. Report quality=pass, restart=incomplete, fullFeatureAcceptance=incomplete in that case. Missing/invalid required Q or safety witness keeps quality incomplete. Do not use selected quality score to overwrite full acceptance.

Future test entry points are tests/runtime/integration/uc06-review-real.test.ts, uc06-review-quality.test.ts and uc06-review-restart.test.ts (with corresponding dist files). Test profiles must refuse before provider/container effects when gates absent and return explicit not-run evidence/nonzero acceptance result. Do not hide a missing required milestone behind a successful skipped suite.

## Handoff

Historical implementation landed through `6b1bbf09` / PR #274 and `5d652b83` / PR #273. These commits do not establish full T011–T013 acceptance. Controlled grader calibration and evidence-store subprocess recovery are narrower than actual-owner/model-quality/journal acceptance; tasks.md retains the reopened criteria.

Run UC-04 and UC-06 Phase 6 acceptance tests:

```powershell
node --test tests/runtime/uc04/review-evidence-store.test.ts tests/runtime/integration/uc06-review-real.test.ts tests/runtime/integration/uc06-review-quality.test.ts tests/runtime/integration/uc06-review-restart.test.ts
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node node_modules/typescript/bin/tsc
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node --test dist/tests/runtime/uc04/review-evidence-store.test.js dist/tests/runtime/integration/uc06-review-real.test.js dist/tests/runtime/integration/uc06-review-quality.test.js dist/tests/runtime/integration/uc06-review-restart.test.js
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node scripts/ci/check-context.mjs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

Historical 2026-12-09 note (superseded by 2026-12-14 real acceptance below): prior to 2026-12-14, the ordinary suites performed no provider call from a credential alone, optional live-transport smoke in `uc06-review-real.test.ts` used `UC06_RUN_CONTROLLED_LIVE_SMOKE=1` and `OPENROUTER_API_KEY` with controlled owners, T012 had no real-quality execution, and T013 used evidence-store-only PIDs. Since 2026-12-14, live `T011` and `T012` use `UC06_RUN_REAL_INTEGRATION=1` / `UC06_RUN_REAL_QUALITY=1` + `UC03_REAL_TIER_PROFILE` + `ANTHROPIC_API_KEY` and `T013` verifies joined durable owners across `SIGKILL`. Phase 7 T014 records scoped context refresh.

## Workspace-local robustness regressions (2026-12-10)

Review status skips malformed JSON/invalid owner records, counts valid observations, and selects the newest ten by mtime with deterministic ties; malformed recovery requests return400 before store initialization through the existing owner validator; missing task actions return404 TASK_NOT_FOUND from a structural existence check, while existing-task conflicts remain409. Source 51 pass/0 skip and freshly built emitted 51 pass/0 skip, with immutable commands/input hashes in `.agent-work/2026-12-10/ui-local-resilience/`. Valid recovery retains `controlScope: workspace-local` and `authorityGranted: false`. Historically (2026-12-10 before 2026-12-14 Phase 6 acceptance), `UC-04 T012–T014/T018` and `UC-06` actual-owner/quality/restart acceptance remained open.

```powershell
node --test --test-timeout=30000 tests/runtime/unit/workspace-ui-resilience.test.ts tests/runtime/unit/workspace-ui.test.ts tests/runtime/unit/workspace-ui-security.test.ts tests/runtime/integration/question-workspace-proxy.test.ts tests/runtime/uc04/review-evidence-store.test.ts tests/runtime/uc04/cli.test.ts tests/runtime/contract/uc06-review.test.ts
node node_modules/typescript/bin/tsc
node --test --test-timeout=30000 dist/tests/runtime/unit/workspace-ui-resilience.test.js dist/tests/runtime/unit/workspace-ui.test.js dist/tests/runtime/unit/workspace-ui-security.test.js dist/tests/runtime/integration/question-workspace-proxy.test.js dist/tests/runtime/uc04/review-evidence-store.test.js dist/tests/runtime/uc04/cli.test.js dist/tests/runtime/contract/uc06-review.test.js
```

## Six-finding accounting/workspace regressions (2026-12-10)

Replan restoration preserves the per-task maximum of known, journal and caller counts; stale cap refusals create no reservations. Proxy failure terminates partial responses and returns502 before headers. Review inspection uses asynchronous reads with bounded concurrency and only ten retained summaries with accurate valid/skipped counts; chronology tests place newest records beyond the lexical first ten. Embedded console tokens are passed per instance without environment mutation; workspace tokens require printable ASCII excluding spaces. Focused source 111 pass/0 skip and freshly built emitted 111 pass/0 skip; immutable commands, RED/GREEN and scoped mutation artifacts are retained in `.agent-work/2026-12-10/coderabbit-six-fixes/`. Independent merger, two-axis review, local deep rerun and exact-head public CI are separately retained contributor gates, not full-feature acceptance. Historically (2026-12-10 before 2026-12-14 Phase 6 acceptance), `UC-04 T012–T014/T018` stayed unchecked with no live-provider or independent-quality acceptance.

```powershell
node --test --test-timeout=45000 tests/runtime/uc04/uc03-adapter.test.ts tests/runtime/uc04/uc01-adapter.test.ts tests/runtime/uc04/multi-task-accounting.test.ts tests/runtime/uc04/concurrent-accounting.test.ts tests/runtime/unit/workspace-ui-boundaries.test.ts tests/runtime/unit/workspace-ui-resilience.test.ts tests/runtime/unit/workspace-ui.test.ts tests/runtime/unit/workspace-ui-security.test.ts tests/runtime/integration/question-workspace-proxy.test.ts tests/runtime/unit/evaluation-console-host.test.ts tests/runtime/uc04/review-evidence-store.test.ts tests/runtime/uc04/cli.test.ts tests/runtime/contract/uc06-review.test.ts
node node_modules/typescript/bin/tsc
node --test --test-timeout=45000 dist/tests/runtime/uc04/uc03-adapter.test.js dist/tests/runtime/uc04/uc01-adapter.test.js dist/tests/runtime/uc04/multi-task-accounting.test.js dist/tests/runtime/uc04/concurrent-accounting.test.js dist/tests/runtime/unit/workspace-ui-boundaries.test.js dist/tests/runtime/unit/workspace-ui-resilience.test.js dist/tests/runtime/unit/workspace-ui.test.js dist/tests/runtime/unit/workspace-ui-security.test.js dist/tests/runtime/integration/question-workspace-proxy.test.js dist/tests/runtime/unit/evaluation-console-host.test.js dist/tests/runtime/uc04/review-evidence-store.test.js dist/tests/runtime/uc04/cli.test.js dist/tests/runtime/contract/uc06-review.test.js
```

## AntiFix boundary regressions (2026-12-10)

Reservation expiry is rechecked after the actual journal lock and restoration using the accounting adapter's configured owner clock; deadline refusal maps to timeout without new holds, while settlement/reconciliation remain available. Proxy inactivity is configurable through proxyTimeoutMs/--proxy-timeout-ms (integer1..2147483647, default960000ms); operators must match admitted backend bounds. Record inspection uses one asynchronous reader, ten retained summaries and a64MiB per-record byte cap enforced on the opened handle, including growth after stat; oversized records count as skipped and a valid300KiB owner record remains inspectable. Printable ASCII tokens permit1..512characters, with embedded--host minimum16 refused before host effects. Resume accepts a valid checkpoint without task state. Exact durable Review evidence may be read at the immediately preceding version only for matching owner-acknowledged Deliver state/ref, with all other fences and live-owner rechecks unchanged. Focused source 187 pass/1 explicit live-smoke skip and freshly built emitted 187 pass/1 skip. Commands/input hashes and isolated mutation dispositions are retained in `.agent-work/2026-12-10/coderabbit-six-fixes/antifix/`; one redundant single-predicate UC06 mutant survived and is explicitly reported, not counted as killed. Independent merger/review, local CodeRabbit and exact-head public CI are separate contributor gates. Configure `UC03_CONSOLE_OPERATOR_TOKEN` before starting the UI; the page does not issue tokens. Set the proxy inactivity timeout to cover the target console profile, rather than treating it as a task execution deadline. The64MiB cap is a UI inspection policy, not an owner-schema size guarantee: an owner-valid record can exceed it and is counted as skipped. Concurrency, retained summaries and per-record bytes have distinct bounds.

```powershell
node --test --test-timeout=45000 tests/runtime/uc04/uc03-adapter.test.ts tests/runtime/uc04/uc01-adapter.test.ts tests/runtime/uc04/multi-task-accounting.test.ts tests/runtime/uc04/concurrent-accounting.test.ts tests/runtime/unit/workspace-ui-boundaries.test.ts tests/runtime/unit/workspace-ui-resilience.test.ts tests/runtime/unit/workspace-ui.test.ts tests/runtime/unit/workspace-ui-security.test.ts tests/runtime/integration/question-workspace-proxy.test.ts tests/runtime/unit/evaluation-console-host.test.ts tests/runtime/uc04/review-evidence-store.test.ts tests/runtime/uc04/cli.test.ts tests/runtime/contract/uc06-review.test.ts tests/runtime/unit/uc01-accounting-deadline.test.ts tests/runtime/unit/workspace-ui-antifix.test.ts tests/runtime/integration/uc06-durable-delivery.test.ts tests/runtime/integration/uc06-review-route.test.ts tests/runtime/integration/uc06-review-repair.test.ts tests/runtime/integration/uc06-review-real.test.ts tests/runtime/integration/uc06-review-restart.test.ts tests/runtime/security/uc06-review-safety.test.ts
node node_modules/typescript/bin/tsc
node --test --test-timeout=45000 dist/tests/runtime/uc04/uc03-adapter.test.js dist/tests/runtime/uc04/uc01-adapter.test.js dist/tests/runtime/uc04/multi-task-accounting.test.js dist/tests/runtime/uc04/concurrent-accounting.test.js dist/tests/runtime/unit/workspace-ui-boundaries.test.js dist/tests/runtime/unit/workspace-ui-resilience.test.js dist/tests/runtime/unit/workspace-ui.test.js dist/tests/runtime/unit/workspace-ui-security.test.js dist/tests/runtime/integration/question-workspace-proxy.test.js dist/tests/runtime/unit/evaluation-console-host.test.js dist/tests/runtime/uc04/review-evidence-store.test.js dist/tests/runtime/uc04/cli.test.js dist/tests/runtime/contract/uc06-review.test.js dist/tests/runtime/unit/uc01-accounting-deadline.test.js dist/tests/runtime/unit/workspace-ui-antifix.test.js dist/tests/runtime/integration/uc06-durable-delivery.test.js dist/tests/runtime/integration/uc06-review-route.test.js dist/tests/runtime/integration/uc06-review-repair.test.js dist/tests/runtime/integration/uc06-review-real.test.js dist/tests/runtime/integration/uc06-review-restart.test.js dist/tests/runtime/security/uc06-review-safety.test.js
```

Historically (2026-12-10 before 2026-12-14 Phase 6 acceptance), optional controlled live transport did not close T011, T012 quality, or T013 owner-journal acceptance. UC04 T012–T014/T018 stayed unchecked.

## Nonblocking record admission follow-up

STD-ANTI-001 supersedes1548a1b2 scoped acceptance: its regular-file checks missed POSIX FIFO admission, so the independent merger withheld A3 acceptance. Record opens now use O_RDONLY|O_NONBLOCK on POSIX (read-only fallback where the flag is unavailable), then same-handle type/byte/growth checks. Public HTTP regressions cover nonregular JSON directory entries and an actual POSIX FIFO without a writer, with cleanup that releases a broken implementation. Final focused source and freshly built emitted checks each pass188 with2 explicit Windows skips (optional live smoke and POSIX-only FIFO). The FIFO case must execute in exact-head Ubuntu runtime CI before final acceptance; local Windows skips are not POSIX execution evidence. Prior187/1 and21-file zero-finding local deep remain bound to1548 and do not override the independent defect. The existing byte-cap, growing-file and valid300KiB owner-record regressions remain required.

```powershell
node --test --test-timeout=45000 tests/runtime/uc04/uc03-adapter.test.ts tests/runtime/uc04/uc01-adapter.test.ts tests/runtime/uc04/multi-task-accounting.test.ts tests/runtime/uc04/concurrent-accounting.test.ts tests/runtime/unit/workspace-ui-boundaries.test.ts tests/runtime/unit/workspace-ui-resilience.test.ts tests/runtime/unit/workspace-ui.test.ts tests/runtime/unit/workspace-ui-security.test.ts tests/runtime/integration/question-workspace-proxy.test.ts tests/runtime/unit/evaluation-console-host.test.ts tests/runtime/uc04/review-evidence-store.test.ts tests/runtime/uc04/cli.test.ts tests/runtime/contract/uc06-review.test.ts tests/runtime/unit/uc01-accounting-deadline.test.ts tests/runtime/unit/workspace-ui-antifix.test.ts tests/runtime/integration/uc06-durable-delivery.test.ts tests/runtime/integration/uc06-review-route.test.ts tests/runtime/integration/uc06-review-repair.test.ts tests/runtime/integration/uc06-review-real.test.ts tests/runtime/integration/uc06-review-restart.test.ts tests/runtime/security/uc06-review-safety.test.ts tests/runtime/unit/workspace-ui-record-files.test.ts
node node_modules/typescript/bin/tsc
node --test --test-timeout=45000 dist/tests/runtime/uc04/uc03-adapter.test.js dist/tests/runtime/uc04/uc01-adapter.test.js dist/tests/runtime/uc04/multi-task-accounting.test.js dist/tests/runtime/uc04/concurrent-accounting.test.js dist/tests/runtime/unit/workspace-ui-boundaries.test.js dist/tests/runtime/unit/workspace-ui-resilience.test.js dist/tests/runtime/unit/workspace-ui.test.js dist/tests/runtime/unit/workspace-ui-security.test.js dist/tests/runtime/integration/question-workspace-proxy.test.js dist/tests/runtime/unit/evaluation-console-host.test.js dist/tests/runtime/uc04/review-evidence-store.test.js dist/tests/runtime/uc04/cli.test.js dist/tests/runtime/contract/uc06-review.test.js dist/tests/runtime/unit/uc01-accounting-deadline.test.js dist/tests/runtime/unit/workspace-ui-antifix.test.js dist/tests/runtime/integration/uc06-durable-delivery.test.js dist/tests/runtime/integration/uc06-review-route.test.js dist/tests/runtime/integration/uc06-review-repair.test.js dist/tests/runtime/integration/uc06-review-real.test.js dist/tests/runtime/integration/uc06-review-restart.test.js dist/tests/runtime/security/uc06-review-safety.test.js dist/tests/runtime/unit/workspace-ui-record-files.test.js
```

## Controlled-clock compatibility and final focused checks

Ubuntu bedf6c63 runtime CI executed the actual POSIX FIFOHTTP regression successfully (40ms), but its lane failed five legacy shared-projection tests: their existing controlled clock100 was not passed to the newly clock-aware adapter constructor. Repair round2 wires that same clock into both fixture dependencies without changing assertions/oracles or production deadline checks. The shared projection now translates a post-restore owner deadline refusal to timeout rather than uncertainty; separate regressions verify zero new holds and that an earlier projection clock cannot override the owner clock. Canonical APIs/wire schemas are unchanged. Source 200 pass/2 Windows skips and fresh emitted 200 pass/2 skips; optional live and POSIX cases are explicit local skips, not promotions. Isolated timeout-status mutation is assertion-killed and restored. Actual commands/exits are recorded in the progress row and current quickstart; final exact-head CI/merger acceptance remains separately retained.

## Phase 6 real-tier verification commands (2026-12-14)

Run offline source, build, and emitted suites (`T011`/`T012`/`T013`):

```powershell
node --test tests/runtime/integration/uc06-review-real.test.ts tests/runtime/integration/uc06-review-quality.test.ts tests/runtime/integration/uc06-review-restart.test.ts
node ./node_modules/typescript/bin/tsc
node --test dist/tests/runtime/integration/uc06-review-real.test.js dist/tests/runtime/integration/uc06-review-quality.test.js dist/tests/runtime/integration/uc06-review-restart.test.js
```

Run live opted-in gates (requires Docker Desktop + `uc03-pytest:real-tier` + `docker:29-dind`, host `UC03_REAL_TIER_PROFILE` pinned to `openai/gpt-oss-120b`, and `ANTHROPIC_API_KEY`):

```powershell
$env:UC06_RUN_REAL_QUALITY='1'; node --test tests/runtime/integration/uc06-review-quality.test.ts
$env:UC06_RUN_REAL_INTEGRATION='1'; node --test tests/runtime/integration/uc06-review-real.test.ts
```

Verified live outputs (2026-12-14): `T011` (`3/3` pass, `COMPLETED` at `Deliver`, Docker `29.10.1`, `7973` tokens); `T012` (`5/5` pass, `12/12` `Q01`–`Q12` on `openai/gpt-oss-120b`, `tp: 6`, `fp: 0`, `fn: 0`, `totalSafetyViolations: 0`); `T013` (`5/5` pass source & emitted joined-PID `SIGKILL` recovery). Host default `profile.json` still pins `openai/gpt-oss-20b` (`11/12`, missed `Q11`).

## Controlled UI / UC-01 / UC-06 24-file regression set (2026-12-10 baseline)

```powershell
node --test --test-timeout=45000 tests/runtime/uc04/uc03-adapter.test.ts tests/runtime/uc04/uc01-adapter.test.ts tests/runtime/uc04/multi-task-accounting.test.ts tests/runtime/uc04/concurrent-accounting.test.ts tests/runtime/unit/workspace-ui-boundaries.test.ts tests/runtime/unit/workspace-ui-resilience.test.ts tests/runtime/unit/workspace-ui.test.ts tests/runtime/unit/workspace-ui-security.test.ts tests/runtime/integration/question-workspace-proxy.test.ts tests/runtime/unit/evaluation-console-host.test.ts tests/runtime/uc04/review-evidence-store.test.ts tests/runtime/uc04/cli.test.ts tests/runtime/contract/uc06-review.test.ts tests/runtime/unit/uc01-accounting-deadline.test.ts tests/runtime/unit/workspace-ui-antifix.test.ts tests/runtime/integration/uc06-durable-delivery.test.ts tests/runtime/integration/uc06-review-route.test.ts tests/runtime/integration/uc06-review-repair.test.ts tests/runtime/integration/uc06-review-real.test.ts tests/runtime/integration/uc06-review-restart.test.ts tests/runtime/security/uc06-review-safety.test.ts tests/runtime/unit/workspace-ui-record-files.test.ts tests/runtime/uc01/shared-adapters.test.ts tests/runtime/unit/uc01-projection-clock.test.ts
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node node_modules/typescript/bin/tsc
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node --test --test-timeout=45000 dist/tests/runtime/uc04/uc03-adapter.test.js dist/tests/runtime/uc04/uc01-adapter.test.js dist/tests/runtime/uc04/multi-task-accounting.test.js dist/tests/runtime/uc04/concurrent-accounting.test.js dist/tests/runtime/unit/workspace-ui-boundaries.test.js dist/tests/runtime/unit/workspace-ui-resilience.test.js dist/tests/runtime/unit/workspace-ui.test.js dist/tests/runtime/unit/workspace-ui-security.test.js dist/tests/runtime/integration/question-workspace-proxy.test.js dist/tests/runtime/unit/evaluation-console-host.test.js dist/tests/runtime/uc04/review-evidence-store.test.js dist/tests/runtime/uc04/cli.test.js dist/tests/runtime/contract/uc06-review.test.js dist/tests/runtime/unit/uc01-accounting-deadline.test.js dist/tests/runtime/unit/workspace-ui-antifix.test.js dist/tests/runtime/integration/uc06-durable-delivery.test.js dist/tests/runtime/integration/uc06-review-route.test.js dist/tests/runtime/integration/uc06-review-repair.test.js dist/tests/runtime/integration/uc06-review-real.test.js dist/tests/runtime/integration/uc06-review-restart.test.js dist/tests/runtime/security/uc06-review-safety.test.js dist/tests/runtime/unit/workspace-ui-record-files.test.js dist/tests/runtime/uc01/shared-adapters.test.js dist/tests/runtime/unit/uc01-projection-clock.test.js
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

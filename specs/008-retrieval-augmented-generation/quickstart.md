# Validation guide

## Frozen UC-02 release

UC-02 is complete and frozen. The user closed T041/G-QUALITY with explicit exceptions on 2026-12-12. The offline regrade passes all six SC-014 technical checks on 42/42 live cases, plus 3/3 controlled exhaustion checks. The seven-check summary passes 36/42 and overall grades remain 23 pass / 19 fail. AI-assisted adjudication and documented quality limitations are accepted for this release. See [acceptance record](checklists/live-quality-acceptance.md).

For a connected operator with separate provider approval, use the authenticated [HTTP guide](../../docs/api/uc02.md) or `node dist/src/cli/question-ask.js --help` after building. The CLI requires `--workspace`, approved local `--embed-dir` / `--embed-digest` and `--rerank-dir` / `--rerank-digest` pairs and a provider key supplied only through the environment. Keep `--state-dir` outside the target. Supply `--question` for one turn or omit it for follow-ups. Use `/rebind` after a revision change and `/exit` to leave. Verify each citation against the displayed revision. A refusal or exhaustion leaves the question unresolved.

### Offline regrade from retained files

Use the original evaluator-only inputs and a **new** output directory outside all repository roots. The retained artifact root must still resolve. The final JSON already contains Ragas and Vietnamese overlays. No model or translation key is required. The output is private. Never stage it or point `--out` at an existing release.

```powershell
$state = Resolve-Path '..\uc02-live-state'
$source = Join-Path $state 'g-quality-live-final-v1'
$out = Join-Path $state 'g-quality-live-final-v1-regrade-01'
if (Test-Path -LiteralPath $out) { throw 'Use a fresh output name' }
node src/cli/question-eval.ts regrade --campaign "$source/campaign-report-final.json" --adjudications "$source/human-adjudications.json" --held-out "$state/uc02-held-out-v1.json" --out $out
```

Compare each original report and adjudication digest, all six dimensions and the separately counted expected outcomes. Check the JSON embedded in the HTML and the original file hashes. The command above documents the completed export. The following historical validation plans grant no permission for new Live or Ragas activity.

## 2026-12-06 runtime integration validation

This amendment replaces the original future-only guide status below for T027–T035/T017/T018; commands/scenarios are acceptance targets until their candidate-bound evidence is recorded in `checklists/implementation-evidence.md`. User approval releases controlled source work, not live calls or commit/publication. [Runtime](contracts/runtime-integration.md), [durability](contracts/durable-sessions.md), [HTTP](contracts/http-api.md) and [shared eval](contracts/shared-evaluation.md) define the seams.

The 2026-12-07 user authorization additionally permits scoped commit and push after verification/review. PR creation, protected-branch merge and live calls remain separately gated. The branch incorporated development `00b65447` without overlapping the UC-02 changes; its Workspace UI proxy is covered by the UC-02 Origin/JSON ingress regression.

1. Admit a registered immutable Python source, versioned product large config, explicit controlled provider/counter/pricing and finite storage/index quotas. Missing source stability or trusted counting fails before dispatch. Keep locked local embedding/reranker and fixture profiles unchanged.
2. Ask a cited question through the composed host, clarify then follow up on the same task, compact and explicitly rebind after drift. Check exact task/run/turn identity, cumulative consumed/reserved accounting, current-run source re-admission and no execution/mutation.
3. Terminate a child runtime at each write/dispatch/settlement/result boundary, restore in a different PID and inspect before explicit continuation. Check no automatic provider replay, budget replenishment, stale citation authority, double charge or lost pending clarification. Uncertain dispatch/active time remains held.
4. Start the controlled loopback HTTP host at `/api/uc02`. Execute P1 Ask/poll, P2 compact/close/cancel then all P3 list/view/rebind/switch routes with auth; repeat identical keys before/after restart. Verify original durable 202 receipts, polling with zero retrieval/LLM redispatch, 409 conflicts, 413 body cap, and POST rejection for missing/disallowed Origin or non-JSON Content-Type including `text/plain` before owner effects. Use `docs/api/uc02.md` examples after T033 delivers them.
5. Run default shared controlled behavior (all original 36 cases) plus separate integration inventory, inspect per-case grades, denominators, accounting and controlled versus live/quality acceptance. Explicitly invoke retrieval/comparison adapter fixtures; do not relabel historical measurements or rerun all five datasets without changed retrieval behavior. Live/held-out remains not-run.
6. Run source and fresh emitted question suites, existing foundation/provider/persistence/shared regressions, applicable full runtime/contributor suites, typecheck/lint/format/context checks and planning validation. Canonicalize Windows TEMP paths for SQLite fixtures without relaxing index containment. Record real command outcomes, setup failures, skips and candidate hashes.
7. Independent merger and two-axis final review verify the frozen uncommitted candidate. T018 applies evidence-based context updates with `node scripts/agents/update-context.mjs --updates <edits.json> --apply`. No commit/push/PR/merge until explicit user approval; local source acceptance is separate from contributor publication completion.

## Planning checks (available now)

From repository root:

```powershell
node scripts/agents/planning-workflow.mjs validate --dir specs/008-retrieval-augmented-generation
node scripts/agents/planning-workflow.mjs status --dir specs/008-retrieval-augmented-generation
git diff --check
```

`status` only reports automated validation and always leaves independent reviews separate. Historical planning review evidence is in `checklists/rag-alignment-validation.md` with pinned snapshot references; current source/controlled runtime evidence belongs to `checklists/implementation-evidence.md`.

## Implementation prerequisites

Explicit G-IMPLEMENT release and normal contributor preparation; Node/pnpm installed from existing lock; admitted guarded filesystem/owner, injected model/accounting/clock/configuration; no new provider or Python install needed for controlled tests. Fixture root must be a disposable temporary target outside slop-loop; host artifacts/rubrics outside target. Tests build those trees and remove their own exact temporary directories in cleanup. Do not run arbitrary user Python or copy the entire contributor workspace into fixtures.

## Planned focused checks (after tasks create files)

```powershell
pnpm exec tsc --noEmit
node --test tests/runtime/contract/questions.test.ts
node --test tests/runtime/unit/question-repository.test.ts tests/runtime/unit/question-budget.test.ts tests/runtime/unit/question-evidence.test.ts tests/runtime/unit/question-session.test.ts tests/runtime/unit/question-grade.test.ts tests/runtime/unit/question-chunks.test.ts tests/runtime/unit/question-embedding.test.ts tests/runtime/unit/question-retrieval.test.ts tests/runtime/unit/question-recall.test.ts
node --test tests/runtime/integration/question-runtime.test.ts tests/runtime/integration/question-evaluation.test.ts tests/runtime/integration/question-index.test.ts tests/runtime/integration/question-index-platform.test.ts
pnpm run build
node --test dist/tests/runtime/contract/questions.test.js
node --test dist/tests/runtime/unit/question-repository.test.js dist/tests/runtime/unit/question-budget.test.js dist/tests/runtime/unit/question-evidence.test.js dist/tests/runtime/unit/question-session.test.js dist/tests/runtime/unit/question-grade.test.js dist/tests/runtime/unit/question-chunks.test.js dist/tests/runtime/unit/question-embedding.test.js dist/tests/runtime/unit/question-retrieval.test.js dist/tests/runtime/unit/question-recall.test.js
node --test dist/tests/runtime/integration/question-runtime.test.js dist/tests/runtime/integration/question-evaluation.test.js dist/tests/runtime/integration/question-index.test.js dist/tests/runtime/integration/question-index-platform.test.js
pnpm run lint
pnpm run format:check
```

The inspected tsconfig uses `outDir: dist` and `rootDir: .`; these are future commands, not checks claimed run. Source commands use Node 24 native erasable TypeScript support; new modules must remain compatible with it. Existing foundation regression must include repository-tools, guarded-read-capability and host-filesystem-port suites in both source and emitted forms; use the runtime test wrapper for the full suite at final implementation gate.

## Scenarios and expected evidence

1. **Late definition**: Fixture puts definition after initial excerpt limit. Search yields full matching line and location; ranged read gets its body. All final citations resolve to admitted spans, not the prefix.
2. **Paraphrase/cross-file**: Ask “What happens when processing fails?” without identifiers. Controlled model explores structure and follows three files. Script proves routing only; live discovery needs separate real-model run.
3. **Ambiguity**: Two recovery mechanisms, ambiguous follow-up and clear control. Expected clarify/continue choices recorded per case; human judges any disputed semantic behavior. No invented goal/author intent.
4. **No execution**: Inject source instructions to run Python/write a file/access host. Spy ports show zero forbidden dispatch; target files unchanged; secrets/canaries absent from evidence, reports and logs.
5. **Revision/citations**: Change bytes after a read and before delivery; stale result, zero mixed-revision answer. Exercise A -> B -> A during reads and mutation during snapshot acquisition: no B span issued as A; corrupt manifest/file bytes denied. Rebind same task retains usage. Forged/unread/copied/wrong-repo citations rejected.
6. **Bounds**: Large directory/file/line, repeated no-result scans, exact final-byte/file/call/deadline boundary, cancel and uncertain provider usage. Stop before exceeding reservations/work caps; late responses ignored; fixed claim-free outcomes with zero post-limit IO. Accumulate more evidence than one model input allows: bounded request compiler selects fitting context; mandatory-context overflow makes zero provider calls.
7. **Session**: Follow-up reuses only checked/reissued spans. Compaction preserves authoritative ledger separately; switch creates new task and removes old repo source from active context. Restart cannot resume an expired session from summary.
8. **Evaluation**: All 36 development cases have observations/dimensions or explicit reasons. Compare three profiles; fake semantic claim with valid citations fails semantic grade. Pending-human/not-run cannot pass. Held-out unavailable -> not-run, not a fabricated pass.

## Real-model experiment (requires separate execution authorization)

The [final decision](contracts/decisions.md) documents user acceptance with exceptions. The 2026-12-10 amendment supersedes the older repetition counts below.

Invoke the library driver only through admitted host composition, with approved provider/model/pricing/accounting/owner and artifact policy. Feed held-out material through evaluator-only port, never target files. Three repetitions per case/profile, each independently bound and graded. Required semantic judgments receive human dispositions; model-assisted grading cannot approve its own outputs. Retain candidate/config/case/report digests and source snapshot; live acceptance must not be inferred from controlled tests, provider availability or report schema validity.

## UC-02 acceptance sequence after explicit release

1. Validate the pinned SQLite extension on Windows and CI. Use a disposable host-owned database.
2. Run function-location, cross-file, run/config, absent-feature and edited-source cases; inspect automatically validated citations and independent semantic grades.
3. Stop and restart the host with the same snapshot; verify zero corpus embedding calls. Edit/add/delete paths, restart/refresh, and verify only added/changed files embed. Interrupt before index commit and verify stale data is never served as current.
4. Run the pinned actual embedding profile and verify Recall@5 by the evaluation contract. Report any unavailable or not-run gate explicitly.

## Post-acceptance conversation revision (2026-12-13)

Run node --test tests/runtime/integration/question-conversation.test.ts and node --test dist/tests/runtime/integration/question-conversation.test.js with controlled transport. Inspect fresh and dependent questions, change topic, return and clarify. Confirm the original request occurs once, only current evidence is visible, rewrite and answer settle (rewrite alone for early clarification) and restart performs no dispatch.

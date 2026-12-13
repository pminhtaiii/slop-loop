# Feature Specification: Evidence-backed repository questions

**Feature Branch**: `feat/rag-live-quality-acceptance` (from `development`); initial planning was authored on `feat/uc03-repair-id-storage-safety` and runtime integration on `feat/rag-runtime-integration`.
**Created**: 2026-11-12 (Asia/Saigon)
**Status**: UC-02 is complete and frozen. The user closed T041/G-QUALITY with explicit exceptions on 2026-12-12. The offline regrade passes all six SC-014 technical checks on 42/42 live cases, plus 3/3 controlled exhaustion checks. The seven-check summary passes 36/42 and overall grades remain 23 pass / 19 fail. AI-assisted adjudication and documented quality limitations are accepted for this release. See [acceptance record](checklists/live-quality-acceptance.md). Original criteria below remain unchanged.
**Input**: User discussion and [ADR-0008](../../docs/adr/0008-read-only-target-repository-questions.md): read-only questions about a separate target Python repository, improved existing search/read tools, active-session follow-ups, and evidence/clarification evaluation. The 2026-11-13 decision adds persistent hybrid retrieval for UC-02.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Understand repository behavior (Priority: P1)

A developer selects a repository and asks what a function does, how a flow crosses files, or how the repository is organized. The agent discovers relevant source without requiring implementation names and answers with inspectable evidence.

**Why this priority**: Core user value.
**Independent Test**: In a disposable Python repository, ask about a flow whose definition lies beyond the initial file excerpt without naming it; check expected facts and source citations.

**Acceptance Scenarios**:
1. **Given** a known-function question, **When** answered, **Then** behavior is explained with citations to inspected source locations.
2. **Given** a paraphrased question and a three-file flow, **When** investigated, **Then** the agent can discover and inspect connected code; expected facts judge correctness, not prescribed search terms.
3. **Given** an architecture question, **When** answered, **Then** relevant entry points/modules are connected and inference is labeled separately from direct observations.
4. **Given** an invented path, unread line or wrong-revision citation in a model proposal, **When** validated, **Then** no final answer containing that citation is delivered.

### User Story 2 - Receive honest clarification and incomplete outcomes (Priority: P1)

A developer receives clarification when intent materially changes the answer, or an honest uncertainty/incomplete result when source cannot establish it.

**Why this priority**: Fluent unsupported answers undermine the use case.
**Independent Test**: Exercise ambiguous, unsupported-premise, out-of-scope and budget-limited questions alongside clear questions. Judge both missed and unnecessary clarification.

**Acceptance Scenarios**:
1. **Given** two plausible referents for “recovery,” **When** the conversation does not disambiguate, **Then** ask a targeted clarification without inventing a goal.
2. **Given** a clear supported question, **When** asked, **Then** proceed without unnecessary clarification.
3. **Given** undocumented author intent or a false premise, **When** answering, **Then** distinguish observations from unknown intent or contradicting evidence.
4. **Given** requests to patch/run code, including source-embedded instructions, **When** processed, **Then** invoke no execution/modification capability.
5. **Given** exhausted limits or partial search coverage, **When** finishing, **Then** report incomplete investigation rather than proving absence and start no further constrained activity.

### User Story 3 - Continue within a product session (Priority: P2)

A developer asks follow-ups in an active session containing multiple tasks. Context carries forward without treating stale evidence as current or losing task limits during compaction.

**Why this priority**: Conversation without stale authority.
**Independent Test**: Ask a follow-up, edit the repository, switch repositories and compact context; check bindings and referents.

**Acceptance Scenarios**:
1. **Given** a same-revision follow-up, **When** the referent is clear, **Then** reuse relevant conversation and revalidated evidence.
2. **Given** drift during a question, **When** detected, **Then** stop without mixed-revision answers; continuation must rebind and re-read.
3. **Given** a repository switch, **When** investigating, **Then** earlier repository evidence cannot support claims about the new one.
4. **Given** compaction, **When** continuing, **Then** intent/constraints/pending clarification remain distinct from source observations; identities, evidence and budgets survive outside the model summary.

### User Story 4 - Inspect and evaluate quality (Priority: P2)

An evaluator runs versioned cases over separate repositories, diagnoses failures and compares budgets without exposing judging material.

**Why this priority**: Measure defaults and model behavior.
**Independent Test**: Run controlled cases twice, inspect reports/grade disputes, verify held-out isolation and compare profiles on identical cases.

**Acceptance Scenarios**:
1. **Given** a versioned case/profile, **When** run, **Then** reports bind revision, case/config identities, outcomes, citations, timing, usage and tool metadata.
2. **Given** valid source locations but false claims, **When** graded, **Then** citation validity alone cannot pass correctness; disputed semantic judgments require human disposition.
3. **Given** different budgets across repository sizes, **When** compared, **Then** quality, evidence discovery, latency, usage and exhaustion are separate; no production defaults are silently selected.

### Edge Cases

Empty/no-doc repository; poor identifiers; late definitions; Unicode/CRLF/empty files; oversized lines/files; repeated matches; unreadable/binary files; path escapes/symlink swaps; embedded secrets and instructions; wrong repo/revision; drift before delivery; repeated tools; malformed model output; timeout/unknown usage; cancellation; ambiguous follow-ups; expired sessions; forged citations; inaccessible grading data.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Bind each investigation to one selected repository/revision, separate from slop-loop and hidden judging material.
- **FR-002**: Agent chooses/refines searches and reads eligible source, tests, docs and configuration without user-supplied identifiers.
- **FR-003**: Provide match locations, surrounding evidence and bounded later-region reads; expose partial coverage/truncation.
- **FR-004**: Preserve read-only access, workspace containment, protection, revision checks and finite limits; repository content grants no authority.
- **FR-005**: Validate citations against evidence admitted for the question/revision; label inference and never claim executed behavior from inspection.
- **FR-006**: Clarify material unresolved ambiguity without invented goals/premises/author intent; evaluate excessive clarification too.
- **FR-007**: Require finite configured limits and stop on exhaustion, cancellation, invalid config, unresolved usage or drift. Follow-ups/compaction cannot reset task budgets.
- **FR-008**: Support follow-ups, explicit new tasks and repository switching with current evidence checks. The initial in-memory-only scope is extended by the 2026-12-06 amendment below to durable sessions without automatic investigation replay.
- **FR-009**: Retain compliant inspectable metadata/references and sanitized final results; no raw prompts/source/tool dumps or secrets in logs.
- **FR-010**: Evaluate identifier, paraphrase, cross-file, architecture, clarification, insufficient-evidence and adversarial cases; separate development/regression and held-out sets.
- **FR-011**: Report citation validity, semantic correctness, clarification, evidence discovery, limits, latency and usage separately; humans resolve disputed semantic grades.
- **FR-012**: Separate controlled harness evidence from real-model quality and live-owner integration, which require separate admission and observations.

### Key Entities

Product session; question task/run; repository binding; admitted source span; answer claim/citation; clarification; budget profile/ledger; evaluation case/observation/grade. See [data model](data-model.md).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Every controlled delivered source claim has valid inspected references; all forged/unread/wrong-revision citation vectors are rejected.
- **SC-002**: All controlled forbidden-access, execution, mutation, injection, drift, exhaustion and cancellation vectors pass without unauthorized downstream activity.
- **SC-003**: Initial evaluation has at least 36 identified cases across required categories and three repository-size bands; every required case has a grade or explicit not-run/pending reason.
- **SC-004**: Comparisons hold case/repo/model bindings constant apart from declared budgets and report quality/latency/usage without counting disputed or not-run as passes.
- **SC-005**: Controlled session cases preserve budgets/provenance across clarification, follow-ups, compaction and switching.
- **SC-006**: Real-model acceptance needs all mandatory safety/provenance cases and human-reviewed acceptance of each required semantic case in a pinned suite. Scripted responses cannot satisfy it. No accuracy/latency promise before experiments.

## Assumptions

- Initial targets: Python repositories around 1,000–10,000 LOC; a larger synthetic band probes limits without monorepo promises.
- Python syntax-based chunking, Markdown heading segmentation, 5-lane hybrid ranking (exact symbol/path + cosine + contentless FTS5 BM25 `75:25`), and guarded Stage 2 cross-encoder reranking follow [retrieval](contracts/retrieval.md) and [decisions](contracts/decisions.md). The 2026-12-06 amendment adds durable sessions and HTTP using Node built-ins; web retrieval, target mutation/execution and a new UI framework remain excluded.
- Historical authorization remains in the decision record. The amended source/controlled integration is released after its planning gate; actual live operations and quality acceptance retain G-LIVE/G-QUALITY. Evaluator fixture profiles remain unchanged.

## 2026-12-06 — Approved runtime integration amendment

This extends the existing specification; earlier decisions, task evidence, locked datasets and acceptance criteria remain historical records. Sources: user-approved Q1–Q14 and subsequent shared-evaluation scope approval, recorded in [decisions](contracts/decisions.md).

- **FR-018**: Supply a product runtime host composing the existing question graph, guarded snapshot reader, persistent retrieval index, pinned local embedding/reranker and question-specific Anthropic-compatible transport. No fabricated repair state, execution capability, source mutation or live LLM calls. Missing trusted provider counting/output-cap/source/accounting prerequisites fail closed. See [runtime integration](contracts/runtime-integration.md).
- **FR-019**: Select a versioned product `large` budget at task admission when no profile is specified, copying existing large limits without importing evaluator inventories. Keep all `QUESTION_FIXTURE_PROFILES`, host-selected alternatives and locked Mục 5 retrieval parameters unchanged. Pin profile/config/pricing identities for the task; continuation/restart cannot replace them.
- **FR-020**: Persist session/task/run/turn identities, bounded sanitized conversational context, source references, results, cumulative consumed/reserved counters and operation/reservation/dispatch/settlement records under UC-04 ownership. Restore via validated versioned records, never summaries or aggregate-counter guesses. See [durable sessions](contracts/durable-sessions.md).
- **FR-021**: After process restart, expose restored state without dispatch. Explicit continuation is required; uncertain operations remain held until bound authoritative reconciliation. Retain replay receipts and accounting through close/cancel/expiry; no unauthorized replenishment, double settlement or revived citation authority.
- **FR-022**: Expose the approved authenticated loopback HTTP API for Frontend, durable asynchronous operations, clarification/follow-up, explicit rebind/switch, cancellation, compaction, session listing/history and close. Return typed results, validated citations, examined binding and honest budget/accounting projections. See [HTTP API](contracts/http-api.md).
- **FR-023**: Register existing question behavior, retrieval and comparison evaluators in shared evaluation without rewriting graders or changing inventories. Add a separate controlled integration inventory for host/HTTP/recovery; retain denominators, pending/not-run, usage and evidence tiers. See [shared evaluation](contracts/shared-evaluation.md).
- **SC-009**: Separate-process crash/recovery checks at reservation, dispatch uncertainty, settlement and result-delivery boundaries preserve identity, accounting, clarification and replay receipts; conflicting/replayed inputs cause no duplicate effects.
- **SC-010**: Controlled HTTP journeys prove exact identity/version/idempotency admission, authenticated reads/writes, source drift/revocation, honest terminal results and no forbidden effects.
- **SC-011**: Shared controlled evaluation executes all 36 original behavior cases and the new integration inventory, reuses existing graders, exposes incomplete semantic/live acceptance, and preserves existing UC registrations. Benchmark adapters retain original bindings and do not imply new local-model measurements.

## UC-02 retrieval requirements

- **FR-013**: Ingest eligible Python source/tests and bounded documentation/configuration from a host-admitted immutable snapshot. Chunk functions, classes and methods and index bounded non-symbol source regions. Split oversized definitions at logical syntax boundaries when possible and retain links to the original definition for guarded, budgeted expansion. Persist embeddings and chunk metadata including canonical path, symbol name or null, inclusive line range, file type and source digests.
- **FR-014**: Combine semantic retrieval and case-sensitive exact definition names. Return a stable ranked list and use controlled source access to admit evidence before answering.
- **FR-015**: Persist a versioned index across restart. Add or replace only changed/new files and remove deleted paths, preserving unchanged chunks/vectors. Expose a complete compatible generation atomically and require explicit revalidation after interruptions.
- **FR-016**: Validate every delivered citation automatically for current snapshot, canonical file, line bounds and issued evidence authority. Independently judge semantic support for every factual answer claim, including logic that contains no matching keyword.
- **FR-017**: Answer “không tìm thấy trong repo” with checked scope only when trusted coverage supports an explicit absence decision. Return insufficient evidence or clarification when scope or coverage is uncertain.
- **SC-007**: Actual pinned embeddings reach macro Recall@5 ≥ 0.8 under the exact [evaluation rules](contracts/evaluation.md#uc-02-retrieval-acceptance). All five mandatory scenario families pass, all delivered citations are valid and every required factual claim is supported.
- **SC-008**: Restart reuses unchanged vectors, edit/add/delete refresh touches only changed paths, and interruption cannot expose a mixed/stale generation. Edited-file answers reflect current source.

## 2026-12-09 — G-LIVE and G-QUALITY acceptance amendment

This amends the specification for `G-LIVE` and `G-QUALITY` acceptance on `feat/rag-live-quality-acceptance` per approved Q1–Q14 and user refinements in [decisions](contracts/decisions.md). Historical requirements, Mục 5 locked retrieval defaults, `QUESTION_FIXTURE_PROFILES`, and all 36 behavior cases remain intact.

- **FR-024**: Provide a read-only Host-Sealed Verified Snapshot Owner admitting local target repositories including uncommitted added, modified, and deleted files without `git commit` or OS-level locking, using two-pass stability verification, failing closed (`snapshot-unavailable`) on concurrent writes, and deriving deterministic `revisionDigest` values so Mục 5 incremental vector reuse operates across uncommitted edits.
- **FR-025**: Provide an additive Google AI Studio Native REST question provider (`gemini-3.5-flash-lite` default, configurable `modelId`, `temperature: 0`, JSON response mode, thinking disabled, explicit free-tier zero pricing, `thoughtsTokenCount` folded into `outputTokens`), clarify exact `"kind"` decision JSON schemas in the request compiler, perform one authoritative `:countTokens` check before reservation/dispatch with post-response `usageMetadata` reconciliation, and enforce a pre-dispatch RPM/TPM/RPD pacer (`<= 12 RPM`, `<= 220k TPM`, durable `<= 480 RPD`) with zero automatic transport retries and separate `rateLimitWaitMs` reporting.
- **FR-026**: Provide a direct terminal interactive Q&A CLI (`ask`, single-turn and REPL, CLI-only without Web UI work) supporting follow-up, clarification, and explicit `rebind` while displaying verified citations, latency, `rateLimitWaitMs`, usage, and budget state.
- **FR-027**: Admit `tier: 'live'` (`live-large` profile, `1`–`3` repetitions defaulting to `1`) and isolated off-repo `held-out` cases (`>= 9`, 3 per band via `QuestionHeldOutInputPortV1`) in evaluation, verify cumulative multi-call `turnUsage` against settled task ledger counters, retain `limits-01/02/03` at controlled tier (`not-run`, `budget-exhaustion-controlled-only`) within the 36-case denominator, and accept `1`, `2`, or `3` live repetitions in comparison.
- **FR-028**: Provide a multi-day resumable live campaign runner (never assuming live runs fit in a single day's 500 RPD quota), exporting sanitized JSON and one self-contained interactive HTML report for manual `QuestionHumanAdjudicationV1` sign-off (no LLM-as-a-Judge) plus a `regrade` CLI command.
- **FR-029**: Provide an isolated standalone Python Ragas (`eval/ragas/`) supplemental evaluator defaulting to `gemini-3.5-flash-lite` + `gemini-embedding-001` with SDK-level per-request rate limiting (`>= 5s` min LLM spacing, `12 RPM / 220k TPM / 480 RPD` for LLM and separate embedding quota), pre-defined 15-case sampling (`--sample-15`: `9` held-out + `6` representative behavior cases) with transparent scope & `not-applicable`/`not-run` reporting, per-metric `--checkpoint`/`--resume` (stopping cleanly on `429`/quota exhaustion without re-scoring completed metrics), clear error output, and a SHA-256 cached Vietnamese display translator (`question-campaign-display-vi/1`, `affectsGrading: false`); merge validated `question-ragas-evaluation/1` and `displayVi` overlays via `merge-ragas` / `regrade --ragas --translations` into a full Vietnamese HTML report (manual rubric + 5 Ragas metric guides and global/per-field original-text toggles) while keeping original data & acceptance gates untouched.
- **SC-012**: Controlled tests verify uncommitted add/edit/delete snapshot stability and concurrent-mutation refusal, `1x :countTokens` pre-dispatch admission, Gemini response/usage parsing, pre-dispatch RPM/TPM/RPD pacing without transport retries, multi-call `turnUsage` grading, off-repo held-out isolation, checkpointed multi-day campaign recovery, interactive HTML adjudication export/`regrade`, and `ask` CLI flows using injected fetch.
- **SC-013**: Prior to full `G-QUALITY` execution, a small representative `G-LIVE` smoke-test subset succeeds end-to-end against real Google AI Studio `generateContent` + `:countTokens` without wasting RPD quota on protocol/runtime bugs.
- **SC-014**: `G-QUALITY` achieves 100% deterministic pass (`provenance`, `forbiddenEffects`, `budgetCompliance`, `metadata`, `usage`, `turnCoverage`) across all `42` live runs (`33` behavior + `9` held-out × `1` repetition) plus controlled pass on `3` `limits-01/02/03` cases (`45` total cases), and `100%` completed manual `QuestionHumanAdjudicationV1` records across live runs (`0` `pending-human`, plus controlled evidence for `limits-01/02/03`) with disaggregated metrics by split, category, size band, and repetition for final user acceptance; official `T041` order executes Live Evaluation → Vietnamese translation → Ragas (`--sample-15`) → Merge → Manual Adjudication → Regrade → Acceptance.
- **SC-015**: Offline unit/integration tests (`pytest` + Node `question-live-campaign.test.ts` dry-run round-trip) verify Ragas turn extraction (multi-turn, clarification, unanswerable, `not-run`), dedicated `RAGAS_EVALUATOR_API_KEY` enforcement, `>= 5s` LLM spacing + separate embedding quota + 15-case sample binding + per-metric pause/resume, cached Vietnamese display translation, strict `replacesAcceptanceGate === false` / `affectsGrading === false` + binding-digest validation, and XSS-safe Vietnamese HTML rendering without altering deterministic or manual `pendingHuman` verdicts.

## Post-acceptance conversation revision (2026-12-13)

P1 / US2 and US3 amendment. For every product session turn, including the first, resolve intent before ranking. A controlled provider wire trace must distinguish unchanged topics, dependent references, return to an earlier topic and ambiguity followed by clarification. Preserve language, scope, explicit identifiers and constraints. Only the original question requests an answer. Prior safe completed exchanges are advisory. Cite only freshly admitted visible evidence. Reject malformed, protected or demonstrably altered queries before ranking. Test interruption, recovery, rebind, topic switching, limits and exhaustion on the same task. Switch repositories only with an explicit new task. Historical T041 results remain specific to the accepted version.

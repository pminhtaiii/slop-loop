# Contributor PR Workflow

This workflow covers the repository's approved contributor PR pilot. It governs contributor coordination, not the slop-loop product runtime. The target runtime policy remains in [tools and permissions](../../context/tools_permissions.md).

[Paired publication](paired-publication.md) is enabled by [publication-targets.json](../../publication-targets.json): `origin` remains the public review repository against `development`, and a private `submission` partner receives the same tracked source tree against `development`. The publish command handles both. Private repository identity stays out of public bodies; both returned PRs must be linked in the app before completion.

## Authority and merge

The coordinator has standing limited authorization to commit scoped contributor changes, push feature branches, and create or update their PRs through the pilot workflow. Workers can return local changes to the coordinator; they do not write to GitHub or push. The helper uses Git and the signed-in human's `gh` account; this pilot does not provision a separate GitHub bot identity.

Every public review PR targets `development`; its configured submission partner targets `development`. Never push directly to `main` or `development`. The helper does not merge. A human decides each merge. The coordinator may execute a merge only when explicitly instructed for that PR, after exact-head CI passes and GitHub reports no merge blocker. Authorization to open or merge another PR does not carry over; never bypass branch protections. Bot approval is optional, GitHub review approval is not a branch requirement, and there is no auto-merge.

### Authorized pair merge command

After per-PR user authorization: `node scripts/agents/merge-pair.mjs --pr <number> --authorized-pr <same-number> [--root <checkout>]`. Flags must match the retained PR before remote IO.

It requires a clean checkout, refreshes from `origin/development` via `pr-workflow.mjs publish --mode push-only`, reuses workflow pair identity and review policy, and marks both PRs ready. It waits ten minutes for final-head public checks, including restarted `pr-metadata`. Failed checks or decisions other than `MERGE_AFTER_FIXES`/`MERGE_WITHOUT_REVIEW` stop with reasons. Mirror CI, including billing failures, is informational.

It rechecks heads, merges public then mirror with `--merge --match-head-commit <full-sha>`, and reports merge commits. Mirror failure names the public merge; no retries. Test: `node --test tests/agents/merge-pair.test.mjs` (fake subprocesses, no network).

## Documentation eligibility preview

Run `node scripts/agents/paired-merge-eligibility.mjs --root <checkout>` on a clean, already published feature checkout to inspect its retained pair. This standalone command reads both live PRs, their development bases and matching source trees, and the latest exact-head public required checks. It reobserves those inputs before returning eligibility. It creates no records, fetches no missing objects, changes no PR readiness, and has no merge or apply mode.

The initial `docs-v1` policy admits added or modified non-executable regular Markdown files only at `README.md`, `docs/user/`, and `docs/guides/`. It excludes governance paths and names, deletes/renames/mode changes, binary or oversized content, fenced/indented examples and raw HTML. It is a lexical policy, not a claim that prose is correct or harmless.

Read JSON `status`, `eligible`, `reasons`, and `snapshot`; exit 0 alone is not eligibility. `ELIGIBLE_PREVIEW` always has `mergeEnabled: false`. `MANUAL_REVIEW` identifies unsupported changes, `WAITING_EVIDENCE` identifies missing/pending evidence, and `BLOCKED` identifies invalid, failed or changed observations. Reports include short explanations and keep private repository names/URLs out of output. Missing immutable public base/head objects require normal preparation outside this read-only command.

The [feature contract](../../specs/005-paired-merge-eligibility/contracts/eligibility.md) defines exact limits and prerequisites. Controlled tests use `node --test tests/agents/paired-merge-eligibility.test.mjs`; they establish exercised local behavior only. Automatic merge execution, partial-merge recovery, refactoring/module-graph analysis, coverage and mutation comparisons remain outside this first scope. The human merge rule above still applies, and a saved preview grants no future action authority.

## Branch and size

Before editing an assigned feature checkout, run `node scripts/agents/pr-workflow.mjs preflight`. It fetches `origin/development`, reports ahead/behind counts, branch naming, dirty paths, and committed diff size, and returns `READY_TO_WORK` or `BLOCKED`. Exit 0 means the report succeeded; read its status. Fetch failure stops the report rather than trusting stale refs. It never switches branches, resets files, rebases, pushes, or opens a PR. Resolve a stale base or invalid branch deliberately; inspect dirty files and retain work. When resuming the same assignment, dirty paths may be expected and require review rather than discarding them. A clean preflight is not a CI or merge-readiness result.

For a new worker worktree, follow [the recorded-base rule](../../context/workflow.md#agent-coordination) and the authoritative [workspace guide](workspace.md) for reservation, readiness and bind operations. Reservation owns the fresh fetch, exact SHA checks and fail-closed dispatch; never select a local `development`, feature, or integration ref as the default base. A later remote advance does not rewrite the creation base.

Follow the [branch and PR conventions](pr-conventions.md) for unnumbered scoped branch names, matching PR titles, action summaries and the three-section body. The pilot base is `development`; parent-branch stacking is outside this pilot. Historical identities remain readable as described there.

Keep the change near 1,000 added plus deleted lines against the immediate base (`origin/development`). This is an advisory target. Report reviewable line changes and generated lockfile changes separately, along with their sum and binary file count. If the total is over target, explain why and split the work when it can stand alone. The pilot uses this repository's Node context and test gates; other native project stacks need explicit plan metadata before they are added.

## Publish a draft

Before each publish, review the current scoped revision, refresh affected context, and prepare a PR body from the current diff and verified evidence using the [PR body skill](../../.agents/skills/pr/SKILL.md). The coordinator commits that revision to a clean feature branch; `publish` refuses a dirty checkout. It checks recorded PR identity/state before expensive gates and rechecks the PR number and head before pushing, so a concurrent merge or external commit stops publication.

Call `publish` as soon as the first coherent, scoped revision is ready. The standard agent workflow is PR-first: push the feature branch and open or update both configured draft PRs without rerunning full local suites. GitHub Actions runs regression and full suites. Keep focused implementation checks; apply [local timeout escalation](verification-evidence.md#local-timeout-escalation) when they time out without a concrete result. Stop local retries and use this authorized push-only path. Report pending or failed CI separately from publication. This repository preference supplies caller selection for explicit push-only, so agents need no repeated confirmation. Freshness, tracked-artifact, paired identity, recovery and human merge rules remain in force.

```powershell
node scripts/agents/pr-workflow.mjs publish --base development --body-file <file> --summary "<short summary>" --mode push-only --reason "Repository PR-first workflow; regression suites run in CI" [--skip-review-request] [--root <checkout>]
```

The local gate remains available with `--mode full` when deliberately requested: context consistency, dependency-install checks when needed, runtime typecheck/lint/build/emitted tests, and contributor tests. `publish` is the sole local full-gate runner for that candidate; do not duplicate those suites beforehand. Gate contents and clean-build/source-emission parity behavior remain unchanged. The helper CLI default (omit `--mode`) and optional background runner still select push-only for known documentation/contributor-only paths and full gates for runtime, dependency, build/CI, mixed or unknown paths. Use the explicit command above for PR-first publication; no helper mode is removed.

Push-only records its reason and candidate, keeps `localVerifiedHead` separate from `publishedHead`, and reports `localGateStatus: "skipped"`. Completion revalidates retained push-only provenance and independent current-head CI; a skip is never a local pass. Required CI, app links, review receipts, paired identity and clean revision remain unchanged. The tracked-file guard excludes installed dependencies and root verification archives; tracked lockfiles are permitted. `publish` measures the development diff, combines branch and summary as the title, and rejects other bases.

CI code lanes bootstrap the packageManager-pinned pnpm through the npm registry with repository installation disabled, then install dependencies separately with the frozen lockfile. The Gitleaks downloader retries only transient failures — HTTP 408, 429 and 5xx responses plus transport errors such as a refused connection, a timeout or a truncated body — across five attempts with 30-second request timeouts and a 1/2/4/8-second backoff, naming the exhausted cause in its error; checksum validation and scan findings still fail closed.

Refresh the body after each repair so its summary and evidence describe the latest head. `publish` is the authorized remote-write path for this pilot.

After publishing a new head, the helper requests CodeRabbit with `@coderabbitai review`. Pass `--skip-review-request` when the user requests publication without an automatic review request; this does not change the gates, paired draft PRs, or readiness requirements. By default, a head-specific marker and retained accounting prevent duplicate requests when the same publication is resumed. This also works when CodeRabbit skips automatic reviews for the repository. Review service rate limits or missing bot approval do not block readiness.

`status` also returns advisory `reviewPolicy` merge-timing advice for the coordinator: `decision`, current `reviewableLines` (added plus deleted against the immediate base, excluding generated lockfiles), `firstReview` (`{ head, findings, minor, nonMinor }` or `null`), `secondReviewNeeded`, and a short `reason`. It counts CodeRabbit's actionable inline thread roots in the first completed review, including resolved/outdated findings; replies and other authors are excluded. Minor, Nitpick and Trivial labels count as minor; unknown or missing labels count as non-minor. At up to 1,000 reviewable lines, up to five findings mean `MERGE_AFTER_FIXES`; more than five mean `SECOND_REVIEW`. Above 1,000 lines, only zero findings or at most two all-minor findings mean `MERGE_AFTER_FIXES`; otherwise the advice is `SECOND_REVIEW`. Without a completed review (including pending or rate-limited review), advice is `MERGE_WITHOUT_REVIEW` at up to 1,000 lines and `WAIT_FOR_REVIEW` above that boundary. When an additional review is required, the next completed review changes advice to `MERGE_AFTER_FIXES` if it adds no new actionable findings; otherwise `SECOND_REVIEW` remains with advice to fix them. No third review is required. Truncated review history requires manual assessment, as the returned reason explains. This policy changes neither readiness nor required checks, exit codes, or human merge authority.

The GitHub Actions workflow named **Contributor checks** runs context consistency, dependency install and `pnpm run test:contributors` on Ubuntu. Runtime CI runs `pnpm run validate:runtime`, which checks that every runtime source test has one emitted counterpart before executing the compiled suite. These jobs validate contributor tooling and documentation; they do not establish that the planned product runtime is implemented.

## Check readiness

`status` compares local HEAD with the public open PR head and inspects checks and review data for that SHA. Read the returned JSON `status` field; exit code 0 means the observation ran, not that CI or review passed. Readiness requires the four current-head public `ci-v5` checks (`static-lint`, `static-types`, `repository-policy`, `pr-metadata`) and no non-draft GitHub merge blocker. The branch policy excludes `build`, `contributor-tooling-tests` and `runtime-tests`; push-only workflow readiness and completion additionally require successful exact-head results for all three. Missing or pending regression results keep the workflow waiting, and failures yield `NEEDS_FIX` so `repair` can reserve a round without a review thread. The required names come from `scripts/ci/required-checks.mjs`; a `ci-v1`–`ci-v4` head is assessable only through an audited merged binding in `config/legacy-ci-heads.json`. That is a source-required statement — remote branch protection enforcing the same names is a separate, unobserved question (see `ci-rollout.md`). Unresolved conversations remain visible in `unresolved` for human assessment; they do not alone change readiness to `NEEDS_FIX`. CodeRabbit review decisions are advisory; missing or stale public CI stays waiting or blocked. In paired publication, submission PR identity, source-tree synchronization, and merge state are checked separately; submission CI is informational and does not drive public readiness or automatic repair/watch behavior.

```powershell
node scripts/agents/pr-workflow.mjs status [--root <checkout>]
node scripts/agents/pr-workflow.mjs watch [--root <checkout>]
```

`watch` observes the public PR every 15 seconds for at most ten minutes, then returns `TIMED_OUT` with state retained. It is not a submission-CI watcher. The compatibility command `node .agents/skills/pr-feedback-loop/scripts/inspect-ci.mjs` delegates to `status`; it has no repository-specific or latest-run fallback.

Use `ready` when status is `READY_FOR_HUMAN`. That command rechecks the PR and moves a draft to ready for review, recording `AWAITING_HUMAN_MERGE`; it never merges. Repeating it for an already eligible non-draft PR is safe; subsequent status reports retain `AWAITING_HUMAN_MERGE`. The state name records the human decision boundary; it does not prohibit coordinator execution of a merge explicitly authorized for this PR. The helper itself has no merge command. When authorized, use `gh pr merge <number> --squash --match-head-commit <verified-sha>` after rechecking readiness; otherwise stop for the human decision. Keep auto-merge disabled.

```powershell
node scripts/agents/pr-workflow.mjs ready [--root <checkout>]
```

## Enforce completion

`active-task.mjs finish` calls `pr-workflow.mjs complete` before changing the assignment to completed. Completion requires a clean checkout, current publication evidence with full local verification or valid retained push-only provenance, a live matching open PR against development, an app-link receipt, a two-axis review receipt for the current head with unchanged report hashes, a separately registered merger's current-candidate verification receipt, all four current-head public `ci-v5` checks passing, all three regression jobs passing for push-only publication, and no GitHub merge blocker. Advisory comments remain part of the human merge decision. Unpublished, dirty, stale, unlinked or failing work stays active/blocked. Pending CI also stays active; hand monitoring to the app watcher and finish after checks pass. A final status report is not contributor completion, and merging is not required. If the user selects local-only work or no push, use the worker handoff and report local evidence without claiming this PR completion gate passed.

After linking the PR, save the app's `list_thread_pull_requests` result as ignored local JSON. Import that result rather than a handwritten link claim:

```powershell
node scripts/agents/pr-workflow.mjs record-app-state --receipt .agent-work/<date>/<session>/app-state.json
node scripts/agents/active-task.mjs finish --owner <owner> --task <task> --result "Published PR and passing checks"
```

The receipt is local workflow accounting, not a signed security credential. The helper verifies publication and CI live through GitHub; repository tools cannot intercept an arbitrary assistant final response. AGENTS and the build workflow route completion through this gate. Register new existing-checkout workers through `contributor-prepare.mjs --register --session <date/session-id>` and declare their exact files with `--owned-path`; they return `handed-off` results with `handoff`, without completing the coordinator's assignment or gaining remote authority. Coordinators run `verify-handoff` before integrating or publishing worker changes; legacy handoffs without owned paths remain unverified. Coordinator roles cannot use worker handoff. Archive/retirement accepts reviewed worker handoffs separately from published contributor completion. Session finish checks active/blocked assignments for the matching session, while legacy unknown-session records block conservatively when their checkout matches or is unknown. Worktree retirement remains checkout-wide, so assignments in other sessions still prevent deletion.

Record the end-of-batch two-axis review once the implementation batch is integrated. The receipt is JSON naming `base` and `head` as full commit SHAs, an `axes` array of exactly two entries (each with a non-empty `name` and its `findings` as an array of strings), and a `reports` array naming the two axis report files. `base` must be a real ancestor of `head`, must differ from it, and must differ in content; each report must be a distinct, non-empty regular file. Recording retains its SHA-256, and completion rejects changed report bytes. Keep the dispatched candidate and reports immutable; do not assign a new head to an old review. The receipt's `head` must equal the current checkout HEAD, and completion requires a stored receipt for that same head. Like the app-link receipt, this is local workflow accounting rather than a signed security credential.

When the user explicitly opts out of post-implementation review, record that instead of inventing a review. The receipt is `{"head": "<sha>", "optedOut": true, "reason": "<the user request>"}`; the reason is required, because an unrecorded opt-out is indistinguishable from a skipped review.

```powershell
node scripts/agents/pr-workflow.mjs record-review --receipt .agent-work/<date>/<session>/review.json
```

## Retained verification evidence

Contributor completion requires the separate registered merger's current-candidate verdict. Follow the [manifest, receipt and immutable-evidence contract](verification-evidence.md#retained-verification-evidence); draft publication remains available while criteria await CI.

```powershell
node scripts/agents/pr-workflow.mjs record-verification --manifest <manifest.json> --manifest-sha256 <coordinator-retained-sha256> --receipt <merger-evidence.json>
```

## Yield and resume

The standard PR-first command above uses foreground push-only. Explicit `publish --mode full` also stays in the foreground; the detached runner cannot force full mode for a documentation-only change. For an intentionally selected automatic-policy background run, use the [background publication runner](publication-jobs.md), retain its job ID and yield. Resume from its durable result; waiting is not contributor completion.

## Repair, logs and release

Fixing findings on a published head, the gate log layout, and preparing the next branch after a merge are in [repair and release](pr-repair-and-release.md).

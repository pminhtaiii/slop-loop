# Contributor PR Workflow

This workflow covers the repository's approved contributor PR pilot. It governs contributor coordination, not the slop-loop product runtime. The target runtime policy remains in [tools and permissions](../../context/tools_permissions.md).

Publish one [public PR](paired-publication.md) against `origin/main`.

## Transition to main

Both metadata and E2E checks run the policy already on the PR base. During rollout, keep the migration draft open for review. A feature PR cannot install a rule that it needs to pass its own base check.

1. Check the current main validator and E2E policy. Where only development promotions are accepted, obtain explicit authorization for a separate compatibility release through the existing protected route. Review the entire promotion diff with the owner first.
2. That release must allow feature PRs to main while retaining the previous route for the transition. Include the GitHub sign-off policy and satisfy the independent review required by the old base. Only a human can authorize each merge.
3. After adoption, refresh the feature branch from main, republish and check the exact head. Retire the previous publication route only after the new checks pass. Never modify a retained PR identity to change its base.

A previously merged development PR can be inspected with `status`. Use `prepare-next` on its clean checkout to create a fresh branch from main. Its original record and repair count stay intact.

## Authority and merge

The coordinator has standing limited authorization to commit scoped contributor changes, push feature branches, and create or update their PRs through the pilot workflow. Workers can return local changes to the coordinator; they do not write to GitHub or push. The helper uses Git and the signed-in human's `gh` account; this pilot does not provision a separate GitHub bot identity.

Every public review PR targets `main`. Never push directly to `main` or `development`. The helper does not merge. A human decides each merge. The coordinator may execute a merge only when explicitly instructed for that PR, after exact-head CI passes and GitHub reports no merge blocker. Authorization to open or merge another PR does not carry over; never bypass branch protections. Bot approval is optional, GitHub review approval is not a branch requirement, and there is no auto-merge.

### Authorized merge command

After per-PR user authorization: `node scripts/agents/merge-pr.mjs --pr <number> --authorized-pr <same-number> [--root <checkout>]`. Flags must match the retained PR before remote IO.

The helper requires a clean checkout and refreshes a stale branch from `origin/main` through push-only publication. It validates the retained public identity, review policy and final-head checks, including the restarted metadata check after ready.

It rechecks the head and merges only the authorized PR with `--merge --match-head-commit <full-sha>`. Test with `node --test tests/agents/merge-pr.test.mjs`.

## Branch and size

Before editing an assigned feature checkout, run `node scripts/agents/pr-workflow.mjs preflight`. It fetches `origin/main`, reports ahead/behind counts, branch naming, dirty paths, and committed diff size, and returns `READY_TO_WORK` or `BLOCKED`. Exit 0 means the report succeeded; read its status. Fetch failure stops the report rather than trusting stale refs. It never switches branches, resets files, rebases, pushes, or opens a PR. Resolve a stale base or invalid branch deliberately; inspect dirty files and retain work. When resuming the same assignment, dirty paths may be expected and require review rather than discarding them. A clean preflight is not a CI or merge-readiness result.

For a new worker worktree, follow [the recorded-base rule](../../context/workflow.md#agent-coordination) and the authoritative [workspace guide](workspace.md) for reservation, readiness and bind operations. Reservation owns the fresh fetch, exact SHA checks and fail-closed dispatch; never select a local `main`, feature, or integration ref as the default base. A later remote advance does not rewrite the creation base.

Follow the [branch and PR conventions](pr-conventions.md) for unnumbered scoped branch names, matching PR titles, action summaries and the three-section body. The pilot base is `main`; parent-branch stacking is outside this pilot. Historical identities remain readable as described there.

Keep the change near 1,000 added plus deleted lines against the immediate base (`origin/main`). This is an advisory target. Report reviewable line changes and generated lockfile changes separately, along with their sum and binary file count. If the total is over target, explain why and split the work when it can stand alone. The pilot uses this repository's Node context and test gates; other native project stacks need explicit plan metadata before they are added.

## Publish a draft

Before each publish, review the current scoped revision, refresh affected context, and prepare a PR body from the current diff and verified evidence using the [PR body skill](../../.agents/skills/pr/SKILL.md). The coordinator commits that revision to a clean feature branch; `publish` refuses a dirty checkout. It checks recorded PR identity/state before expensive gates and rechecks the PR number and head before pushing, so a concurrent merge or external commit stops publication.

Call `publish` as soon as the first coherent, scoped revision is ready. The standard agent workflow is PR-first: push the feature branch and open or update the public draft PR without rerunning full local suites. GitHub Actions runs regression and full suites. Keep focused implementation checks; apply [local timeout escalation](verification-evidence.md#local-timeout-escalation) when they time out without a concrete result. Stop local retries and use this authorized push-only path. Report pending or failed CI separately from publication. This repository preference supplies caller selection for explicit push-only, so agents need no repeated confirmation. Freshness, tracked-artifact, PR identity, recovery and human merge rules remain in force.

```powershell
node scripts/agents/pr-workflow.mjs publish --base main --body-file <file> --summary "<short summary>" --mode push-only --reason "Repository PR-first workflow; regression suites run in CI" [--request-review] [--root <checkout>]
```

The local gate remains available with `--mode full` when deliberately requested: context consistency, dependency-install checks when needed, runtime typecheck/lint/build/emitted tests, and contributor tests. `publish` is the sole local full-gate runner for that candidate; do not duplicate those suites beforehand. Gate contents and clean-build/source-emission parity behavior remain unchanged. The helper CLI default (omit `--mode`) and optional background runner still select push-only for known documentation/contributor-only paths and full gates for runtime, dependency, build/CI, mixed or unknown paths. Use the explicit command above for PR-first publication; no helper mode is removed.

Push-only records its reason and candidate, keeps `localVerifiedHead` separate from `publishedHead`, and reports `localGateStatus: "skipped"`. Completion revalidates retained push-only provenance and independent current-head CI; a skip is never a local pass. Required CI, app links, review receipts, PR identity and clean revision remain unchanged. The tracked-file guard excludes installed dependencies and root verification archives; tracked lockfiles are permitted. `publish` measures the main diff, combines branch and summary as the title, and rejects other bases.

CI code lanes bootstrap the packageManager-pinned pnpm through the npm registry with repository installation disabled, then install dependencies separately with the frozen lockfile. The Gitleaks downloader retries only transient failures — HTTP 408, 429 and 5xx responses plus transport errors such as a refused connection, a timeout or a truncated body — across five attempts with 30-second request timeouts and a 1/2/4/8-second backoff, naming the exhausted cause in its error; checksum validation and scan findings still fail closed.

Refresh the body after each repair so its summary and evidence describe the latest head. `publish` is the authorized remote-write path for this pilot.

### Review budget

Count added plus deleted reviewable lines against the immediate base, excluding generated lockfiles and binaries. Keep one independent Standards review and one Spec review of the integrated batch, plus separate merger verification. Review the combined feature across ticket boundaries. A correction batch still needs current-head internal evidence.

| Reviewable lines | Internal focus | Initial CodeRabbit requests | When to consider one follow-up |
| --- | --- | --- | --- |
| 0–250 | Check changed behavior and direct consumers | 0 for low risk | If reviewed, more than five inline findings or a material risk |
| 251–1,000 | Also trace inputs through adapters and test a failure path | 1 | More than five inline findings or a material risk |
| Over 1,000 | Also trace recovery, persisted data and migration across owners | 1 | Any non-minor finding, more than two minor findings or a material risk |

At any size, prioritize an independent review for permissions, billing, repository identity, persistence or irreversible effects. Ask for a first external review even on a small change when those risks remain. For a follow-up, name the remaining uncertainty after reproducing findings and batching fixes. Verify each fix locally and check CI. Cosmetic edits, CI-only fixes and rebases alone do not justify another request. Stop after two substantive rounds. Document unresolved concerns for the human. Never request a third round automatically.

1. Publish drafts and intermediate heads normally. Automatic CodeRabbit review is disabled. The foreground publisher sends a request only with `--request-review`. The legacy `--skip-review-request` remains accepted and conflicts with opt-in. Detached publication stays quiet.
2. At a stable candidate with internal evidence and green CI, inspect current reviews, pending requests and the latest bot notices across active PRs. When the table calls for review, repeat the same publish command with `--request-review`. A head marker prevents duplicates on resume. Check for an existing review before requesting one, including while the base still uses older settings.
3. On a rate limit, record the reported next available time and PR in session progress. Share that pause across the coordinator's PRs. Continue independent work. Recheck availability before requesting the highest-risk outstanding review. Do not push empty commits, repeatedly poll or re-request on every repair. If a request was refused, verify that no review is pending before a deliberate manual retry after the cooldown. The marker prevents repeating the same command on that head.

`status.reviewPolicy` reports the next suggested request count (0 or 1), observed rounds and review IDs with Architecture Findings. These are advisory. The coordinator checks pending requests, cooldowns and risk separately. Inspect the flagged summaries even if there are no inline threads. They may repeat inline issues. Count only CodeRabbit thread roots from the first completed review, including resolved and outdated ones. Minor, Nitpick and Trivial are minor. Unknown severity counts as non-minor. Inspect truncated histories manually.

Without a completed review, timing advice permits human consideration up to 1,000 lines and recommends waiting above that. Empty comment-only replies without new thread roots do not count as reviews. A follow-up with architecture concerns or new inline findings after a required second round yields `MANUAL_REVIEW`. Verify fixes and refer the decision to the human. The automated merge helper stops on that decision. No bot result replaces CI, verification or human merge authorization. The authorized merge helper checks the timing decision separately from readiness.

The GitHub Actions workflow named **Contributor checks** runs context consistency, dependency install and `pnpm run test:contributors` on Ubuntu. Runtime CI runs `pnpm run validate:runtime`, which checks that every runtime source test has one emitted counterpart before executing the compiled suite. These jobs validate contributor tooling and documentation; they do not establish that the planned product runtime is implemented.

## Check readiness

`status` compares local HEAD with the public open PR head and inspects checks and review data for that SHA. Read the returned JSON `status` field; exit code 0 means the observation ran, not that CI or review passed. Readiness requires the four current-head public `ci-v5` checks (`static-lint`, `static-types`, `repository-policy`, `pr-metadata`) and no non-draft GitHub merge blocker. The branch policy excludes `build`, `contributor-tooling-tests` and `runtime-tests`; push-only workflow readiness and completion additionally require successful exact-head results for all three. Missing or pending regression results keep the workflow waiting, and failures yield `NEEDS_FIX` so `repair` can reserve a round without a review thread. The required names come from `scripts/ci/required-checks.mjs`; a `ci-v1`–`ci-v4` head is assessable only through an audited merged binding in `config/legacy-ci-heads.json`. That is a source-required statement — remote branch protection enforcing the same names is a separate, unobserved question (see `ci-rollout.md`). Unresolved conversations remain visible in `unresolved` for human assessment; they do not alone change readiness to `NEEDS_FIX`. CodeRabbit review decisions are advisory; missing or stale public CI stays waiting or blocked.

```powershell
node scripts/agents/pr-workflow.mjs status [--root <checkout>]
node scripts/agents/pr-workflow.mjs watch [--root <checkout>]
```

`watch` observes the public PR every 15 seconds for at most ten minutes, then returns `TIMED_OUT` with state retained. The compatibility command `node .agents/skills/pr-feedback-loop/scripts/inspect-ci.mjs` delegates to `status`; it has no repository-specific or latest-run fallback.

Use `ready` when status is `READY_FOR_HUMAN`. That command rechecks the PR and moves a draft to ready for review, recording `AWAITING_HUMAN_MERGE`; it never merges. Repeating it for an already eligible non-draft PR is safe; subsequent status reports retain `AWAITING_HUMAN_MERGE`. The state name records the human decision boundary; it does not prohibit coordinator execution of a merge explicitly authorized for this PR. The helper itself has no merge command. When authorized, use `gh pr merge <number> --squash --match-head-commit <verified-sha>` after rechecking readiness; otherwise stop for the human decision. Keep auto-merge disabled.

```powershell
node scripts/agents/pr-workflow.mjs ready [--root <checkout>]
```

## Enforce completion

`active-task.mjs finish` calls `pr-workflow.mjs complete` before changing the assignment to completed. Completion requires a clean checkout, current publication evidence with full local verification or valid retained push-only provenance, a live matching open PR against main, an app-link receipt, a two-axis review receipt for the current head with unchanged report hashes, a separately registered merger's current-candidate verification receipt, all four current-head public `ci-v5` checks passing, all three regression jobs passing for push-only publication, and no GitHub merge blocker. Advisory comments remain part of the human merge decision. Unpublished, dirty, stale, unlinked or failing work stays active/blocked. Pending CI also stays active; hand monitoring to the app watcher and finish after checks pass. A final status report is not contributor completion, and merging is not required. If the user selects local-only work or no push, use the worker handoff and report local evidence without claiming this PR completion gate passed.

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

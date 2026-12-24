# Studio end-to-end checks for all agents

See [Studio journeys](../studio-e2e.md) for the controlled fixtures and local setup. Run `pnpm test:e2e` for both tiers. Prefer `pnpm test:e2e:smoke` or a focused case locally and leave full execution to GitHub Actions.

## Protect existing evidence

Get explicit user permission **before** editing, deleting or moving existing journeys, assertions, browser tests, fixtures, inventory, runners or enforcement code. Report the failing journey and proposed change. Never weaken a check to make it pass. New files can be added directly.

With `git config core.hooksPath .githooks`, pre-commit checks the staged paths without launching browsers. For approved changes a human reviews `git diff --cached`, runs `node scripts/ci/e2e-policy.mjs approve` interactively and enters `APPROVE`. Agents must never issue their own acknowledgement. Changing HEAD or the staged tree invalidates it. Local hooks cannot intercept arbitrary file writes or guarantee reviewer identity.

On pull requests, **End-to-end run** uses the base revision of [the change policy](../../scripts/ci/e2e-policy.mjs). After reviewing the current diff, the PR author (a human repository owner, member or collaborator) posts a standalone PR conversation comment `/approve-e2e <full-head-sha>` and reruns the failed jobs. Use `/revoke-e2e <full-head-sha>` to withdraw approval. The latest matching decision wins on the next check. A new commit needs fresh approval. Agents must never post this sign-off. Merge authority remains separate. On initial adoption there is no base policy and both tiers run.

## Verify completion

Application, runtime test, configuration, dependency, hook and E2E changes trigger both tiers. Ordinary documentation changes skip the tiers. Each job uses the head commit and reports case status and timing without uploading browser traces. Manual dispatch runs both tiers for diagnostics.

For relevant changes the contributor completion command checks the public origin's pull request workflow for the current SHA. All three jobs (`e2e-policy`, `e2e-core`, `e2e-integration`) must succeed. Missing, stale, skipped, pending, failed or manual-only evidence blocks completion. Refresh `origin/main` and authenticate `gh` before checking. Repository branch protection is unchanged.

Existing `test:e2e*` scripts in package.json also require permission. Each CI tier verifies the complete report against its journey inventory. Completion requires the workflow associated with this branch’s open PR to main. Results on a different PR at the same SHA cannot satisfy this check.

Readiness, public merge and contributor completion use the same PR-specific evidence. After adoption, the contributor tool independently runs the standalone approval policy from the PR's main base. This checks protected changes even if a candidate workflow omits the policy step. Use a trusted checkout for the contributor tool. These checks do not govern direct merges outside the tool.

Run `node --test tests/ci/e2e-policy.test.mjs tests/ci/e2e-evidence.test.mjs tests/ci/studio-guards.test.mjs` for the offline policy and workflow checks.

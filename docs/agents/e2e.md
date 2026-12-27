# Studio end-to-end checks for all agents

See [Studio journeys](../studio-e2e.md) for the controlled fixtures and local setup. Run `pnpm test:e2e` for both tiers. Prefer `pnpm test:e2e:smoke` or a focused case locally and leave full execution to GitHub Actions.

## Protect existing evidence

Get explicit user permission **before** editing, deleting or moving existing journeys, assertions, browser tests, fixtures, inventory, runners or enforcement code. Report the failing journey and proposed change. Never weaken a check to make it pass. New files can be added directly.

The pre-commit hook checks whitespace and file size. Agents can commit and publish a draft while protected changes await review on GitHub. No local receipt grants approval.

On pull requests, **End-to-end run** uses the base revision of [the change policy](../../scripts/ci/e2e-policy.mjs). After reviewing the current diff, the PR author (a human repository owner, member or collaborator) posts a standalone PR conversation comment `/approve-e2e <full-head-sha>` and reruns the failed jobs. Use `/revoke-e2e <full-head-sha>` to withdraw approval. Use a new comment for each decision. The latest matching decision must be unedited. A failed policy blocks readiness and completion while status and repair remain available. A new commit needs fresh approval. Agents must never post this sign-off. Merge authority remains separate. On initial adoption there is no base policy and both tiers run.

## Verify completion

Application, runtime test, configuration, dependency, hook and E2E changes trigger both tiers. Ordinary documentation changes skip the tiers. Each job uses the head commit and reports case status and timing without uploading browser traces. Manual dispatch runs both tiers for diagnostics.

For relevant changes the contributor completion command checks the public origin's pull request workflow for the current SHA. All five jobs (`e2e-policy`, `e2e-core`, `e2e-integration`, `e2e-additional`, `e2e-skips`) must succeed. Missing, stale, skipped, pending, failed or manual-only evidence blocks completion. Refresh `origin/main` and authenticate `gh` before checking. Repository branch protection is unchanged.

Existing `test:e2e*` scripts in package.json also require permission. Each CI tier verifies the complete report against its journey inventory. Completion requires the workflow associated with this branch’s open PR to main. Results on a different PR at the same SHA cannot satisfy this check.

Readiness, public merge and contributor completion use the same PR-specific evidence. After adoption, the contributor tool independently runs the standalone approval policy from the PR's main base. This checks protected changes even if a candidate workflow omits the policy step. Use a trusted checkout for the contributor tool. These checks do not govern direct merges outside the tool.

### Inventory and completion

Use [the reviewed file list](../../config/assurance-inventory.json) alongside the [applicability rules](../../scripts/ci/assurance-inventory.mjs). Register every new browser script once with its job and journey IDs. Keep base entries intact. Use `when` for conditional runs. An exclusion needs an owner and a concrete reason. Changes to existing inventory, rules, reports and workflows require the human review above. A newly added test still needs a matching inventory change.

On relevant PRs, check **End-to-end run** for the current head and main base. The seeded tiers exercise the PR head and repeat on the merge tree if it differs. The additional job runs the remaining selected browser scripts on the merge tree. Its summary names the scripts, scenarios, job, tested tree, head, run and attempt. Read conditional skips and exclusions. Thread coverage includes changes to source, runtime tests and CI inputs. Check **Studio intake** and **Studio review** on their workflow paths, plus every registered independent assurance job. Rerun the whole affected workflow if attempts differ.

Read **e2e-skips** for runtime and tooling skips. Compare test identifiers and reason categories with the base push. Investigate new unexplained skips. Expired or missing base artifacts leave the comparison unavailable. Never report improvement from an unavailable baseline.

Wait for missing or pending checks. Report failures with the affected script and journey. A green smoke run or manual dispatch cannot establish PR completion. Unrelated documentation-only PRs retain their exemption. Keep broad verification on GitHub Actions.

Run `node --test tests/ci/assurance*.test.mjs tests/ci/e2e-policy.test.mjs tests/ci/e2e-evidence.test.mjs tests/ci/studio-guards.test.mjs` for the offline policy and workflow checks.

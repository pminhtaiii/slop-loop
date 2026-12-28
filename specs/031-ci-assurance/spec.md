# CI assurance for Studio changes

## Problem Statement

A successful browser script can display fixture-supplied acceptance while real repair, review or persistence is broken. A newly added browser file can also disappear from CI selection without changing the journey count. Contributors need evidence from GitHub Actions without running the full suite on a slow workstation.

## Solution

Add independent Chrome journeys that drive Studio through real services. Make expected coverage and missing checks visible for each PR. Use a separate controlled mutation experiment to test whether CI rejects misleading results.

## User Stories

1. As a maintainer, I want every browser file accounted for so that missing journeys are visible.
2. As a contributor, I want agents to use current CI results so that local smoke tests cannot substitute for broad verification.
3. As an operator, I want to approve a reproduced repair so that only the authorized patch runs.
4. As a reviewer, I want delivery backed by a verified workspace so that a success message alone cannot pass.
5. As an operator, I want failed checks and requested changes corrected so that only a verified revision ships.
6. As an operator, I want to reopen after process loss so that work and charges occur once.
7. As a reader, I want source-backed answers after reopening so that citations stay accurate and authorized.
8. As a maintainer, I want a reproducible fault-detection comparison so that stronger tests can be distinguished from a changing sample.

9. As the approving operator, I want the production issue host to recover a paused repair after process loss without repeating an external or workspace effect.

## Implementation Decisions

- Recover only at the durable boundary after patch application and before delivery on the same backend storage and workspace. Rebuild runtime bindings from authenticated, versioned server records, never browser history. Revalidate operator, issue revision, workspace, approval and patch against owner records. Keep provider credentials and executable callbacks out of saved state. Refuse incomplete, changed, ambiguous or already claimed effects without replay. Opening is read-only. Require a fresh explicit continuation using current owner versions.

- Preserve the seeded suite. Add independent jobs and scripts for new journeys. Use existing PR relevance rules plus changes to new jobs and their inputs. Each new job must demonstrate selection, failure propagation and a complete sanitized result on the same revision, even before inventory adoption. Register new files under the inventory contract when present.
- Compare against trusted base expectations, union approved additions and retain existing human safeguards. Report each scenario, script, status, reason, job, head, tested tree and attempt. Missing or mismatched required results prevent completion. Include conditional jobs when applicable. Keep broad execution on Actions and reserve local runs for focused diagnosis.
- Drive Studio through Chrome and authenticated HTTP. Use production routing, adapters, durable stores, approval, repair, verification and reviewer paths. Only external GitHub and model transports including embeddings may use deterministic loopback responses. Disallow production credentials, external requests and fallback simulation of internal services. Use disposable targets, bounded deadlines and cleanup on failure. Keep trusted control and evidence outside the network-disabled Docker task workspace.
- Use a manually requested, report-only remote experiment on the existing report verifier in scripts/ci/e2e-evidence.mjs. Freeze its source, scope, toolchain, operators and configuration. Match by source fingerprint, location, operator and replacement across runs, recording test changes separately. Report newly assertion-killed baseline survivors divided by the initial survivor count S, with no fixed target. Count equivalents in S, explain them and never force artificial kills. Show new survivors and regressions separately. Zero survivors means the ratio is undefined. Incomplete comparisons, invalid runs and timeouts cannot establish success.

## Testing Decisions

Use the existing pricing excerpt and approval sequence as behavioral references. Inspect the source, workspace and receipts independently of UI labels. External responses may propose changes but cannot supply internal verdicts. Exercise real PR result collection with synthetic missing and stale reports as negative controls. Test mutation detection through the public report checker, with unmodified tests and calibration before scoring. Publish only scrubbed counts, identifiers and diagnostic categories.

## Out of Scope

Live model quality, paid calls, real repository writes by fixtures, changing existing E2E expectations, weakening checks, numeric merge thresholds and branch protection changes.

## Further Notes

See [authorization](contracts/decisions.md). Ticket status records dependency readiness. Run the inventory and mutation slices independently of the browser work.

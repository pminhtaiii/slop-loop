# Shared frozen install

The four contributor jobs, build and runtime-tests invoke `node scripts/ci/setup.mjs` in the checkout root. The workflow contracts require direct pinned bootstrap actions and reject local composite actions. Each job therefore retains its checkout depth, Node 24, pinned pnpm action with automatic installation disabled, and head verification. Only the frozen install moves. pnpm still takes its version from package.json. The helper forwards the install result and logs elapsed milliseconds around the child process.

Repository policy still runs `node scripts/ci/check-dependency-install.mjs` separately. That gate verifies pnpm selected a new metadata directory and checks the lockfile with trust disabled. No cache step was added. The runtime job still downloads and verifies the current build before running the complete emitted inventory. The existing artifact, diagnostic, policy and Studio workflows retain their ownership and triggers.

## Controlled observations

Run `node --test tests/ci/setup-reuse.test.mjs tests/ci/workflow-contracts.test.mjs tests/ci/artifact-identity.test.mjs tests/ci/required-checks.test.mjs tests/ci/studio-guards.test.mjs tests/ci/runtime-gate.test.mjs`. The setup fixture uses real pnpm offline, a dependency-free lockfile and a private store. It repeats the install in place, exercises fresh metadata directory selection and then changes the manifest without updating the lockfile. The artifact fixtures separately exercise tampering and mismatched identity.

One local Windows PowerShell run on Node 24.14.0 and pnpm 12.5.1 timed the same offline install with a stopwatch around the Node invocation. Cold means a new store and metadata path. Warm means the same directories on a second invocation.

| State | Whole command (ms) | Child process (ms) | Outside child (ms) |
| --- | ---: | ---: | ---: |
| Cold | 6209 | 2590 | 3619 |
| Warm | 6040 | 3856 | 2184 |

The difference includes shell dispatch, process startup, logging and host scheduling. These single observations cannot isolate the wrapper cost or predict hosted duration. Compare the Install dependencies step against its child timing on the published Ubuntu jobs. Real dependency release ages require the networked repository-policy run. No hosted speedup or Studio journey result follows from these fixtures.

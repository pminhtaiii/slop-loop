# Studio browser checks

Use Node 24, pnpm 12.5.1, installed Google Chrome and Python 3.12+ (`python3` on POSIX or `python` on Windows). From the root, run `pnpm install --frozen-lockfile` once. The lockfile pins Playwright. No provider account, API token, running Studio server, Docker daemon or real GitHub issue is required.

| Command | Use |
| --- | --- |
| `pnpm test:e2e` | Run all controlled browser journeys and supporting checks |
| `pnpm test:e2e:smoke` | Open the seeded pricing issue and inspect three excerpts |
| `pnpm test:e2e --focus E09` | Run the files that supply evidence for one ID |
| `pnpm test:e2e:core` | Run issue intake and safe routing in Chrome |
| `pnpm test:e2e:integration` | Run multi-step browser journeys, isolated Python checks and owner tests |
| `node --test scripts/e2e/run.test.mjs` | Check selection, inventory, timeouts and failure propagation |

Use the small smoke or focused command during development. Leave broad runs to CI. The [inventory](../scripts/e2e/journeys.mjs) records the exact scripts and assertion markers for the [approved journeys](../specs/023-studio-e2e/spec.md). Every selection checks that all IDs have browser entries and the referenced markers are still present. Markers detect drift. Reviewing assertions still requires a person.

## Data and isolation

Each selected file runs in a separate Node process, serially, with a three-minute deadline. Browser scripts launch headless Chrome and ephemeral loopback Studio servers. The issue fixtures copy the four Python files under `scripts/pilot/target` into temporary stores and supply a controlled operator, simulated GitHub reads and deterministic responses. The pricing issue asks how SAVE10 works on two 500-cent items. Opening each citation compares its displayed excerpt with the local source. The repair fixture uses a fresh copy and invokes the two existing Python regression functions directly. Add any future regression explicitly when updating that fixture with permission.

## Evidence boundaries

| Journeys | What is observed |
| --- | --- |
| E01–E04 | Authentication, operator changes and target selection in Chrome. Browser validation catches empty credentials. HTTP checks reject foreign targets. |
| E05–E11 | Issue import, automatic routing, withdrawal, conflicting requests, clarification and stale discussions. HTTP cases include denial, malformed input and hung reads. |
| E12–E16 | Exact excerpts, two turns, cancellation, provider refusal and missing citations. Durable follow-up interpretation has separate controlled session checks. |
| E17–E21 | Manual report, reproduction, human decisions, explicit resumes, patch inspection, checks and delivery with simulated owners. |
| E22–E25 | Chrome shows failed or incomplete work, lost submissions and replaced patches. Graph and repair tests exercise retry, replanning and exhaustion independently. |
| E26–E30 | Reopen by experiment ID, reconnect, approval inspection and stale controls. Persistent recovery tests check one receipt after an interruption. |
| E31–E35 | Reviewer acceptance and changes requested, missing proof, hostile comments and provider refusal. Budget probes check reservations, timeout and further dispatch. |

The browser checks validate operator behavior against controlled services. Internal recovery and retry semantics use separate tests. No claim of live model accuracy, Docker containment or production recovery follows from a pass.

## Failure diagnosis

The runner exits nonzero on invalid selection, missing evidence, timeout or any failed child. It prints the journey IDs, file, result and elapsed time. See `.agent-work/e2e/<selection>.json` for the latest per-file summary. Compare the result count to the planned count after interruption. Rerun the failing ID, or run the named file directly using Node in a credential-free checkout to inspect raw diagnostics. Never publish unfiltered process output or local browser artifacts.

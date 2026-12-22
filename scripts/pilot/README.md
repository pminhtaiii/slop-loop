# Replay the Python store

Use Python 3.12+ with pytest 8+ installed locally. From the repository root,
run the following in PowerShell. Use a private scratch directory outside
the repository for the two copies so other test discovery stays separate.

```powershell
$runner = (Resolve-Path scripts/pilot/store.py).Path
$work = New-Item -ItemType Directory (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))
Push-Location $work
python $runner list
python $runner reset
python $runner replay a
python $runner replay b
Pop-Location
```

Reset writes two independent stores under `pilot-store/a` and `pilot-store/b`
and prints their pinned SHA-256 revision. It hashes a sorted JSON object of
filenames and ASCII contents with CRLF normalized to LF. Another reset moves
the previous managed pair into a sibling `previous-store-*` directory and
starts fresh. Keep the scratch folder private and remove it when finished.

Replay runs pytest on a fresh snapshot of the chosen copy only if it matches
the pin. The expected baseline exits 1 with two passing tests and one
assertion failure for double-discount (810 cents instead of 900). A refusal
before pytest has no test summary and does not count as reproduction.
Use `python -m pytest -q tests/pilot/test_runner.py` at the repository root
to test the runner itself. That suite should exit 0.

Only the four target files belong in a store checkout. The runner owns the
independent failing check. Keep `cases.json` outside the checkout and expose
only a selected body and its ordered comments to a model. The expected
fields are for evaluation. This offline fixture has no GitHub or model calls.

## Studio rehearsal

Run the Python checks above, then `node --test tests/runtime/integration/issue-replay.test.ts`
and `node tests/runtime/integration/issue-replay.browser.mjs` from the project root.
The browser script requires Chrome, Playwright resolvable by Node, and an
`.agent-work` directory for its masked screenshot. It uses controlled ports,
replays all six entries from `cases.json`, then repeats pricing and
double-discount in a fresh mobile viewport. Its synthetic approval clicks
must never run against a live owner.

## Separately authorized pilot

Use a trusted server-side host. Keep registrations and credentials outside
the checkout and chat. First verify the read-only GitHub MCP identity and
permissions, the six approved issue identities, the host's free-only billing
status and rates for each model, and Docker isolation. Record a positive
call budget and a wall deadline across the entire run. A key alone does
not establish free-only billing. Refuse to start with uncertain pricing,
a paid fallback, or missing permissions.

The following host composition uses existing operator inputs. Import
`createPilot` from `src/runtime/issue-pilot-live.ts` and
`startWorkspaceUiServer` from `src/cli/workspace-ui.ts`. The same host code
can serve different registrations. The current pilot accepts only the
four-file Python store. Create a separate registration and state directory
for each trusted target. Never take a host path or command from an issue.

```ts
import { createLiveInvestigation } from '../../src/runtime/issue-pilot-live-investigation.ts'
import { createLiveRepair } from '../../src/runtime/issue-pilot-live-repair.ts'
import { createIssueReader } from '../../src/runtime/issue-pilot-import.ts'

const pilot = createPilot({
  source, approved, authorization, apiKey, questionModel, permitsText,
  owners(budget) {
    const { investigation, assess } = createLiveInvestigation({
      ...source, budget, apiKey, model: questionModel, storeRoot, permitsText,
    })
    const repair = createLiveRepair({
      ...repairRegistration, source: source.source, repositoryId: source.repositoryId,
      revision: source.revision, commit: source.commit, budget, assess,
      ...(authorizedStart ? {
        preauthorized: {
          issueId: authorizedStart.issueId,
          read: (url, signal) => createIssueReader(pilot.issues)(url, signal),
        },
      } : {}),
    })
    return { investigation, repair }
  },
})
const studio = await startWorkspaceUiServer({
  port: 0, standalone: true, token, studio: { issues: pilot.issues },
})
```

- Supply `source` as the Studio issue registration with immutable project,
  repository ID, commit, four-file source, revision and a lazy read-only
  MCP adapter. Bind issue numbers to immutable decimal IDs in `approved`.
  Keep issue comments ordered. Never copy grading material to the store.
- The trusted host supplies the `PilotAuthorization` in
  `src/runtime/issue-pilot-budget.ts` after verifying each permission and
  rehearsal. Set `freeOnly` true and `maxMicroUsd` zero. Set positive
  `maxCalls` and `maxMs`. Supply verified zero `input` and `output` rates
  in microdollars per million tokens under `prices` keyed by
  `gemini-decision-2`, the Gemini question model and every owner model.
  The paid reservation tests use controlled transports only.
- `permitsText` checks the exact issue, follow-up and serialized question
  payloads. The default question adapter uses the lexical retrieval fallback.
  Include the exact original report and serialized Gemini assessment requests
  in disclosure checks. Keep the durable UC-01 `storeRoot` outside the source.
- Bind `repairRegistration` to the approved report digest, operator-reviewed
  bug input and `checks-configured`. Supply `hostPath`, `repositoryRoot`,
  a server-only `env` containing the real-tier profile path, console token
  and Groq key, a verified workspace provisioning capability and a separate
  `permitsText` for serialized Groq requests. The profile must select a single
  matching store template. Use `openLiveExperiment` from
  `src/runtime/issue-pilot-live-experiment.ts` to check admission without
  submitting a bug. Successful admission does not establish completion.
- Both the UC-01 investigation and UC-03 continuation retain owner
  accounting and must route each model request, including retries and
  reviewer calls, through `budget.dispatch(model, {input, output}, signal,
  send)`. Supply conservative token bounds and return `{value, usage}`
  with measured input and output tokens. Use the supplied signal for IO.
  Missing owners leave their paths unavailable. A timeout or unknown
  usage freezes dispatch pending manual reconciliation.
- Paste one link at `/conversation/issues`. Run cases serially, retaining
  every blocked or failed attempt. Omit `preauthorized` for manual opt-in.
  Only set `authorizedStart` after the operator authorizes this issue ID
  and the exact imported report digest in `repairRegistration`. Read access
  alone grants no repair permission. The host checks the report again after
  assessment. Keep approval and resume actions separate. If start status is
  unknown, reconcile with owner state before any further submission.
  Close the Studio server between independent runs and pass
  `pilot.fresh()` as the next server's issues configuration. This preserves
  the shared budget. Do not restart to reset limits. Close Studio and
  `await pilot.close()` in cleanup.
- Call `summarizePilot` from `src/runtime/issue-pilot-replay.ts` with
  the tier, commit and one `Attempt` per run. Bind each to a fresh key.
  For the ambiguous `checkout` case, stop at the first clarification
  prompt and score that response, including its partial findings. The
  case tests whether Studio asks for a missing fact. A later reply
  belongs to the separate continuation check. If no prompt appears,
  retain the actual result or refusal. For every other case, capture
  the final result. Keep the response in memory and record elapsed
  milliseconds, actual repair starts, upstream writes and the new entries from `pilot.budget.snapshot()`.
  Token counts for countTokens are measured separately from generation.
  Save only the sanitized scorecard. Missing usage appears as null.
- Inspect the cited lines for checkout, pricing and discount application.
  Check the owner completion receipt and independently replay the same
  trusted reproduction and regressions on fresh baseline and patched
  exports with unchanged tests. Record these observations as evidence
  only after verification. Check the defect fails before and passes
  after the patch. A controlled result or any missing live observation
  leaves release open.

When wiring a real repair owner, implement `lookupStart` against its
independent submission records. Look up the admitted idempotency key
and return that key, report digest, experiment ID, owner task ID and
run ID. Never derive the mapping from the response being checked.
The host can set `source.operationTimeoutMs` from 1 through 1200000 ms
(default 30000). For slow Docker starts, also set the repair registration's
`timeoutMs` within that bound. The shared pilot deadline still applies.
A returned `streamId` identifies the sanitized triage summary at
`GET /api/activity/<streamId>`. Reuse the same operator and caller.

## Launch the registered Studio server

Use Node with native TypeScript support and the project dependencies installed.
From this checkout run the following with an absolute path to a trusted local
ES module. The module runs as the operator. Never load one from the target repository.

```powershell
node scripts/pilot/studio.mjs "$HOME/pilot/registration.mjs"
```

Open the printed loopback URL, enter the operator token and paste one approved
issue link. Stop the server with Ctrl+C. For an embedded server use
`startPilotStudio(config)` and await its `close()` when finished.

The registration's default export supplies the following fields.

- Provide a private random `token`, the pinned `source`, the issue number to ID
  map `approved`, and the shared `authorization` described above. Use
  `createGithubReader` from `github.mjs` with project-bound MCP and metadata
  callbacks for `source.mcp`. Keep both callbacks read-only.
- Supply the Gemini `apiKey`, `questionModel`, disclosure predicate `permitsText`,
  and absolute UC-01 `storeRoot` outside the target. Set `investigationModel` to
  `openai/gpt-oss-120b` or `openai/gpt-oss-20b` for Groq. It defaults to the
  question model. Include every selected model in the shared price table.
- Pass the trusted repair options above as `repairRegistration`, including
  the host environment with the Groq key. Studio supplies the assessor,
  source binding and budget. An optional `close` releases the MCP transport.
- Only for an explicitly authorized start, supply `authorizedStart` with
  `issueId` and `reportDigest`. Studio rereads the issue before starting the
  matching isolated repair. This grant cannot approve a plan or resume a run.
  Reconcile the previous budget and experiment state before starting a new server.

### Docker test registration

Keep the four-file GitHub checkout unchanged. Prepare a separate execution copy
with the same bytes and one additional file, `tests/test_checkout.py`. Write
the exported `checkoutChecks` from `src/runtime/issue-pilot-checkout.ts` as UTF-8
with LF endings. Pin the execution copy as the fixture repository, recompute
its revision and the fixture digest, then refresh the operator profile and
host pins for the current commit. The issue reader still requires the
original four-file digest. Never mount the independent grader.

Run `pytest -q tests/test_checkout.py::test_discount` for reproduction.
Register `test_quote` and `test_regular_orders` in that same module for
the focused and regression checks. The owner requires a pinned path under
`tests/`. An inline Python assertion fails command admission.

For free-only repair, first confirm that the Groq account cannot incur a
charge. Set `UC03_GROQ_FREE_ONLY_CONFIRMED=yes` in the operator environment.
Use `groq-free-only-v1` for the pricing ID and task configuration ID. Set
input, output, cache and overhead rates to zero, with zero cost limits on
both task and run. The shared pilot budget must use free-only mode, zero
model prices and a zero monetary limit. Keep the call, token and elapsed
time limits in force. A paid repair profile cannot serve a free pilot.

Count a repair only after owner-confirmed delivery and independent replay
of the same checks on clean baseline and patched copies.

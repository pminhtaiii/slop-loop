# Studio live recovery and review

The default Studio review reader loads UC-03 owner state and UC-06 observations from the same `--store-root`. Inspection never calls a provider, starts a review, changes a task or approves a result. An explicitly supplied `studio.reviewHost` takes precedence.

## Supported durable review

The default reader currently supports an owner-acknowledged `Deliver` task with outcome `COMPLETED`. It checks the current task context, plan, control head, authority generation, repository/run/workspace bindings and the exact committed observation. The owner must acknowledge the observation in both `latestReviewRef` and `reviewRefs`. Its observation version must precede the completed state by exactly one. The reader repeats the owner lookup before returning.

The displayed `evidence-<number>` aliases identify validated observation receipts. They grant no source-file access. Studio's version is an opaque digest returned by the reader, rather than a Git SHA or a numeric task-state version. Review discovery refuses stores beyond 1,024 directory entries or 128 MiB inspected per lookup, with a 64 MiB limit per record. A retained run's own store is the intended inspection scope.

The observation store does not retain the admitted source evidence registry or complete verification material. `persistBoundReview` retains only the context digest and observation, while the graph keeps the prepared context in a request-local WeakMap. The persisted `ReviewFindingsRecord` deliberately omits source evidence references and marks its content as untrusted. Consequently the default reader withholds `Review`/`Repair` findings, failed and incomplete tasks. A richer host must supply the existing `ReviewHost` interface using authenticated verification material, for example through `loadBoundReview` and its admitted context. Injected hosts retain accepted/findings/failed behavior. Creating a JSON record, copying a controlled fixture or calling the auxiliary Gemini diff-review endpoint cannot establish an admitted verified task.

## Start the live UI

Run these PowerShell commands from the repository root. Set `GEMINI_API_KEY` in the local `.env` for workflows that use Gemini. The token below is a local example, and must match the UI's operator-token field.

```powershell
$env:UC03_CONSOLE_OPERATOR_TOKEN = 'local-studio-demo-2026'
node --experimental-strip-types src/cli/workspace-ui.ts --live --port 4178 --store-root .slop-loop/store
```

Open `http://127.0.0.1:4178/conversation`, enter the operator token and select Task recovery or Verified review. `--live` enables live upstreams, but does not grant review authority or launch Docker work on inspection.

### Use a Python repository with Ask Codebase

Pass the absolute path of a readable repository when starting Studio. The Ask Codebase thread uses the repository selected at startup. For local demos, a clean checkout avoids generated files, dependency folders and restricted directories in the source scan.

```powershell
node --experimental-strip-types src/cli/workspace-ui.ts --live --port 4178 --repo-root 'D:\demo\python-repo'
```

The Fix bug repository and check set come from the repair host catalog. To run repairs locally, start Docker and add `--host <host.json>` for an admitted real-tier host. Use the provider and operator configuration from the [real-tier quickstart](../specs/007-runtime-evaluation-integration/quickstart.md). Keep the operator token and provider credentials local.

## Find a genuine review selection

```powershell
node --experimental-strip-types scripts/studio-review-status.mjs .slop-loop/store
# Optionally inspect one known task.
node --experimental-strip-types scripts/studio-review-status.mjs .slop-loop/store <taskId>
```

Each output line supplies a `taskId` and `version` accepted by Verified review. Exit code 2 with `NO_ADMITTED_COMPLETED_REVIEW` means this store is not ready for a successful review demo. The command never seeds evidence. Use the state root of the actual admitted UC-03 run, including its `claims` and `review-evidence` directories. A review store copied without its owner records remains unavailable.

For a new real run, use the existing real-tier host provisioning, approved task, human approval and bound UC-06 review configuration described in [the reviewer quickstart](../specs/009-reviewer-agent/quickstart.md). Its gated integration check is available below. This checks the runtime and does not automatically publish its temporary test state into Studio.

```powershell
$env:UC06_RUN_REAL_INTEGRATION = '1'
$env:UC06_REAL_RETAIN_STATE = '1'
$env:UC06_REAL_REPORT_OUT = Join-Path (Get-Location) 'uc06-real-report.json'
# Configure UC03_REAL_TIER_PROFILE, UC03_REAL_TIER_HOST_OPERATOR and provider credentials
# using the existing real-tier quickstart before running this check.
node --experimental-strip-types --test --test-name-pattern='^T011 real integrated review:' tests/runtime/integration/uc06-review-real.test.ts
```

Gemini profiles use the pinned Google chat endpoint and `GEMINI_API_KEY` or `GOOGLE_API_KEY`. The test process needs these variables explicitly. The Workspace UI loads `.env` during live startup. When no operator configuration or workspace lifecycle is supplied, the integration harness provisions its own isolated DinD host through the production provisioner.

With retention enabled, the report records `runRoot` and `storeRoot` before admission and keeps those directories even if the test fails. The harness observation timeout increases from 300 to 900 seconds for retained demo runs, without changing task execution or accounting limits. A final `COMPLETED` report additionally includes model, image, review ID and metered token usage. A retained directory with an incomplete report is diagnostic evidence and does not establish a verified review. The harness still removes its temporary provisioning container when it can. Keep the retained state and report, then use `studio-review-status.mjs` before pointing Studio at that store.

Do not seed `verified`, owner completion or evidence permissions to prepare a live demo. A successful fresh review requires the real host prerequisites. The status command is the readiness check for a retained run.

## Inspect through HTTP

Use the selection printed by the status command. The activity result repeats the owner read, so a stale version stops displaying a verdict.

```powershell
$base = 'http://127.0.0.1:4178'
$headers = @{ 'x-operator-token' = $env:UC03_CONSOLE_OPERATOR_TOKEN }
$taskId = '<taskId from status output>'
$version = '<version from status output>'
$body = @{ workflow = 'UC-06'; action = 'review'; taskId = $taskId; version = $version } | ConvertTo-Json
$started = Invoke-RestMethod "$base/api/studio" -Method Post -Headers $headers -ContentType 'application/json' -Body $body
# Wait for the SSE stream to close before reading the result.
Invoke-WebRequest "$base/api/activity/$($started.activityId)" -Headers $headers
Invoke-RestMethod "$base/api/activity/$($started.activityId)/result" -Headers $headers
```

For UC-04, use a task already present in the selected DurableStore. The local check on 2026-12-19 used `uc04-live-102a360b`, a purpose-created recovery task, and exercised running → paused → running. It is not evidence of resuming an active Docker job.

```powershell
$body = @{ workflow = 'UC-04'; action = 'inspect'; taskId = 'uc04-live-102a360b' } | ConvertTo-Json
$started = Invoke-RestMethod "$base/api/studio" -Method Post -Headers $headers -ContentType 'application/json' -Body $body
Invoke-WebRequest "$base/api/activity/$($started.activityId)" -Headers $headers
$view = Invoke-RestMethod "$base/api/activity/$($started.activityId)/result" -Headers $headers
# For pause/resume, submit the current $view.version in a new /api/studio request.
# Use only an action present in $view.actions, then inspect the new version again.
```

## Local Python repair in unified chat

The server operator can approve one instruction on one exact captured tree. Use a disposable Git project with an existing Python source file, a failing pytest file and no secrets. Use UTF-8, LF and a final newline in the source file. Keep the sample small. The selected source, test and optional convention files together may contain up to 12,000 bytes. The coder can propose replacing only the source. Both reviewers get the diff and scoped read-only evidence.

### Configure a private server

In a private directory outside the checkout create an operator-owned JSON file. Use the canonical absolute checkout path and, for a clean sample, the result of `git rev-parse HEAD^{tree}`. Pin a locally installed Docker image by its immutable image ID. It must support Python and pytest as user 65534. Replace the placeholders below before use.

```json
{
  "root": "/absolute/path/to/sample",
  "tree": "<git-tree-id>",
  "instruction": "Fix the discount calculation in pricing.py.",
  "source": "pricing.py",
  "test": "test_pricing.py",
  "reads": ["README.md"],
  "model": "openai/gpt-oss-120b",
  "image": "sha256:<64-hex-digits>",
  "calls": 12,
  "approved": true,
  "freeOnly": true
}
```

Set `STUDIO_LIVE_REVIEW` to the canonical absolute JSON file path and supply `GROQ_API_KEY` in the server environment from a free-only Groq account. The operator must ensure paid access is disabled at the account. Use `pnpm ui --live`, open `/conversation/thread`, authenticate and choose **Add local project**. Select the matching sample, choose **Start isolated repair**, enter the exact approved instruction and choose **Run admitted repair**. The ordinary Send action stays separate.

To review a diagnosis before the first edit, set `STUDIO_INVESTIGATOR=1` alongside `STUDIO_LIVE_REVIEW` before starting Studio. Use a permitted test under `tests/` such as `tests/test_pricing.py` in the grant. Allow at least four available calls for one diagnosis, one patch and both reviews. The existing grant still limits the instruction, files, model and budget.

After reproduction, **Review the fix** shows the failing check, suspected cause, proposed changes and scope. **Approve plan** lets one coder proceed against that exact proposal. **Reject plan** and **Ask for clarification** stop before editing. Opening a saved proposal does not run the Investigator again. A valid plan that needs several assignments waits for parallel execution support. Leave the switch unset to retain the preapproved single-file flow.

The server runs pytest in a disposable network-disabled container using only approved file bytes, with no host mount. It must observe a failing baseline before the coder runs and passing checks before the two independent reviews. Studio holds for human approval or shows requested changes. This grant never authorizes a commit, push or delivery.

### Calls and recovery

Only a live launcher reads the grant automatically. Startup rejects a missing key or invalid grant before opening embedded services. Studio revalidates the grant when resolving tasks and authorizing operations.

The isolated runner loads the image's installed pytest before exposing project imports. It disables automatic plugin and conftest loading. A separate supervisor checks the reported collection count, completed tests and exit status. A shadowing `pytest.py` cannot replace the test command, and an early zero exit without a complete report holds the repair. The tests and candidate still share a Python interpreter. This check cannot attest to test integrity against malicious code in that interpreter. Use trusted test files and inspect the diff before approval.

Each model request uses the pinned Groq model once. No fallback or transport retry is configured. Studio checks the bytes of both messages, including restored history, with an allowance for chat formatting before dispatch. The response stream is limited to 64 KiB.

The private SQLite ledger adjacent to the JSON file records reservations, role, input and output counts when known, and settlement status. Every reservation counts toward the shared ceiling across tasks and server restarts, including refusals and lost responses. Preserve the grant, `.sqlite` ledger and `.sqlite.id` identity file together in the same private directory. A missing or mismatched ledger stops further calls. Losing both accounting files removes the local evidence that this grant was used. Stop the exercise in that case. Never place these files under version control.

To disable the grant, remove `STUDIO_LIVE_REVIEW` and restart Studio. With no other repair host installed, the original operator can still discard an admitted repair whose private ownership record matches the task. This cleanup grants no execution or provider access. Investigate an unavailable check runner, denied admission, stale selection, malformed result or exhausted budget before continuing.

An explicit review resume may use a reservation that the ledger proves never reached dispatch. It uses the same request ID and slot after revalidating the role, task, operation, context and grant. Never replay an uncertain operation. Changing the review prompt or policy can invalidate a saved approval. Preserve the compatible runtime for tasks in progress.

### Reproduce the Chrome exercise

In an empty disposable Git repository create these three files. Use the private JSON above with this checkout's canonical root, tree and local image ID. Set the instruction in both the grant and the browser to the same text.

```text
Fix discounted_total in pricing.py so the integer percentage discount is applied to cents. Round the final discounted price down to whole cents using integer arithmetic. Preserve the public signature. Only edit pricing.py.
```

Use this code in `pricing.py`.

```python
def discounted_total(cents, percent):
    """Return the price after applying an integer percentage discount."""
    return cents - percent
```

Use this test in `test_pricing.py`.

```python
from pricing import discounted_total


def test_percentage_discount():
    assert discounted_total(1000, 10) == 900
    assert discounted_total(999, 0) == 999
    assert discounted_total(250, 100) == 0
    assert discounted_total(199, 15) == 169
```

Put the following in `README.md`.

```text
# Small pricing library

Prices are nonnegative integer cents. Percent is an integer from 0 through 100. Round the final discounted price down to whole cents. Keep the public function signature.
```

Commit only this broken baseline with LF endings. Before and after the run compare `git rev-parse HEAD`, `git ls-files --stage`, file hashes and `git status --porcelain`. Use **Discover checks** to confirm pytest and follow the launch steps above. Stop at the approval message. Keep the repository local and avoid mirror pushes because private task refs contain the sample changes. See [the observed Chrome result](../specs/030-studio-live-review/live.md) for the tested version and model usage.

### Continue a saved repair

Select the project and saved repair in unified chat. Opening it shows saved progress without starting work. **Resume review** requests just the unfinished review work. **Assign corrections to coder** sends one combined assignment for the blocking findings. After the corrected checkpoint is saved, choose **Check correction and resume reviewers** to run fresh checks and, on success, continue each original review. The shared limit is three rounds. A lower call ceiling can stop work sooner.

Groq uses separate requests. Studio restores each role's own checked diffs and validated findings from task-private records, supplies the correction delta and keeps the full current diff available. The private ledger now contains source changes and prior findings. Protect it like the project itself. Missing context or ambiguous provider effects pause the task. An earlier error remains open until its reviewer explicitly resolves it against current evidence.

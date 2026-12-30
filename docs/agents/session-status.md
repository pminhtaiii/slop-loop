# Session selection and recovery

The coordinator records the user-approved session selection before dispatch. Use the usual [assignment lifecycle](active-task-handoff.md). On a new assignment add the selection flags to `start`. For an existing assignment use `update`.

```powershell
$who = @('--owner', 'coordinator', '--task', 'delivery')
node scripts/agents/active-task.mjs update @who --selection 01,02 --approval specs/example/contracts/decisions.md --snapshot .agent-work/2026-12-30/example/context.json
node scripts/agents/agent-context.mjs status @who
node scripts/agents/agent-context.mjs resume @who --json
```

Use unique comma-separated IDs (up to 128). The approval pointer is a nonempty checkout-relative file. The optional snapshot comes from [agent-context](../../context/workflow.md#review-snapshots) in this checkout. Use at most 256 files, each up to 4 MiB. Include the selected ticket files and their dependencies when relevant. Check the actual user scope, decision record and release gates separately. The CLI checks source freshness and records coordinator declarations. It cannot infer permission from text.

When the user explicitly changes the selection, repeat the selection and approval flags pointing to the new decision. This retains the prior decision history. A changed selection, approval or snapshot clears the integration declaration and requires a new review even at the same commit. Repeating identical inputs resumes the existing scope. If a selected ticket is blocked, retain it and use `update --status blocked --next "<safe next action>"`. Resolve the blocker and explicitly reactivate before proceeding.

## Integration and review

Use the existing [merger evidence contract](verification-evidence.md) for each batch. After the coordinator checks the actual criterion coverage and runs `pr-workflow.mjs record-verification`, checkpoint the cumulative set covered by the passing merger receipt on this candidate.

```powershell
node scripts/agents/active-task.mjs update @who --integrated 01
node scripts/agents/agent-context.mjs status @who
# After 02, integrate and verify the combined candidate. Record its new receipt first.
node scripts/agents/active-task.mjs update @who --integrated 01,02
node scripts/agents/agent-context.mjs status @who --json
```

With 01 and 02 selected, 01 alone leaves 02 remaining. Unselected 03 does not delay review. When the next action is `review`, claim once with `node scripts/agents/active-task.mjs update @who --event reviewing`. Only the successful claimant starts the integrated review. On `recover-review`, inspect host activity and retained reports before continuing the same review. A claim alone never proves completion. Record the results with `pr-workflow.mjs record-review`. For an explicit user opt-out, use `--event opt-out --approval <decision-path>` instead of claiming. Confirm the applicable completion requirements separately. A correction requires renewed merger evidence, a fresh cumulative update and affected review checks on the changed candidate. Recheck all evidence and required human gates through [PR workflow](pr-workflow.md).

## Recovery limits

Status and scoped resume read the shared assignment registry, local Git and the current feature branch's PR record. They do not modify files, contact GitHub, launch jobs or assert worker availability. Add `--guidance` locally to recover the saved objective, blocker or next step and evidence notes, each limited to 240 characters. Omit this option when sharing output. Use `--json` for exact hashes, source paths, worker observations and explicit drift. CI is the last cached observation for this exact published commit. Refresh with PR workflow before relying on it. Human authorization is always separate. The context field describes instruction drift. Use the snapshot field for declared source freshness.

Each assignment's existing row supplies objective (`summary`), owner, task, session, paths, verification references and next step. Keep these concise and free of secrets or chat. Selection, integration and decision pins live in `reviewScope`. Dispatch, progress, integration, blocking, publication and handoff update `checkpoint` in the same locked atomic registry. Only structured metadata, hashes and up to 64 worker states are added. Do not put credentials in paths or IDs.

After interruption rerun scoped resume. A partial temporary write leaves the prior record intact. If a lock remains, confirm writer state and follow the shared registry recovery procedure. Never reclaim it automatically. Reconcile missing checkpoints, changed ownership, instructions, snapshot inputs or receipts before recording fresh progress. Compare host worker state explicitly. Publication can succeed while the local checkpoint fails or the checkout has no unique coordinator. Inspect the persisted PR record and live status, then refresh assignment progress without repeating the push. A read-only report grants no authority and cannot complete contributor work.

Run `node --test tests/agents/session-status.test.mjs tests/agents/session-review.test.mjs` for synthetic recovery, comparison and transition coverage.

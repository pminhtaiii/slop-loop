# Public PR and ticket publication

## Pull requests

Publish a single PR from a scoped feature branch to `origin/main` using the [PR workflow](pr-workflow.md). Verify the origin URL before publishing. Retain the public PR URL, head and app receipt. Never retarget old records or reuse a previous PR's branch for a new task. If a historical job is still running, stop and inspect it before moving to this workflow.

## Tickets

Use the [issue tracker](issue-tracker.md) to publish each stable key once on origin. Keep the same prefix for retries and ticket updates. The existing CLI names and stable markers preserve public issue lookup. No second remote or Project is needed.

### Complete public tickets

For existing and new public tickets, verify all acceptance criteria and save the evidence locally.

```json
{
  "schemaVersion": 1,
  "summary": "Verified repair evidence",
  "acceptance": [
    { "criterion": "<acceptance criterion>", "evidence": "<verification evidence>" }
  ]
}
```

```powershell
node scripts/agents/complete-paired-issues.mjs --key <stable-key> --pr <public-PR-URL> --evidence-file <evidence.json> [--apply] [--root <checkout>]
```

Preview first. Read the JSON status even when the command exits successfully. Only `COMPLETED` confirms cleanup. `WAITING_CI`, `WAITING_PR` and `BLOCKED` require follow-up. Apply only after the resolving PR is merged into main and its exact-head checks pass. Preserve the local receipts across retries. The audit comment contains the PR link, criterion count and evidence digest. Keep private evidence out of public text.

For a historical development merge, completion requires an exact audited historical CI binding. Follow-up reads the public fields in older two-repository records. The next successful save preserves the original locally. If project configuration changed, use `issue-completion-job.mjs status` and confirm the process is no longer alive before proceeding. Reconcile previous effects, project settings and evidence. The same key reuses the retained job, and resume keeps its old digest. Instead, run the manual completion command above with the original key, PR and evidence file. Preview under the current configuration and use `--apply` only after the preview reports `READY_TO_COMPLETE`. Never edit a pinned digest to resume a job.

### Automatic completion

```powershell
node scripts/agents/issue-completion-job.mjs start --key <stable-key> --pr <public-PR-URL> --evidence-file <evidence.json>
node scripts/agents/issue-completion-job.mjs status --key <stable-key>
```

Starting the job attests acceptance and authorizes closing that issue when the merge and CI gates pass. It never merges PRs. Keep the machine and credentials available. Record the job path in the handoff and inspect blocked jobs before retrying.

### Post-merge follow-up

```powershell
node scripts/agents/paired-issue-followup.mjs --pr <public-PR-URL> [--key <stable-key> ...] [--evidence-file <JSON>] [--root <checkout>]
```

Follow-up makes no remote writes. Omit `--evidence-file` for read-only discovery. Supplying evidence can save a local completion record binding the key to this PR even while waiting for a merge. Confirm the association first. A changed issue body after closure requires reconciliation, reported as `RECOVER_PARTIAL`. A PR association alone cannot establish acceptance.

## Privacy and configuration

Use only the public origin. Never publish private repository names, URLs, credentials or local records. Check any optional issue project configuration before use.

For managed tickets use non-closing references such as `Refs #123` in drafts, edits and retries. The publisher checks closing directives against the public issue marker before pushing. Leave tickets open until [verified completion](paired-publication.md#automatic-completion) confirms criterion evidence, merge and passing exact-head CI. Ordinary issue administration remains separate.

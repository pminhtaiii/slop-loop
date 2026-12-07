# Spec: Long-run automation for real campaigns and PR merges

## Problem Statement

The coordinator drives long-running work by hand: UC-03 real-tier campaigns that pause for operator approvals, and PR pairs that must be refreshed, checked and merged. During the T031 campaigns (2026-12-06 to 12-07) the 2026-12-07 retrospective found these problems:

- **Lost watchers, stalled runs.** A T3 restart killed the session's log watcher twice. Each time, a campaign sat at an approval prompt for more than 10 minutes until the user asked whether it was still running.
- **Scripts in temporary storage.** The relay and profile scripts lived in a session scratch folder that a reboot can clear.
- **Lost commands.** After each context compaction, the run commands had to be recovered from the session log, and each evidence summary was rewritten by hand.
- **Manual merges.** Each merge was a hand sequence, and steps were missed: bringing the branch up to date, and marking the PR ready, which restarts `pr-metadata`.
- **Stale briefs.** Merger briefs were copied and edited, and one kept a stale commit range, so the merger blocked and had to be rerun.

## Solution

Tracked, resumable tooling:

- **Campaign relay.** It answers only the prompts a pre-approved decision-rule file covers, records every answer as an agent decision, and writes a status file with a heartbeat. A new session can read the status file and resume watching.
- **Next-run command.** It prepares, preflights, launches, collects and summarizes a campaign run.
- **`merge-pair` command.** It brings a PR pair up to date and merges it when the required checks and the review policy allow, but only with explicit per-PR authorization.
- **Merger-brief generator.** It fills a brief's base, head and changed files from git.

## User Stories

1. As a coordinator, I want the relay to answer prompts covered by a decision-rule file, so that a run does not stall while my watcher is gone.
2. As a user, I want any prompt the rule file does not cover to wait for a decision, with its prompt text in the status file, so that judgement calls are never automated.
3. As an auditor, I want every automated answer recorded as an agent decision with the rule that matched, so that the evidence never claims a human approval.
4. As a coordinator, I want a status file with a heartbeat, the current case, any pending prompt and the exit code, so that a fresh session can tell whether a run is alive, waiting or finished.
5. As a coordinator, I want relay scripts in the repository, so that a reboot cannot delete them.
6. As a coordinator, I want one next-run command that moves the campaign checkout to a commit, builds it, prepares fixtures and the profile, and launches the relay, so that a run starts the same way every time.
7. As a coordinator, I want the next-run preflight to confirm Docker is running and the credential files exist, without reading their contents, so that runs do not fail late.
8. As a coordinator, I want a summarize command that copies the evidence, runs the evidence check and the credential-checked leak scan, and prints each probe's status and reason, so that run reporting needs no ad hoc scripts.
9. As a coordinator, I want `merge-pair` to bring the branch up to date, mark both PRs ready, wait for required checks on the final head, apply the review-policy decision, merge the public PR pinned to its full head SHA and then the mirror, so that merges are one command.
10. As a user, I want `merge-pair` to refuse unless I authorized merging that PR, so that merge authority stays per PR.
11. As a coordinator, I want merger briefs generated from the actual base, head and changed files, so that no brief names a stale commit.

## Implementation Decisions

- Credentials are never read into logs or arguments. They are passed to one child process as environment variables, read from `request_secret` files the caller names.
- The decision-rule file is data, not code. Each rule matches a case identifier and a decision prompt shape and gives an answer and a reason. No rule may match free-form model plans unless the user approves that rule explicitly.
- The status file is JSON, rewritten atomically on each event, and includes the relay process ID so liveness can be checked.
- `merge-pair` reuses `pr-workflow.mjs status`, including its advisory `reviewPolicy`, and requires a per-PR authorization flag naming the PR number.
- The merger-brief generator takes a criteria body from the coordinator and fills only the candidate facts.

## Testing Decisions

- The relay is tested with a fake campaign child process that prints prompts. The tests cover a rule-matched answer, an unmatched prompt waiting with its status, the heartbeat, exit-code capture and resuming from a status file.
- Next-run and summarize are tested with a fake checkout and fake evidence folders; the Docker and leak-scan calls are behind injectable commands.
- `merge-pair` is tested with a fake `gh` and git layer. The tests cover refusal without authorization, waiting on pending checks, `SECOND_REVIEW` blocking, a pinned merge and mirror ordering.
- Prior art: `tests/agents/pr-workflow*.test.mjs` fakes.

## Out of Scope

- Changing campaign semantics, the evidence format or the leak scanner.
- Automating merge decisions without per-PR user authorization.
- Running real provider calls in tests.

## Further Notes

The source is the 2026-12-07 retrospective. Retro items 2, 3 and 6 (push-only publication, memory consolidation and the P0–P2 triage rule) were done separately.

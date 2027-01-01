# PR timing baseline

Run `node scripts/ci/runtime-samples.mjs` with Node 24 and an authenticated read-only GitHub CLI. With no arguments it replays the pinned original event for [PR 753](https://github.com/pminhtaiii/slop-loop/pull/753). The JSON contains per-job queues, runner time, completion offsets, attempt links, exclusions, first failures, last terminal results and cohort statistics. A nonzero exit and null totals signal unavailable evidence. The command never approves a PR or changes a workflow.

## Hosted observation

Head `9e03a9d2349a4345651666f2b953d1b18fb7c7bc` on 2027-01-01, measured from 17:43:08 UTC. All 13 executed jobs succeeded on attempt 1. The last job finished at 17:50:42 UTC, **454 seconds** after the event. Summed job time was **671 seconds (11.18 runner-minutes)**. This is elapsed usage before billing rounding. The complete runtime command took 370 seconds (17:44:27 to 17:50:37). There was no observed failure, cancellation or retry. Exclude the later [metadata edit](https://github.com/pminhtaiii/slop-loop/actions/runs/53176107799).

| Job | Queue (s) | Runner (s) | Result after event (s) |
| --- | ---: | ---: | ---: |
| [Metadata](https://github.com/pminhtaiii/slop-loop/actions/runs/53175115205) | 3 | 12 | 15 |
| [Lint](https://github.com/pminhtaiii/slop-loop/actions/runs/53175115226) | 3 | 73 | 76 |
| Types | 4 | 40 | 44 |
| Repository policy | 3 | 21 | 24 |
| Contributor tests | 20 | 49 | 69 |
| [Build](https://github.com/pminhtaiii/slop-loop/actions/runs/53175115165) | 3 | 37 | 40 |
| Runtime tests | 21 | 393 | 454 |
| [E2E policy](https://github.com/pminhtaiii/slop-loop/actions/runs/53175115264) | 3 | 7 | 10 |
| [Answers](https://github.com/pminhtaiii/slop-loop/actions/runs/53175115122) | 3 | 6 | 9 |
| [Revision](https://github.com/pminhtaiii/slop-loop/actions/runs/53175115127) | 3 | 6 | 9 |
| [Restart](https://github.com/pminhtaiii/slop-loop/actions/runs/53175115119) | 16 | 11 | 27 |
| [SAVE10](https://github.com/pminhtaiii/slop-loop/actions/runs/53175115142) | 3 | 7 | 10 |
| [Recovery](https://github.com/pminhtaiii/slop-loop/actions/runs/53175115105) | 3 | 9 | 12 |

E2E core, integration, additional and skips were skipped. No journey pass is claimed. This full single-runner observation predates classifier qualification. Its standalone median and nearest-rank p95 are 454 seconds (n = 1), above the 300-second target. Prose has no hosted observation. Both cohorts have zero pairs and insufficient evidence.

## Recording a pilot

The baseline owns `build` and `runtime-tests`. Include `shadow-policy`, `shadow-build`, each scheduled `shadow-worker (index)` and `shadow-result` in the experimental job list. Each projection counts only its own build. Actual usage includes both.

Pass a UTF-8 JSON array as the first file argument. Each object follows the example below. Record consecutive heads using the reviewed classifier and independently verify the expected Studio jobs, E2E applicability and event run IDs before collection. Include all applicable runs, even cancelled ones. The CLI reports other run IDs for review. A pin selects the original event because later PR edits can share its SHA. GitHub may omit merged PR associations. In that case the current PR head, branch and repository must match. Historical heads with no verifiable association remain unavailable.

```json
[{
  "repo": "pminhtaiii/slop-loop", "pr": 753,
  "head": "9e03a9d2349a4345651666f2b953d1b18fb7c7bc",
  "event": "2027-01-01T17:43:08Z", "cohort": "full",
  "runs": [53175115205,53175115122,53175115127,53175115119,53175115264,53175115142,53175115105,53175115226,53175115165],
  "studio": [], "journeys": false, "shadow": []
}]
```

- Use `full` or `prose`. Set `event` to null only when the synchronization timestamp is unavailable. The report labels the earliest workflow creation proxy. Queue spans job creation to start, excluding time blocked on dependencies.
- List additional path-filtered Studio job names in `studio`. Set `journeys` true when relevant. Skipped jobs stay visible. An applicable skip leaves the route incomplete.
- Put all exclusive experimental job names in `shadow`. Empty means baseline only. Shared checks count once per route and once in actual usage. Match runner class and build inputs separately. Each job name must be unique within an attempt.
- Paired latency uses first complete success including retry delays. Costs and retry, failure (including timeout) and cancellation counts cover all enrollments. Unknown totals remain null. Inspect individual jobs for partial work. Five paired successful heads per cohort are the minimum. Missing pairs block qualification. No result enables a switch.

Run `node --test tests/ci/runtime-timing.test.mjs` for controlled overlapping timelines and unequal cohorts. These fixtures exercise arithmetic and API refusals only.

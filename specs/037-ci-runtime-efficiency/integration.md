# Integration timing experiment for #752

## Hosted cost ranking

Use the successful full runtime JUnit artifacts from samples 53116705958, 53146908490, 53150388198 and 53175115165 in that order. Extract each as `sample-<id>/runtime-test-results.xml`, then run from the checkout in Bash:

```sh
node scripts/ci/runtime-profile.mjs sample-{53116705958,53146908490,53150388198,53175115165}/runtime-test-results.xml
```

For each emitted file under `dist/tests/runtime/integration/`, sum the Node case durations in each report and take the median over present reports. Missing indices are one-based and excluded from the median. This offline reader assumes the original Node reporter format and independently verified job success and full coverage. Overlap means the sums cannot predict elapsed savings.

| File stem (.test.js) | Median seconds | Missing samples |
| --- | ---: | ---: |
| real-tier-console-serve | 122.616 | 0 |
| question-project-evaluation | 62.836 | 0 |
| question-registration | 48.130 | 0 |
| real-tier-workspace-recovery | 44.848 | 0 |
| uc03-security-real-gate | 43.053 | 0 |
| task-pr-feedback | 26.644 | 0 |
| uc03-real-tier-patch | 25.314 | 0 |
| uc03-security-real-c10 | 25.246 | 0 |
| parallel-repair | 24.205 | 0 |
| uc03-security-real-poison-bounds | 23.643 | 0 |

## Controlled setup comparison

On Windows with Node 24.14.0 at cd2c8baf, use a temporary source copy of `tests/runtime/integration/real-tier-console-serve.test.ts` with imports resolved to the original tree. Keep its controlled provider and Docker doubles. In the setup-only comparison, extract the declarations through `setupServeScenario`. Compute the two invariant grader document strings once at module initialization. In the experimental arm only, substitute those strings for the repeated JSON serializations. Recreate every directory, repository, digest, file, mutable object and hook on each call.

After one warm-up per arm, time two setups per arm in one process with `performance.now()`, alternating AB and BA. Use default options and then include C03 in clarify mode. Include identical checks for two or three catalog entries, grader byte equality, private file mutation, cleanup and hook removal. Neither arm skips a scenario. These measurements cover the repeated setup and its checks only.

| Pair | Original ms | Reused text ms |
| --- | ---: | ---: |
| 1 | 1862.8 | 11753.5 |
| 2 | 2015.0 | 5885.3 |
| 3 | 4855.5 | 1045.5 |
| 4 | 4127.7 | 6915.0 |
| 5 | 2355.3 | 4394.5 |
| 6 | 4430.3 | 2565.6 |
| Median | 3241.5 | 5139.9 |

Keep the original setup. The candidate lost four pairs and failed the median criterion. The large spread on this busy host precludes attributing the difference to serialization. No change to a test, assertion, skip, boundary check or shared fixture follows from this experiment.

## Isolation and failure checks

Repeat both arms with C03 first. Corrupt the C01 grader in each private directory and require the next setup to start with the original bytes. Two simultaneous Node processes exercised both arms with 28 distinct temporary roots across them, all absent after exit. Each process checked hook removal between setups. Concurrent setup in one process remains unsuitable because the console uses a global hook.

In each arm, create a directory where the second grader file should be written. Both rejected with EISDIR. The harness removed the partially created root in a finally block and the next clean setup succeeded. Successful calls used normal fixture cleanup. This proves the experiment cleans up after injection. It does not establish that the existing fixture can clean up a failed setup before returning its cleanup callback.

## Isolated file profile remains incomplete

Run the standalone temporary copy with `node --test --test-reporter=tap full.ts`, wrapping each original setup call with a performance timer. The first case passed in 14.285 seconds. Its three setup calls consumed 7.071 seconds, leaving 7.214 seconds for operations, assertions and teardown combined. The second case finished setup in 1.175 seconds but did not finish the approval journey. The worker stopped the stalled process after ten minutes (622.322 seconds total runner time, one pass and one terminated file). This censored observation cannot establish full-file elapsed time. A complete isolated profile is still required. Hosted case sums and the paired setup experiment cannot fill that gap.

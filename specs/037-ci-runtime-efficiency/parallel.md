# Three-worker shadow pilot

The owner may enroll PRs with `runtime-shadow` for full distribution or `runtime-shadow-selection` for the reviewed classifier. The selection label takes precedence. Apply a label before collecting consecutive synchronization events. Record the enrollment event separately. Removing both labels stops future pilot launches. The required checks and the existing full single-runner workflow remain unchanged on every event.

Each shadow attempt performs a fresh Ubuntu build and SQLite check. The scheduled workers and verifier check out the PR head, verify the same manifest and attempt, validate the entire source/emitted inventory and recompute the route. The build outputs a matrix of three workers for full runs and one bootstrap worker for smoke. Every worker and the verifier independently check the matrix. Empty full-run partitions still require explicit receipts. There is no reviewed per-file duration table yet. The pilot uses equal weights. The version 1 table interface accepts positive integer milliseconds by emitted path under `weights`. Review full successful measurements before supplying a table to both worker and verifier.

Inspect `shadow-report-<attempt>-<index>` for assignments, completed child entry points and JUnit. Check the worker's job conclusion and logs when a timeout or cancellation prevented upload. A partial retry cannot supply a current-attempt build. Use **Re-run all jobs**. Attempt-specific artifacts expire after seven days.

## Compare an enrolled full run

For each assignment the verifier independently compares successful child entry points and the distinct emitted paths in JUnit with the assigned list. Absolute runner prefixes are removed at `dist/tests/runtime/`. A missing, extra or swapped file fails that worker even when the combined case counts match.

Verify the two successful workflow runs share repository, PR, event head, base, merge and build inputs. Record both run IDs and attempts. Download the same-head full reference's `runtime-build-ubuntu-latest` identity file and `runtime-results-ubuntu-latest` and the pilot's `shadow-summary-<attempt>`. In a checkout of that head with Node 24 and Python 3, run

```sh
node scripts/ci/runtime-receipts.mjs compare shadow-summary.json runtime-test-results.xml "$HEAD_SHA" artifact-identity.json
```

The verifier checks each observed file against the independent inventory before producing the summary. The comparator requires a full summary and compares sorted file-qualified case names and individual skips, preserving repetitions. The reference XML has no trusted run identity, so independently verify artifact provenance before comparison. Preserve discrepancies, missing data, cancellations and retries in the pilot record. The smoke route cannot satisfy full comparison.

This shadow result grants no approval. Replacing the active single-job contract requires the separate scoped amendment, synchronized consumer checks, hosted comparisons and owner approval in [the decisions](contracts/decisions.md).

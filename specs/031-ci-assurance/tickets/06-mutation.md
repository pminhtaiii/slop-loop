# 06: Measure and improve fault detection in CI evidence checks

**What to build:** Run a manual report-only Stryker experiment on the existing E2E report verifier in GitHub Actions.

**Blocked by:** None (can start immediately)

**Status:** in-progress

Cover story 8 in ../spec.md under ../contracts/decisions.md. Verify through the public report checker and remote mutation report.

- [ ] Freeze the verifier source and operators, record revision and hashes, and run baseline unit checks, dry run and a known faulty report mutation in an isolated checkout. Prove an assertion detects it before collecting the baseline.
- [ ] Classify every baseline survivor. Add separate public-boundary tests for meaningful gaps such as missing rows, wrong IDs, false success and invalid timings. Demonstrate each added assertion passes on unchanged code and fails against its exact mutant.
- [ ] Rerun with matching settings and publish raw counts, dispositions and matched assertion kills using the comparison in the spec without a quota. A timeout, changed sample or empty baseline cannot earn improvement. Keep unresolved findings visible and the score advisory.

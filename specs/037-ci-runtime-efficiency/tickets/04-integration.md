# 04: Remove repeated work from costly integration tests

**What to build:** Rank expensive integration files and demonstrate a safe setup optimization on one measured hotspot. Covers story 6. See specs/037-ci-runtime-efficiency/spec.md and contracts/decisions.md for the verification and release boundaries.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Rank the ten most expensive integration files from at least three successful full JUnit reports. Show per-file median summed case time, missing samples and an isolated wall-time profile of the chosen file. Separate setup from assertions.
- [ ] For one repeated setup, compare at least five paired runs under equivalent conditions. Retain only a lower median wall time with identical scenarios, assertions and skip outcomes. If no safe saving exists, publish the negative result and leave behavior unchanged.
- [ ] Exercise reversed order, concurrent runs and a forced setup failure. Demonstrate independent state, cleanup and unchanged failure detection. Exclude protected journeys, mutable cross-case sharing and removal of real boundary checks.

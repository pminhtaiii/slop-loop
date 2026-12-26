# 04: Explain and validate isolated repair readiness

**What to build:** Use discovered recipes and the actual repair capture together to show whether a supported baseline can run.

**Blocked by:** 02, 03

**Status:** pending-dependencies

Cover stories 2, 3, 5, 6, 7 in ../spec.md under ../contracts/decisions.md. Exercise Studio browser and authenticated HTTP with temporary Git fixtures and controlled services.

- [ ] Change configuration after discovery. HTTP observes only the new approved recipe and captured input at the controlled isolated runner. Passing and assertion-failing baselines with collected tests show distinct runnable outcomes. Neither claims a fix.
- [ ] Browser keeps questions usable when Docker, checks or required inputs are missing. No execution for these cases or unresolved conflicting recipes. Ask only for a necessary safe substitute or one consequential choice. No host execution or environment edits.
- [ ] Zero tests, startup failure, timeout, authorization denial and unknown dispatch cannot yield readiness. HTTP observes existing holds and no duplicate execution on replay. Rechecking after a safe prerequisite change uses fresh evidence.

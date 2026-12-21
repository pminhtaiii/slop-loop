# 07: Explain the local change and open Review on demand

**What to build:** Follow a continued text repair from 04 to a confirmed result without a success dialog.

**Blocked by:** 04

**Status:** pending-dependencies

Cover stories 11, 12 in ../spec.md. Use the Studio browser and HTTP/SSE checks with controlled owners in Testing Decisions. Apply ../contracts/decisions.md.

- [ ] After confirmed verification, accepted review and local delivery, show one conversational explanation of the change, location and checks. No pop-up, dismissal or upstream publication claim. Reopening does not duplicate it.
- [ ] Open Review by keyboard and inspect authorized files, diff, baseline and verification results. Distinguish proposed from applied patches, unavailable baseline from passing checks and independent replay from ordinary verification.
- [ ] Exercise failed verification, rejected review, rate limit and ambiguous delivery. Show the last confirmed milestone, reason and safe next action. A model claim or partial event alone never renders success.

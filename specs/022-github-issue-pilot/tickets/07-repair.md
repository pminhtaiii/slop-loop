# 07: Carry a confirmed defect through local repair

**What to build:** Route a bound, explicitly requested store fix through full UC-01 assessment, existing host admission and Studio repair evidence.

**Blocked by:** 03, 04, 02

**Status:** pending-dependencies

See story 7 and the implementation and testing decisions in ../spec.md. Apply ../contracts/decisions.md.

- [ ] Exercise the Decision 2 repair candidate from ticket 02 with controlled HTTP and browser owners. Require both evidence-backed destination and trusted operator intent. Imported commands and bug descriptions alone cannot consent. Offer explicit repair opt-in when authority is missing, without retyping. Check repository, task and check-set binding before starting one isolated copy.
- [ ] Reproduce the discount failure, inspect the plan, approve and explicitly resume, show diff, inspect verification action and explicitly approve and resume as required. Show current checks and review using the verified outcome rules. No RAG initialization for a direct fix.
- [ ] Test rejection, stale consent, timeout, patch replacement and unknown start response. No implicit retry, inherited success, upstream writes or modifications to the pinned source.

# 05: Answer a clear GitHub question with citations

**What to build:** Move from the bound issue through lightweight UC-01 recommendation to the existing read-only UC-02 flow without retyping.

**Blocked by:** 02, 04

**Status:** pending-dependencies

See story 5 and the implementation and testing decisions in ../spec.md. Apply ../contracts/decisions.md.

- [ ] On the store pricing question show exactly one answer with inspectable file and line citations on the pinned revision. Reuse compatible lazy index state on repeat questions. Refuse mismatched generations, unavailable evidence and unsupported claims explicitly. No repair start or full assessment for a clear question.
- [ ] Drive concurrent submissions, changed comments, cancellation, operator switch and lost receipt through HTTP and browser replay. Return the same activity for a matching retry, reject stale or conflicting bindings and reconcile before a second dispatch.

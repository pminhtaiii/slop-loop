# 03: Give the coder one bounded repair assignment

**What to build:** Combine both reports into one scoped correction without losing accountability.

**Blocked by:** 01

**Status:** pending-dependencies

Part of #644 on map #641. See specs/029-studio-review/spec.md (story 3) and contracts/decisions.md in that feature. Released for source and controlled tests. Verify through Studio browser and authenticated HTTP with temporary Git, real local checkpoints and controlled model and runner responses.

- [ ] Wait for both current verdicts. Combine overlapping findings into one action with both IDs, retain distinct findings and record reasons for excluding unrelated suggestions. Disputed errors remain blocking.
- [ ] Observe one authorized coder attempt and saved scoped correction for duplicate submissions, with one shared round consumed. No reviewer writes or direct debate. Advisory-only results trigger no repair.
- [ ] Exercise the last allowed assignment and a subsequent blocked request using saved task state. Default to three shared rounds. Honor lower limits and permission loss. Show remaining findings and preserve work without further dispatch or delivery.

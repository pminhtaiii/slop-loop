# 04: Start a clear repair automatically and recover safely

**What to build:** Connect the Auto decision to conversational extraction for a single new repair without workflow reconfirmation. Covers stories 3, 5, 6, 7 and 8.

**Blocked by:** 02, 03

**Status:** pending-dependencies

Use specs/015-studio-intake/spec.md and contracts/decisions.md in that feature. Verify through Studio browser and controlled HTTP/SSE journeys with simulated providers. Implementation requires separate release.

- [ ] A complete calculator request produces one classification, one extraction and one bound custom repair without another click. Show the chosen workflow and target before progress. Neither classifier nor extractor can approve or resume.
- [ ] Low completeness on a clear repair collects missing facts only. Require explicit completed draft submission. No reclassification of replies. Ambiguous, negated, mixed, out-of-scope and invalid drafts never start a repair. Show manual recovery on provider failure.
- [ ] Compare question, repair and fallback through the same composer using the labeled matrix. Repeat the two approval holds, rejection and current outcome checks from 02 via Auto. Verify no duplicate effect on double Send, stale reply, target switch, timeout or reconnect. No manual retry while admission is unknown.
- [ ] Disable Auto and demonstrate the manual calculator flow with no classifier calls. Record the timebox decision and controlled evidence separately from any future live result.

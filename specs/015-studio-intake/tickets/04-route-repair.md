# 04: Start a clear repair automatically and recover safely

**What to build:** Connect the Auto decision to conversational extraction for a single new repair without workflow reconfirmation. Covers stories 3, 5, 6, 7 and 8.

**Blocked by:** 02, 03

**Status:** pending-dependencies

Use specs/015-studio-intake/spec.md and contracts/decisions.md in that feature. Verify through Studio browser and controlled HTTP/SSE journeys with simulated providers. Implementation requires separate release.

- [ ] A complete calculator request produces one classification, one extraction and one bound custom repair without another click. Show the chosen workflow and target before progress. Neither classifier nor extractor can approve or resume.
- [ ] Low completeness with all spans shows an editable draft. Before unchanged Send count one classification, one extraction and zero starts, after Send one start without more calls. High completeness with a missing expected result clarifies with zero starts. A valid reply and Send totals one classification, two extractions and one start. Invalid or unresolved cases stop. Show manual recovery on provider failure.
- [ ] Compare question, repair and fallback through the same composer using the labeled matrix. Repeat the two approval holds, rejection and current outcome checks from 02 via Auto. Verify no duplicate effect on double Send, stale reply, target switch, timeout or reconnect. No manual retry while admission is unknown.
- [ ] Disable Auto and demonstrate the manual calculator flow with no classifier calls. Record the timebox decision and controlled evidence separately from any future live result.

- [ ] Force all three scores to 0.99 for repair on “Fix nothing, don't fix it” and “Fix subtraction then review it”. Even with a plausible extractor stub, observe one Gemini call, manual choice, zero extractions and zero starts for each. Check the same veto on “Don’t fix it” with zero starts. For the positive control “Fix subtraction. Five minus three gives eight instead of two” with all spans valid and scores at 0.99 require one classification, one extraction and one start. Record semantic misses beyond the bounded filter separately.

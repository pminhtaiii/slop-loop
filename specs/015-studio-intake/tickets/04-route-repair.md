# 04: Start a clear repair automatically and recover safely

**What to build:** Connect the Auto decision to conversational extraction for a single new repair without workflow reconfirmation. Covers stories 3, 5, 6, 7 and 8.

**Blocked by:** 02, 03

**Status:** done

Use specs/015-studio-intake/spec.md and contracts/decisions.md in that feature. Verify through Studio browser and controlled HTTP/SSE journeys with simulated providers. Implementation requires separate release.

- [x] A complete calculator request produces one classification, one extraction and one bound custom repair without another click. Show the chosen workflow and target before progress. Neither classifier nor extractor can approve or resume.
- [x] Low completeness with all spans shows an editable draft. Before unchanged Send count one classification, one extraction and zero starts, after Send one start without more calls. High completeness with a missing expected result clarifies with zero starts. A valid reply and Send totals one classification, two extractions and one start. Invalid or unresolved cases stop. Show manual recovery on provider failure.
- [x] Compare question, repair and fallback through the same composer using the labeled matrix. Repeat the two approval holds, rejection and current outcome checks from 02 via Auto. Verify no duplicate effect on double Send, stale reply, target switch, timeout or reconnect. No manual retry while admission is unknown.
- [x] Disable Auto and demonstrate the manual calculator flow with no classifier calls. Record the timebox decision and controlled evidence separately from any future live result.

- [x] Force all three scores to 0.99 for repair on “Fix nothing, don't fix it” and “Fix subtraction then review it”. Even with a plausible extractor stub, observe one Gemini call, manual choice, zero extractions and zero starts for each. Check the same veto on “Don’t fix it” with zero starts. For the positive control “Fix subtraction. Five minus three gives eight instead of two” with all spans valid and scores at 0.99 require one classification, one extraction and one start. Record semantic misses beyond the bounded filter separately.

Controlled results on 2026-12-17 ? The Auto repair browser journey passed at 390 and 1280 pixels. Losing the response during extraction and switching projects produced zero starts in both manual and Auto modes. A lost response after dispatch recovered the original repair. The manual calculator run recorded zero classifier calls, one extraction and one start.

The routing timebox ended with live Auto disabled. A forced high score missed a reversal asking to leave the code unchanged. Keep the bounded filter experimental. The subsequent authorized recovery fixes and controlled checks do not establish live routing quality or restart recovery. Contributor acceptance requires independent verification and public CI on the published commit.

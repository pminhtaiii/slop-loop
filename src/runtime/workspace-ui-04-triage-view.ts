/**
 * Display-only Vietnamese labels, project-name lookup, and assessment rendering helpers for UI-04 triage.
 * Embedded directly into CONVERSATION_TRIAGE_SCRIPT so standalone shells keep full behavior.
 */
export const TRIAGE_VIEW_HELPERS = String.raw`
    function fixedProjectName() {
      var attr = document.body && document.body.getAttribute && document.body.getAttribute('data-repository-name');
      if (typeof attr === 'string' && attr.trim()) return attr.trim();
      var note = document.querySelector && document.querySelector('.conv-sidebar .muted');
      var txt = note && typeof note.textContent === 'string' ? note.textContent.trim() : '';
      return txt.replace(/^(?:Triage repository|Kho phân tích)\s*:\s*/u, '').trim();
    }
    function mapClass(val) {
      var map = { defect: 'Defect', bug: 'Defect', enhancement: 'Enhancement', feature: 'Feature', question: 'Question', docs: 'Documentation', documentation: 'Documentation', undetermined: 'Unknown' };
      return typeof val === 'string' && Object.hasOwn(map, val) ? map[val] + ' (' + val + ')' : String(val || 'Unknown');
    }
    function mapDest(val) {
      var map = { 'uc03-repair': 'Recommend repair', repair: 'Recommend repair', 'uc02-question': 'Ask codebase', 'needs-info': 'Needs information', 'human-review': 'Human review', undetermined: 'Unknown' };
      return typeof val === 'string' && Object.hasOwn(map, val) ? map[val] + ' (' + val + ')' : String(val || 'Unknown');
    }
    function mapBasis(val) {
      var map = { observation: 'Observation', inference: 'Inference', hypothesis: 'Hypothesis', fact: 'Verified fact' };
      return typeof val === 'string' && Object.hasOwn(map, val) ? map[val] : 'Assessment';
    }
    function hasRepoLocation(c) {
      return !!(c && c.kind === 'repository' && c.repository && typeof c.repository.path === 'string' && c.repository.path.trim() &&
        Number.isSafeInteger(c.repository.startLine) && c.repository.startLine >= 1 &&
        Number.isSafeInteger(c.repository.endLine) && c.repository.endLine >= c.repository.startLine);
    }
    function renderAssessmentCards(ctx, thread, result, card) {
      if (result.controlled) card(ctx, thread, 'Local controlled data', ['These results come from a controlled host. Live model quality was not evaluated.']);
      if (result.status !== 'assessed' && result.status !== 'needs-info') {
        card(ctx, thread, 'Assessment unavailable', [result.message || 'Outcome unknown. Reload the current task before continuing. The request will not be retried automatically.']);
        return;
      }
      var summary = card(ctx, thread, result.status === 'needs-info' ? 'Needs information' : 'Assessment recommendation', [
        'Classification: ' + mapClass(result.classification.value),
        'Recommended workflow: ' + mapDest(result.destination.value),
      ]);
      (result.destination.rationale || []).forEach(function (line) { summary.appendChild(ctx.h('p', null, line)); });
      var sev = result.severity.value === 'undetermined' ? 'Unknown' : result.severity.value;
      card(ctx, thread, 'Severity and impact', [
        'Severity: ' + sev,
        'Functionality: ' + (result.severity.functionality.known ? '' : 'Unknown: ') + result.severity.functionality.summary,
        'Affected users: ' + (result.severity.affectedUsers.known ? '' : 'Unknown: ') + result.severity.affectedUsers.summary,
        'Workaround: ' + (result.severity.workaround.known ? '' : 'Unknown: ') + result.severity.workaround.summary,
      ]);
      result.assertions.forEach(function (a) {
        card(ctx, thread, mapBasis(a.basis), [a.text, a.evidenceIds.length ? 'Evidence: ' + a.evidenceIds.join(', ') : 'No evidence attached']);
      });
      if (result.uncertainties.length) card(ctx, thread, 'Uncertainties', result.uncertainties);
      result.citations.forEach(function (c) {
        var source = card(ctx, thread, c.kind === 'repository' ? 'Verified repository evidence' : 'Reporter evidence', [c.id]);
        if (hasRepoLocation(c)) {
          source.appendChild(ctx.h('p', 'mono', c.repository.path + ':' + c.repository.startLine + '-' + c.repository.endLine));
          var details = ctx.h('details', 'conv-artifact');
          details.appendChild(ctx.h('summary', 'conv-artifact-head', c.preview ? 'View code excerpt' : 'Excerpt withheld'));
          if (c.preview) details.appendChild(ctx.h('pre', null, c.preview));
          else details.appendChild(ctx.h('p', null, 'This code excerpt is withheld.'));
          source.appendChild(details);
        }
      });
      var nextLines = [];
      if (result.questions.length) {
        result.questions.forEach(function (q) {
          nextLines.push('Clarification question: ' + q.text);
          if (q.reason) nextLines.push('Reason: ' + q.reason);
        });
        nextLines.push('Answer below to continue with the same task.');
      }
      nextLines.push('This is a recommendation. Select the next workflow to proceed.');
      card(ctx, thread, 'Next step', nextLines);
    }
`;

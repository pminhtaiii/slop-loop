import { phrases } from '../foundation/specialist-preview.ts';
export const threadPreview = String.raw`
function specialistDraft(t, id) {
  const vocabulary = ${JSON.stringify(phrases)};
  const draft = el('p'),
    body = el('span');
  draft.dataset.preview = 'specialist';
  let assignment,
    turn,
    nonce,
    bound = false,
    revision = 0;
  function close() {
    turn = undefined;
    draft.remove();
    body.textContent = '';
  }
  function disconnect() {
    close();
    bound = false;
    nonce = undefined;
  }
  return {
    disconnect,
    connect(key) {
      disconnect();
      nonce = key;
    },
    observe(ev, d) {
      if (ev.stage === 'confirmed_transition') {
        close();
        assignment =
          d.role === 'runtime' && d.confirmedOutcome && ['handoff', 'assignment_start'].includes(d.transition)
            ? d
            : undefined;
      } else if (ev.stage === 'specialist_turn') {
        close();
        if (
          !assignment ||
          !Object.hasOwn(vocabulary, d.role) ||
          assignment.experimentId !== d.experimentId ||
          assignment.runId !== d.runId ||
          assignment.eventId !== d.runId + ':assign:' + d.assignment + ':' + d.role ||
          d.eventId !== d.runId + ':preview:' + d.assignment + ':' + d.turn + ':' + d.role ||
          !Number.isSafeInteger(d.turn) ||
          d.turn <= assignment.turn
        )
          return;
        turn = d;
        revision = 0;
      } else if (ev.stage === 'commentary' || ev.stage === 'specialist_interrupted' || ev.kind !== 'progress') close();
    },
    frame(frame, cursor) {
      if (!nonce || !turn || frame.length > 4096) return;
      const match = /^event: (repair-run|preview)\ndata: (.+)$/.exec(frame);
      if (!match) return;
      let data;
      try {
        data = JSON.parse(match[2]);
      } catch {
        return;
      }
      if (
        data?.nonce !== nonce ||
        data.activityId !== id ||
        data.cursor !== cursor ||
        data.experimentId !== turn.experimentId ||
        data.runId !== turn.runId
      )
        return;
      if (match[1] === 'repair-run') {
        bound = true;
        return;
      }
      const { role, text } = data;
      if (
        !bound ||
        data.kind !== 'specialist' ||
        role !== turn.role ||
        data.turn !== turn.turn ||
        data.assignment !== turn.assignment ||
        data.eventId !== turn.eventId ||
        !Number.isSafeInteger(data.revision) ||
        data.revision <= revision ||
        typeof text !== 'string'
      )
        return;
      if (!text) return close();
      const allowed = vocabulary[role];
      if (
        !text.startsWith(body.textContent) ||
        !(allowed.join(' ').startsWith(text) || allowed.some((sentence) => sentence.startsWith(text)))
      )
        return;
      revision = data.revision;
      body.textContent = text;
      if (!draft.parentNode) {
        draft.replaceChildren(
          el('strong', role[0].toUpperCase() + role.slice(1)),
          tr(' · Draft · ', ' · Bản nháp · '),
          body,
        );
        append(t, draft);
      }
    },
  };
}
`;

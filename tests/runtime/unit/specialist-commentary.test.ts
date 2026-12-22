import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCoderProposal, parseCoderProposalWithCommentary } from '../../../src/uc03/agent-proposal.ts';
import { bindCommentaryUpdate, createCommentaryTracker, MAX_COMMENTARY_UTF16, splitProposalCommentary, type BoundCommentaryUpdate } from '../../../src/runtime/specialist-commentary.ts';

const baseInspect = {
  kind: 'inspect',
  proposalId: 'prop-1',
  operation: 'read_file',
  args: { path: 'src/calculator.py' },
};

test('commentary accepts 480 UTF-16 code units after trimming and discards 481 including supplementary Unicode', () => {
  // '😀' is 2 UTF-16 code units. 240 emojis = 480 UTF-16 code units.
  const exact480 = `  ${'😀'.repeat(240)}  `;
  assert.equal(exact480.trim().length, MAX_COMMENTARY_UTF16);
  const okRes = parseCoderProposalWithCommentary(JSON.stringify({ ...baseInspect, commentary: { text: exact480, purpose: 'observation' } }));
  assert.equal(okRes.result.ok, true);
  assert.equal(okRes.commentary?.text.length, 480);
  assert.equal(okRes.commentaryDiscarded, undefined);

  // 240 emojis (480) + 'a' (1) = 481 UTF-16 code units -> commentary discarded, action stays valid.
  const over481 = `${'😀'.repeat(240)}a`;
  assert.equal(over481.length, 481);
  const overRes = parseCoderProposalWithCommentary(JSON.stringify({ ...baseInspect, commentary: { text: over481, purpose: 'observation' } }));
  assert.equal(overRes.result.ok, true);
  assert.equal(overRes.commentary, undefined);
  assert.equal(overRes.commentaryDiscarded, 'COMMENTARY_TOO_LONG');

  // Strict legacy parser still rejects unknown top-level keys including commentary.
  assert.equal(parseCoderProposal(JSON.stringify({ ...baseInspect, commentary: { text: 'hi', purpose: 'observation' } })).ok, false);
});

test('malformed JSON, unknown action fields, and invalid actions are rejected identically', () => {
  assert.equal(splitProposalCommentary('{broken').malformed, true);
  assert.equal(parseCoderProposalWithCommentary('{broken').result.ok, false);

  const unknownField = JSON.stringify({ ...baseInspect, surprise: true, commentary: { text: 'note', purpose: 'intention' } });
  const parsedUnknown = parseCoderProposalWithCommentary(unknownField);
  assert.equal(parsedUnknown.result.ok, false);
  assert.equal(parsedUnknown.result.errors[0]?.code, 'UNKNOWN_PROPERTY');

  const badAction = JSON.stringify({ kind: 'inspect', proposalId: 'p1', operation: 'delete_all', args: { path: 'x' }, commentary: { text: 'note', purpose: 'intention' } });
  assert.equal(parseCoderProposalWithCommentary(badAction).result.ok, false);

  // Own "__proto__" key alongside commentary must still be rejected as UNKNOWN_PROPERTY.
  const protoInjection =
    '{"kind":"inspect","proposalId":"prop-1","operation":"read_file","args":{"path":"src/calculator.py"},"__proto__":{"x":1},"commentary":{"text":"note","purpose":"observation"}}';
  assert.equal(parseCoderProposal(protoInjection).ok, false);
  const protoRes = parseCoderProposalWithCommentary(protoInjection);
  assert.equal(protoRes.result.ok, false);
  assert.equal(protoRes.result.errors[0]?.code, 'UNKNOWN_PROPERTY');
});

test('bindCommentaryUpdate rejects spoofed role, drops foreign refs, redacts secrets, and never certifies outcomes', () => {
  const spoofed = splitProposalCommentary(JSON.stringify({ ...baseInspect, commentary: { text: 'hi', purpose: 'observation', role: 'reviewer' } }));
  assert.equal(spoofed.malformed, false);
  if (!spoofed.malformed) assert.equal(spoofed.commentaryDiscarded, 'COMMENTARY_UNKNOWN_PROPERTY');

  const bound = bindCommentaryUpdate({
    eventId: 'run1:t1',
    runId: 'run1',
    role: 'coder',
    turn: 1,
    transition: 'tool_phase',
    parsed: {
      text: 'Checking token=secret123 Bearer abc.def gsk_1234567890 C:\\Users\\me\\secret.txt <img src=x>',
      purpose: 'observation',
      evidenceRefs: ['src/calculator.py', 'foreign/secret.py'],
    },
    allowedEvidenceRefs: new Set(['src/calculator.py']),
    required: false,
    confirmedOutcome: true, // model prose must NEVER become confirmedOutcome: true
  });
  assert.ok(bound);
  assert.equal(bound.confirmedOutcome, false);
  assert.equal(bound.role, 'coder');
  assert.deepEqual(bound.evidenceRefs, ['src/calculator.py']);
  assert.doesNotMatch(bound.text, /secret123|abc\.def|gsk_1234567890|C:\\Users/iu);
});

test('tracker silences tool-only reads, combines handoff+start, scopes pending requests, and deduplicates replay', () => {
  const events: BoundCommentaryUpdate[] = [];
  const tracker = createCommentaryTracker('run-1', ev => events.push(ev));

  tracker.introduce();
  tracker.assign('investigator', 'assignment_start');
  tracker.assign('investigator', 'assignment_start'); // duplicate start ignored
  assert.equal(events.length, 2);

  // Consecutive tool-only inspect turns without commentary add zero chat messages.
  assert.equal(tracker.onProposal({ role: 'investigator', proposalKind: 'inspect', allowedEvidenceRefs: new Set() }), undefined);
  assert.equal(tracker.onProposal({ role: 'investigator', proposalKind: 'inspect', allowedEvidenceRefs: new Set() }), undefined);
  assert.equal(events.length, 2);

  // Voluntary observation is emitted with actual specialist role.
  const obs = tracker.onProposal({
    role: 'investigator',
    proposalKind: 'inspect',
    commentary: { text: 'I found divide lacks a zero check.', purpose: 'observation', evidenceRefs: ['src/calculator.py'] },
    allowedEvidenceRefs: new Set(['src/calculator.py']),
  });
  assert.equal(obs?.role, 'investigator');
  assert.equal(obs?.confirmedOutcome, false);

  // Failure triggers confirmed runtime event and arms pending explanation for active role.
  tracker.confirmed('verification_failed', 'ZeroDivisionError');
  assert.equal(tracker.hasPendingRequest, true);
  // Reassigning clears pending request so it never leaks into a different specialist assignment.
  tracker.assign('coder', 'handoff');
  assert.equal(tracker.hasPendingRequest, false);
  const handoff = events.at(-1);
  assert.equal(handoff?.transition, 'handoff');

  // Revision requested on coder with invalid/missing commentary produces exactly ONE factual fallback.
  tracker.confirmed('revision_requested', 'Address null input');
  const fallback = tracker.onProposal({ role: 'coder', proposalKind: 'propose-patch', allowedEvidenceRefs: new Set() });
  assert.equal(fallback?.fallback, true);
  assert.equal(fallback?.role, 'coder');
  assert.equal(fallback?.confirmedOutcome, false);
  assert.equal(tracker.hasPendingRequest, false);
  assert.equal(tracker.flushPendingFallback(), undefined);

  // Replay with same eventId emits nothing new.
  assert.equal(tracker.introduce('Again'), undefined);
});

test('a revision stays pending until the returning Coder explains it once', () => {
  const events: BoundCommentaryUpdate[] = [];
  const tracker = createCommentaryTracker('revision', event => events.push(event));
  tracker.assign('investigator', 'assignment_start');
  for (let i = 0; i < 20; i++) {
    tracker.assign('investigator', 'assignment_start');
    tracker.onProposal({ role: 'investigator', proposalKind: 'inspect', commentary: { purpose: 'intention', text: 'Reading a file.' } });
  }
  assert.equal(events.length, 1);
  tracker.assign('coder', 'assignment_start');
  tracker.assign('reviewer', 'assignment_start');
  tracker.confirmed('revision_requested');
  tracker.assign('coder', 'assignment_start');
  tracker.assign('coder', 'assignment_start');
  const fallback = tracker.onProposal({ role: 'coder', proposalKind: 'propose-repair' });
  assert.equal(fallback?.fallback, true);
  assert.equal(fallback?.transition, 'revision_requested');
  assert.equal(tracker.onProposal({ role: 'coder', proposalKind: 'inspect' }), undefined);
  assert.equal(events.length, 6);
});

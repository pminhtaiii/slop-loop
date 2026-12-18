import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { CONVERSATION_STEPS } from '../../../src/runtime/workspace-ui-conversation-steps.ts';
import { CONVERSATION_STREAM } from '../../../src/runtime/workspace-ui-conversation-stream.ts';

test('repair wait displays seconds since the last observed event without inferring execution', () => {
  const wording = runInNewContext(CONVERSATION_STEPS + '\nwaitText(2300, 25500)') as unknown;
  assert.equal(wording, 'Waiting for an update · 23s since last update');
});

test('a failed check is distinct from a successful step and arbitrary stage values stay out of the label', () => {
  const evaluate = (event: object): unknown => runInNewContext(CONVERSATION_STEPS + '\nstepLabel(event)', { event });
  assert.equal(evaluate({ stage: 'verify', details: { outcome: 'failure' } }), 'Verification · failed');
  assert.equal(evaluate({ stage: 'verify', details: { outcome: 'success' } }), 'Verification · succeeded');
  assert.equal(evaluate({ stage: '__proto__' }), 'Repair update');
});

test('only new events advance repair time, disclosures survive replay and terminal events stop the clock', () => {
  let timers = 0;
  let now = 100;
  const view = {
    h: (_tag: string, _class: string, textContent: string) => ({ textContent, appendChild: (node: unknown) => node, setAttribute: () => undefined }),
    setTimeout: () => ++timers,
    clearTimeout: () => --timers,
    Date: { now: () => now },
    state: { repair: { pendingActivityId: 'a' }, activities: {} },
    assert,
    advance: () => {
      now += 1000;
    },
  };
  runInNewContext(
    CONVERSATION_STEPS +
      CONVERSATION_STREAM +
      `
    var first = {sequence:1,kind:"started",stage:"admitted",summary:"Admitted"};
    appendActivityEvent("a",first);
    var rec = state.activities.a;
    var container = h("div");
    renderRepairSteps(container,rec,"a");
    var disclosure = rec.steps[0];
    disclosure.open=true;
    advance();
    assert.equal(appendActivityEvent("a",first),"duplicate");
    assert.equal(rec.observedAt,100);
    stopStepClock();
    appendActivityEvent("a",{sequence:2,kind:"completed",stage:"deliver",summary:"Delivered"});
    renderRepairSteps(container,rec,"a");
    assert.equal(rec.observedAt,1100);
    assert.equal(rec.steps.length,2);
    assert.equal(rec.steps[0],disclosure);
    assert.equal(rec.steps[0].open,true);
  `,
    view,
  );
  assert.equal(timers, 0);
});

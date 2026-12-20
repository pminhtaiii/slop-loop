import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { CONVERSATION_STEPS } from '../../../src/runtime/workspace-ui-conversation-steps.ts';
import { CONVERSATION_STREAM } from '../../../src/runtime/workspace-ui-conversation-stream.ts';

test('repair wait displays seconds since the last observed event without inferring execution', () => {
  const wording = runInNewContext(CONVERSATION_STEPS + '\nwaitText(2300, 25500)') as unknown;
  assert.equal(wording, 'Đang chờ cập nhật · 23 giây kể từ cập nhật gần nhất');
});

test('a failed check is distinct from a successful step and arbitrary stage values stay out of the label', () => {
  const evaluate = (event: object): unknown => runInNewContext(CONVERSATION_STEPS + '\nstepLabel(event)', { event });
  assert.equal(evaluate({ stage: 'verify', details: { outcome: 'failure' } }), 'Kiểm tra xác minh · thất bại');
  assert.equal(evaluate({ stage: 'verify', details: { outcome: 'success' } }), 'Kiểm tra xác minh · thành công');
  assert.equal(evaluate({ stage: '__proto__' }), 'Cập nhật sửa lỗi');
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

test('tool history follows experiment and resume boundaries, including partial markers without details', () => {
  const repair = { experimentId: 'first', activityIds: ['a'] };
  const state = { repair, workflow: 'repair', activities: {} };
  const context = {
    state,
    clearEl: () => undefined,
    h: () => ({
      style: {},
      children: [] as unknown[],
      appendChild(child: unknown) {
        this.children.push(child);
      },
      get firstElementChild() {
        return this.children[0];
      },
      get lastElementChild() {
        return this.children.at(-1);
      },
    }),
  };
  const view = runInNewContext(
    CONVERSATION_STEPS +
      CONVERSATION_STREAM +
      `
    ({
      append: appendActivityEvent,
      render(id) {
        renderTools(h(),state.activities[id],id,false);
        return state.repair.toolRow;
      }
    })
  `,
    context,
  ) as {
    append(id: string, event: object): string;
    render(id: string): { open?: boolean; firstElementChild: { textContent: string } };
  };
  const tool = (sequence: number, phase: string) => ({
    sequence,
    stage: 'tool',
    details: { experimentId: repair.experimentId, role: 'coder', operation: 'read-file', invocation: 1, phase },
  });
  view.append('a', tool(1, 'start'));
  view.append('a', tool(2, 'end'));
  view.append('a', { sequence: 3, stage: 'tool_partial' });
  const prior = view.render('a');
  prior.open = true;
  assert.match(prior.firstElementChild.textContent, /Lịch sử chưa đầy đủ/);
  repair.experimentId = 'second';
  repair.activityIds.push('b');
  view.append('b', tool(1, 'start'));
  view.append('b', tool(2, 'end'));
  const current = view.render('b');
  assert.equal(current.firstElementChild.textContent, 'Lịch sử công cụ · 1 lượt gọi');
  assert.ok(!current.open);
  current.open = true;
  const resume = { sequence: 3, kind: 'progress', stage: 'resumed', details: { experimentId: 'second' } };
  view.append('b', resume);
  assert.equal(view.append('b', tool(4, 'start')), 'ok');
  assert.equal(view.append('b', resume), 'duplicate');
  assert.equal(view.append('b', tool(5, 'end')), 'ok');
  assert.equal(view.append('b', tool(6, 'start')), 'duplicate');
  assert.equal(view.render('b'), current);
  assert.equal(current.firstElementChild.textContent, 'Lịch sử công cụ · 2 lượt gọi');
});

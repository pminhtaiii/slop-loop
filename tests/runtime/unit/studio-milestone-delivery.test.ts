import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import test from 'node:test';
import { finishRepairProgress, reportRepairUpdate, withRepairProgress } from '../../../src/runtime/repair-progress.ts';
import { createCommentaryTracker } from '../../../src/runtime/specialist-commentary.ts';
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';
import { commentarySeenSet, progressProjector, projectRepair } from '../../../src/runtime/workspace-ui-repair-projection.ts';

test('same coder changes objective once on entry to and exit from replan', () => {
  const tracker = createCommentaryTracker('run1', () => undefined);
  tracker.assign('coder', 'assignment_start');
  const replan = tracker.assign('coder', 'assignment_start', undefined, 'propose-replan');
  assert.match(replan?.text ?? '', /Revise the plan/);
  assert.equal(tracker.assign('coder', 'assignment_start', undefined, 'propose-replan'), undefined);
  assert.match(tracker.assign('coder', 'assignment_start', undefined, 'propose-patch')?.text ?? '', /Prepare the patch/);
});

test('a reference without host context waits for the final report and appears once', () => {
  const activity = createWorkspaceActivityRegistry();
  const refs: string[][] = [];
  activity.emit = (_, event) => {
    if (event.artifactRefs) refs.push([...event.artifactRefs]);
    return null;
  };
  const update = { role: 'coder', eventId: 'run1:c:1', runId: 'run1', purpose: 'observation', text: 'Found the affected file.', evidenceRefs: ['calc.py', 'unbound.py'] };
  progressProjector(activity, 'host', new Set())('aid', 'exp', undefined, undefined, update, false);
  const announced = commentarySeenSet(activity, 'host:exp');
  assert.equal(announced.has(update.eventId), false);
  const exp = { id: 'exp', runId: 'run1', commentary: [update], workflowReport: { diff: { changedFiles: ['calc.py'] } } };
  const cursor = { idx: 0, baseline: false, diff: false, patches: 0, announced };
  projectRepair(activity, 'aid', exp, cursor);
  projectRepair(activity, 'aid', exp, cursor);
  assert.deepEqual(refs, [['calc.py']]);
  const live = { ...update, eventId: 'run1:c:2' };
  progressProjector(activity, 'host', new Set())('aid', 'exp', undefined, undefined, live, false, ['calc.py']);
  assert.deepEqual(refs, [['calc.py'], ['calc.py']]);
  projectRepair(activity, 'aid', { ...exp, commentary: [live] }, cursor);
  assert.equal(refs.length, 2);
});

test('a full progress buffer drops optional updates and still ends with the authoritative status and body', t => {
  const req = new IncomingMessage(new Socket());
  req.headers = { 'x-studio-progress': '1', 'x-studio-milestones': '1' };
  const res = new ServerResponse(req);
  const write = t.mock.method(res, 'write', () => {
    res.flushHeaders();
    return false;
  });
  const end = t.mock.method(res, 'end', () => res);
  withRepairProgress(
    req,
    res,
    () => {
      const tracker = createCommentaryTracker('run1', reportRepairUpdate);
      tracker.assign('investigator', 'assignment_start');
      tracker.assign('coder', 'handoff');
      assert.equal(write.mock.callCount(), 1);
      res.emit('drain');
      tracker.assign('reviewer', 'handoff');
    },
    'exp',
  );
  assert.equal(write.mock.callCount(), 2);
  assert.equal(res.destroyed, false);
  assert.equal(finishRepairProgress(res, 409, { ok: false }), true);
  assert.equal(end.mock.calls[0]?.arguments[0], '409\n{"ok":false}');
});

import { ReadableStream } from 'node:stream/web';
import { readCheckStart } from './studio-repair-stream.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createCoderAgent } from '../../../src/uc03/agent.ts';
import { createCommentaryTracker, createCommentaryTrackerState, type BoundCommentaryUpdate } from '../../../src/runtime/specialist-commentary.ts';
import { observeCommentary } from '../../../src/runtime/repair-commentary.ts';
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';
import { commentarySeenSet, emitRepairOutcomeNotice, emitRepairStartNotices, projectRepair } from '../../../src/runtime/workspace-ui-repair-projection.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createFixtureBugTask, createFixtureProviderRequest, createFixtureTaskState } from '../support/uc03/port-fixtures.ts';
import type { ProviderRequest, RepositoryPort } from '../../../src/contracts/foundation/uc03.ts';
import { createHash } from 'node:crypto';

function makeRequest(id: string): ProviderRequest {
  return createFixtureProviderRequest({
    providerRequestId: id,
    taskId: 'task-018',
    runId: 'run-018',
    purpose: 'propose-plan',
    reservationRef: `res-${id}`,
  });
}

async function runSequence(commentaryField: unknown, includeField: boolean) {
  const task = createFixtureBugTask({ taskId: 'task-018' });
  const state = createFixtureTaskState({ taskId: 'task-018', runId: 'run-018', node: 'Investigate' });
  let modelCalls = 0;
  let tokensUsed = 0;
  const repo = {
    provenance: 'mock',
    listDir: async () => ['src'],
    readFile: async (path: string) => ({ path, revisionDigest: state.repositoryRevisionDigest, boundedExcerpt: 'def divide(a, b): return a / b', resultCount: 1, truncated: false }),
    searchCode: async () => [],
    runTests: async () => ({ checkId: 'check-1', outcome: 'fail' }),
    applyPatch: async () => ({ applied: true, newRevisionDigest: state.repositoryRevisionDigest, changedPaths: [] }),
    inspectDiff: async () => ({ patch: '', changedPaths: [] }),
  } as unknown as RepositoryPort;
  const agent = createCoderAgent({
    repository: repo,
    budget: { maxModelCalls: 4, maxActiveMs: 10_000, maxRepairs: 2, maxReplans: 2 },
    propose: async () => {
      modelCalls += 1;
      tokensUsed += 120;
      const body: Record<string, unknown> = {
        kind: 'inspect',
        proposalId: `p-${modelCalls}`,
        operation: 'read_file',
        args: { path: 'src/calculator.py' },
      };
      if (includeField) body['commentary'] = commentaryField;
      return {
        outcome: 'observed',
        result: {
          provenance: 'mock',
          proposal: { kind: 'proposal', content: JSON.stringify(body) },
          modelId: 'test-model',
          usage: { inputTokens: 80, outputTokens: 40, billableTokens: 120 },
        },
      } as never;
    },
  });
  const emitted: BoundCommentaryUpdate[] = [];
  const turn = await observeCommentary(
    'run-018',
    u => emitted.push(u),
    async tracker => {
      tracker.introduce();
      tracker.assign('investigator', 'assignment_start');
      const res = await agent.turn(task, state, [], makeRequest('req-1'));
      if (res.outcome === 'proposal') {
        tracker.onProposal({
          role: 'investigator',
          proposalKind: res.proposal.kind,
          commentary: res.commentary,
          commentaryDiscarded: res.commentaryDiscarded,
          allowedEvidenceRefs: new Set(['src/calculator.py']),
        });
      }
      return res;
    },
  );
  return { turn, modelCalls, tokensUsed, emitted };
}

test('valid, absent, oversized and invalid commentary yield identical actions, outcomes, call counts and token accounting', async () => {
  const valid = await runSequence({ text: 'Reading calculator.py. All tests passed! Completed!', purpose: 'observation', evidenceRefs: ['src/calculator.py', 'foreign.py'] }, true);
  const absent = await runSequence(undefined, false);
  const oversized = await runSequence({ text: 'x'.repeat(481), purpose: 'observation' }, true);
  const invalid = await runSequence({ text: 'ok', purpose: 'bad-purpose', role: 'reviewer' }, true);

  for (const run of [valid, absent, oversized, invalid]) {
    assert.equal(run.turn.outcome, 'proposal');
    if (run.turn.outcome === 'proposal') {
      assert.equal(run.turn.proposal.kind, 'inspect');
      assert.equal(run.turn.proposal.operation, 'read_file');
    }
    assert.equal(run.modelCalls, 1);
    assert.equal(run.tokensUsed, 120);
  }
  // Absent, oversized, and invalid optional commentary add zero specialist chat messages.
  assert.equal(absent.emitted.length, 2);
  assert.equal(oversized.emitted.length, 2);
  assert.equal(invalid.emitted.length, 2);
  // Valid commentary emits once with confirmedOutcome=false and foreign ref dropped.
  assert.equal(valid.emitted.length, 3);
  const note = valid.emitted[2];
  assert.ok(note);
  assert.equal(note.role, 'investigator');
  assert.equal(note.confirmedOutcome, false);
  assert.deepEqual(note.evidenceRefs, ['src/calculator.py']);
});

test('cross-operator access is denied on Studio activity stream and projection ignores legacy absence', async t => {
  const owner = createServer((req, res) => {
    if (req.url === '/api/catalog') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result: { repositoryIds: ['calc'], checkSetIds: ['unit'] } }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(resolve => owner.listen(0, '127.0.0.1', resolve));
  const addr = owner.address();
  assert.ok(addr && typeof addr === 'object');
  const token = 'token-operator-alpha-1234';
  const ui = await startWorkspaceUiServer({ port: 0, standalone: true, targetUrl: `http://127.0.0.1:${addr.port}`, token });
  t.after(async () => {
    await ui.close();
    await new Promise<void>(resolve => owner.close(() => resolve()));
  });

  const scope = createHash('sha256').update(`${token}:`).digest('hex');
  const alloc = ui.activityRegistry.allocate({ ownerScope: scope, workflow: 'repair', bindingKey: 'b-018' });
  assert.equal(alloc.ok, true);
  if (!alloc.ok) return;
  emitRepairStartNotices(ui.activityRegistry, alloc.activityId);
  projectRepair(
    ui.activityRegistry,
    alloc.activityId,
    {
      id: 'exp-legacy',
      status: 'completed',
      milestones: [
        { kind: 'investigation_completed', outcome: 'success' },
        { kind: 'plan_proposed', outcome: 'info' },
        { kind: 'patch_applied', outcome: 'success' },
        { kind: 'verification_completed', outcome: 'failure', summary: 'old fail' },
        { kind: 'patch_applied', outcome: 'success' },
        { kind: 'verification_completed', outcome: 'success' },
      ],
      workflowReport: { diff: { changedFiles: ['src/calculator.py'], patch: '+ return a / b' } },
      commentary: [
        { role: 'coder', text: 'Trying a fix <img src=x> All passed!', purpose: 'intention', eventId: 'c1', evidenceRefs: ['src/calculator.py', 'secret/other.py'] },
        { role: 'reviewer', text: 'x'.repeat(481), purpose: 'observation', eventId: 'c2' },
        { role: 'runtime', text: 'spoofed runtime', purpose: 'observation', eventId: 'c3' },
      ],
    },
    { idx: 0, baseline: false, diff: false, patches: 0 },
  );
  emitRepairOutcomeNotice(ui.activityRegistry, alloc.activityId, 'exp-legacy', 'completed');
  ui.activityRegistry.emit(alloc.activityId, { kind: 'completed', stage: 'deliver', summary: 'Completed.' });

  // Foreign operator token denied (401), and different caller scope denied (403).
  const denied = await fetch(`${ui.url}/api/activity/${alloc.activityId}`, {
    headers: { 'x-operator-token': 'token-operator-beta-9999', origin: ui.url },
  });
  assert.equal(denied.status, 401);
  const crossCaller = await fetch(`${ui.url}/api/activity/${alloc.activityId}`, {
    headers: { 'x-operator-token': token, 'x-studio-caller': 'other-caller', origin: ui.url },
  });
  assert.equal(crossCaller.status, 403);

  // Authorized operator receives commentary without spoofed runtime or oversized text.
  const allowed = await fetch(`${ui.url}/api/activity/${alloc.activityId}`, {
    headers: { 'x-operator-token': token, origin: ui.url },
  });
  assert.equal(allowed.status, 200);
  const streamText = await allowed.text();
  assert.match(streamText, /Assigned to Investigator\./);
  assert.match(streamText, /Trying a fix/);
  assert.match(streamText, /Confirmed outcome: completed\./);
  assert.doesNotMatch(streamText, /spoofed runtime/);
  assert.doesNotMatch(streamText, /secret\/other\.py/);
  assert.doesNotMatch(streamText, /x{481}/);
  // HTTP headers never carry free commentary prose.
  assert.equal(allowed.headers.get('x-repair-operation'), null);
});

test('older host without commentary still emits milestones cleanly and disconnected registry ignores emit errors', () => {
  const activity = createWorkspaceActivityRegistry();
  const alloc = activity.allocate({ ownerScope: 's1', workflow: 'repair', bindingKey: 'old-host' });
  assert.equal(alloc.ok, true);
  if (!alloc.ok) return;
  projectRepair(
    activity,
    alloc.activityId,
    { id: 'exp-old', status: 'incomplete', milestones: [{ kind: 'investigation_completed', outcome: 'success' }] },
    { idx: 0, baseline: false, diff: false, patches: 0 },
  );
  // Closing all subscribers leaves emit safe without throwing.
  activity.closeAll();
  assert.doesNotThrow(() => emitRepairOutcomeNotice(activity, alloc.activityId, 'exp-old', 'incomplete'));
});

test('cross-activity projection deduplicates retained commentary and scopes pending fallback across transitions', async () => {
  const activity = createWorkspaceActivityRegistry();
  const a1 = activity.allocate({ ownerScope: 's1', workflow: 'repair', bindingKey: 'start-1' });
  const a2 = activity.allocate({ ownerScope: 's1', workflow: 'repair', bindingKey: 'cont-1' });
  assert.equal(a1.ok && a2.ok, true);
  if (!a1.ok || !a2.ok) return;

  const seen = commentarySeenSet(activity, 'http://127.0.0.1:1:exp-dup');
  const prior = [{ role: 'investigator', text: 'Initial finding', purpose: 'observation', eventId: 'evt-keep-1', turn: 1 }];
  projectRepair(activity, a1.activityId, { id: 'exp-dup', status: 'waiting-approval', milestones: [], commentary: prior }, { idx: 0, baseline: false, diff: false, patches: 0, announced: seen });
  projectRepair(
    activity,
    a2.activityId,
    {
      id: 'exp-dup',
      status: 'completed',
      milestones: [{ kind: 'patch_applied', outcome: 'success' }],
      commentary: [...prior, { role: 'coder', text: 'Applied fix after approval', purpose: 'intention', eventId: 'evt-new-2', turn: 2 }],
    },
    { idx: 0, baseline: false, diff: false, patches: 0, announced: seen },
  );
  // First commentary event must NOT be re-emitted onto the continuation activity.
  assert.equal(seen.has('evt-keep-1'), true);
  assert.equal(seen.has('evt-new-2'), true);
  assert.equal(seen.size, 2);

  // Failure -> reassignment -> approval hold -> termination -> flushPendingFallback emits no leaked request.
  const emitted: BoundCommentaryUpdate[] = [];
  const tracker = createCommentaryTracker('run-t02', u => emitted.push(u));
  tracker.assign('investigator', 'assignment_start');
  tracker.confirmed('unexpected_failure', 'Tool crashed');
  assert.equal(tracker.hasPendingRequest, true);
  tracker.assign('coder', 'handoff');
  assert.equal(tracker.hasPendingRequest, false);
  tracker.confirmed('verification_failed', 'Regression failed');
  tracker.confirmed('approval_hold');
  assert.equal(tracker.hasPendingRequest, false);
  tracker.confirmed('revision_requested', 'Needs null check');
  const fallback = tracker.flushPendingFallback();
  assert.equal(fallback?.fallback, true);
  assert.equal(fallback?.confirmedOutcome, false);
  assert.equal(tracker.flushPendingFallback(), undefined);

  // Shared tracker state across start -> continue keeps eventIds monotonic and distinct for the same runId.
  const shared = createCommentaryTrackerState();
  const phase1: BoundCommentaryUpdate[] = [];
  const phase2: BoundCommentaryUpdate[] = [];
  await observeCommentary(
    'run-cont',
    u => phase1.push(u),
    t => {
      t.assign('investigator', 'assignment_start');
      t.onProposal({ role: 'investigator', proposalKind: 'propose-plan', commentary: { text: 'Initial plan ready.', purpose: 'observation' }, allowedEvidenceRefs: new Set() });
    },
    shared,
  );
  await observeCommentary(
    'run-cont',
    u => phase2.push(u),
    t => {
      t.assign('coder', 'handoff');
      t.onProposal({ role: 'coder', proposalKind: 'propose-patch', commentary: { text: 'Applying minimal fix.', purpose: 'intention' }, allowedEvidenceRefs: new Set() });
    },
    shared,
  );
  const allIds = [...phase1, ...phase2].map(u => u.eventId);
  assert.equal(new Set(allIds).size, allIds.length);
  assert.equal(phase1.length, 2);
  assert.equal(phase2.length, 2);
});

test('a detached Studio reader leaves controlled proposal, check, owner result and usage unchanged', { timeout: 15000 }, async () => {
  async function execute(detach: boolean) {
    const check = Promise.withResolvers<undefined>();
    let modelCalls = 0,
      tokens = 0,
      checks = 0;
    const owner = createServer(async (req, res) => {
      req.resume();
      assert.equal(req.method, 'POST');
      const run = await runSequence({ text: 'Checking the calculator.', purpose: 'observation' }, true);
      assert.equal(run.turn.outcome, 'proposal');
      modelCalls += run.modelCalls;
      tokens += run.tokensUsed;
      const hints = { link: '</api/experiments/exp1>; rel="status"', 'x-experiment-id': 'exp1' };
      res.writeEarlyHints(hints);
      checks++;
      res.writeEarlyHints({ ...hints, 'x-repair-tool': '1:runtime:run-check:start:' + Date.now() });
      await check.promise;
      res.writeEarlyHints({ ...hints, 'x-repair-tool': '1:runtime:run-check:end:' + Date.now() });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result: { id: 'exp1', status: 'completed', version: 2, commentary: run.emitted } }));
    });
    await new Promise<void>(resolve => owner.listen(0, '127.0.0.1', resolve));
    const addr = owner.address();
    assert.ok(addr && typeof addr === 'object');
    const token = 'controlled-operator';
    const ui = await startWorkspaceUiServer({ token, port: 0, targetUrl: 'http://127.0.0.1:' + addr.port, studio: {} });
    try {
      const headers = { 'x-operator-token': token, origin: ui.url, 'content-type': 'application/json' };
      const response = await fetch(ui.url + '/api/conversations/repairs', { headers, method: 'POST', body: JSON.stringify({ source: { kind: 'catalog', caseIds: ['C01'] } }) });
      assert.equal(response.status, 202);
      const {
        result: { activityId },
      } = (await response.json()) as { result: { activityId: string } };
      const stream = ui.url + '/api/activity/' + activityId;
      const reader = (await fetch(stream, { headers })).body?.getReader();
      assert.ok(reader);
      await readCheckStart(reader);
      if (detach) await reader.cancel();
      check.resolve(undefined);
      const replay = await (await fetch(stream, { headers })).text();
      const events = replay
        .split('\n')
        .filter(line => line.startsWith('data:'))
        .map(line => JSON.parse(line.slice(5)) as { stage: string; kind: string; observedAt: number; details?: { phase: string } });
      assert.ok(events.every(event => Number.isSafeInteger(event.observedAt)));
      assert.deepEqual(
        events.filter(e => e.stage === 'tool').map(e => e.details?.phase),
        ['start', 'end'],
      );
      if (!detach) await reader.cancel();
      return { modelCalls, tokens, checks, terminal: events.at(-1)?.kind };
    } finally {
      check.resolve(undefined);
      owner.closeAllConnections();
      owner.close();
      await ui.close();
    }
  }
  const connected = await execute(false);
  assert.deepEqual(connected, { modelCalls: 1, tokens: 120, checks: 1, terminal: 'completed' });
  assert.deepEqual(await execute(true), connected);
});

test('repair SSE waits for a complete check start across chunks and ignores a partial successor', async () => {
  const prefix = 'data: {"stage":"tool","details":{"operation":"run-check';
  const bytes = new TextEncoder().encode('","phase":"start"},"summary":"✓"}\r\n\r\n');
  const split = bytes.indexOf(0xe2) + 1;
  const reader = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(prefix));
      controller.enqueue(bytes.slice(0, split));
      controller.enqueue(bytes.slice(split, -1));
      controller.enqueue(new TextEncoder().encode('\ndata: {"stage":'));
      controller.close();
    },
  }).getReader();
  assert.equal((await readCheckStart(reader)).summary, '✓');
});

test('repair SSE rejects EOF before the check start frame terminator', async () => {
  const reader = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          ': heartbeat\n\ndata: {"stage":"tool","details":{"operation":"run-check","phase":"end"}}\n\ndata: {"stage":"tool","details":{"operation":"run-check","phase":"start"}}\n',
        ),
      );
      controller.close();
    },
  }).getReader();
  await assert.rejects(readCheckStart(reader), /before.*check start/);
});

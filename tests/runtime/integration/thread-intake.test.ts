import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repairFixture, positive, high, facts } from './studio-auto-repair-fixture.ts';
import { clear } from './studio-auto-fixture.ts';
import { token } from './studio-intake-fixture.ts';
import { intakeFixture } from './thread-intake-fixture.ts';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

function object(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}
async function result(response: Response) {
  assert.equal(response.ok, true);
  return object(object(await response.json()).result);
}
async function selectionOf(response: Response) {
  const data = object(await response.json()).result;
  assert.ok(Array.isArray(data));
  return object(data[0]).selection;
}

test('Thread repair refuses stale evidence, conflicting requests, changed targets and forged references', async () => {
  const { ui, policy, target, first, starts, options, questions, request } = await repairFixture();
  const post = async (body: unknown, caller = '') =>
    fetch(ui.url + '/api/conversations/intake', {
      method: 'POST',
      headers: { 'x-operator-token': token, 'x-studio-thread': '1', 'content-type': 'application/json', 'x-studio-caller': caller },
      body: JSON.stringify(body),
    });
  const submit = (text: string) => ({ text, selection: first, version: 1, mode: 'auto', idempotencyKey: crypto.randomUUID() });
  try {
    for (const text of ['Explain subtraction or fix it', 'Fix subtraction then also change addition', 'Fix it', 'Okay, fix it']) {
      await post(submit(text));
    }
    assert.equal(starts.length, 0);
    policy.decision = clear;
    const question = await post(submit('Why does subtraction fail? Five minus three gives eight instead of two.'));
    const { activityId, sessionId } = await result(question);
    assert.ok(activityId && sessionId);
    const history = await (await request('activity/' + activityId)).text();
    assert.match(history, /answered/);
    const { turnId, sessionVersion: version } = await result(await request('conversations/questions/' + sessionId));
    assert.ok(typeof version === 'number');
    const reference = { activityId, sessionId, turnId, version };
    const fix = () => ({ ...submit('Okay, fix it'), reference });
    policy.decision = high;
    options.extract = async () => ({ goal: 'fix it', observedBehavior: 'Five minus three gives eight', expectedBehavior: 'two' });
    for (const changes of [{ turnId: 'someone-else' }, { activityId: 'different' }, { version: version + 1 }]) {
      assert.equal((await post({ ...fix(), reference: { ...reference, ...changes } })).status, 409);
    }
    assert.equal((await post(fix(), 'foreign')).status, 409);
    target.revision = 'two';
    assert.equal((await result(await post(fix()))).state, 'manual');
    assert.equal((await result(await post(submit(positive)))).state, 'manual');
    assert.equal(questions.length, 1);
    assert.equal(starts.length, 0);
  } finally {
    await ui.close();
  }
});

test('Triage assessment is bound to selected project and current revision', async () => {
  const { ui, requests, target } = await intakeFixture();
  const get = async (path: string, body?: unknown) =>
    fetch(ui.url + '/api/' + path, {
      headers: { 'x-operator-token': token, 'x-studio-thread': '1', 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
  try {
    const selection = await selectionOf(await get('conversations/targets'));
    const submit = () =>
      get('conversations/triage', { selection, idempotencyKey: crypto.randomUUID(), issue: { title: 'Triage', body: 'Triage only: please fix subtraction. Five minus three returned eight.' } });
    const res = await submit();
    assert.equal(res.status, 202);
    const { activityId } = await result(res);
    const history = await (await get('activity/' + activityId)).text();
    assert.match(history, /assessment/);
    const op = object((await result(await get('conversations/triage/operations/' + activityId))).result);
    assert.equal(op.status, 'needs-info');
    assert.equal(object(op.destination).value, 'repair');
    target.revision = 'v2';
    assert.equal((await submit()).status, 409);
    assert.deepEqual(requests, ['/api/uc01/triage']);
  } finally {
    await ui.close();
  }
});

test('Prepared seed reproduces in a separate workspace, rejects disabled extraction and releases only a terminal hold', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'thread-seed-')));
  const code = 'def subtract(a,b): return a+b';
  writeFileSync(join(root, 'calculator.py'), code);
  const target = {
    root,
    name: 'Seed',
    language: 'python',
    revision: 'v1',
    seed: 'C01' as const,
    repair: { profileId: 'python', repositoryId: 'seed', checkSetId: 'checks', reproduction: 'subtract(5,3)' },
  };
  const provider = { allowed: true, permitsText: () => true, maxCalls: 20, maxTokens: 400000, maxConcurrent: 1, timeoutMs: 5000, complete: async () => high };
  const intake = { ...provider, allowed: false, complete: async () => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(facts) } }] }) };
  const copies = new Set<string>();
  const starts: unknown[] = [];
  let terminal = false;
  const ui = await startWorkspaceUiServer({
    port: 0,
    targetUrl: 'http://127.0.0.1:1',
    token,
    studio: {
      auto: provider,
      intake,
      targets: {
        current: () => [target],
        fetchForRoot: dir => {
          if (dir !== root) copies.add(dir);
          return async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/api/catalog') return Response.json({ profileId: 'python', repositoryIds: ['seed'], checkSetIds: ['checks'] });
            if (path === '/api/experiments') {
              assert.notEqual(dir, root);
              assert.equal(readFileSync(join(dir, 'calculator.py'), 'utf8'), code);
              const start = object(JSON.parse(String(init?.body)));
              assert.equal(object(object(start.source).bugInput).reproduction, 'subtract(5,3)');
              starts.push(start);
            }
            return Response.json({
              id: 'seed-' + starts.length,
              status: terminal ? 'failed' : 'waiting-approval',
              version: terminal ? 2 : 1,
              milestones: [
                { kind: 'baseline_completed', outcome: 'failure', summary: 'Eight instead of two' },
                { kind: 'plan_proposed', summary: 'Use subtraction', outcome: 'info' },
              ],
            });
          };
        },
      },
    },
  });
  try {
    const api = async (path: string, body?: unknown) =>
      fetch(ui.url + '/api/' + path, {
        headers: { 'x-operator-token': token, 'x-studio-thread': '1', 'content-type': 'application/json' },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      });
    const selection = await selectionOf(await api('conversations/targets'));
    const submit = () => api('conversations/intake', { selection, text: positive, idempotencyKey: crypto.randomUUID(), version: 1, mode: 'auto' });
    assert.equal((await result(await submit())).state, 'manual');
    assert.equal(starts.length, 0);
    intake.allowed = true;
    const first = await result(await submit());
    assert.equal(first.state, 'started');
    const history = await (await api('activity/' + first.activityId)).text();
    assert.match(history, /approval_pending/);
    assert.equal(starts.length, 1);
    assert.equal((await submit()).status, 409);
    assert.equal(readFileSync(join(root, 'calculator.py'), 'utf8'), code);
    terminal = true;
    assert.equal((await api('conversations/repairs/seed-1')).status, 200);
    writeFileSync(join(root, 'calculator.py'), code + '\n');
    assert.equal((await result(await submit())).state, 'manual');
    assert.equal(starts.length, 1);
    console.log('Different workspace, one reproduction request, approval hold, no edits and stale selection blocked.');
  } finally {
    await ui.close();
    for (const dir of copies) if (dir.startsWith(join(tmpdir(), 'studio-C01-'))) rmSync(dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

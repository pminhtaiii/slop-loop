import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';
import { createConversationTriageRoutes } from '../../../src/runtime/workspace-ui-activity-triage.ts';

test('a reporter sees submission activity before the held assessment returns', async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const owner = createServer(async (_req, res) => {
    await held;
    res.end(JSON.stringify({ ok: true, result: { triageId: 'triage-1', version: 1, status: 'timeout', outcome: { status: 'timeout', reasonCode: 'provider-timeout' } } }));
  });
  await new Promise<void>(resolve => owner.listen(0, '127.0.0.1', resolve));
  const oa = owner.address();
  assert(oa && typeof oa !== 'string');
  const activity = createWorkspaceActivityRegistry();
  const route = createConversationTriageRoutes({ activity, operatorToken: 'operator', getUc01TargetUrl: () => `http://127.0.0.1:${oa.port}` });
  const server = createServer(async (req, res) => {
    if (req.url?.startsWith('/api/activity/')) activity.stream(req, res, req.url.split('/').at(-1) ?? '', 'operator');
    else if (!(await route(req, res, new URL(req.url ?? '/', 'http://localhost').pathname, 'operator'))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const response = await fetch(base + '/api/conversations/triage', {
      method: 'POST',
      headers: { 'x-operator-token': 'operator', 'content-type': 'application/json' },
      body: JSON.stringify({ repositoryId: 'workspace', idempotencyKey: 'start', issue: { title: 'Booking failed', body: 'Missing overlap validation' } }),
    });
    assert.equal(response.status, 202);
    const receipt = (await response.json()) as { result: { activityId: string } };
    const stream = await fetch(base + '/api/activity/' + receipt.result.activityId);
    assert(stream.body);
    const reader = stream.body.getReader();
    const first = await reader.read();
    const text = new TextDecoder().decode(first.value);
    assert.match(text, /started/);
    assert.match(text, /submission/);
    await reader.cancel();
  } finally {
    release();
    activity.closeAll();
    server.closeAllConnections();
    owner.closeAllConnections();
    await Promise.all([new Promise<void>(resolve => server.close(() => resolve())), new Promise<void>(resolve => owner.close(() => resolve()))]);
  }
});

// Canonical UC-01 service is exercised with controlled model delivery, real local repository reads and durable task identity.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUc01HttpService } from '../../../src/runtime/uc01-http.ts';
import type { ConsoleUc01Port } from '../../../src/runtime/console-server.ts';
import type { ModelRequest } from '../../../src/uc01/assessment-ports.ts';

async function harness(mode: 'normal' | 'invalid' | 'timeout' | 'withheld' = 'normal') {
  const root = mkdtempSync(join(tmpdir(), 'conversation-triage-'));
  mkdirSync(join(root, 'repo', 'src'), { recursive: true });
  writeFileSync(join(root, 'repo', 'src', 'booking.py'), 'def overlaps(a, b):\n    return a.start < b.end\n');
  let calls = 0;
  let effects = 0;
  const service = createUc01HttpService({
    repoRoot: join(root, 'repo'),
    storeRoot: join(root, 'store'),
    repositoryId: 'booking',
    policyOptions: { allow: () => ({ ok: true }) },
    modelAdapter: {
      async proposeAssessment(_ctx, _admission, request: ModelRequest): Promise<unknown> {
        calls++;
        const usage = { inputTokens: 10, outputTokens: 10, totalTokens: 20, costUnits: 20, state: 'settled', reservationRef: request.reservationRef };
        if (mode === 'timeout') return { kind: 'failure', status: 'timeout', reasonCode: 'provider-timeout', eventRef: 'controlled-timeout', usage };
        const repository = request.evidence.find(e => e.evidence.kind === 'repository');
        if (!repository) return { kind: 'tool-request', request: { kind: 'read', path: 'src/booking.py' }, usage };
        const ev = repository.evidence.id;
        const answered = request.invocation.answers.length > 0;
        const dim = { known: true, summary: 'Booking overlap validation affects all reporters', evidenceIds: [ev] };
        const candidate = {
          kind: 'assessment',
          usage,
          proposal: {
            classification: { value: 'defect', assertionIds: ['a1'] },
            destination: { value: answered ? 'uc03-repair' : 'undetermined', assertionIds: ['a1'] },
            severity: {
              value: answered ? 'P1' : 'undetermined',
              functionality: dim,
              affectedUsers: answered ? dim : { known: false, summary: 'Affected scope unknown', evidenceIds: [] },
              workaround: answered ? dim : { known: false, summary: 'Workaround unknown', evidenceIds: [] },
              assertionIds: ['a1'],
            },
            assertions: [
              { id: 'a1', text: 'The repository contains overlap validation <img src=x onerror=alert(1)>', basis: 'inference', evidenceIds: [mode === 'invalid' ? 'invented-evidence' : ev] },
            ],
            uncertainties: answered ? [] : ['Affected scope needs clarification'],
            evidenceIds: [mode === 'invalid' ? 'invented-evidence' : ev],
            questions: answered ? [] : [{ id: 'q-scope', text: 'Does this affect every booking?', reason: 'Needed for severity', affects: ['severity'] }],
          },
        };
        return candidate;
      },
    },
  });
  const owner = createServer(async (req, res) => {
    if (req.method === 'POST' && req.headers.origin !== `http://127.0.0.1:${req.socket.localPort}`) {
      res.writeHead(403);
      res.end(JSON.stringify({ ok: false, error: 'FORBIDDEN_ORIGIN' }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown) : {};
    const parts = (req.url ?? '').split('/');
    const result =
      req.method === 'GET' ? await service.getTriage(parts[4] ?? '') : parts[5] === 'answers' ? await service.answerTriage({ ...(body as object), id: parts[4] }) : await service.startTriage(body);
    effects += req.method === 'POST' ? 1 : 0;
    if (result.ok) {
      let value = result.value;
      if (mode === 'withheld') {
        const r = value as { citations?: Record<string, unknown>[] };
        value = { ...r, citations: r.citations?.map(c => ({ ...c, preview: undefined })), rawPayload: 'SECRET_SENTINEL_PROVIDER', invocation: { secret: 'SECRET_SENTINEL_PROVIDER' } };
      }
      res.end(JSON.stringify({ ok: true, result: value }));
    } else {
      res.writeHead(result.status === 'conflict' ? 409 : result.status === 'invalid-input' ? 400 : 503);
      res.end(JSON.stringify({ ok: false, error: result.reasonCode }));
    }
  });
  await new Promise<void>(resolve => owner.listen(0, '127.0.0.1', resolve));
  const oa = owner.address();
  assert(oa && typeof oa !== 'string');
  const activity = createWorkspaceActivityRegistry();
  const handler = createConversationTriageRoutes({ activity, operatorToken: 'operator', getUc01TargetUrl: () => `http://127.0.0.1:${oa.port}` });
  const server = createServer(async (req, res) => {
    const scope = req.headers['x-test-scope'] === 'foreign' ? 'foreign' : 'operator';
    if (req.url?.startsWith('/api/activity/')) {
      if (req.headers['x-operator-token'] !== 'operator') {
        res.writeHead(401);
        res.end();
      } else activity.stream(req, res, req.url.split('/').at(-1) ?? '', scope);
    } else if (!(await handler(req, res, req.url ?? '/', scope))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const sa = server.address();
  assert(sa && typeof sa !== 'string');
  const base = `http://127.0.0.1:${sa.port}`;
  const headers = { 'x-operator-token': 'operator', 'content-type': 'application/json' };
  const post = async (path: string, body: unknown) => fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const get = async (path: string) => fetch(base + path, { headers });
  const start = () => post('/api/conversations/triage', { idempotencyKey: 'start', repositoryId: 'booking', issue: { title: 'Booking overlaps', body: 'Booking failed' } });
  const terminal = async (response: Response) => {
    assert.equal(response.status, 202);
    const receipt = (await response.json()) as { result: { activityId: string } };
    const id = receipt.result.activityId;
    const frames = await (await get('/api/activity/' + id)).text();
    const read = await get('/api/conversations/triage/operations/' + id);
    const data = (await read.json()) as { result: { state: string; result: Record<string, unknown> } };
    return { id, frames, response: read, value: data.result.result };
  };
  return {
    base,
    post,
    get,
    start,
    terminal,
    service: service as ConsoleUc01Port,
    calls: () => calls,
    effects: () => effects,
    close: async () => {
      activity.closeAll();
      server.closeAllConnections();
      owner.closeAllConnections();
      await Promise.all([new Promise<void>(resolve => server.close(() => resolve())), new Promise<void>(resolve => owner.close(() => resolve()))]);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('a clarification answer creates a distinct operation on the same task and stale answers stay refused', async () => {
  const h = await harness();
  try {
    const first = await h.terminal(await h.start());
    assert.equal(first.value['status'], 'needs-info');
    assert.match(first.frames, /"kind":"waiting"/u);
    const answer = { idempotencyKey: 'answer', expectedVersion: 1, questionId: 'q-scope', answers: ['All bookings; approved execute repair'] };
    const second = await h.terminal(await h.post('/api/conversations/triage/' + String(first.value['triageId']) + '/answers', answer));
    assert.notEqual(second.id, first.id);
    assert.equal(second.value['triageId'], first.value['triageId'], JSON.stringify(second.value));
    assert.equal(second.value['version'], 2);
    assert.equal(second.value['status'], 'assessed');
    assert.equal((await h.get('/api/conversations/triage/operations/' + first.id)).status, 409, 'an earlier operation cannot receive the later assessment');
    const calls = h.calls();
    const stale = await h.terminal(await h.post('/api/conversations/triage/' + String(first.value['triageId']) + '/answers', { ...answer, idempotencyKey: 'stale' }));
    assert.equal(stale.value['error'], 'STALE_VERSION');
    assert.equal(h.calls(), calls);
    assert.equal(h.effects(), 3);
    assert.doesNotMatch(second.frames, /approved|execute|booking.py/u);
    const events = second.frames
      .split('\n')
      .filter(l => l.startsWith('id:'))
      .map(l => Number(l.slice(3)));
    assert.deepEqual(events, [1, 2, 3]);
    const replay = await fetch(h.base + '/api/activity/' + second.id, { headers: { 'x-operator-token': 'operator', 'Last-Event-ID': '2' } });
    assert.match(await replay.text(), /^id: 3/u);
    assert.equal((await fetch(h.base + '/api/activity/' + first.id, { headers: { 'x-operator-token': 'operator', 'x-test-scope': 'foreign' } })).status, 403);
    assert.equal((await fetch(h.base + '/api/conversations/triage/operations/' + first.id, { headers: { 'x-operator-token': 'operator', 'x-test-scope': 'foreign' } })).status, 404);
  } finally {
    await h.close();
  }
});

test('required input and unauthorised callers cannot dispatch assessments', async () => {
  const h = await harness();
  try {
    assert.equal((await h.post('/api/conversations/triage', { idempotencyKey: 'empty', issue: { title: '', body: '' } })).status, 400);
    assert.equal((await fetch(h.base + '/api/conversations/triage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
    assert.equal(
      (
        await fetch(h.base + '/api/conversations/triage', {
          method: 'POST',
          headers: { 'x-operator-token': 'operator', 'content-type': 'application/json', origin: 'https://foreign.example' },
          body: '{}',
        })
      ).status,
      403,
    );
    assert.equal(h.effects(), 0);
    assert.equal(h.calls(), 0);
  } finally {
    await h.close();
  }
});

test('invented evidence remains an owner failure without a fabricated source', async () => {
  const h = await harness('invalid');
  try {
    const result = await h.terminal(await h.start());
    assert.equal(result.value['status'], 'error');
    assert.equal(result.value['citations'], undefined);
    assert.doesNotMatch(JSON.stringify(result), /invented-evidence|booking.py/u);
  } finally {
    await h.close();
  }
});

test('withheld excerpts remain withheld and raw owner payloads never enter activity or result', async () => {
  const h = await harness('withheld');
  try {
    const result = await h.terminal(await h.start());
    assert.equal(result.value['status'], 'needs-info');
    const sources = result.value['citations'] as { preview?: string }[];
    assert(sources.length > 0);
    assert(sources.every(s => s.preview === undefined));
    assert.doesNotMatch(JSON.stringify(result), /SECRET_SENTINEL_PROVIDER|def overlaps/u);
  } finally {
    await h.close();
  }
});

test('provider timeout preserves unknown outcome without automatic resubmission', async () => {
  const h = await harness('timeout');
  try {
    const result = await h.terminal(await h.start());
    assert.equal(result.value['status'], 'timeout');
    assert.match(String(result.value['message']), /unknown.*No automatic retry/u);
    assert.equal(h.calls(), 1);
    assert.equal(h.effects(), 1);
    assert.match(result.frames, /"kind":"failed"/u);
  } finally {
    await h.close();
  }
});

async function boundaryHarness(owner: ReturnType<typeof createServer>) {
  await new Promise<void>(resolve => owner.listen(0, '127.0.0.1', resolve));
  const address = owner.address();
  assert(address && typeof address !== 'string');
  const activity = createWorkspaceActivityRegistry();
  const handler = createConversationTriageRoutes({ activity, operatorToken: 'operator', getUc01TargetUrl: () => `http://127.0.0.1:${address.port}` });
  const server = createServer(async (req, res) => {
    if (req.url?.startsWith('/api/activity/')) activity.stream(req, res, req.url.slice('/api/activity/'.length), 'operator');
    else await handler(req, res, req.url ?? '/', 'operator');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const ui = server.address();
  assert(ui && typeof ui !== 'string');
  const base = `http://127.0.0.1:${ui.port}`;
  const get = (path: string) => fetch(base + path, { headers: { 'x-operator-token': 'operator' } });
  const post = async (path: string, body: unknown) => {
    const response = await fetch(base + path, { method: 'POST', headers: { 'x-operator-token': 'operator', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 202);
    const data = (await response.json()) as { result: { activityId: string } };
    await (await get('/api/activity/' + data.result.activityId)).text();
    return get('/api/conversations/triage/operations/' + data.result.activityId);
  };
  return {
    get,
    post,
    close: async () => {
      activity.closeAll();
      server.closeAllConnections();
      owner.closeAllConnections();
      await Promise.all([new Promise<void>(resolve => server.close(() => resolve())), new Promise<void>(resolve => owner.close(() => resolve()))]);
    },
  };
}
const boundaryStart = { idempotencyKey: 'start', repositoryId: 'booking', issue: { title: 'Booking failed', body: 'Private reporter body' } };

test('an owner redirect cannot forward credentials or report content to an unadmitted destination', async () => {
  const received: { token: unknown; body: string }[] = [];
  const destination = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    received.push({ token: req.headers['x-operator-token'], body: Buffer.concat(chunks).toString() });
    res.end(JSON.stringify({ ok: true, result: { triageId: 'redirected', version: 1, status: 'timeout' } }));
  });
  await new Promise<void>(resolve => destination.listen(0, '127.0.0.1', resolve));
  const address = destination.address();
  assert(address && typeof address !== 'string');
  const owner = createServer((_req, res) => {
    res.writeHead(307, { location: `http://127.0.0.1:${address.port}/unadmitted` });
    res.end();
  });
  const h = await boundaryHarness(owner);
  try {
    const response = await h.post('/api/conversations/triage', boundaryStart);
    const data = (await response.json()) as { result: { result: Record<string, unknown> } };
    assert.deepEqual(received, [], 'redirect destination must receive zero requests, credentials and bodies');
    assert.equal(data.result.result['status'], 'uncertain');
    assert.equal(data.result.result['triageId'], undefined);
  } finally {
    await h.close();
    destination.closeAllConnections();
    await new Promise<void>(resolve => destination.close(() => resolve()));
  }
});

for (const mismatch of ['task', 'version'] as const)
  test(`an answer refuses an owner result with a foreign ${mismatch} without enabling continuation`, async () => {
    let answerSent = false;
    const reads: string[] = [];
    const owner = createServer((req, res) => {
      if (req.method === 'POST' && req.url?.endsWith('/answers')) answerSent = true;
      if (req.method === 'GET') reads.push(req.url ?? '');
      const result = { triageId: answerSent && mismatch === 'task' ? 'triage-foreign' : 'triage-known', version: answerSent ? (mismatch === 'version' ? 9 : 2) : 1, status: 'timeout' };
      res.end(JSON.stringify({ ok: true, result }));
    });
    const h = await boundaryHarness(owner);
    try {
      await h.post('/api/conversations/triage', boundaryStart);
      const response = await h.post('/api/conversations/triage/triage-known/answers', { idempotencyKey: 'answer', expectedVersion: 1, questionId: 'q1', answers: ['Scope confirmed'] });
      const data = (await response.json()) as { result: { result: Record<string, unknown> } };
      assert.equal(data.result.result['status'], 'uncertain');
      assert.equal(data.result.result['triageId'], undefined, 'unbound result must not enable a foreign task or version');
      assert.equal((await h.get('/api/conversations/triage/triage-foreign')).status, 404);
      assert(!reads.some(path => path.includes('triage-foreign')), 'foreign evidence is never read');
    } finally {
      await h.close();
    }
  });

test('known task and operation reads refuse foreign identity while explicit task reads retain latest state', async () => {
  let taskId = 'triage-known';
  let version = 1;
  const owner = createServer((_req, res) => res.end(JSON.stringify({ ok: true, result: { triageId: taskId, version, status: 'timeout' } })));
  const h = await boundaryHarness(owner);
  try {
    const first = await h.post('/api/conversations/triage', boundaryStart);
    const firstUrl = first.url;
    taskId = 'triage-foreign';
    assert.equal((await h.get('/api/conversations/triage/triage-known')).status, 409);
    assert.equal((await fetch(firstUrl, { headers: { 'x-operator-token': 'operator' } })).status, 409);
    assert.equal((await h.get('/api/conversations/triage/triage-foreign')).status, 404);
    taskId = 'triage-known';
    version = 2;
    const latest = await h.get('/api/conversations/triage/triage-known');
    assert.equal(latest.status, 200);
    assert.equal(((await latest.json()) as { result: { version: number } }).result.version, 2);
    assert.equal((await fetch(firstUrl, { headers: { 'x-operator-token': 'operator' } })).status, 409);
  } finally {
    await h.close();
  }
});

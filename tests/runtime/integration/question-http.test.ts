import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createQuestionStore } from '../../../src/persistence/adapters/question-store.ts';
import { createQuestionService } from '../../../src/runtime/question-service.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { createQuestionHttpServer } from '../../../src/runtime/question-http.ts';
import type { QuestionService, QuestionRuntimeHost } from '../../../src/runtime/question-service-types.ts';

test('UC02 HTTP authenticates reads and applies Origin plus JSON gates before every POST service call', async () => {
  let calls = 0;
  const denied = async () => {
    calls++;
    return { ok: true as const, value: {} };
  };
  const service: QuestionService = {
    capabilities() {
      calls++;
      return { ok: true, value: {} };
    },
    command: denied,
    listSessions: denied,
    session: denied,
    task: denied,
    operation: denied,
    drain: async () => undefined,
    close: async () => undefined,
  };
  const server = await createQuestionHttpServer({ service, operatorToken: 'controlled-operator-token' });
  try {
    assert.equal((await fetch(server.origin + '/api/uc02/capabilities')).status, 403);
    assert.equal(calls, 0);
    const headers = { 'x-operator-token': 'controlled-operator-token', 'content-type': 'application/json', 'idempotency-key': 'request-1' };
    assert.equal((await fetch(server.origin + '/api/uc02/sessions', { method: 'POST', headers, body: '{}' })).status, 403);
    assert.equal((await fetch(server.origin + '/api/uc02/sessions', { method: 'POST', headers: { ...headers, origin: 'https://outside.example' }, body: '{}' })).status, 403);
    assert.equal((await fetch(server.origin + '/api/uc02/sessions', { method: 'POST', headers: { ...headers, origin: server.origin, 'content-type': 'text/plain' }, body: '{}' })).status, 415);
    assert.equal(calls, 0);
    const response = await fetch(server.origin + '/api/uc02/sessions', { method: 'POST', headers: { ...headers, origin: server.origin }, body: '{}' });
    assert.equal(response.status, 200);
    assert.equal(calls, 1);
  } finally {
    await server.close();
  }
});

test('every approved POST route rejects missing or cross Origin and text/plain before the lifecycle service', async () => {
  let calls = 0;
  const service: QuestionService = {
    capabilities: () => ({ ok: true, value: {} }),
    command: async () => {
      calls++;
      return { ok: true, value: {} };
    },
    listSessions: async () => ({ ok: true, value: {} }),
    session: async () => ({ ok: true, value: {} }),
    task: async () => ({ ok: true, value: {} }),
    operation: async () => ({ ok: true, value: {} }),
    drain: async () => undefined,
    close: async () => undefined,
  };
  const server = await createQuestionHttpServer({ service, operatorToken: 'controlled-operator-token' });
  const paths = [
    '/sessions',
    '/sessions/s_one/tasks',
    '/sessions/s_one/tasks/t_one/turns',
    '/sessions/s_one/compact',
    '/sessions/s_one/close',
    '/sessions/s_one/tasks/t_one/cancel',
    '/sessions/s_one/tasks/t_one/rebind',
    '/sessions/s_one/switch-repository',
  ];
  try {
    for (const path of paths) {
      const base = { 'x-operator-token': 'controlled-operator-token', 'idempotency-key': 'request-1' };
      for (const headers of [
        { ...base, 'content-type': 'application/json' },
        { ...base, 'content-type': 'application/json', origin: 'http://outside.example' },
        { ...base, 'content-type': 'text/plain', origin: server.origin },
      ]) {
        const response = await fetch(server.origin + '/api/uc02' + path, { method: 'POST', headers, body: '{}' });
        assert.equal(response.status, 'origin' in headers && headers['origin'] === server.origin ? 415 : 403, path);
      }
      for (const unauth of [
        { 'content-type': 'application/json', origin: server.origin, 'idempotency-key': 'request-1' },
        { 'x-operator-token': 'wrong-token', 'content-type': 'application/json', origin: server.origin, 'idempotency-key': 'request-1' },
      ]) {
        const response = await fetch(server.origin + '/api/uc02' + path, { method: 'POST', headers: unauth, body: '{}' });
        assert.equal(response.status, 403, path);
        assert.equal(((await response.json()) as { error?: string }).error, 'FORBIDDEN_TOKEN', path);
      }
    }
    assert.equal(calls, 0);
  } finally {
    await server.close();
  }
});

test('real durable service HTTP Ask and follow-up use 202 receipts, exact retries and poll without redispatch', async () => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'question-http-')));
  let calls = 0;
  const binding = { repositoryId: 'repo', workspaceId: 'workspace', revisionDigest: computeCanonicalSha256('revision'), policyDigest: computeCanonicalSha256('policy') };
  const host: QuestionRuntimeHost = {
    repositoryIds: ['repo', 'other-repo'],
    providerId: 'controlled',
    modelId: 'scripted',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    tier: 'controlled',
    binding: id => (id === 'repo' ? binding : id === 'other-repo' ? { ...binding, repositoryId: 'other-repo', workspaceId: 'other-workspace' } : undefined),
    configurationDigest: profile => computeCanonicalSha256({ profile, model: 'scripted' }),
    close: async () => undefined,
    async run(request) {
      calls++;
      const reserved = request.budget.reserveModelCall(10);
      assert.ok(reserved.ok);
      await reserved.value.execute(
        async () => true,
        () => ({ kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 1 } }),
      );
      if (request.question === 'Clarify recovery')
        return {
          result: {
            schemaVersion: 'repository-question/1',
            identity: request.identity,
            kind: 'awaiting-clarification',
            usage: { status: 'complete', inputTokens: 10, outputTokens: 1 },
            clarification: { clarificationId: 'clarification-1', round: 1, question: 'Which recovery?', explanation: 'Two mechanisms.', unresolvedReferents: ['recovery'] },
          },
          retrieval: null,
        };
      return {
        result: {
          schemaVersion: 'repository-question/1',
          identity: request.identity,
          kind: 'insufficient-evidence',
          usage: { status: 'complete', inputTokens: 10, outputTokens: 1 },
          explanation: 'Controlled fixture needs source.',
          claims: [],
          citations: [],
          limitations: [],
        },
        retrieval: null,
      };
    },
  };
  let service: QuestionService | undefined, server: Awaited<ReturnType<typeof createQuestionHttpServer>> | undefined;
  const responseValue = async (response: Response): Promise<Record<string, unknown>> => {
    const body = (await response.json()) as { ok: boolean; result: Record<string, unknown> };
    assert.equal(body.ok, true, JSON.stringify(body));
    return body.result;
  };
  try {
    const storeOptions = { root: join(temp, 'store'), targetRoots: [], quotas: { maxRecords: 10, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } };
    const rawStore = await createQuestionStore(storeOptions);
    const enteredAskWrite = Promise.withResolvers<undefined>();
    const releaseAskWrite = Promise.withResolvers<undefined>();
    let holdFirstAsk = true;
    const store: typeof rawStore = {
      load: id => rawStore.load(id),
      list: input => rawStore.list(input),
      async compareAndSet(id, expectedVersion, payload, opts) {
        if (holdFirstAsk && expectedVersion === 1) {
          holdFirstAsk = false;
          enteredAskWrite.resolve(undefined);
          await releaseAskWrite.promise;
        }
        return rawStore.compareAndSet(id, expectedVersion, payload, opts);
      },
    };
    service = createQuestionService({ store, host, maxOperationsPerSession: 50, maxTasksPerSession: 10, maxOperationMs: 10000 });
    server = await createQuestionHttpServer({ service, operatorToken: 'controlled-operator-token' });
    const origin = server.origin,
      headers = { 'x-operator-token': 'controlled-operator-token', origin, 'content-type': 'application/json' };
    const post = (path: string, key: string, input: unknown) => fetch(origin + '/api/uc02' + path, { method: 'POST', headers: { ...headers, 'idempotency-key': key }, body: JSON.stringify(input) });
    const created = await post('/sessions', 'session-key', {});
    assert.equal(created.status, 201);
    const session = await responseValue(created),
      sessionId = String(session['sessionId']);
    const askInput = { expectedSessionVersion: 1, repositoryId: 'repo', question: 'Explain the flow' };
    const pendingAsk = post('/sessions/' + sessionId + '/tasks', 'ask-key', askInput);
    let deadline: NodeJS.Timeout | undefined;
    try {
      const responded = pendingAsk.then(response => 'responded: ' + response.status);
      const entered = await Promise.race([
        enteredAskWrite.promise.then(() => 'entered'),
        responded,
        new Promise<string>(resolve => {
          deadline = setTimeout(() => resolve('timed out'), 5000);
        }),
      ]);
      assert.equal(entered, 'entered');
      const whileHeld = await Promise.race([responded, new Promise<string>(resolve => setTimeout(() => resolve('blocked'), 25))]);
      assert.equal(whileHeld, 'blocked');
    } finally {
      clearTimeout(deadline);
      releaseAskWrite.resolve(undefined);
    }
    const accepted = await pendingAsk;
    assert.equal(accepted.status, 202);
    const receipt = await responseValue(accepted),
      operationId = String(receipt['operationId']),
      taskId = String(receipt['taskId']);
    const reopened = await createQuestionStore(storeOptions);
    const persisted = await reopened.load(sessionId);
    assert.ok(persisted && (persisted.payload as { operations: { operationId: string }[] }).operations.some(op => op.operationId === operationId));
    await service.drain();
    const getOperation = () => fetch(origin + '/api/uc02/operations/' + operationId, { headers });
    const final = await responseValue(await getOperation());
    assert.equal(final['status'], 'completed', JSON.stringify(final));
    assert.equal((final['budget'] as { consumed: { billableTokens: number } }).consumed.billableTokens, 11);
    const count = calls;
    for (let i = 0; i < 3; i++) assert.equal((await getOperation()).status, 200);
    assert.equal(calls, count);
    const retry = await post('/sessions/' + sessionId + '/tasks', 'ask-key', askInput);
    assert.equal(retry.status, 202);
    assert.deepEqual(await responseValue(retry), receipt);
    assert.equal((await post('/sessions/' + sessionId + '/tasks', 'ask-key', { ...askInput, question: 'Other intent' })).status, 409);
    assert.equal(calls, count);
    const beforeStale = await reopened.load(sessionId);
    for (const route of ['turns', 'rebind']) {
      const stale = await post('/sessions/' + sessionId + '/tasks/' + taskId + '/' + route, 'stale-' + route, {
        expectedSessionVersion: 2,
        expectedTurnId: 'turn:999',
        question: 'Explain the next step',
      });
      assert.equal(stale.status, 409);
      await service.drain();
      assert.deepEqual(await reopened.load(sessionId), beforeStale, 'stale continuation cannot consume a receipt, version or allowance');
      assert.equal(calls, count);
    }
    const follow = await post('/sessions/' + sessionId + '/tasks/' + taskId + '/turns', 'follow-key', {
      expectedSessionVersion: 2,
      expectedTurnId: final['turnId'],
      question: 'Explain the next step',
    });
    assert.equal(follow.status, 202);
    const followReceipt = await responseValue(follow);
    await service.drain();
    const followed = await responseValue(await fetch(origin + '/api/uc02/operations/' + String(followReceipt['operationId']), { headers }));
    assert.equal(followed['status'], 'completed', JSON.stringify(followed));
    assert.equal((followed['budget'] as { consumed: { billableTokens: number } }).consumed.billableTokens, 22);
    assert.equal(calls, count + 1);
    const list = await responseValue(await fetch(origin + '/api/uc02/sessions?limit=1', { headers }));
    assert.equal((list['records'] as unknown[]).length, 1);
    assert.equal((await fetch(origin + '/api/uc02/sessions/' + sessionId, { headers })).status, 200);
    const taskView = await responseValue(await fetch(origin + '/api/uc02/sessions/' + sessionId + '/tasks/' + taskId + '?limit=1', { headers }));
    assert.equal(taskView['taskId'], taskId);
    assert.equal((taskView['operations'] as unknown[]).length, 1);
    const compact = await post('/sessions/' + sessionId + '/compact', 'compact-key', { expectedSessionVersion: 3 });
    assert.equal(compact.status, 202);
    await service.drain();
    const rebound = await post('/sessions/' + sessionId + '/tasks/' + taskId + '/rebind', 'rebind-key', {
      expectedSessionVersion: 4,
      expectedTurnId: followed['turnId'],
      question: 'Read the current source',
    });
    assert.equal(rebound.status, 202);
    await service.drain();
    const switched = await post('/sessions/' + sessionId + '/switch-repository', 'switch-key', { expectedSessionVersion: 5, repositoryId: 'other-repo', question: 'Explain the other repository' });
    assert.equal(switched.status, 202);
    const switchedReceipt = await responseValue(switched);
    await service.drain();
    const nextTask = String(switchedReceipt['taskId']);
    assert.notEqual(nextTask, taskId);
    const cancelled = await post('/sessions/' + sessionId + '/tasks/' + nextTask + '/cancel', 'cancel-key', { expectedSessionVersion: 6 });
    assert.equal(cancelled.status, 202);
    await service.drain();
    const closed = await post('/sessions/' + sessionId + '/close', 'close-key', { expectedSessionVersion: 7 });
    assert.equal(closed.status, 202);
    await service.drain();
    assert.equal((await fetch(origin + '/api/uc02/sessions/' + sessionId, { headers })).status, 200);
    assert.equal((await fetch(origin + '/api/v1/questions/capabilities', { headers })).status, 404);

    const clarifySession = await responseValue(await post('/sessions', 'clarify-session', {}));
    const clarifyId = String(clarifySession['sessionId']);
    const clarifyReceipt = await responseValue(
      await post('/sessions/' + clarifyId + '/tasks', 'clarify-ask', {
        expectedSessionVersion: 1,
        repositoryId: 'repo',
        question: 'Clarify recovery',
      }),
    );
    await service.drain();
    const clarification = await responseValue(await fetch(origin + '/api/uc02/operations/' + String(clarifyReceipt['operationId']), { headers }));
    assert.equal((clarification['result'] as { kind: string }).kind, 'awaiting-clarification');
    await server.close();
    await service.close();
    service = createQuestionService({ store: await createQuestionStore(storeOptions), host, maxOperationsPerSession: 50, maxTasksPerSession: 10, maxOperationMs: 10000 });
    server = await createQuestionHttpServer({ service, operatorToken: 'controlled-operator-token' });
    const beforeClarification = await reopened.load(clarifyId),
      beforeCalls = calls;
    const clarificationInput = { expectedSessionVersion: 2, expectedTurnId: clarification['turnId'], question: 'The retry mechanism' };
    const continuationPath = '/api/uc02/sessions/' + clarifyId + '/tasks/' + String(clarifyReceipt['taskId']);
    for (const route of ['turns', 'rebind']) {
      for (const [suffix, extra, status] of [
        ['missing', {}, 409],
        ['wrong', { clarificationId: 'clarification-other' }, 409],
        ['malformed', { clarificationId: 12 }, 400],
      ] as const) {
        const denied = await fetch(server.origin + continuationPath + '/' + route, {
          method: 'POST',
          headers: { ...headers, origin: server.origin, 'idempotency-key': route + '-' + suffix },
          body: JSON.stringify({ ...clarificationInput, ...extra }),
        });
        assert.equal(denied.status, status);
        await service.drain();
        assert.deepEqual(await reopened.load(clarifyId), beforeClarification);
        assert.equal(calls, beforeCalls);
      }
    }
    const validResponse = await fetch(server.origin + continuationPath + '/turns', {
      method: 'POST',
      headers: { ...headers, origin: server.origin, 'idempotency-key': 'turns-missing' },
      body: JSON.stringify({ ...clarificationInput, clarificationId: 'clarification-1' }),
    });
    assert.equal(validResponse.status, 202, 'a refused key was never consumed');
    const validReceipt = await responseValue(validResponse);
    await service.drain();
    const validOperation = await responseValue(await fetch(server.origin + '/api/uc02/operations/' + String(validReceipt['operationId']), { headers: { ...headers, origin: server.origin } }));
    assert.equal(validOperation['status'], 'completed');
    assert.equal(calls, beforeCalls + 1);
  } finally {
    await server?.close();
    await service?.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test('HTTP refuses ambiguous headers, untrusted Host, malformed JSON, oversized bodies and invalid page controls without service effects', async () => {
  let calls = 0;
  const read = async () => {
    calls++;
    return { ok: true as const, value: {} };
  };
  const service: QuestionService = {
    capabilities() {
      calls++;
      return { ok: true, value: {} };
    },
    command: read,
    listSessions: read,
    session: read,
    task: read,
    operation: read,
    drain: async () => undefined,
    close: async () => undefined,
  };
  const server = await createQuestionHttpServer({ service, operatorToken: 'controlled-operator-token', allowedOrigins: ['http://localhost:3000'] });
  const headers = { 'x-operator-token': 'controlled-operator-token', 'idempotency-key': 'key', origin: server.origin, 'content-type': 'application/json' };
  const raw = (path: string, rawHeaders: Readonly<Record<string, string | string[]>>, body?: string | Buffer, chunked = false): Promise<number> =>
    new Promise((resolve, reject) => {
      const req = httpRequest(server.origin, { path, method: body === undefined ? 'GET' : 'POST', headers: rawHeaders }, res => {
        res.resume();
        res.once('end', () => resolve(res.statusCode ?? 0));
      });
      req.once('error', reject);
      if (chunked && body !== undefined) {
        req.write(body.slice(0, Math.floor(body.length / 2)));
        req.end(body.slice(Math.floor(body.length / 2)));
      } else req.end(body);
    });
  try {
    assert.equal(await raw('/api/uc02/capabilities', { ...headers, host: 'outside.example' }), 403);
    assert.equal(await raw('/api/uc02/sessions', { ...headers, origin: [server.origin, server.origin] }, '{}'), 400);
    assert.equal((await fetch(server.origin + '/api/uc02/sessions', { method: 'POST', headers, body: '{' })).status, 400);
    assert.equal((await fetch(server.origin + '/api/uc02/sessions', { method: 'POST', headers, body: 'x'.repeat(512 * 1024 + 1) })).status, 413);
    assert.equal(await raw('/api/uc02/sessions', headers, 'x'.repeat(512 * 1024 + 1), true), 413);
    assert.equal(await raw('/api/uc02/sessions', headers, Buffer.from([0xff, 0xfe])), 400);
    for (const query of ['?limit=0', '?limit=101', '?limit=1&limit=2', '?cursor=../other', '?token=secret'])
      assert.equal((await fetch(server.origin + '/api/uc02/sessions' + query, { headers })).status, 400);
    assert.equal((await fetch(server.origin + '/api/uc02/sessions/%2Fetc', { headers })).status, 400);
    assert.equal(calls, 0);
    assert.equal(
      (await fetch(server.origin + '/api/uc02/sessions', { method: 'POST', headers: { ...headers, origin: 'http://localhost:3000', 'content-type': 'application/json; charset=utf-8' }, body: '{}' }))
        .status,
      200,
    );
    assert.equal(calls, 1);
  } finally {
    await server.close();
  }
  await assert.rejects(createQuestionHttpServer({ service, operatorToken: 'token', allowedOrigins: ['http://outside.example'] }));

  // close() returns the exact same promise to concurrent callers (#32), and >100 raw headers fail closed (#35).
  const server2 = await createQuestionHttpServer({ service, operatorToken: 'controlled-operator-token' });
  const headers2 = { 'x-operator-token': 'controlled-operator-token', 'idempotency-key': 'k2', origin: server2.origin, 'content-type': 'application/json' };
  const statusOf = (rawHeaderList: string[]): Promise<number> =>
    new Promise((resolve, reject) => {
      const target = new URL(server2.origin);
      const req = httpRequest({ hostname: target.hostname, port: target.port, path: '/api/uc02/capabilities', method: 'GET', headers: rawHeaderList as unknown as Record<string, string> }, res => {
        res.resume();
        res.once('end', () => resolve(res.statusCode ?? 0));
      });
      req.once('error', reject);
      req.end();
    });
  try {
    const manyHeaders = ['Host', new URL(server2.origin).host, 'x-operator-token', 'controlled-operator-token'];
    for (let i = 0; i < 101; i++) manyHeaders.push(`X-Pad-${i}`, '1');
    assert.equal(await statusOf(manyHeaders), 431);
    const hiddenDup = ['Host', new URL(server2.origin).host, 'x-operator-token', 'controlled-operator-token', 'Origin', server2.origin];
    for (let i = 0; i < 100; i++) hiddenDup.push(`X-Pad-${i}`, '1');
    hiddenDup.push('Origin', server2.origin);
    assert.equal(await statusOf(hiddenDup), 400);
    assert.equal(headers2['x-operator-token'], 'controlled-operator-token');
  } finally {
    const p1 = server2.close();
    const p2 = server2.close();
    assert.strictEqual(p1, p2);
    await p1;
  }
});

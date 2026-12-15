import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createLangSmithTracer } from '../../src/runtime/langsmith-tracing.ts';

const settings = {
  EVALUATION_LANGSMITH_TRACING: 'true',
  EVALUATION_LANGSMITH_API_KEY: 'canary-key',
  EVALUATION_LANGSMITH_PROJECT: 'controlled',
  LANGSMITH_ENDPOINT: 'https://canary-config.invalid',
};

test('private values stay out of diagnostics and requests except the fixed collector key header', async context => {
  const diagnostics: unknown[][] = [];
  for (const method of ['log', 'info', 'debug', 'warn', 'error'] as const) {
    context.mock.method(console, method, (...args: unknown[]) => {
      diagnostics.push(args);
    });
  }
  const requests: Request[] = [];
  const trace = createLangSmithTracer(settings, async request => {
    requests.push(request);
    if (requests.length === 1) return Response.redirect('https://canary-redirect.invalid', 307);
    throw new Error('canary-collector');
  });
  const payload = { prompt: 'canary-prompt', command: 'canary-command' };
  const result = { payload, nested: [{ response: 'canary-response' }] };
  const failure = new Error('canary-error', { cause: payload });
  assert.equal(await trace(async () => result), result);
  await assert.rejects(
    trace(async () => {
      throw failure;
    }),
    error => error === failure,
  );
  await setImmediate();
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.url, 'https://api.smith.langchain.com/runs');
    assert.equal(request.redirect, 'error');
    assert.deepEqual(Object.fromEntries(request.headers), {
      'content-type': 'application/json',
      'x-api-key': settings.EVALUATION_LANGSMITH_API_KEY,
    });
    assert.doesNotMatch(await request.text(), /canary/);
  }
  assert.deepEqual(diagnostics, []);
});

test('collector failures never change operation outcomes or trigger retries', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const attempts: Request[] = [];
  const trace = createLangSmithTracer(settings, request => {
    attempts.push(request);
    switch (attempts.length) {
      case 1:
        throw new Error('sync transport error');
      case 2:
        return Promise.reject(new Error('async transport error'));
      case 3:
        return Promise.resolve(new Response(null, { status: 429 }));
      case 4:
        return Promise.resolve(new Response(null, { status: 500 }));
      default:
        return Promise.resolve(new Response());
    }
  });
  const failure = new Error('operation failed');
  const result = { accepted: true };
  await assert.rejects(
    trace(async () => {
      throw failure;
    }),
    error => error === failure,
  );
  assert.equal(await trace(async () => result), result);
  await assert.rejects(
    trace(() => {
      throw failure;
    }),
    error => error === failure,
  );
  assert.equal(await trace(async () => result), result);
  await setImmediate();
  context.mock.timers.tick(60_000);
  await setImmediate();
  assert.equal(attempts.length, 4);
  assert.ok(attempts.every(request => !request.signal.aborted));
  assert.equal(await trace(async () => result), result);
  assert.equal(attempts.length, 5);
});

test('each exporter drops overflow and recovers at two seconds even if transport ignores abort', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const unhandled: unknown[] = [];
  const record = (error: unknown) => {
    unhandled.push(error);
  };
  process.on('unhandledRejection', record);
  context.after(() => {
    process.off('unhandledRejection', record);
  });
  const pending = Promise.withResolvers<Response>();
  const requests: Request[] = [];
  const trace = createLangSmithTracer(settings, request => {
    requests.push(request);
    return requests.length <= 64 ? pending.promise : Promise.resolve(new Response());
  });
  const failure = new Error('operation failed');
  await assert.rejects(
    trace(async () => {
      throw failure;
    }),
    error => error === failure,
  );
  for (let index = 1; index <= 64; index++) {
    assert.equal(await trace(async () => index), index);
  }
  const independent: Request[] = [];
  await createLangSmithTracer(settings, async request => {
    independent.push(request);
    return new Response();
  })(async () => true);
  await setImmediate();
  assert.equal(independent.length, 1);
  assert.equal(requests.length, 64);
  context.mock.timers.tick(1999);
  assert.ok(requests.every(request => !request.signal.aborted));
  context.mock.timers.tick(1);
  await setImmediate();
  assert.ok(requests.every(request => request.signal.aborted));
  assert.equal(requests.length, 64);
  assert.equal(await trace(async () => 'healthy'), 'healthy');
  assert.equal(requests.length, 65);
  pending.reject(new Error('late rejection'));
  await setImmediate();
  context.mock.timers.tick(60_000);
  await setImmediate();
  assert.equal(requests.length, 65);
  assert.equal(requests[64]?.signal.aborted, false);
  assert.deepEqual(unhandled, []);
});

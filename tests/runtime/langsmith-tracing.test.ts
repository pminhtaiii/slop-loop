import assert from 'node:assert/strict';
import test from 'node:test';
import { rm } from 'node:fs/promises';
import { collector, parseMetadata, parseRun } from './support/langsmith-runs.ts';
import { composeControlledConsole } from './support/uc03/controlled-console-journey.ts';
import { createEvaluationService } from '../../src/runtime/evaluation-service.ts';
import { setImmediate } from 'node:timers/promises';
import { SanitizedTelemetry } from '../../src/foundation/telemetry.ts';
import { createLangSmithTracer, traceAgentCall, traceAgentStep } from '../../src/runtime/langsmith-tracing.ts';

const settings = {
  EVALUATION_LANGSMITH_TRACING: 'true',
  EVALUATION_LANGSMITH_API_KEY: 'fake-key',
  EVALUATION_LANGSMITH_PROJECT: 'Repair_01-test',
  LANGSMITH_ENDPOINT: 'https://ignored.invalid',
};

test('a resolved private link stays unpublished if another evaluation starts before delivery', async () => {
  const link: { url?: string } = {};
  const lookup = Promise.withResolvers<{ id: string; stream: ReadableStreamDefaultController<Uint8Array> }>();
  const trace = createLangSmithTracer(settings, async request => {
    if (request.method === 'POST') return new Response();
    const id = new URL(request.url).pathname.split('/').at(-1) ?? '';
    return new Response(new ReadableStream<Uint8Array>({ start: stream => lookup.resolve({ id, stream }) }));
  });
  const done = () => 'COMPLETED';
  await trace(async () => undefined, done, link);
  const { id, stream } = await lookup.promise;
  const path = `/o/${id}/projects/p/${id}/r/${id}`;
  stream.enqueue(Buffer.from(JSON.stringify({ id, app_path: path })));
  await setImmediate();
  stream.close();
  await Promise.resolve();
  await createLangSmithTracer({})(async () => {
    assert.equal(link.url, undefined);
    await setImmediate();
    assert.equal(link.url, undefined);
  }, done);
  await setImmediate();
  assert.equal(link.url, `https://smith.langchain.com${path}`);
});

test('a streamed private lookup waits until the next evaluation finishes before assembly and parsing', async context => {
  const body = Promise.withResolvers<Uint8Array>();
  const link: { url?: string } = {};
  let id = '';
  const trace = createLangSmithTracer(settings, async request => {
    if (request.method === 'POST') return new Response();
    id = new URL(request.url).pathname.split('/').at(-1) ?? '';
    return new Response(
      new ReadableStream({
        async start(controller) {
          const bytes = await body.promise;
          controller.enqueue(bytes.subarray(0, 10));
          controller.enqueue(bytes.subarray(10));
          controller.close();
        },
      }),
    );
  });
  const done = () => 'COMPLETED';
  await trace(async () => undefined, done, link);
  await setImmediate();
  assert.ok(id);
  const path = `/o/${id}/projects/p/${id}/r/${id}`;
  const payload = JSON.stringify({ id, app_path: path });
  const concat = context.mock.method(Buffer, 'concat');
  const assembled = () => concat.mock.calls.some(call => call.result?.toString() === payload);
  const parse = context.mock.method(JSON, 'parse');
  const parsed = () => parse.mock.calls.some(call => call.arguments[0] === payload);
  await createLangSmithTracer({})(async () => {
    body.resolve(new TextEncoder().encode(payload));
    await setImmediate();
    assert.equal(assembled(), false);
    assert.equal(parsed(), false);
    assert.equal(link.url, undefined);
  }, done);
  await setImmediate();
  assert.equal(parsed(), true);
  assert.equal(link.url, `https://smith.langchain.com${path}`);
});

test('omitted and disabled service tracing isolate graph usage and restore the caller on success and rejection', async context => {
  const { assembly, files } = await composeControlledConsole();
  context.after(() => rm(files, { recursive: true, force: true }));
  const done = () => 'COMPLETED';
  const call = (inputTokens: number) => traceAgentCall('coder', async () => ({ outcome: 'observed', observedUsage: { inputTokens } }));
  for (const configuration of [{}, { trace: createLangSmithTracer({}) }]) {
    for (const reject of [false, true]) {
      const outer = collector();
      const service = createEvaluationService({
        ...assembly,
        ...configuration,
        graph: {
          portsFor: () => ({}),
          run: () =>
            traceAgentStep(
              'Investigate',
              async () => {
                await call(12);
                if (reject) throw new Error('graph failed');
                return { outcome: 'COMPLETED', state: null };
              },
              done,
            ),
        },
      });
      await outer.trace(
        () =>
          traceAgentStep(
            'Repair',
            async () => {
              const result = service.startExperiment({ profileId: assembly.profile.profileId, idempotencyKey: 'start-key', source: { kind: 'catalog', caseIds: ['C01'] } });
              if (reject) await assert.rejects(result, /graph failed/);
              else assert.ok((await result).ok);
              await call(1);
            },
            done,
          ),
        done,
      );
      await setImmediate();
      const runs = await outer.runs();
      assert.deepEqual(
        runs.map(run => run.name),
        ['coder', 'Repair', 'evaluation'],
      );
      assert.deepEqual(runs[0]?.outputs, { outcome: 'success', inputTokens: 1 });
    }
  }
});

test('standalone tracing isolates nested usage and restores the enclosing step after success and failure', async () => {
  const capture = (project: string, bodies: Promise<string>[]) =>
    createLangSmithTracer({ ...settings, EVALUATION_LANGSMITH_PROJECT: project }, async request => {
      bodies.push(request.text());
      return new Response();
    });
  const outerBodies: Promise<string>[] = [];
  const innerBodies: Promise<string>[] = [];
  const outer = capture('outer', outerBodies);
  const inner = capture('inner', innerBodies);
  const done = () => 'COMPLETED';
  const call = (inputTokens: number) => traceAgentCall('coder', async () => ({ outcome: 'observed', observedUsage: { inputTokens } }));
  await outer(
    () =>
      traceAgentStep(
        'Investigate',
        async () => {
          await inner(() => call(12));
          await call(1);
          await assert.rejects(
            inner(async () => {
              await call(13);
              throw new Error('failed');
            }),
            /failed/,
          );
          await call(2);
        },
        done,
      ),
    done,
  );
  await setImmediate();
  assert.deepEqual(
    (await Promise.all(innerBodies)).map(body => parseMetadata(body).name),
    ['evaluation', 'evaluation'],
  );
  const runs = (await Promise.all(outerBodies)).map(parseRun);
  assert.deepEqual(
    runs.map(run => run.name),
    ['coder', 'coder', 'Investigate', 'evaluation'],
  );
  assert.deepEqual(
    runs.slice(0, 2).map(run => run.outputs),
    [1, 2].map(inputTokens => ({ outcome: 'success', inputTokens })),
  );
});

test('only explicit valid host settings enable export alongside local telemetry', async () => {
  const ambient = {
    LANGSMITH_TRACING: 'true',
    LANGCHAIN_TRACING_V2: 'true',
    LANGSMITH_API_KEY: 'ambient',
    LANGSMITH_PROJECT: 'ambient',
  };
  const local = new SanitizedTelemetry();
  let requests = 0;
  const configurations = [
    {},
    ambient,
    ...[undefined, 'false', 'TRUE'].map(value => ({ ...settings, EVALUATION_LANGSMITH_TRACING: value })),
    ...[undefined, '  ', 'key\ninvalid'].map(value => ({ ...settings, EVALUATION_LANGSMITH_API_KEY: value })),
    ...[undefined, '', 'a/b', 'x'.repeat(65), 'a ', 'é'].map(value => ({ ...settings, EVALUATION_LANGSMITH_PROJECT: value })),
  ];
  for (const [index, config] of configurations.entries()) {
    const trace = createLangSmithTracer(config, async () => {
      requests++;
      return new Response();
    });
    await trace(() =>
      local.emitActivity({
        eventId: `evt-${index}`,
        taskId: 'task-001',
        runId: 'run-001',
        timestamp: new Date().toISOString(),
        node: 'Investigate',
        actionType: 'run_tests',
        outcome: 'pass',
        durationMs: 1,
        evidenceRefs: [],
      }),
    );
  }
  assert.equal(local.getEvents().length, configurations.length);
  assert.equal(requests, 0);
});

test('captured runs reject malformed metadata before scenario assertions', () => {
  for (const body of ['null', '{}', '{"id":1}', '{"outputs":{"outcome":[]}}']) assert.throws(() => parseRun(body));
});

test('a completed run sends only generated metadata to the fixed collector', async () => {
  const requests: Request[] = [];
  const environment = { ...process.env };
  const trace = createLangSmithTracer(settings, async request => {
    requests.push(request);
    return new Response();
  });
  const result = {
    prompt: 'private',
    toJSON() {
      throw new Error('must not serialize');
    },
  };
  const before = Date.now();
  assert.equal(await trace(async () => result), result);
  const after = Date.now();
  assert.deepEqual({ ...process.env }, environment);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.url, 'https://api.smith.langchain.com/runs');
  assert.equal(request.method, 'POST');
  assert.equal(request.redirect, 'error');
  assert.deepEqual(Object.fromEntries(request.headers), {
    'content-type': 'application/json',
    'x-api-key': 'fake-key',
  });
  const body = await request.text();
  assert.ok(!body.includes('fake-key'));
  const run = parseMetadata(body);
  assert.throws(() => parseRun(body), /hierarchy/);
  assert.match(run.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const start = Date.parse(run.start_time);
  const end = Date.parse(run.end_time);
  assert.ok(before <= start && start <= end && end <= after);
  assert.deepEqual(run, {
    id: run.id,
    name: 'evaluation',
    run_type: 'chain',
    session_name: 'Repair_01-test',
    start_time: new Date(start).toISOString(),
    end_time: new Date(end).toISOString(),
    inputs: {},
    outputs: { outcome: 'success' },
  });
});

test('a collector rejection does not replace the operation result or escape unhandled', async () => {
  let attempts = 0;
  const trace = createLangSmithTracer(settings, async () => {
    attempts++;
    throw new Error('collector rejected');
  });
  const result = { accepted: true };
  assert.equal(await trace(async () => result), result);
  await setImmediate();
  assert.equal(attempts, 1);
});

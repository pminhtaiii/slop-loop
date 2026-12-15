import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitterAsyncResource } from 'node:events';
import test from 'node:test';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { createLangSmithTracer, traceAgentCall, traceAgentStep } from '../../src/runtime/langsmith-tracing.ts';
import { prepareControlledUC03Host } from '../../src/runtime/uc03-host-bootstrap.ts';
import { createCoderAgent, createCoderAgentV02 } from '../../src/uc03/agent.ts';
import { runControlledUC03GraphV02 } from '../../src/uc03/graph-v02.ts';
import { controlledGeneratedPlanFixture } from './support/uc03/controlled-host-journey.ts';
import { FakeRepositoryPort } from './support/uc03/fake-repository.ts';
import { createFixtureBugTask, createFixtureProviderRequest, createFixtureTaskState } from './support/uc03/port-fixtures.ts';

import { collector } from './support/langsmith-runs.ts';

test('controlled generation nests each model turn and actual inspection under Investigate only', async () => {
  const { trace, runs } = collector();
  const fixture = await controlledGeneratedPlanFixture();
  const host = prepareControlledUC03Host(fixture.host.inputs);
  assert.equal(host.status, 'controlled-ready');
  const result = await trace(
    () => runControlledUC03GraphV02(fixture.task, host.ports, host.config),
    value => value.outcome,
  );
  assert.equal(result.outcome, 'pending-approval');
  assert.deepEqual(fixture.modelCalls, ['coder:propose-plan', 'coder:propose-plan']);
  assert.equal(fixture.coderAdmissionEvidence[1]?.[0]?.path, 'src/calculator.py');
  const all = await runs();
  const step = all.find(run => run.name === 'Investigate');
  assert.ok(step);
  const children = all.filter(run => run.run_type !== 'chain');
  assert.deepEqual(
    children.map(run => [run.name, run.run_type]),
    [
      ['run-command', 'tool'],
      ['run-command', 'tool'],
      ['coder', 'llm'],
      ['read-file', 'tool'],
      ['coder', 'llm'],
    ],
  );
  assert.equal(new Set(all.map(run => run.id)).size, all.length);
  const model = { outcome: 'success', inputTokens: 1, outputTokens: 1, billableTokens: 2 };
  assert.deepEqual(
    children.map(child => child.outputs),
    [{ outcome: 'failure' }, { outcome: 'success' }, model, { outcome: 'success' }, model],
  );
  let previous = step.dotted_order;
  for (const child of children) {
    assert.equal(child.parent_run_id, step.id);
    assert.equal(child.trace_id, step.trace_id);
    assert.ok(child.dotted_order.startsWith(`${step.dotted_order}.`) && child.dotted_order > previous);
    assert.ok(step.start_time <= child.start_time && child.start_time <= child.end_time && child.end_time <= step.end_time);
    previous = child.dotted_order;
  }
});

test('collector dispatch, delayed cancellation and timeout aborts cannot spend the inspection budget', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  async function inspect(enabled: boolean, timeout: boolean) {
    let clock = 0;
    let inspections = 0;
    const earlier = Promise.withResolvers<Response>();
    const requests: Request[] = [];
    const trace = createLangSmithTracer({ EVALUATION_LANGSMITH_TRACING: String(enabled), EVALUATION_LANGSMITH_API_KEY: 'fake', EVALUATION_LANGSMITH_PROJECT: 'controlled' }, async request => {
      if (!requests.length) {
        requests.push(request);
        request.signal.addEventListener('abort', () => {
          clock += 100;
          earlier.reject(request.signal.reason);
        });
        return earlier.promise;
      }
      clock += 100;
      return new Response();
    });
    await trace(
      async () => undefined,
      () => 'COMPLETED',
    );
    await setImmediate();
    assert.equal(requests.length, Number(enabled));
    const other = Promise.withResolvers<undefined>();
    const concurrent = trace(
      () => other.promise,
      () => 'COMPLETED',
    );
    const repository = new FakeRepositoryPort();
    repository.listDir = async () => {
      inspections++;
      await setImmediate();
      return [];
    };
    const agent = createCoderAgent({
      repository,
      now: () => clock,
      cleanupNow: () => clock,
      budget: { maxModelCalls: 2, maxActiveMs: 10, maxRepairs: 1, maxReplans: 1 },
      async propose() {
        if (timeout) {
          clock += 2;
          context.mock.timers.tick(1999);
          assert.equal(requests[0]?.signal.aborted, enabled ? false : undefined);
          context.mock.timers.tick(1);
          assert.equal(requests[0]?.signal.aborted, enabled ? true : undefined);
          clock += 3;
        } else
          earlier.resolve(
            new Response(
              new ReadableStream({
                cancel() {
                  clock += 100;
                },
              }),
            ),
          );
        other.resolve(undefined);
        await concurrent;
        await setImmediate();
        const content = JSON.stringify({ kind: 'inspect', operation: 'list_dir', proposalId: 'inspect', args: { path: 'src' } });
        return { outcome: 'observed', result: { proposal: { proposalId: 'inspect', content }, observedUsage: { inputTokens: 1, outputTokens: 1, costUsd: 0 } } };
      },
    });
    const turn = () => agent.turn(createFixtureBugTask(), createFixtureTaskState({ node: 'Investigate' }), [], createFixtureProviderRequest());
    const result = await trace(
      () => traceAgentStep('Investigate', turn, () => 'COMPLETED'),
      () => 'COMPLETED',
    );
    await setImmediate();
    assert.equal(inspections, 1);
    assert.equal(clock, (enabled ? 600 : 0) + (timeout ? 5 : 0));
    return result;
  }
  for (const timeout of [false, true]) assert.deepEqual(await inspect(false, timeout), await inspect(true, timeout));
});

test('a failed inspection and its retry produce separate spans; exhausted budget produces none', async () => {
  const { trace, runs } = collector();
  const repository = new FakeRepositoryPort();
  const calls: string[] = [];
  const entries = ['canary'];
  repository.listDir = async () => {
    calls.push('list-dir');
    if (calls.length === 2) throw new Error('canary');
    return entries;
  };
  const agent = createCoderAgent({
    repository,
    budget: { maxModelCalls: 2, maxActiveMs: 60000, maxRepairs: 1, maxReplans: 1 },
    async propose() {
      calls.push('coder');
      const content = JSON.stringify({ kind: 'inspect', operation: 'list_dir', proposalId: 'canary', args: { path: 'src' } });
      return { outcome: 'observed', result: { proposal: { proposalId: 'canary', content }, observedUsage: { inputTokens: 4, outputTokens: 2, costUsd: 0 } } };
    },
  });
  const turn = () => agent.turn(createFixtureBugTask(), createFixtureTaskState({ node: 'Investigate' }), [], createFixtureProviderRequest());
  await trace(
    () =>
      traceAgentStep(
        'Investigate',
        async () => {
          const first = await turn();
          assert.ok(first.outcome === 'invalid' && first.reason === 'TOOL_ERROR');
          const retry = await turn();
          assert.ok(retry.outcome === 'proposal' && retry.tool?.kind === 'list-dir');
          assert.equal(retry.tool.entries, entries);
          const refused = await turn();
          assert.ok(refused.outcome === 'invalid' && refused.reason === 'MODEL_CALL_BUDGET_EXHAUSTED');
        },
        () => 'COMPLETED',
      ),
    () => 'COMPLETED',
  );
  const all = await runs();
  const children = all.filter(run => run.run_type !== 'chain');
  assert.deepEqual(calls, ['coder', 'list-dir', 'coder', 'list-dir']);
  assert.deepEqual(
    children.map(child => child.name),
    calls,
  );
  assert.equal(new Set(children.map(child => child.id)).size, 4);
  const model = { outcome: 'success', inputTokens: 4, outputTokens: 2 };
  assert.deepEqual(
    children.map(child => child.outputs),
    [model, { outcome: 'failure' }, model, { outcome: 'success' }],
  );
});

test('timed calls preserve errors and values while exporting only safe observed counts and outcomes', async () => {
  const { trace, runs } = collector();
  const error = new Error('canary');
  const responses = [
    { outcome: 'observed', observedUsage: { inputTokens: 0, outputTokens: 8, billableTokens: 10, costUsd: 3 }, result: 'canary' },
    { outcome: 'observed', observedUsage: { inputTokens: -1, outputTokens: 1.2, billableTokens: Number.MAX_SAFE_INTEGER + 1 } },
    { outcome: 'observed', observedUsage: { inputTokens: '4', outputTokens: 7, billableTokens: Infinity } },
    { outcome: 'observed' },
    { outcome: 'uncertain', reason: 'canary' },
  ];
  await trace(
    async () => {
      await traceAgentStep(
        'Repair',
        async () => {
          for (const name of ['coder', 'read-file'] as const) {
            await assert.rejects(
              traceAgentCall(name, async () => {
                await setTimeout(5);
                throw error;
              }),
              thrown => thrown === error,
            );
          }
          for (const response of responses) assert.equal(await traceAgentCall('coder', async () => response), response);
          const failed = { outcome: 'fail', outputExcerpt: 'canary' };
          assert.equal(await traceAgentCall('run-check', async () => failed), failed);
        },
        () => 'COMPLETED',
      );
      await traceAgentCall('coder', async () => responses[0]);
    },
    () => 'COMPLETED',
  );
  const all = await runs();
  const calls = all.filter(run => run.run_type !== 'chain');
  assert.ok(calls.slice(0, 2).every(run => run.start_time < run.end_time));
  assert.equal(new Set(calls.map(run => run.id)).size, 8);
  assert.deepEqual(
    calls.map(run => run.outputs),
    [
      { outcome: 'failure' },
      { outcome: 'failure' },
      { outcome: 'success', inputTokens: 0, outputTokens: 8, billableTokens: 10 },
      { outcome: 'success' },
      { outcome: 'success', outputTokens: 7 },
      { outcome: 'success' },
      { outcome: 'failure' },
      { outcome: 'failure' },
    ],
  );
});

test('deferred export cleanup preserves both coder clocks and the next turn across contexts', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = await controlledGeneratedPlanFixture();
  const host = prepareControlledUC03Host(fixture.host.inputs);
  assert.equal(host.status, 'controlled-ready');
  const input = { task: fixture.task, state: createFixtureTaskState({ node: 'Investigate' }), purpose: 'propose-plan' as const, evidence: [] };
  const admission = await host.config.coderAdmission?.(input);
  assert.ok(admission);
  const admitted = { ...input, admission };
  async function run(enabled: boolean, modern: boolean, phase: 'proposal' | 'dispatch' | 'settlement' | 'early-settlement' | 'reuse', queued = false) {
    const scope = new AsyncLocalStorage<number>();
    const pool = new EventEmitterAsyncResource({ name: 'shared-pool' });
    const cancel = Promise.withResolvers<undefined>();
    const cleanupDone = Promise.withResolvers<undefined>();
    const earlySettlement = phase === 'early-settlement';
    if (queued) void cancel.promise.then(() => pool.emit('cancel'));
    let reusablePool: EventEmitterAsyncResource | undefined;
    const getReusablePool = () => (reusablePool ??= new EventEmitterAsyncResource({ name: 'reusable-pool' }));
    const settlement = Promise.withResolvers<Response>();
    let reads = 0;
    let clock = 0;
    let inspections = 0;
    let signal: AbortSignal | undefined;
    let requestFinalized = false;
    let cleanupStartedAfterFinalization = false;
    const modelWork = Promise.withResolvers<undefined>();
    void modelWork.promise.then(() => {
      clock += 3;
    });
    const trace = createLangSmithTracer({ EVALUATION_LANGSMITH_TRACING: String(enabled), EVALUATION_LANGSMITH_API_KEY: 'fake', EVALUATION_LANGSMITH_PROJECT: 'controlled' }, request => {
      signal = request.signal;
      if (phase === 'settlement') return settlement.promise;
      if (phase === 'reuse') {
        getReusablePool();
        return Promise.resolve(new Response());
      }
      return new Promise<Response>((_, reject) => {
        request.signal.addEventListener('abort', () => {
          if (queued) cancel.resolve(undefined);
          else pool.emit('cancel');
          if (earlySettlement) reject(request.signal.reason);
        });
        pool.once('cancel', async () => {
          if (earlySettlement) {
            await setImmediate();
            cleanupStartedAfterFinalization = requestFinalized;
          }
          clock += 20;
          if (earlySettlement) await setImmediate();
          else await Promise.resolve();
          clock += 40;
          if (earlySettlement) {
            modelWork.resolve(undefined);
            cleanupDone.resolve(undefined);
          } else reject(request.signal.reason);
        });
      }).finally(async () => {
        await Promise.resolve();
        const close = new EventEmitterAsyncResource({ name: 'transport-close' });
        const nested = phase === 'proposal' ? 40 : 5;
        close.once('close', () => {
          clock += nested;
        });
        clock += 40 - nested;
        close.emit('close');
        close.emitDestroy();
        requestFinalized = true;
      });
    });
    await trace(async () => undefined);
    await setImmediate();
    let pending = true;
    async function expire() {
      if (!pending) return;
      pending = false;
      clock += 2;
      scope.exit(() => {
        context.mock.timers.tick(1999);
        assert.equal(signal?.aborted, enabled ? false : undefined);
        context.mock.timers.tick(1);
        assert.equal(signal?.aborted, enabled ? true : undefined);
      });
      if (earlySettlement && enabled) await cleanupDone.promise;
      else {
        modelWork.resolve(undefined);
        await setImmediate();
      }
    }
    const repository = new FakeRepositoryPort();
    repository.listDir = async () => {
      inspections++;
      if (phase === 'dispatch') await expire();
      return [];
    };
    const options = {
      repository,
      now: phase === 'settlement' ? () => reads++ : () => clock,
      cleanupNow:
        phase === 'settlement'
          ? undefined
          : () => {
              assert.equal(scope.getStore(), 1);
              return clock;
            },
      budget: { maxModelCalls: 2, maxActiveMs: earlySettlement ? 8 : 10, maxRepairs: 1, maxReplans: 1 },
    };
    async function propose() {
      if (phase === 'proposal' || earlySettlement) await expire();
      if (phase === 'reuse') {
        const shared = getReusablePool();
        shared.once('model-work', () => {
          clock += 10;
        });
        shared.emit('model-work');
      }
      if (phase === 'settlement') {
        settlement.resolve(new Response());
        await setImmediate();
      }
      const content = JSON.stringify({ kind: 'inspect', operation: 'list_dir', proposalId: 'inspect', args: { path: 'src' } });
      return { outcome: 'observed' as const, result: { proposal: { proposalId: 'inspect', content }, observedUsage: { inputTokens: 1, outputTokens: 1, costUsd: 0 } } };
    }
    const legacy = createCoderAgent({ ...options, propose });
    const current = createCoderAgentV02({ ...options, model: { provenance: 'mock', propose } });
    const turn = () => (modern ? current.turn(admitted) : legacy.turn(input.task, input.state, [], createFixtureProviderRequest()));
    const results = await scope.run(1, async () => [await turn(), await turn()]);
    pool.emitDestroy();
    reusablePool?.emitDestroy();
    if (earlySettlement && enabled) assert.equal(cleanupStartedAfterFinalization, true);
    if (phase === 'reuse') {
      assert.equal(results[0]?.counters.activeMs, 10);
      assert.ok(results[0]?.outcome === 'invalid' && results[0].reason === 'ACTIVE_TIME_BUDGET_EXHAUSTED');
      assert.equal(inspections, 0);
      return results;
    }
    if (phase === 'settlement') {
      assert.equal(reads, 8);
      assert.equal(results[1]?.counters.activeMs, 4);
      assert.equal(inspections, 2);
      return results;
    }
    assert.equal(results[0]?.outcome, 'proposal');
    assert.equal(results[1]?.counters.activeMs, 5);
    assert.equal(inspections, 2);
    assert.equal(clock, enabled ? 105 : 5);
    return results;
  }
  for (const modern of [false, true]) for (const phase of ['proposal', 'dispatch', 'settlement'] as const) assert.deepEqual(await run(true, modern, phase), await run(false, modern, phase));
  for (const modern of [false, true]) {
    const coder = modern ? 'V02' : 'legacy';
    for (const phase of ['proposal', 'dispatch'] as const) {
      await context.test(`${coder} preserves the inspection budget during queued ${phase} cancellation`, async () => {
        assert.deepEqual(await run(true, modern, phase, true), await run(false, modern, phase, true));
      });
    }
    await context.test(`${coder} excludes queued cleanup after immediate request rejection and charges the waiting model`, async () => {
      assert.deepEqual(await run(true, modern, 'early-settlement', true), await run(false, modern, 'early-settlement', true));
    });
    await context.test(`${coder} charges shared pool work after export settles`, async () => {
      assert.deepEqual(await run(true, modern, 'reuse'), await run(false, modern, 'reuse'));
    });
  }
});

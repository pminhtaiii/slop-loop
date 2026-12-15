import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createLangSmithTracer } from '../../src/runtime/langsmith-tracing.ts';

const workerUrl = new URL(import.meta.url.endsWith('.ts') ? './support/langsmith-worker.ts' : './support/langsmith-worker.js', import.meta.url);
const settings = { EVALUATION_LANGSMITH_TRACING: 'true', EVALUATION_LANGSMITH_API_KEY: 'fake', EVALUATION_LANGSMITH_PROJECT: 'controlled' };

// Allow each request its full two-second deadline, plus host scheduling slack.
async function waitForExport(ready: () => boolean, requests: number) {
  const until = performance.now() + requests * 2000 + 500;
  while (!ready() && performance.now() < until) await wait(10);
}

test('a real worker exports sanitized metadata and resolves the private root without inherited secrets', async () => {
  const accepted: string[] = [];
  const trace = createLangSmithTracer(settings, {
    workerUrl,
    onAccepted: run => {
      accepted.push(run.id);
    },
  });
  const link: { url?: string } = {};
  const value = { canary: 'protected' };
  assert.equal(
    await trace(
      async () => value,
      () => 'COMPLETED',
      link,
    ),
    value,
  );
  await waitForExport(() => !!link.url, 2);
  assert.equal(accepted.length, 1);
  assert.ok(link.url?.endsWith(`/r/${accepted[0]}`));
});

import { EventEmitterAsyncResource, once } from 'node:events';
import { createCoderAgent, createCoderAgentV02 } from '../../src/uc03/agent.ts';
import { FakeRepositoryPort } from './support/uc03/fake-repository.ts';
import { createFixtureProviderRequest, createFixtureTaskState } from './support/uc03/port-fixtures.ts';
import { controlledGeneratedPlanFixture } from './support/uc03/controlled-host-journey.ts';
import { prepareControlledUC03Host } from '../../src/runtime/uc03-host-bootstrap.ts';

for (const modern of [false, true])
  test(`relayed worker cleanup preserves both turns and clock reads (${modern ? 'V02' : 'legacy'})`, async () => {
    const fixture = await controlledGeneratedPlanFixture();
    const host = prepareControlledUC03Host(fixture.host.inputs);
    assert.equal(host.status, 'controlled-ready');
    const input = { task: fixture.task, state: createFixtureTaskState({ node: 'Investigate' }), purpose: 'propose-plan' as const, evidence: [] };
    const admission = await host.config.coderAdmission?.(input);
    assert.ok(admission);
    const approvedAdmission = admission;
    async function run(enabled: boolean, genuine: boolean, stateful = false) {
      let clock = 0,
        reads = 0,
        inspections = 0;
      let pool: EventEmitterAsyncResource | undefined;
      const getPool = () => (pool ??= new EventEmitterAsyncResource({ name: 'model-pool' }));
      const trace = createLangSmithTracer(
        { ...settings, EVALUATION_LANGSMITH_TRACING: String(enabled), EVALUATION_LANGSMITH_API_KEY: genuine ? 'fake' : 'relay' },
        {
          workerUrl,
          onAccepted: () => {
            if (genuine) getPool();
          },
        },
      );
      if (enabled && genuine) {
        // Startup can consume the first export's deadline. Establish readiness
        // independently before submitting the model-pool setup operation.
        const ready = Promise.withResolvers<unknown>();
        process.once('worker', worker => {
          void once(worker, 'message', { signal: AbortSignal.timeout(30000) }).then(([message]) => ready.resolve(message), ready.reject);
        });
        await trace(async () => undefined);
        assert.equal(await ready.promise, 'ready');
      }
      await trace(async () => undefined);
      const repository = new FakeRepositoryPort();
      repository.listDir = async () => {
        inspections++;
        return [];
      };
      if (enabled && genuine) {
        await waitForExport(() => !!pool, 1);
        assert.ok(pool, 'model pool initialized by a settled export');
      }
      const options = {
        repository,
        now: () => {
          reads++;
          return stateful ? reads - 1 : clock;
        },
        cleanupNow: () => {
          throw new Error('deprecated clock must not be sampled');
        },
        budget: { maxModelCalls: 2, maxActiveMs: 8, maxRepairs: 1, maxReplans: 1 },
      };
      let first = true;
      let models = 0;
      async function propose() {
        models++;
        if (first && !genuine) {
          first = false;
          await wait(2100);
        }
        getPool().once('model', () => {
          clock += genuine ? 10 : models === 1 ? 5 : 0;
        });
        getPool().emit('model');
        const content = JSON.stringify({ kind: 'inspect', operation: 'list_dir', proposalId: 'inspect', args: { path: 'src' } });
        return { outcome: 'observed' as const, result: { proposal: { proposalId: 'inspect', content }, observedUsage: { inputTokens: 1, outputTokens: 1, costUsd: 0 } } };
      }
      const legacy = createCoderAgent({ ...options, propose });
      const current = createCoderAgentV02({ ...options, model: { provenance: 'mock', propose } });
      const turn = () => (modern ? current.turn({ ...input, admission: approvedAdmission }) : legacy.turn(input.task, input.state, [], createFixtureProviderRequest()));
      const results = [await turn(), await turn()];
      pool?.emitDestroy();
      if (enabled) {
        const link: { url?: string } = {};
        await trace(
          async () => undefined,
          () => 'COMPLETED',
          link,
        );
        await waitForExport(() => !!link.url, 2);
        assert.ok(link.url, 'the same worker completes relayed cleanup and later healthy private lookup');
      }
      if (genuine) {
        assert.equal(results[0]?.outcome, 'invalid');
        assert.equal(results[0]?.counters.activeMs, 10);
        assert.equal(inspections, 0);
      } else if (stateful) {
        assert.equal(reads, 8);
        assert.equal(inspections, 2);
        assert.equal(results[1]?.counters.activeMs, 4);
      } else {
        // Only the first turn does 5ms of genuine work; collector cleanup cannot change either receipt.
        assert.equal(results[0]?.outcome, 'proposal');
        assert.equal(results[0]?.counters.activeMs, 5);
        assert.equal(results[1]?.outcome, 'proposal');
        assert.equal(results[1]?.counters.activeMs, 5);
        assert.equal(inspections, 2);
      }
      return results;
    }
    for (const [genuine, stateful] of [
      [false, false],
      [true, false],
      [false, true],
    ] as const)
      assert.deepEqual(await run(true, genuine, stateful), await run(false, genuine, stateful));
  });

import { createWorkerExporter } from '../../src/runtime/langsmith-export.ts';
import { spawnSync } from 'node:child_process';

// These use real worker handoffs; no timers or transport callbacks are mocked on the host.
test('worker admission counts the queue, drops overflow, expires and recovers without retries or late acceptance', async () => {
  for (const mode of ['hang', 'late']) {
    const request = createWorkerExporter(mode, { workerUrl });
    assert.equal(await request({ name: 'expired' }), false);
    assert.equal(await request({ name: 'ready' }), true);
    const pending = Array.from({ length: 64 }, () => request({ name: 'evaluation' }));
    assert.equal(await request({ name: 'overflow' }), false);
    const results = await Promise.all(pending);
    assert.deepEqual(
      results,
      Array.from({ length: 64 }, () => true),
    );
    assert.equal(await request({ name: 'healthy' }), true);
  }
});

test('worker transport rejection and worker exit preserve workflow values and thrown identity', async () => {
  for (const mode of ['failure', 'crash']) {
    const trace = createLangSmithTracer({ ...settings, EVALUATION_LANGSMITH_API_KEY: mode }, { workerUrl });
    const value = { protected: true };
    const error = new Error('protected');
    assert.equal(await trace(async () => value), value);
    await assert.rejects(
      trace(async () => {
        throw error;
      }),
      caught => caught === error,
    );
    await wait(300);
  }
  const healthy = createWorkerExporter('fake', { workerUrl });
  assert.equal(await healthy({ name: 'evaluation' }), true);
});

test('an outstanding worker cannot keep process shutdown waiting', () => {
  const moduleUrl = new URL(import.meta.url.endsWith('.ts') ? '../../src/runtime/langsmith-tracing.ts' : '../../src/runtime/langsmith-tracing.js', import.meta.url);
  // Measure shutdown after imports and submission. The watchdog itself must not keep the child alive.
  const script = `
    const { createLangSmithTracer } = await import(${JSON.stringify(moduleUrl.href)});
    const trace = createLangSmithTracer(${JSON.stringify({ ...settings, EVALUATION_LANGSMITH_API_KEY: 'hang' })}, { workerUrl: new URL(${JSON.stringify(workerUrl.href)}) });
    await trace(async () => 1);
    setTimeout(() => process.exit(1), 3000).unref();
    process.stdout.write('submitted');
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { encoding: 'utf8', timeout: 30000, env: {} });
  assert.equal(child.status, 0, child.stderr || child.error?.message);
  assert.equal(child.stdout, 'submitted');
  assert.equal(child.stderr, '');
});

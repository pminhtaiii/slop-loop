import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';
import { setImmediate } from 'node:timers/promises';

let unexpected = 0;
function deny(): never {
  unexpected++;
  throw new Error('Unexpected outbound traffic');
}
globalThis.fetch = deny;
http.request = http.get = https.request = https.get = deny;
net.Socket.prototype.connect = net.connect = net.createConnection = tls.connect = deny;
syncBuiltinESMExports();
process.on('exit', () => assert.equal(unexpected, 0));

const { composeControlledConsole } = await import('./uc03/controlled-console-journey.ts');
const { createEvaluationService } = await import('../../../src/runtime/evaluation-service.ts');
const { createUC03EvaluationGraph } = await import('../../../src/runtime/evaluation-graph.ts');
const { createLangSmithTracer, traceAgentStep } = await import('../../../src/runtime/langsmith-tracing.ts');
const enabled = process.argv[2] === 'enabled';
const requests: Request[] = [];
const pending: Promise<Response>[] = [];
const trace = createLangSmithTracer(process.env, request => {
  requests.push(request);
  const response = setImmediate().then(() => new Response());
  pending.push(response);
  return response;
});
const files: string[] = [];
const overlap = Promise.withResolvers<undefined>();
let arrivals = 0;
const rejection = new Error('canary');

async function experiment(id: string) {
  const composed = await composeControlledConsole();
  files.push(composed.files);
  const { assembly, readiness, fixture } = composed;
  const graph = createUC03EvaluationGraph({ catalogRoutes: assembly.routesFor(readiness, assembly.catalog) });
  let executions = 0;
  const service = createEvaluationService({
    ...assembly,
    trace,
    ids: () => id,
    graph: {
      ...graph,
      async run(input) {
        executions++;
        if (input.direction || id === 'exp-canary-two') {
          if (++arrivals === 2) overlap.resolve(undefined);
          await overlap.promise;
        }
        return graph.run(input);
      },
    },
  });
  const start = { profileId: assembly.profile.profileId, idempotencyKey: 'start-key', source: { kind: 'catalog', caseIds: ['C01'] } };
  const effects = () => ({
    executions,
    approvals: composed.approvalEffects.length,
    directions: composed.directions,
    calls: fixture.modelCalls.length,
    patches: fixture.route.repositoryPort.patches.length,
  });
  return {
    effects,
    async reject() {
      const failing = createEvaluationService({
        ...assembly,
        trace,
        graph: {
          ...graph,
          run: () =>
            traceAgentStep(
              'Investigate',
              async () => {
                throw rejection;
              },
              () => 'COMPLETED',
            ),
        },
      });
      await assert.rejects(failing.startExperiment(start), error => error === rejection);
      await traceAgentStep(
        'Repair',
        async () => 'COMPLETED',
        result => result,
      );
    },
    async start() {
      const result = await service.startExperiment(start);
      assert.ok(result.ok);
      assert.equal(result.value.experiment.status, 'waiting-approval');
      assert.deepEqual(await service.startExperiment(start), result);
      assert.equal(executions, 1);
    },
    async resume() {
      const state = await fixture.statePort.loadTask(fixture.task.taskId);
      assert.ok(state?.activeDecisionId);
      const approval = await assembly.approval.decide({ decisionId: state.activeDecisionId, choice: 'approve' });
      assert.ok(approval.ok);
      const direction = await service.issueDirection({ id, expectedTaskVersion: state.stateVersion, expectedControlVersion: 0, kind: 'resume', idempotencyKey: 'resume-key' });
      assert.ok(direction.ok && 'receiptRef' in direction.value.receipt);
      const input = { id, expectedVersion: direction.value.experiment.version, directionRef: direction.value.receipt.receiptRef, idempotencyKey: 'continue-key' };
      const result = await service.continueExperiment(input);
      assert.ok(result.ok);
      assert.equal(result.value.experiment.status, 'waiting-approval');
      assert.deepEqual(await service.continueExperiment(input), result);
      assert.equal(executions, 2);
    },
  };
}

interface Run {
  id: string;
  trace_id: string;
  parent_run_id?: string;
  dotted_order: string;
  name: string;
  run_type: string;
  start_time: string;
  end_time: string;
  outputs: { outcome: string };
}

async function inspect(request: Request): Promise<Run> {
  assert.equal(request.url, 'https://api.smith.langchain.com/runs');
  assert.equal(request.method, 'POST');
  assert.deepEqual(Object.fromEntries(request.headers), { 'content-type': 'application/json', 'x-api-key': 'controlled-fake' });
  const body = await request.text();
  assert.doesNotMatch(body, /canary|fake|calculator|pytest/);
  const run = JSON.parse(body) as Run;
  assert.match(run.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.ok(Date.parse(run.start_time) <= Date.parse(run.end_time));
  assert.deepEqual(run, {
    id: run.id,
    name: run.name,
    trace_id: run.trace_id,
    dotted_order: run.dotted_order,
    ...(run.parent_run_id ? { parent_run_id: run.parent_run_id } : {}),
    run_type: run.name === 'coder' ? 'llm' : ['read-file', 'run-command', 'apply-patch'].includes(run.name) ? 'tool' : 'chain',
    session_name: 'controlled',
    inputs: {},
    outputs: run.name === 'coder' ? { outcome: 'success', inputTokens: 1, outputTokens: 1, billableTokens: 2 } : { outcome: run.outputs.outcome },
    start_time: run.start_time,
    end_time: run.end_time,
  });
  return run;
}

try {
  const first = await experiment('exp-canary-one');
  const second = await experiment('exp-canary-two');
  await first.start();
  await first.reject();
  await Promise.all([first.resume(), second.start()]);
  await Promise.all(pending);
  await setImmediate();
  const runs = await Promise.all(requests.filter(request => request.method !== 'GET').map(inspect));
  assert.equal(new Set(runs.map(run => run.id)).size, runs.length);
  const roots = runs.filter(run => run.name === 'evaluation');
  assert.equal(roots.length, enabled ? 4 : 0);
  const lookups = requests.filter(request => request.method === 'GET');
  assert.deepEqual(lookups.map(request => request.url).sort(), roots.map(root => `https://api.smith.langchain.com/runs/${root.id}`).sort());
  for (const request of lookups) assert.deepEqual(Object.fromEntries(request.headers), { 'x-api-key': 'controlled-fake' });
  const paths = roots.map(root => {
    assert.equal(root.parent_run_id, undefined);
    assert.equal(root.id, root.trace_id);
    const children = runs.filter(run => run.parent_run_id === root.id);
    let previous = root.dotted_order;
    for (const child of children) {
      assert.equal(child.run_type, 'chain');
      assert.equal(child.trace_id, root.id);
      assert.ok(child.dotted_order.startsWith(`${root.dotted_order}.`) && child.dotted_order > previous);
      assert.ok(root.start_time <= child.start_time && child.end_time <= root.end_time);
      previous = child.dotted_order;
      const calls = runs.filter(run => run.parent_run_id === child.id);
      const expected =
        child.name === 'Investigate' && child.outputs.outcome === 'success' ? ['run-command', 'run-command', 'coder', 'read-file', 'coder'] : child.name === 'Patch' ? ['coder', 'apply-patch'] : [];
      assert.deepEqual(
        calls.map(call => call.name),
        expected,
      );
      let last = child.dotted_order;
      for (const call of calls) {
        assert.equal(call.trace_id, root.id);
        assert.equal(call.outputs.outcome, call.name === 'run-command' && call === calls[0] ? 'failure' : 'success');
        assert.ok(call.dotted_order.startsWith(`${child.dotted_order}.`) && call.dotted_order > last);
        assert.ok(child.start_time <= call.start_time && call.end_time <= child.end_time);
        last = call.dotted_order;
      }
    }
    assert.equal(children.at(-1)?.outputs.outcome, root.outputs.outcome);
    for (const child of children.slice(0, -1)) assert.equal(child.outputs.outcome, 'success');
    return `${root.outputs.outcome}:${children.map(child => child.name).join('/')}`;
  });
  for (const run of runs) {
    const parent = runs.find(candidate => candidate.id === run.parent_run_id);
    if (run.run_type === 'chain') assert.ok(roots.some(root => root.id === (run.parent_run_id ?? run.id)));
    else assert.ok(parent?.run_type === 'chain' && parent.parent_run_id === run.trace_id);
    const segment = run.dotted_order.split('.').at(-1);
    assert.equal(segment?.slice(0, 18), run.start_time.replace(/[-:.Z]/g, ''));
    assert.equal(segment?.slice(21), `Z${run.id}`);
  }
  assert.deepEqual(paths.sort(), enabled ? ['failure:Investigate', 'paused:Validate/AwaitPlan/Patch/Verify', 'paused:Validate/Investigate/AwaitPlan', 'paused:Validate/Investigate/AwaitPlan'] : []);
  process.stdout.write(JSON.stringify([first.effects(), second.effects()]));
} finally {
  for (const directory of files) await rm(directory, { recursive: true, force: true });
}

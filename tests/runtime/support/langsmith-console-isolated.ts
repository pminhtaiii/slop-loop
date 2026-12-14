import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { rm } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { PassThrough } from 'node:stream';
import { mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import tls from 'node:tls';
import vm from 'node:vm';

const forbidden = /canary|sentinel-fake|ambient-fake|EVALUATION_LANGSMITH_API_KEY/i;
let unexpected = 0;
let origin = '';
function deny(): never {
  unexpected++;
  throw new Error('Unexpected traffic');
}
const localFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (!origin || typeof input !== 'string' || new URL(input).origin !== origin) deny();
  const response = await localFetch(input, { ...init, redirect: 'error' });
  assert.doesNotMatch(await response.clone().text(), forbidden);
  return response;
};
http.request = http.get = https.request = https.get = tls.connect = deny;
const connect = net.Socket.prototype.connect;
mock.method(net.Socket.prototype, 'connect', function (this: net.Socket, ...args: unknown[]) {
  const options: unknown = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (!options || typeof options !== 'object' || !('host' in options) || !('port' in options) || options.host !== '127.0.0.1' || `http://127.0.0.1:${String(options.port)}` !== origin) deny();
  return Reflect.apply(connect, this, args);
});
const launches: unknown[][] = [];
mock.method(childProcess, 'spawn', (...args: unknown[]) => {
  launches.push(args);
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  queueMicrotask(() => child.emit('close', 0));
  return child;
});
syncBuiltinESMExports();
process.on('exit', () => assert.equal(unexpected, 0));

const { composeControlledConsole, createConsoleHttpClient, approveCurrentAndContinue } = await import('./uc03/controlled-console-journey.ts');
const { createEvaluationConsoleHost } = await import('../../../src/runtime/evaluation-console-host.ts');
const { createLangSmithTracer } = await import('../../../src/runtime/langsmith-tracing.ts');
const { runRepositoryHelper } = await import('../../../src/foundation/docker-repository-mirror.ts');
const { pinnedDockerSpawn } = await import('../../../src/foundation/docker-spawn.ts');
assert.equal(process.env.EVALUATION_LANGSMITH_API_KEY, 'sentinel-fake');
await runRepositoryHelper(pinnedDockerSpawn, ['run', '--rm', '--name=controlled', 'fixture'], { timeoutMs: 1000, maxOutputBytes: 128 }, () => undefined);
assert.equal(launches.length, 1);
assert.equal(launches[0]?.[0], 'docker');
assert.match(JSON.stringify(launches), /"env":\{/);
assert.doesNotMatch(JSON.stringify(launches), forbidden);

const path = '/o/11111111-1111-4111-8111-111111111111/projects/p/22222222-2222-4222-8222-222222222222/r/';
const api = 'https://api.smith.langchain.com/runs';
interface Run {
  id: string;
  name: string;
  trace_id: string;
  parent_run_id?: string;
  run_type: string;
  dotted_order: string;
  session_name: string;
}

function page(markup: string, id: string) {
  const script = markup.match(/<script>([\s\S]+)<\/script>/)?.[1];
  assert.ok(script);
  assert.match(markup, /<a id="private-trace" hidden[^>]*noreferrer/);
  const clicks = new Map<string, () => void>();
  const elements = Object.fromEntries(
    Array.from(
      markup.matchAll(/ id="([^"]+)"/g),
      ([, key]) =>
        [
          key,
          {
            value: id,
            hidden: true,
            href: '',
            removeAttribute(this: { href: string }) {
              this.href = '';
            },
            addEventListener(_type: string, fn: () => void) {
              clicks.set(String(key), fn);
            },
          },
        ] as const,
    ),
  );
  let pending: Promise<unknown> | undefined;
  vm.runInNewContext(script, {
    document: { body: { getAttribute: () => '' }, getElementById: (key: string) => elements[key] },
    fetch: (route: string) => {
      pending = fetch(origin + route).then(async response => {
        const body: unknown = await response.json();
        return { status: response.status, json: async () => body };
      });
      return pending;
    },
  });
  return async (expected: string | undefined) => {
    clicks.get('load-experiment')?.();
    await pending;
    await setImmediate();
    const link = elements['private-trace'];
    assert.equal(link?.hidden, !expected);
    assert.equal(link?.href, expected ?? '');
    assert.doesNotMatch(JSON.stringify(elements), forbidden);
  };
}

async function journey(mode: string) {
  const proposalId = 'model-canary';
  const composed = await composeControlledConsole({
    firstResponse: { proposalId, content: JSON.stringify({ kind: 'inspect', proposalId, operation: 'read_file', args: { path: 'src/calculator.py' } }) },
  });
  composed.fixture.route.repositoryPort.setCommandResult('pytest -q tests/test_calculator.py', { exitCode: 0, stdout: 'tool-canary', stderr: '' });
  const runs: Run[] = [];
  const requests: Request[] = [];
  const delayed = Promise.withResolvers<undefined>();
  const settings = {
    ...process.env,
    EVALUATION_LANGSMITH_TRACING: mode === 'off' ? 'false' : 'true',
    EVALUATION_LANGSMITH_PROJECT: mode === 'invalid' ? 'bad/project' : mode === 'missing' ? undefined : 'controlled',
  };
  const trace = createLangSmithTracer(settings, async request => {
    requests.push(request);
    if (request.method === 'GET') {
      const id = request.url.slice(api.length + 1);
      if (mode === 'late' && runs.filter(run => run.name === 'evaluation').length === 1) await delayed.promise;
      if (mode === 'resolution') throw new Error('collector-canary');
      const app_path = mode === 'foreign' ? `https://example.org${path}${id}` : mode === 'malformed' ? `${path}${id}?bad` : mode === 'mismatch' ? path + runs[0]?.id : path + id;
      return Response.json({ id, app_path });
    }
    const run = (await request.clone().json()) as Run;
    runs.push(run);
    const reject = mode === 'root' ? run.name === 'evaluation' : mode === 'child' && run.name === 'coder';
    return new Response(null, { status: reject ? 503 : 202 });
  });
  const started = await createEvaluationConsoleHost(composed.readiness, composed.configuration, () => composed.assembly, undefined, trace);
  try {
    assert.ok(started.ok);
    origin = `http://${started.host.address.host}:${started.host.address.port}`;
    const client = createConsoleHttpClient(origin);
    const result = await client.post('/api/experiments', { profileId: composed.profile.profileId, idempotencyKey: 'start-test', source: { kind: 'catalog', caseIds: ['C01'] } });
    assert.equal(result.status, 200);
    const { id, status } = result.body.result.experiment;
    assert.equal(status, 'waiting-approval');
    const refresh = page((await client.getText('/')).text, id);
    const enabled = !['off', 'missing', 'invalid'].includes(mode);
    const check = async (attempt: number) => {
      await setImmediate();
      const roots = runs.filter(run => run.name === 'evaluation');
      assert.equal(roots.length, enabled ? attempt : 0);
      const root = roots.at(-1);
      const expected = root && (mode === 'enabled' || mode === 'child' || (mode === 'late' && attempt === 2)) ? `https://smith.langchain.com${path}${root.id}` : undefined;
      const view = await client.get(`/api/experiments/${id}`);
      assert.equal(view.body.result.traceUrl, expected);
      await refresh(expected);
      if (!root) return;
      assert.equal(root.trace_id, root.id);
      const step = runs.find(run => run.parent_run_id === root.id && run.name === (attempt === 1 ? 'Investigate' : 'Patch'));
      assert.ok(step && step.trace_id === root.id && step.dotted_order.startsWith(root.dotted_order + '.'));
      const calls = runs.filter(run => run.parent_run_id === step.id);
      assert.deepEqual(
        calls.map(run => run.name),
        attempt === 1 ? ['run-command', 'run-command', 'coder', 'read-file', 'coder'] : ['coder', 'apply-patch'],
      );
      for (const call of calls) {
        assert.equal(call.run_type, call.name === 'coder' ? 'llm' : 'tool');
        assert.ok(call.trace_id === root.id && call.dotted_order.startsWith(step.dotted_order + '.'));
      }
    };
    await check(1);
    const resumed = await approveCurrentAndContinue(client, composed, id, 0, 'resume');
    assert.equal(resumed.experiment.traceUrl, undefined);
    await check(2);
    delayed.resolve(undefined);
    if (mode === 'late') await check(2);
    const roots = runs.filter(run => run.name === 'evaluation');
    assert.deepEqual(
      requests.filter(request => request.method === 'GET').map(request => request.url),
      mode === 'root' ? [] : roots.map(root => `${api}/${root.id}`),
    );
    assert.equal(requests.length, enabled ? (mode === 'root' ? 16 : 18) : 0);
    for (const request of requests) {
      assert.equal(request.redirect, 'error');
      assert.deepEqual(Object.fromEntries(request.headers), { 'x-api-key': 'sentinel-fake', ...(request.method === 'POST' && { 'content-type': 'application/json' }) });
      if (request.method === 'GET') continue;
      assert.equal(request.method, 'POST');
      assert.equal(request.url, api);
      const body = await request.text();
      assert.doesNotMatch(body, /canary|fake|calculator|pytest/i);
      assert.equal((JSON.parse(body) as Run).session_name, 'controlled');
    }
    return [
      status,
      resumed.experiment.status,
      resumed.experiment.version,
      composed.approvalEffects.length,
      composed.directions,
      composed.fixture.modelCalls,
      composed.fixture.route.repositoryPort.patches.length,
    ];
  } finally {
    delayed.resolve(undefined);
    if (started.ok) await started.host.close();
    origin = '';
    await rm(composed.files, { recursive: true, force: true });
  }
}

const baseline = await journey('off');
for (const mode of ['missing', 'invalid', 'enabled', 'child', 'root', 'resolution', 'late', 'malformed', 'foreign', 'mismatch']) assert.deepEqual(await journey(mode), baseline, mode);
assert.equal(launches.length, 1);

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { parseRun } from './support/langsmith-runs.ts';
import { fileURLToPath } from 'node:url';

test('controlled console refresh, resume, outages, ambient tracing and repository child isolation', () => {
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const script = fileURLToPath(new URL(`./support/langsmith-console-isolated.${extension}`, import.meta.url));
  const child = spawnSync(process.execPath, ['--experimental-strip-types', script], {
    encoding: 'utf8',
    env: {
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      PATH: process.env.PATH,
      LANGSMITH_TRACING: 'true',
      LANGCHAIN_TRACING: 'true',
      LANGCHAIN_TRACING_V2: 'true',
      LANGSMITH_API_KEY: 'ambient-fake',
      LANGCHAIN_API_KEY: 'ambient-fake',
      EVALUATION_LANGSMITH_TRACING: 'true',
      EVALUATION_LANGSMITH_API_KEY: 'sentinel-fake',
      EVALUATION_LANGSMITH_PROJECT: 'controlled',
    },
  });
  assert.equal(child.status, 0, child.stderr);
  assert.doesNotMatch(child.stdout + child.stderr, /canary|ambient-fake|sentinel-fake|EVALUATION_LANGSMITH_API_KEY/i);
});

test('synthetic CLI separates accepted sends from fresh-process retrieval, project and hierarchy', () => {
  const fakeApi = `
    const runs=JSON.parse(process.env.FIXTURES);
    const project='11111111-1111-4111-8111-111111111111';
    globalThis.fetch=async (input,init)=>{
      const request=new Request(input,init);
      if(request.redirect!=='error'||request.headers.get('x-api-key')!=='offline-fake'||!request.url.startsWith('https://api.smith.langchain.com/')) throw Error();
      const path=new URL(request.url).pathname;
      if(path==='/runs' && request.method==='POST') {
        process.stderr.write(JSON.stringify(await request.json())+'\\n');
        return new Response(null,{status:202});
      }
      if(request.method!=='GET') throw Error();
      if(path==='/sessions/'+project) return Response.json({id:project,name:process.env.PROJECT});
      const run=runs.find(candidate=>path==='/runs/'+candidate.id);
      return run?Response.json({...run,session_id:project}):new Response(null,{status:404});
    };
    const { runSynthetic } = await import('./scripts/eval/langsmith-synthetic.mjs');
    await runSynthetic(fetch);`;
  function invoke(args: string[], runs: unknown[] = [], project = 'controlled', key = 'offline-fake') {
    return spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '--eval', fakeApi, 'synthetic', ...args], {
      encoding: 'utf8',
      env: {
        SystemRoot: process.env.SystemRoot,
        FIXTURES: JSON.stringify(runs),
        PROJECT: project,
        EVALUATION_LANGSMITH_TRACING: 'true',
        EVALUATION_LANGSMITH_API_KEY: key,
        EVALUATION_LANGSMITH_PROJECT: 'controlled',
      },
    });
  }
  const sent = invoke(['send']);
  assert.equal(sent.status, 0, sent.stderr);
  const runs = sent.stderr.trim().split('\n').map(parseRun);
  assert.equal(runs.length, 4);
  assert.doesNotMatch(sent.stdout + sent.stderr, /offline-fake/);
  const args = ['retrieve', ...sent.stdout.trim().split(' ')];
  assert.equal(args[1], runs.find(run => run.name === 'evaluation')?.id);
  function verify(fixtures: unknown[], project: string, expected: boolean[]) {
    const result = invoke(args, fixtures, project);
    assert.equal(result.status, expected.every(Boolean) ? 0 : 1, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { retrieved: expected[0], project: expected[1], hierarchy: expected[2] });
  }
  verify(runs, 'controlled', [true, true, true]);
  verify(runs, 'other', [true, false, true]);
  verify(
    runs.map(run => (run.name === 'coder' ? { ...run, parent_run_id: args[1] } : run)),
    'controlled',
    [true, true, false],
  );
  verify(runs.slice(1), 'controlled', [false, true, false]);
  const disabled = invoke(['send'], [], 'controlled', '');
  assert.equal(disabled.status, 1);
  assert.equal(disabled.stderr, '');
});

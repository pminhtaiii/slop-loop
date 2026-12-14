import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('controlled service hierarchy, concurrent resume, receipt replay and ambient SDK isolation through exit', () => {
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const script = fileURLToPath(new URL(`./support/langsmith-isolated.${extension}`, import.meta.url));
  const results = ['off', 'missing', 'invalid', 'enabled'].map(mode => {
    const child = spawnSync(process.execPath, ['--experimental-strip-types', script, mode], {
      encoding: 'utf8',
      env: {
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        PATH: process.env.PATH,
        LANGSMITH_TRACING: 'true',
        LANGCHAIN_TRACING_V2: 'true',
        LANGCHAIN_TRACING: 'true',
        LANGCHAIN_API_KEY: 'ambient-fake',
        LANGSMITH_API_KEY: 'ambient-fake',
        EVALUATION_LANGSMITH_TRACING: mode === 'off' ? 'false' : 'true',
        EVALUATION_LANGSMITH_API_KEY: 'controlled-fake',
        EVALUATION_LANGSMITH_PROJECT: mode === 'missing' ? undefined : mode === 'invalid' ? 'bad/project' : 'controlled',
      },
    });
    assert.equal(child.status, 0, `${mode}: ${child.stderr}`);
    return JSON.parse(child.stdout) as unknown;
  });
  for (const result of results.slice(1)) assert.deepEqual(result, results[0]);
});

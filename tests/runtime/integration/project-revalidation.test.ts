import assert from 'node:assert/strict';
import test from 'node:test';
import { liveProjectQuestions, projectDisposal, projectQuestions } from '../../../src/runtime/project-questions.ts';
import { token } from './project-library.fixture.ts';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { checksFixture } from './project-checks.fixture.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { readiness } from '../../../src/runtime/project-readiness.ts';
import { discoverChecks } from '../../../src/runtime/project-checks.ts';

test('a colon inside a quoted description cannot start a command', () => {
  const descriptions = [
    ['name:\n        "checks: here', '"'],
    ["name:\n        'checks: here", "'"],
    ['name:\n        &desc "checks: here', '"'],
    ['name:\n        !!str "checks: here', '"'],
    ['name:\n        !<tag:yaml.org,2002:str> &desc "checks: here', '"'],
    ['name:\n        "checks \\": here', '"'],
    ["name:\n        'checks '': here", "'"],
    ['"name": "checks \\": here', '"'],
    ["'name': 'checks '': here", "'"],
  ] as const;
  for (const [description, quote] of descriptions) {
    const text = `jobs:
  test:
    steps:
    - ${description}
      run: pytest
      end${quote}
      run: echo ok
    - run: python -m unittest discover`;
    const path = '.github/workflows/ci.yml';
    assert.deepEqual(
      discoverChecks([{ path, text }], ['pytest', 'unittest']),
      {
        status: 'preferred',
        candidates: [{ id: 'unittest', status: 'unvalidated', sources: [path] }],
      },
      description,
    );
  }
});

test('an admission expiring during identity revalidation never dispatches and retains the hold until settlement', async () => {
  const input = { projectId: 'p', head: 'h', base: { 'pytest.ini': '[pytest]' }, staged: {}, working: {}, untracked: {} };
  let settled = false;
  let admissions = 0;
  let runs = 0;
  const service = readiness(['pytest'], {
    admissionTimeoutMs: 10,
    admit: async () => {
      admissions++;
      return {
        status: 'admitted',
        timeoutMs: 1000,
        run: async task => {
          runs++;
          return { operationId: task.operationId, status: 'passed', collected: 1 };
        },
      };
    },
    reconcile: async op => ({ operationId: op.operationId, status: settled ? 'settled' : 'pending' }),
  });
  const current = async () => true;
  const first = await service.check('a', input, async () => {
    await delay(50);
    return true;
  });
  assert.equal(first.status, 'timeout');
  assert.deepEqual(await service.replay('a'), first);
  assert.equal((await service.check('b', input, current)).status, 'unknown');
  assert.equal(admissions, 1);
  assert.equal(runs, 0);
  settled = true;
  assert.equal((await service.check('c', input, current)).status, 'passed');
  await delay(60);
  assert.equal(runs, 1);
});

test('quoted workflow descriptions with YAML properties cannot outrank a documented recipe', async t => {
  const f = await checksFixture();
  t.after(f.close);
  f.picks.push(f.root);
  const {
    result: { selection },
  } = (await (await f.request('conversations/projects', {})).json()) as { result: { selection: string } };
  mkdirSync(join(f.root, '.github/workflows'), { recursive: true });
  writeFileSync(join(f.root, 'README.md'), 'python -m unittest discover');
  for (const properties of ['&desc', '!!str', '&desc !!str', '!<tag:yaml.org,2002:str> &desc']) {
    writeFileSync(
      join(f.root, '.github/workflows/ci.yml'),
      `jobs:
  test:
    steps:
    - name: ${properties} "checks
      run: pytest
      end"
      run: echo ok`,
    );
    const response = await f.request('conversations/projects/checks', { selection });
    assert.deepEqual(
      await response.json(),
      {
        ok: true,
        result: { status: 'preferred', candidates: [{ id: 'unittest', status: 'unvalidated', sources: ['README.md'] }] },
      },
      properties,
    );
  }
  assert.deepEqual(f.requests, []);
});

test('retiring a failed question owner reports only a stable event, outcome and duration', async t => {
  const hosts = liveProjectQuestions({ operatorToken: token, env: {} }, async ({ repoRoot }) => {
    t.after(() => rm(dirname(repoRoot), { recursive: true, force: true }));
    return {
      url: 'http://127.0.0.1:1',
      openOwner: async () => undefined,
      close: async () => {
        throw Error('PRIVATE_FAILURE ' + repoRoot);
      },
    };
  });
  const refresh = hosts.session();
  assert.ok(await refresh({ projectId: 'p', revision: 'r', files: [{ path: 'app.py', text: 'x=2' }] }));
  const dispose = projectDisposal(projectQuestions(async () => undefined, refresh));
  assert.ok(dispose);
  const warning = t.mock.method(console, 'warn', () => undefined);
  dispose();
  await delay(0);
  await hosts.close();
  assert.equal(warning.mock.callCount(), 1);
  const args = warning.mock.calls[0]?.arguments;
  const event = args?.[0] as { durationMs: number };
  assert.deepEqual(args, [{ event: 'project.question.cleanup', outcome: 'failed', durationMs: event.durationMs }]);
  assert.ok(Number.isFinite(event.durationMs) && event.durationMs >= 0);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { discoverChecks } from '../../../src/runtime/project-checks.ts';
import { checksFixture } from './project-checks.fixture.ts';

test('Studio suggests one unvalidated pytest check from saved root and nested tests', async t => {
  const f = await checksFixture();
  t.after(f.close);
  f.picks.push(f.root);
  const {
    result: { selection },
  } = (await (await f.request('conversations/projects', {})).json()) as { result: { selection: string } };
  const inspect = async () => (await f.request('conversations/projects/checks', { selection })).json();
  const before = f.state();
  const save = (file: string, text: string) => writeFileSync(join(f.root, file), text);
  save('.gitignore', 'private.py\ntest_ignored.py\n');
  save('test_ignored.py', '');
  save('node_modules/test_dependency.py', '');
  save('test_account.py', 'token = "EXCLUDED_CANARY"');
  save('test_binary.py', '\0');
  save('test_large.py', 'x'.repeat(512 * 1024 + 1));
  symlinkSync(join(f.root, 'node_modules'), join(f.root, 'linked'), 'junction');
  save('tests.py', '');
  assert.deepEqual(await inspect(), { ok: true, result: { status: 'missing', candidates: [] } });
  mkdirSync(join(f.root, 'tests'));
  save('test_store.py', 'open("sentinel", "w").close()');
  save('tests/payments_test.py', '');
  assert.deepEqual(await inspect(), {
    ok: true,
    result: { status: 'preferred', candidates: [{ id: 'pytest', status: 'unvalidated', sources: ['test_store.py', 'tests/payments_test.py'] }] },
  });
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.state(), before);
});

test('captured inputs infer pytest only in the absence of explicit evidence', () => {
  const files = [
    { path: 'test_shop.py', text: '' },
    { path: 'nested/store_test.py', text: '' },
  ];
  assert.deepEqual(discoverChecks(files, ['pytest']), {
    status: 'preferred',
    candidates: [{ id: 'pytest', status: 'unvalidated', sources: ['nested/store_test.py', 'test_shop.py'] }],
  });
  assert.deepEqual(discoverChecks(files, ['unittest']), { status: 'missing', candidates: [] });
  const docs = { path: 'README.md', text: 'python -m unittest discover' };
  assert.deepEqual(discoverChecks([...files, docs], ['pytest']), { status: 'missing', candidates: [] });
  assert.deepEqual(discoverChecks([...files, docs], ['pytest', 'unittest']), {
    status: 'preferred',
    candidates: [{ id: 'unittest', status: 'unvalidated', sources: ['README.md'] }],
  });
});

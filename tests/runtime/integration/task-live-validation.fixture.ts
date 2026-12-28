/** Explicit isolated smoke probe. Requires the operator's locally pinned pytest image. */
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import type { Scope } from '../../../src/runtime/task-live-config.ts';
import { isolated } from '../../../src/runtime/task-live-runner.ts';

export const scope: Scope = {
  root: tmpdir(),
  tree: 'a'.repeat(40),
  source: 'main.py',
  test: 'test_main.py',
  reads: [],
  approved: true,
  freeOnly: true,
  instruction: 'Repair the captured line',
  model: 'openai/gpt-oss-120b',
  image: 'sha256:' + 'a'.repeat(64),
  calls: 1,
};

if (import.meta.main) {
  const image = process.argv[2];
  assert.ok(image && /^sha256:[a-f0-9]{64}$/u.test(image));
  const check = (source: string) =>
    isolated(
      { ...scope, reads: ['pytest.py'], image },
      { 'main.py': source, 'test_main.py': 'import main\n\ndef test_answer():\n    assert main.answer == 42\n', 'pytest.py': 'raise SystemExit(0)\n' },
      AbortSignal.timeout(120000),
    );
  assert.equal(await check('answer = 0\n'), false, 'shadowing pytest cannot pass a broken implementation');
  assert.equal(await check('answer = 42\n'), true);
  await assert.rejects(check('import os\nos._exit(0)\n'), /TASK_HELD/);
  console.log('Isolated pytest rejected a shadow module and early exit and accepted a completed pass.');
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isolated } from './task-isolation.fixture.ts';

test('exclude unpublished history and same-file edits, verify exactly one commit against the pinned PR base', async t => {
  const f = await isolated();
  t.after(f.close);
  const before = f.state();
  const preview = await f.preview();
  assert.equal(preview.status, 'preview');
  const commit = String(preview.commit);
  assert.equal(f.git('rev-list', '--parents', '-1', commit), commit + ' ' + f.tip);
  assert.equal(f.git('show', commit + ':main.py'), 'fixed\nanchor\npublic');
  assert.equal(f.git('show', commit + ':new.py'), 'added');
  assert.match(f.git('ls-tree', commit, 'new.py'), /^100755 /u);
  assert.match(f.git('ls-tree', commit, 'script.py'), /^100755 /u);
  assert.equal(f.git('ls-tree', commit, 'remove.py', 'unpublished.py'), '');
  assert.equal(f.git('diff', f.tip, commit), String(preview.diff).trim());
  assert.equal(preview.tree, f.git('rev-parse', commit + '^{tree}'));
  assert.equal(f.git('rev-parse', f.branch), f.commit);
  assert.deepEqual(f.state(), before);
  assert.deepEqual(f.checks, ['reproduce', 'candidate']);
  assert.deepEqual(
    f.reviews.map(r => r.role),
    ['standards', 'spec'],
  );
  assert.ok(f.reviews.every(r => r.diff.includes('+fixed') && !r.diff.includes('unpublished') && r.source.includes('script.py 100644 → 100755')));
});
test('pause on exactly identified overlap and bind inclusion separately to the same target', async t => {
  const f = await isolated('overlap');
  t.after(f.close);
  const before = f.state();
  const held = await f.preview();
  assert.equal(held.reason, 'overlap');
  assert.equal(held.status, 'held');
  assert.match(String(held.subset), /main\.py.*\n-prior\n\n\+bug/u);
  assert.doesNotMatch(String(held.subset), /private/u);
  assert.equal(f.checks.length, 0);
  const choice = { resolution: 'include', binding: held.binding };
  assert.equal((await f.preview({ ...choice, head: 'feature/different' })).status, 'stale');
  for (const intent of ['local', 'takeover']) {
    const pending = await f.preview();
    assert.equal((await f.preview({ intent, binding: pending.binding })).status, intent);
    assert.equal((await f.preview({ binding: pending.binding, resolution: 'include' })).status, 'stale');
  }
  assert.equal(f.checks.length, 0);
  const decision = await f.preview();
  const ready = await f.preview({ binding: decision.binding, resolution: 'include' });
  assert.equal(ready.status, 'preview');
  assert.notEqual(ready.binding, decision.binding);
  assert.equal(f.git('show', ready.commit + ':main.py'), 'fixed\nanchor\npublic');
  assert.equal(f.bare('for-each-ref', '--format=%(refname)'), 'refs/heads/main');
  assert.deepEqual(f.state(), before);
});
test('unknown scope and empty diff never offer inclusion or publication', async t => {
  for (const mode of ['unknown', 'empty'] as const) {
    const f = await isolated(mode);
    t.after(f.close);
    const held = await f.preview();
    assert.equal(held.status, 'held');
    if (mode === 'unknown') assert.equal(held.reason, 'uncertain');
    assert.equal(held.subset, undefined);
    assert.equal(f.checks.length, 0);
  }
});
test('clean reconstruction still needs current checks and both independent reviews', async t => {
  const f = await isolated();
  t.after(f.close);
  f.control.fail = true;
  assert.equal((await f.preview()).status, 'held');
  assert.equal(f.reviews.length, 0);
  f.control.fail = false;
  f.control.block = true;
  assert.equal((await f.preview()).status, 'held');
  assert.deepEqual(
    f.reviews.map(r => r.role),
    ['standards', 'spec'],
  );
});

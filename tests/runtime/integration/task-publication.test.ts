import assert from 'node:assert/strict';
import test from 'node:test';
import { publicationFixture } from './task-publication.fixture.ts';

test('one publication approval is bound to the displayed operator, text and destination', async t => {
  const f = await publicationFixture();
  t.after(f.close);
  const { preview, act, branch, commit } = await f.repair();
  const before = f.state();
  const first = await preview('repair/first');
  assert.equal(first.status, 'preview');
  const approve = { intent: 'approve', binding: first.binding };
  assert.equal((await act({ ...approve, intent: 'local' })).status, 'local');
  assert.equal((await act(approve)).status, 'stale');
  const forged = await preview('repair/forged');
  assert.equal((await act({ intent: 'approve', binding: forged.binding }, 'someone-else')).status, 'held');
  assert.equal((await act({ intent: 'approve', binding: forged.binding, title: 'replace' })).status, 'held');
  assert.equal((await act({ intent: 'approve', binding: forged.binding })).status, 'stale');
  const edited = await preview('repair/edited');
  const update = await act({ intent: 'draft', binding: edited.binding, title: 'New text', head: 'repair/edited' });
  assert.equal(update.title, 'New text');
  assert.equal((await act({ intent: 'approve', binding: edited.binding })).status, 'stale');
  const second = await preview('repair/second');
  f.control.account = 'grace';
  assert.equal((await act({ intent: 'approve', binding: second.binding })).status, 'held');
  f.control.account = 'ada';
  const base = await preview('repair/base');
  const old = f.bare('rev-parse', 'refs/heads/main');
  f.bare('update-ref', 'refs/heads/main', f.git('rev-parse', 'HEAD^'));
  assert.equal((await act({ intent: 'approve', binding: base.binding })).status, 'held');
  f.bare('update-ref', 'refs/heads/main', old);
  const revoked = await preview('repair/revoked');
  f.policy.permitted = () => false;
  assert.equal((await act({ intent: 'approve', binding: revoked.binding })).status, 'held');
  f.policy.permitted = () => true;
  assert.equal((await act({ intent: 'approve', binding: revoked.binding })).status, 'stale');
  const visibility = await preview('repair/visibility');
  f.control.visibility = 'public';
  assert.equal((await act({ intent: 'approve', binding: visibility.binding })).status, 'held');
  f.control.visibility = 'private';
  const destination = await preview('repair/destination');
  f.git('remote', 'set-url', 'origin', 'git@github.com:team/other.git');
  assert.equal((await act({ intent: 'approve', binding: destination.binding })).status, 'held');
  f.git('remote', 'set-url', 'origin', 'git@github.com:team/demo.git');
  const candidate = await preview('repair/candidate');
  assert.ok(typeof commit === 'string');
  f.git('update-ref', branch, old);
  assert.equal((await act({ intent: 'approve', binding: candidate.binding })).status, 'held');
  f.git('update-ref', branch, commit);
  assert.equal(f.pushes.length, 0);
  const third = await preview('repair/third');
  const submit = () => act({ intent: 'approve', binding: third.binding });
  const results = await Promise.all([submit(), submit()]);
  const response = results.find(item => item.status === 'published');
  assert.equal(response?.url, 'https://github.com/team/demo/pull/17', JSON.stringify(results));
  assert.equal((await submit()).status, 'stale');
  assert.equal(f.pushes.length, 1);
  assert.deepEqual(f.drafts, [{ title: third.title, body: third.description, base: 'main', head: 'repair/third', draft: true }]);
  assert.deepEqual(before, f.state());
  assert.equal(f.bare('rev-parse', 'refs/heads/repair/third'), third.commit);
  assert.equal(f.bare('for-each-ref', '--format=%(refname)'), 'refs/heads/main\nrefs/heads/repair/third');
});
test('a raced head is never overwritten and unconfirmed remote effects are never repeated', async t => {
  const f = await publicationFixture();
  t.after(f.close);
  const { preview, act, branch, commit } = await f.repair();
  for (const [flag, expected] of [
    ['race', 'push-rejected'],
    ['losePush', 'push-unknown'],
    ['drift', 'pushed'],
    ['loseDraft', 'draft-unknown'],
    ['reject', 'draft-rejected'],
  ] as const) {
    const head = 'repair/' + flag;
    const item = await preview(head);
    assert.equal(item.status, 'preview');
    const before = f.drafts.length;
    f.control[flag] = true;
    const publish = () => act({ intent: 'approve', binding: item.binding });
    assert.equal((await publish()).status, expected, flag);
    assert.equal((await publish()).status, 'stale');
    assert.equal(f.drafts.length - before, flag === 'loseDraft' || flag === 'reject' ? 1 : 0);
    assert.equal(f.bare('rev-parse', 'refs/heads/' + head), flag === 'race' ? f.bare('rev-parse', 'refs/heads/main') : commit);
    f.control[flag] = false;
    f.control.account = 'ada';
  }
  assert.equal(f.pushes.length, 5);
  assert.equal(f.git('rev-parse', branch), commit);
});
test('only a matching GitHub draft permits an outgoing link', async t => {
  const f = await publicationFixture();
  t.after(f.close);
  const { preview, act } = await f.repair();
  const malformed = [
    { head: { ref: 'wrong' } },
    { base: { ref: 'wrong' } },
    { draft: false },
    { html_url: 'javascript:alert(1)' },
    { html_url: 'https://github.com/other/demo/pull/17' },
    { number: 18 },
    { state: 'closed' },
    { user: { login: 'other', id: 101 } },
  ];
  for (const [index, override] of malformed.entries()) {
    const item = await preview('repair/invalid-' + index);
    f.control.modify = pull => {
      Object.assign(pull, override);
    };
    assert.deepEqual(await act({ intent: 'approve', binding: item.binding }), { status: 'draft-unknown' });
  }
  assert.equal(f.drafts.length, malformed.length);
});

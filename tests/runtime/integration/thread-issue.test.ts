import { test } from 'node:test';
import assert from 'node:assert/strict';
import { threadRepair } from './thread-issue-fixture.ts';
for (const mode of ['authorized', 'foreign', 'changed', 'denied', 'manual', 'timeout']) {
  test('issue start ' + mode, async () => {
    const f = await threadRepair(mode);
    try {
      const send = async (action: object) =>
        (await (
          await fetch(f.ui.url + '/api/conversations/issues', {
            method: 'POST',
            headers: { 'x-operator-token': f.token, 'content-type': 'application/json' },
            body: JSON.stringify({ url: f.url, digest: f.digest, action }),
          })
        ).json()) as { result?: { details?: string; message: string; outcome?: string } };
      const action = { kind: 'start', key: 'key' };
      await send({ ...action, preauthorized: true });
      assert.equal(f.effects.length, 0);
      const first = await send(action);
      await send(action);
      if (mode === 'authorized') {
        assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start']);
        assert.match(first.result?.details ?? '', /Plan: apply SAVE10/);
      } else {
        assert.ok(!f.effects.includes('start'));
        if (mode === 'manual') assert.equal(first.result?.outcome, 'repair-offer');
        if (mode === 'timeout') assert.match(first.result?.message ?? '', /unavailable/i);
      }
    } finally {
      await f.close();
    }
  });
}
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { issueFixture, issueToken } from './issue-pilot-fixture.ts';
test('combined issue intake requires a matching selected target', async () => {
  const f = issueFixture();
  const target = { root: f.source, revision: f.config.revision, language: 'python', name: 'Store', questionId: 'store' };
  const foreign = { ...target, name: 'Unrelated', revision: 'another' };
  const ui = await startWorkspaceUiServer({
    port: 0,
    token: issueToken,
    targetUrl: 'http://127.0.0.1:1',
    studio: { issues: f.config, targets: { current: () => [target, foreign], fetchForRoot: () => async () => Response.json({ repositoryIds: ['store'] }) } },
  });
  try {
    const headers = { 'x-operator-token': issueToken, 'x-studio-thread': '1', 'content-type': 'application/json' };
    const path = ui.url + '/api/conversations/';
    const data = (await (await fetch(path + 'targets', { headers })).json()) as { result: [{ selection: string; issueProject: string }, { selection: string; issueProject?: string }] };
    const [registered, unrelated] = data.result;
    assert.equal(registered.issueProject, f.config.project);
    assert.equal(unrelated.issueProject, undefined);
    const request = async (selection: string) => fetch(path + 'issues', { method: 'POST', headers: { ...headers, 'x-studio-selection': selection }, body: JSON.stringify({ url: f.url }) });
    assert.equal((await request(unrelated.selection)).status, 409);
    assert.equal(f.calls.length, 0);
    assert.equal((await request(registered.selection)).status, 200);
    assert.deepEqual(f.calls, ['get', 'get_comments', 'get_comments', 'get']);
    target.revision = 'stale';
    assert.equal((await request(registered.selection)).status, 409);
    assert.equal(f.calls.length, 4);
  } finally {
    await ui.close();
    f.close();
  }
});

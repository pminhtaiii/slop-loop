/** Run the first Studio host in a disposable process. Leave only the parent's project and journals. */
import assert from 'node:assert/strict';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { pipelineFixture } from './task-pipeline.fixture.ts';
import { token } from './project-library.fixture.ts';

const [directory, root] = process.argv.slice(2);
assert.ok(directory && root);
const f = await pipelineFixture();
try {
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: {
      projects: {
        directory,
        pick: async () => root,
        repairOwners: {
          resolve(identity) {
            const owner = f.repairOwners.resolve(identity);
            assert.ok(owner);
            // Stop after the authorized handoff, before the first candidate dispatch.
            return { ...owner, verification: { ...owner.verification, permitted: (_, action) => action !== 'candidate' } };
          },
        },
      },
    },
  });
  try {
    async function post(suffix: string, body: unknown) {
      const res = await fetch(server.url + '/api/conversations/projects' + suffix, {
        method: 'POST',
        headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 200);
      const data: unknown = await res.json();
      assert.ok(data && typeof data === 'object' && 'result' in data && data.result && typeof data.result === 'object');
      return data.result as Record<string, unknown>;
    }
    const { selection } = await post('', {});
    assert.equal(typeof selection, 'string');
    const { taskId, receipt } = await post('/task', { selection, requestId: crypto.randomUUID() });
    assert.equal(typeof receipt, 'string');
    const result = await post('/progress', { selection, taskId, receipt, instruction: 'Repair captured line' });
    assert.equal(result.status, 'held');
    assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant']);
    console.log(JSON.stringify({ taskId, pid: process.pid }));
  } finally {
    await server.close();
  }
} finally {
  await f.close();
}

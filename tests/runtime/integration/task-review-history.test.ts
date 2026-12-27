import assert from 'node:assert/strict';
import test from 'node:test';
import { token } from './project-library.fixture.ts';
import { reviewFixture } from './task-review.fixture.ts';

for (const mode of ['blocked', 'clean'] as const) {
  test('thread history reflects the ' + mode + ' review without dispatching again', async t => {
    const f = await reviewFixture(mode);
    t.after(f.close);
    const request = await f.start();
    const { verification } = await f.post('/progress', request);
    assert.equal(verification?.status, mode === 'clean' ? 'approval' : 'changes');
    const response = await fetch(f.url + '/api/conversations/projects/recover', {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'x-studio-thread': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ selection: request.selection, taskId: request.taskId }),
    });
    assert.equal(response.status, 200);
    const { result } = (await response.json()) as { result: { taskId: string; verification?: unknown } };
    assert.equal(result.taskId, request.taskId);
    assert.deepEqual(result.verification, mode === 'clean' ? { status: 'approval', passed: 1, failed: 0 } : undefined);
    assert.equal(f.reviews.length, 2);
  });
}

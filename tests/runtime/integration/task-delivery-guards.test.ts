import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, unlinkSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { token } from './project-library.fixture.ts';
import { deliveryFixture } from './task-local-delivery.fixture.ts';
import { composeProjects } from '../../../src/runtime/task-pipeline.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

type Fixture = Awaited<ReturnType<typeof deliveryFixture>>;
async function prepare(f: Fixture) {
  const { selection, taskId, branch, verification } = await f.repair();
  assert.equal(verification.status, 'approval');
  const key = { selection, taskId };
  const result = await f.request('/verify', { ...key, decision: 'approve', binding: verification.binding });
  assert.equal(result.status, 'committed');
  return { key, branch };
}

test('automatic and explicit cleanup honor restored pipeline publication and release gates', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const {
    key: { taskId },
    branch,
  } = await prepare(f);
  const config = composeProjects({ directory: f.directory, pick: async () => f.root, repairOwners: f.repairOwners, localDelivery: { permitted: () => true, cleanup: () => true } });
  const pipeline = config?.taskPipeline;
  assert.ok(config && pipeline?.restore);
  const resolve = pipeline.restore;
  let pending = true;
  let released = true;
  const { repairOwners: _owners, ...plain } = config;
  void _owners;
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: {
      projects: {
        ...plain,
        taskPipeline: {
          ...pipeline,
          restore(identity) {
            const host = resolve(identity);
            if (!host) return;
            return {
              ...host,
              retirement: {
                get released() {
                  return released;
                },
                requested: () => (pending ? { kind: 'pr', target: 'main' } : { kind: 'local', target: branch }),
                receipt: async () => undefined,
              },
            };
          },
        },
      },
    },
  });
  t.after(() => server.close());
  async function post(path: string, body: unknown) {
    const r = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify(body),
    });
    const reply: unknown = await r.json();
    assert.ok(isObj(reply) && isObj(reply.result));
    return reply.result;
  }
  const { selection } = await post('', {});
  const key = { selection, taskId };
  const offer = await post('/deliver', key);
  assert.equal(offer.status, 'delivery-approval');
  const result = await post('/deliver', { ...key, decision: 'approve', binding: offer.binding });
  assert.equal(result.status, 'delivered');
  const work = join(f.directory, 'tasks', taskId, 'work');
  const retained = () => {
    assert.ok(existsSync(work));
    assert.equal(f.git('rev-parse', 'refs/studio/' + taskId + '/feature'), offer.verified);
  };
  retained();
  assert.equal((await post('/retire', key)).status, 'held');
  pending = false;
  released = false;
  assert.equal((await post('/retire', key)).status, 'held');
  retained();
  released = true;
  await post('/retire', key);
  assert.equal(existsSync(work), false);
  assert.equal(f.git('rev-parse', branch), offer.commit);
});

test('checkout divergence invalidates approval and survives interruptions and a subsequent restart', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const { key, branch } = await prepare(f);
  const preview = await f.request('/deliver', key);
  assert.equal(preview.diverged, false);
  const approve = (binding: unknown) => f.request('/deliver', { ...key, decision: 'approve', binding });
  f.save('new.py', 'new edit');
  assert.equal((await approve(preview.binding)).status, 'held');
  assert.equal(f.git('rev-parse', branch), preview.parent);
  const changed = await f.request('/deliver', key);
  assert.equal(changed.diverged, true);
  assert.notEqual(changed.binding, preview.binding);
  f.policy.checkpoint = phase => {
    if (phase === 'after-ref') throw Error('interrupt');
  };
  assert.equal((await approve(changed.binding)).status, 'held');
  assert.equal(f.git('rev-parse', branch), preview.commit);
  delete f.policy.checkpoint;
  unlinkSync(join(f.root, 'new.py'));
  key.selection = await f.restore();
  const confirmed = await f.request('/deliver', key);
  assert.equal(confirmed.status, 'delivered');
  assert.equal(confirmed.diverged, true);
  key.selection = await f.restore();
  const reopened = await f.request('/recover', key);
  assert.equal(reopened.status, 'delivered');
  assert.equal(reopened.diverged, true);
});

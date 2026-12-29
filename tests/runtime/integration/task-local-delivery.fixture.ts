import assert from 'node:assert/strict';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { token } from './project-library.fixture.ts';
import { reviewFixture } from './task-review.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

type Reply = Record<string, unknown>;
type Fixture = Awaited<ReturnType<typeof reviewFixture>> & {
  policy: { permitted(): boolean; checkpoint?(phase: string): void };
  request(path: string, body: unknown): Promise<Reply>;
  repair(): Promise<{ selection: string; taskId: string; branch: string; verification: Reply }>;
  restore(): Promise<string>;
};

export async function deliveryFixture(mode: Parameters<typeof reviewFixture>[0] = 'clean', supplied?: Awaited<ReturnType<typeof reviewFixture>>): Promise<Fixture> {
  const f = supplied ?? (await reviewFixture(mode));
  const policy: Fixture['policy'] = { permitted: () => true };
  const open = () =>
    startWorkspaceUiServer({
      port: 0,
      token,
      standalone: true,
      uc02TargetUrl: 'http://127.0.0.1:1',
      studio: { projects: { directory: f.directory, pick: async () => f.root, repairOwners: f.repairOwners, localDelivery: policy } },
    });
  let server = await open();
  async function request(path: string, body: unknown) {
    const response = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-studio-caller': 'test', 'x-operator-token': token, connection: 'close' },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    assert.ok(isObj(data) && isObj(data.result), JSON.stringify(data));
    return data.result;
  }
  async function pick() {
    const { selection } = await request('', {});
    assert.ok(typeof selection === 'string');
    return selection;
  }
  return {
    ...f,
    policy,
    request,
    get url() {
      return server.url;
    },
    async repair() {
      const selection = await pick(),
        instruction = 'Repair captured line';
      const setup = { selection, requestId: crypto.randomUUID(), instruction, source: 'working' };
      const { approval } = await request('/task', setup);
      const { taskId, branch, receipt } = await request('/task', { ...setup, approval });
      assert.ok(typeof taskId === 'string' && typeof branch === 'string');
      const result = await request('/progress', { selection, taskId, receipt, instruction });
      const verification = result.verification;
      return { selection, taskId, branch, verification: isObj(verification) ? verification : result };
    },
    async restore() {
      await server.close();
      server = await open();
      return pick();
    },
    async close() {
      await server.close();
      await f.close();
    },
  };
}

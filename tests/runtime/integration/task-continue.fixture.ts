/** A second controlled repair starts with the first delivered bytes. */
import assert from 'node:assert/strict';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import type { TaskIdentity } from '../../../src/runtime/task-instruction.ts';
import type { TaskHost } from '../../../src/runtime/task-host.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import type { deliveryFixture } from './task-local-delivery.fixture.ts';
import { token } from './project-library.fixture.ts';

interface Continued {
  close(): Promise<void>;
  request(path: string, body: unknown): Promise<Record<string, unknown>>;
  phases: string[];
}
export async function freshRun(f: Awaited<ReturnType<typeof deliveryFixture>>): Promise<Continued> {
  const phases: string[] = [];
  function bind(id: TaskIdentity): TaskHost {
    const owner = f.repairOwners.resolve(id);
    assert.ok(owner?.review);
    return {
      released: true,
      review: owner.review,
      verification: {
        ...owner.verification,
        async check({ phase, identity, recipe, files }) {
          phases.push(phase);
          assert.equal(files['main.py'], phase === 'reproduce' ? 'fixed\n' : 'continued\n');
          return { identity, recipe, stable: true, passed: phase === 'candidate' ? ['line'] : [], failed: phase === 'candidate' ? [] : [{ test: 'line', cause: 'wrong' }] };
        },
      },
      async admit() {
        return {
          scope: ['main.py'],
          state: () => ({ next: 'checks', approval: null, budgets: [{ name: 'tokens', limit: 100, consumed: 1, reserved: 0 }], evidence: [] }),
          authorize: () => true,
          async run({ events, files }) {
            assert.equal(files['main.py'], 'fixed\n');
            await events.batch({ 'main.py': 'continued\n' });
          },
        };
      },
    };
  }
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: { projects: { directory: f.directory, pick: async () => f.root, localDelivery: f.policy, taskPipeline: { bind, restore: bind } } },
  });
  return {
    phases,
    close: () => server.close(),
    async request(path, body) {
      const reply = await fetch(server.url + '/api/conversations/projects' + path, {
        method: 'POST',
        headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json', connection: 'close' },
        body: JSON.stringify(body),
      });
      const data: unknown = await reply.json();
      assert.ok(isObj(data) && isObj(data.result), JSON.stringify(data));
      return data.result;
    },
  };
}

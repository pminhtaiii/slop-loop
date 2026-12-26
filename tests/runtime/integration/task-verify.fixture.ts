import { checkpointFixture } from './task-checkpoint.fixture.ts';
import type { VerificationHost } from '../../../src/runtime/task-verify-host.ts';

type Fixture = Awaited<ReturnType<typeof checkpointFixture>> & {
  events: string[];
  verification: VerificationHost;
  policy: { id: string; allowUnrelated: boolean; checks: Recipe[]; retries: number; target: string; timeoutMs: number };
};
export async function verificationFixture(edit = 'return count + 1'): Promise<Fixture> {
  const events: string[] = [];
  const f = await checkpointFixture(async ({ events: writer }) => {
    events.push('repair');
    await writer.batch({ 'main.py': edit });
  });
  const check = { recipe: 'pytest', environment: 'python312', dependencies: 'locked', selection: 'unit' };
  const policy = { id: 'local-v1', target: 'count', checks: [check], allowUnrelated: true, retries: 1, timeoutMs: 15000 };
  const host: VerificationHost = {
    released: true,
    policy,
    async check({ phase, files, identity, recipe }) {
      events.push(phase);
      const failed =
        phase === 'reproduce' ? [{ test: 'count', cause: 'off-by-one' }] : [{ test: 'legacy', cause: 'old-error' }, ...(phase === 'compare' ? [{ test: 'count', cause: 'off-by-one' }] : [])];
      if (phase !== 'candidate' && files['main.py'] !== 'initial') throw Error('baseline changed');
      return { identity, recipe, passed: phase === 'reproduce' ? [] : phase === 'compare' ? ['other'] : ['count', 'other'], failed, stable: true };
    },
    independent: () => true,
    assess: () => 'ordinary',
    permitted: () => true,
  };
  Object.assign(f.host, { verification: host });
  return { ...f, events, verification: host, policy };
}
import type { Recipe } from '../../../src/runtime/task-verify-host.ts';

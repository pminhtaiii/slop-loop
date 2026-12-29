import assert from 'node:assert/strict';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { deliveryFixture } from './task-local-delivery.fixture.ts';

export async function automaticFixture(mode: Parameters<typeof deliveryFixture>[0] = 'clean', sensitive = false): Promise<Awaited<ReturnType<typeof deliveryFixture>>> {
  const f = await deliveryFixture(mode);
  Object.assign(f.policy, { automatic: true });
  if (!sensitive) {
    const resolve = f.repairOwners.resolve;
    f.repairOwners.resolve = id => {
      const owner = resolve(id);
      assert.ok(owner);
      return { ...owner, verification: { ...owner.verification, assess: () => 'ordinary' } };
    };
  }
  f.git('branch', '-M', 'main');
  unlinkSync(join(f.root, '.env'));
  f.git('add', 'main.py');
  f.commit();
  const remote = join(f.base, 'origin.git');
  f.git('init', '--bare', '-q', remote);
  f.git('remote', 'add', 'origin', remote);
  return f;
}

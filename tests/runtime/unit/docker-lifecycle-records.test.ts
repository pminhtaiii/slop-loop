import { snapshotDockerProfile } from '../../../src/foundation/docker-controller-argv.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { openLifecycleJournal, sealLifecycleJournal, lifecycleSettled, originalVerificationsClosed, beforeDeadline } from '../../../src/foundation/docker-lifecycle-records.ts';
import type { LifecycleScopeState, LifecycleJournal } from '../../../src/foundation/docker-workspace-types.ts';
const volumes = { repo: 'repo-original', scratch: 'scratch-original' };
function settled(): LifecycleJournal {
  return {
    volumes: { [volumes.repo]: { role: 'repo', state: 'created', operationId: 'op-original' }, [volumes.scratch]: { role: 'scratch', state: 'created', operationId: 'op-original' } },
    containers: { 'anchor-original': { kind: 'anchor', operationId: 'op-original', intent: `sha256:${'a'.repeat(64)}`, id: 'b'.repeat(64), state: 'created', exitCode: null } },
    anchor: 'anchor-original',
  };
}
const decode = (content: unknown) => openLifecycleJournal(JSON.stringify(sealLifecycleJournal('bound', 'controlled', content as LifecycleJournal)), 'bound', 'controlled');
test('strict B journal accepts exact original anchor and refuses checksum-valid malformed nested records', () => {
  assert.ok(lifecycleSettled(required(decode(settled())), volumes));
  for (const change of [
    (j: LifecycleJournal) => {
      required(j.containers['anchor-original']).id = 42 as unknown as string;
    },
    (j: LifecycleJournal) => {
      required(j.containers['anchor-original']).kind = 'unknown' as 'anchor';
    },
    (j: LifecycleJournal) => {
      required(j.containers['anchor-original']).intent = '';
    },
    (j: LifecycleJournal) => {
      required(j.containers['anchor-original']).operationId = '';
    },
    (j: LifecycleJournal) => {
      required(j.volumes[volumes.repo]).role = 'unknown' as 'repo';
    },
    (j: LifecycleJournal) => {
      required(j.containers['anchor-original']).state = 'bogus' as 'created';
    },
    (j: LifecycleJournal) => {
      j.anchor = 'missing';
    },
    (j: LifecycleJournal) => {
      Reflect.deleteProperty(j.volumes, volumes.repo);
    },
    (j: LifecycleJournal) => {
      j.volumes['repo-duplicate'] = { role: 'repo', state: 'removed', operationId: 'op-original' };
    },
    (j: LifecycleJournal) => {
      Reflect.deleteProperty(j.volumes, volumes.scratch);
    },
    (j: LifecycleJournal) => {
      required(j.volumes[volumes.repo]).state = 'removed';
    },
    (j: LifecycleJournal) => {
      required(j.volumes[volumes.scratch]).role = 'view';
    },
  ]) {
    const j = settled();
    change(j);
    assert.equal(decode(j), null);
  }
});
test('settled linkage requires anchor kind/full ID and original roles without unresolved views', () => {
  for (const change of [
    (j: LifecycleJournal) => {
      required(j.containers['anchor-original']).kind = 'helper';
    },
    (j: LifecycleJournal) => {
      required(j.containers['anchor-original']).id = '';
    },
    (j: LifecycleJournal) => {
      required(j.volumes[volumes.repo]).role = 'scratch';
    },
    (j: LifecycleJournal) => {
      j.volumes['view-extra'] = { role: 'view', state: 'create-intent', operationId: 'op-view' };
    },
  ]) {
    const j = settled();
    change(j);
    assert.equal(lifecycleSettled(j, volumes), false);
  }
});

test('profile capture detaches nested caller facts and refuses invalid ceilings before await', async () => {
  const caller = {
    profileId: 'owner',
    image: 'owner/base',
    imageDigest: `sha256:${'c'.repeat(64)}`,
    user: '1000:1000',
    readOnlyRootFilesystem: true,
    network: 'none',
    limits: { timeoutMs: 1000, maxMemoryBytes: 1024, maxCpuCores: 1, maxPids: 2 },
    mounts: [{ source: 'repo-original', target: '/workspace/repo', readOnly: true }],
  };
  const captured = required(snapshotDockerProfile(caller));
  caller.imageDigest = `sha256:${'d'.repeat(64)}`;
  caller.limits.maxMemoryBytes = 999999;
  required(caller.mounts[0]).source = 'foreign';
  await Promise.resolve();
  assert.equal(captured.imageDigest, `sha256:${'c'.repeat(64)}`);
  assert.equal(captured.limits.maxMemoryBytes, 1024);
  assert.equal(required(captured.mounts[0]).source, 'repo-original');
  assert.ok(Object.isFrozen(captured.limits));
  assert.ok(Object.isFrozen(captured.mounts[0]));
  assert.equal(snapshotDockerProfile({ ...caller, limits: { ...caller.limits, timeoutMs: 0 } }), null);
});

test('interrupted and failed original verification tails cannot be reopened as healthy', () => {
  const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const intent = JSON.stringify({ id, phase: 'intent' }) + '\n';
  const complete = JSON.stringify({ id, phase: 'verified' }) + '\n';
  assert.equal(originalVerificationsClosed(intent), false);
  assert.equal(originalVerificationsClosed(intent + complete), true);
  assert.equal(originalVerificationsClosed(intent + intent + complete), false);
  assert.equal(originalVerificationsClosed(intent + complete.slice(0, -2)), false);
  assert.equal(originalVerificationsClosed(complete), false);
});
test('expired or overrun finalization never returns a capability value', async () => {
  let calls = 0;
  await assert.rejects(
    beforeDeadline(performance.now() - 1, async () => {
      calls++;
      return 'capability';
    }),
    /deadline/u,
  );
  assert.equal(calls, 0);
  await assert.rejects(
    beforeDeadline(performance.now() + 10, () => new Promise(resolve => setTimeout(() => resolve('capability'), 30))),
    /deadline/u,
  );
  assert.equal(await beforeDeadline(performance.now() + 1000, async () => 'healthy'), 'healthy');
});

import { WorkspaceEffectAdmission, finishWorkspaceActivity, finishAdmittedWorkspaceActivity, retainOriginalActivityLease } from '../../../src/foundation/docker-workspace-activity.ts';

test('effect admission drains detached concurrent calls and refuses late descendants', { timeout: 5000 }, async () => {
  const admission = new WorkspaceEffectAdmission();
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const effects: string[] = [];
  void admission.run(async () => {
    await gate;
    effects.push('one');
  });
  void admission.run(async () => {
    await gate;
    effects.push('two');
  });
  let closed = false;
  const drain = admission.close().then(() => {
    closed = true;
  });
  await assert.rejects(
    admission.run(async () => {
      effects.push('late');
    }),
    /STALE_WORKSPACE_OPERATION/u,
  );
  await Promise.resolve();
  assert.equal(closed, false);
  release();
  await drain;
  assert.deepEqual(effects, ['one', 'two']);
  assert.equal(closed, true);
});

test('detached failures are retained and original callback error survives conservative closure', { timeout: 5000 }, async () => {
  const admission = new WorkspaceEffectAdmission();
  const detached = new Error('detached');
  void admission.run(async () => {
    throw detached;
  });
  await assert.rejects(admission.close(), error => error === detached);
  const original = new Error('callback');
  await assert.rejects(
    finishWorkspaceActivity(
      async () => {
        throw original;
      },
      async () => false,
    ),
    error => error === original,
  );
});

test('strict anchor journal permits confirmed rejected cleanup and refuses wrong original roles', () => {
  const j = settled();
  j.containers['rejected-anchor'] = { ...required(j.containers['anchor-original']), id: 'c'.repeat(64), state: 'removed' };
  assert.ok(decode(j));
  required(j.volumes[volumes.repo]).role = 'view';
  assert.equal(lifecycleSettled(j, volumes), false);
});

function required<T>(value: T | null | undefined): T {
  assert.ok(value !== null && value !== undefined);
  return value;
}

test('checksum-valid object enums refuse without property coercion', () => {
  const j = settled();
  const bad = JSON.parse(JSON.stringify(j)) as { volumes: Record<string, { role: unknown }> };
  required(bad.volumes[volumes.repo]).role = { toString: 'not-callable' };
  assert.equal(decode(bad), null);
});

test('original lease retries uncertain terminal closure without decrementing retention twice', { timeout: 5000 }, async () => {
  const state = { retained: 0, open: true, operation: { operationId: 'op-original', generation: 1 } } as LifecycleScopeState;
  let closes = 0;
  const release = retainOriginalActivityLease(
    state,
    () => undefined,
    async () => ({ status: 'observed', view: { generation: 1, pending: { operationId: 'op-original' } } }),
    async () => {
      if (++closes === 1) throw new Error('unknown closure');
    },
  );
  state.open = false;
  await assert.rejects(release(), /unknown closure/u);
  assert.equal(state.retained, 0);
  await release();
  await release();
  assert.equal(closes, 2);
  assert.equal(state.retained, 0);
});

test('caught effect failure drains and records failed A status without replacing callback result', { timeout: 5000 }, async () => {
  const admission = new WorkspaceEffectAdmission();
  let failed: boolean | undefined;
  const result = await finishAdmittedWorkspaceActivity(
    admission,
    async () => {
      await assert.rejects(
        admission.run(async () => {
          throw new Error('refusal');
        }),
        /refusal/u,
      );
      return 'handled';
    },
    async value => {
      failed = value;
      return true;
    },
  );
  assert.equal(result, 'handled');
  assert.equal(failed, true);
});

test('terminal-first-source: detached closure preserves history, scopes pruning and rejects CAS drift', { timeout: 5000 }, async () => {
  const { prepareLifecycleClosure, commitLifecycleClosure, createLifecycleClosure } = await import('../../../src/foundation/docker-lifecycle-records.ts');
  const journal = settled();
  journal.containers['closed'] = { kind: 'helper', state: 'removed', id: 'c'.repeat(64), intent: `sha256:${'d'.repeat(64)}`, operationId: 'op-mine', exitCode: 0 };
  journal.volumes['view-other'] = { role: 'view', state: 'removed', operationId: 'op-other' };
  const before = structuredClone(journal);
  const prepared = required(prepareLifecycleClosure(journal, 'bound', 'op-mine'));
  assert.deepEqual(journal, before);
  assert.equal(prepared.after.containers['closed'], undefined);
  assert.deepEqual(prepared.after.volumes['view-other'], journal.volumes['view-other']);
  let current = journal;
  let writes = 0;
  const storage = {
    locked: async <T>(_task: string, use: () => Promise<T>) => use(),
    statePath: () => 'journal',
    writeJson: async (_path: string, value: unknown) => {
      writes++;
      current = (value as { content: LifecycleJournal }).content;
    },
  };
  const closure = createLifecycleClosure(storage, 'task', async () => current, 'bound', 'controlled', 'op-mine');
  const digest = await closure.close();
  await closure.prune();
  assert.equal(await closure.close(), digest, 'retry never computes evidence from pruned history');
  await closure.prune();
  assert.equal(writes, 1);
  current = structuredClone(before);
  current.volumes['view-drift'] = { role: 'view', operationId: 'op-other', state: 'created' };
  await assert.rejects(
    commitLifecycleClosure(storage, 'task', async () => current, prepared, 'bound', 'controlled'),
    /LIFECYCLE_JOURNAL_DRIFT/u,
  );
  assert.equal(writes, 1);
});

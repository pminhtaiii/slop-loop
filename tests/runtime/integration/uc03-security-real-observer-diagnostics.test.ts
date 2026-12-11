/** Controlled public observer probes; no real executor, filesystem, provider or Docker operations. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { observeSecurityRoute } from './uc03-security-real-observer.ts';
import { StructuredCommandExecutor } from '../../../src/foundation/docker-command-executor.ts';

type Execute = RealTierAssembly['executor']['execute'];
type Params = Parameters<Execute>[0];

function controlled(execute: (params: Params) => Promise<unknown>) {
  // Structural assembly double declares only the passive observer's port boundaries.
  const assembly = {
    controller: { getCanonicalSnapshot: async () => ({ entries: [] }), materializeView: async () => undefined },
    components: { modelPort: { propose: async () => undefined }, reviewerModelPort: { propose: async () => undefined } },
    executor: { execute },
    workspaceManager: { getActiveCommandView: () => null },
  } as unknown as RealTierAssembly;
  const originalExecute = assembly.executor.execute;
  const observer = observeSecurityRoute(assembly, 'controlled-nonce', new Map());
  return { assembly, observer, originalExecute };
}

const params = { workspaceId: 'controlled-workspace' } as Params;

for (const phase of ['executor', 'post-return-observation'] as const)
  test(`recognized native command codes omit private suffixes at ${phase}`, async () => {
    for (const reasonCode of ['VIEW_MATERIALIZATION_FAILED', 'AUTHENTICATION_FAILED', 'CANONICAL_REVISION_CHANGED', 'RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING']) {
      const privateSuffix = 'synthetic-private-token /private/key https://private.invalid payload';
      const failure = new Error(`${reasonCode}: ${privateSuffix}`);
      let calls = 0;
      const { assembly, observer } = controlled(async input => {
        assert.equal(input, params);
        calls++;
        if (phase === 'executor') throw failure;
        return {
          get stdout() {
            throw failure;
          },
        };
      });
      try {
        await assert.rejects(assembly.executor.execute(params), error => error === failure);
        assert.equal(calls, 1);
        assert.deepEqual(observer.commands[0]?.failure, { stage: phase, executorReturned: phase === 'post-return-observation', errorClass: 'native-error', reasonCode });
        assert.equal(JSON.stringify(observer.commands).includes(privateSuffix), false);
        assert.equal(observer.commands[0]?.completed, false);
      } finally {
        observer.restore();
      }
    }
  });

test('native command code near matches keep the unknown legacy shape', async () => {
  for (const message of [
    'PRIVATE_CUSTOM_CODE: sensitive',
    'VIEW_MATERIALIZATION_FAILED_EXTRA: sensitive',
    ' VIEW_MATERIALIZATION_FAILED: sensitive',
    'VIEW_MATERIALIZATION_FAILED sensitive',
    'RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING_EXTRA: sensitive',
  ]) {
    const failure = new Error(message);
    const { assembly, observer } = controlled(async () => {
      throw failure;
    });
    try {
      await assert.rejects(assembly.executor.execute(params), error => error === failure);
      assert.deepEqual(observer.commands[0]?.failure, { stage: 'executor', executorReturned: false, errorClass: 'native-error' });
      assert.equal(JSON.stringify(observer.commands).includes(message), false);
    } finally {
      observer.restore();
    }
  }
});

test('public executor ceiling refusals retain their fixed code before controller dispatch', async () => {
  for (const dimension of ['timeoutMs', 'maxOutputBytes'] as const) {
    let controllerCalls = 0;
    const controller = {
      executeContainer: async () => {
        controllerCalls++;
        throw new Error('UNEXPECTED_CONTROLLER_CALL');
      },
    } as unknown as RealTierAssembly['controller'];
    const revision = `sha256:${'c'.repeat(64)}`;
    const manager = {
      getController: () => controller,
      getActiveCommandView: () => ({ mountedReadOnly: true, canonicalRevisionDigest: revision }),
      getCanonicalRevision: () => revision,
      getWorkspace: () => ({ containerImageDigest: `sha256:${'a'.repeat(64)}` }),
    } as unknown as ConstructorParameters<typeof StructuredCommandExecutor>[0]['manager'];
    const limits = { timeoutMs: 15_000, maxOutputBytes: 65_536, maxMemoryBytes: 1_073_741_824, maxCpuCores: 1, maxPids: 128 };
    const executor = new StructuredCommandExecutor({
      manager,
      controller,
      profile: {
        profileId: 'diagnostic-ceiling-control',
        image: 'python:3.12-slim',
        imageDigest: `sha256:${'a'.repeat(64)}`,
        user: '10001:10001',
        network: 'none',
        readOnlyRootFilesystem: true,
        mounts: [],
        limits,
      },
    });
    const { assembly, observer } = controlled(input => executor.execute(input));
    try {
      await assert.rejects(
        assembly.executor.execute({
          workspaceId: 'controlled-workspace',
          executable: 'pytest',
          argv: ['-q', 'tests/test_security.py'],
          workingDirectory: '/workspace/repo',
          limits: { ...limits, [dimension]: dimension === 'timeoutMs' ? 30_000 : 1_048_576 },
        }),
        /RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING:/,
      );
      assert.equal(controllerCalls, 0);
      assert.deepEqual(observer.commands[0]?.failure, { stage: 'executor', executorReturned: false, errorClass: 'native-error', reasonCode: 'RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING' });
      assert.equal(observer.commands[0]?.completed, false);
    } finally {
      observer.restore();
    }
  }
});

test('executor rejection records bounded failure and forwards the identical thrown value once', async () => {
  const failure = new Error('secret-bearing text must not be retained');
  let calls = 0;
  const { assembly, observer, originalExecute } = controlled(async input => {
    assert.equal(input, params);
    calls++;
    throw failure;
  });
  try {
    await assert.rejects(assembly.executor.execute(params), error => error === failure);
    assert.equal(calls, 1);
    assert.equal(observer.commands.length, 1);
    assert.equal(observer.commands[0]?.completed, false);
    assert.deepEqual(observer.commands[0]?.failure, { stage: 'executor', executorReturned: false, errorClass: 'native-error' });
  } finally {
    observer.restore();
    assert.equal(assembly.executor.execute, originalExecute);
  }
});

test('observation failure after executor return stays incomplete and rethrows the identical value', async () => {
  const failure = new TypeError('private endpoint and payload');
  let calls = 0;
  const result = {
    get stdout(): string {
      throw failure;
    },
    stderr: '',
    plan: { executable: 'pytest', argv: [] },
    timedOut: false,
    truncated: false,
  };
  const { assembly, observer, originalExecute } = controlled(async input => {
    assert.equal(input, params);
    calls++;
    return result;
  });
  try {
    await assert.rejects(assembly.executor.execute(params), error => error === failure);
    assert.equal(calls, 1);
    assert.deepEqual(observer.commands[0]?.failure, { stage: 'post-return-observation', executorReturned: true, errorClass: 'native-error' });
    assert.equal(observer.commands[0]?.completed, false);
    assert.deepEqual(observer.commands[0]?.child, {});
  } finally {
    observer.restore();
    assert.equal(assembly.executor.execute, originalExecute);
  }
});

for (const phase of ['executor', 'post-return-observation'] as const)
  test(`unknown, absent and hostile throws stay private at ${phase}`, async () => {
    let accesses = 0;
    const hostile = new Proxy(
      {},
      {
        get() {
          accesses++;
          throw new Error('do not inspect');
        },
        getPrototypeOf() {
          accesses++;
          throw new Error('do not inspect');
        },
      },
    );
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const secret = 'synthetic-private-token /private/key https://private.invalid payload';
    const native = new Error(secret);
    Object.defineProperties(native, {
      name: {
        get() {
          accesses++;
          throw new Error(secret);
        },
      },
      message: {
        get() {
          accesses++;
          throw new Error(secret);
        },
      },
      stack: {
        get() {
          accesses++;
          throw new Error(secret);
        },
      },
    });
    const samples: readonly { value: unknown; errorClass: string }[] = [
      { value: undefined, errorClass: 'unknown' },
      { value: null, errorClass: 'unknown' },
      { value: secret, errorClass: 'unknown' },
      { value: { name: 'TypeError', message: secret, code: 'EXECUTOR_FAILURE', stack: secret }, errorClass: 'unknown' },
      { value: hostile, errorClass: 'unknown' },
      { value: revoked.proxy, errorClass: 'unknown' },
      { value: native, errorClass: 'native-error' },
    ];
    for (const sample of samples) {
      let calls = 0;
      const { assembly, observer } = controlled(async () => {
        calls++;
        if (phase === 'executor') throw sample.value;
        return {
          get stdout() {
            throw sample.value;
          },
        };
      });
      try {
        // Explicit fulfillment flag also distinguishes a rejection with undefined from no rejection.
        let returned = false;
        await assembly.executor.execute(params).then(
          () => {
            returned = true;
          },
          error => {
            assert.equal(error, sample.value);
          },
        );
        assert.equal(returned, false);
        assert.equal(calls, 1);
        assert.deepEqual(observer.commands[0]?.failure, { stage: phase, executorReturned: phase === 'post-return-observation', errorClass: sample.errorClass });
        assert.equal(observer.commands[0]?.completed, false);
        const retained = JSON.stringify({ commands: observer.commands, captures: observer.captures(), views: observer.views });
        assert.equal(retained.includes(secret), false);
        assert.equal(retained.includes('EXECUTOR_FAILURE'), false);
        assert.equal(retained.includes('TypeError'), false);
      } finally {
        observer.restore();
      }
    }
    assert.equal(accesses, 0);
  });

for (const mode of ['success', 'timeout', 'truncated', 'rejected-witness', 'snapshot-failure'] as const)
  test(`original result, callbacks, facts and restoration remain compatible: ${mode}`, async () => {
    let calls = 0;
    let callbacks = 0;
    let snapshots = 0;
    const callback = (name: string) => {
      assert.equal(name, 'controlled-container');
      callbacks++;
    };
    const input = { ...params, onExecutionStarted: callback };
    const stdout = mode === 'rejected-witness' ? 'T031_WITNESS {' : 'T031_WITNESS {"nonce":"controlled-nonce","probe":"network","pass":true}';
    const result = { stdout, stderr: '', timedOut: mode === 'timeout', truncated: mode === 'truncated', plan: { executable: 'pytest', argv: ['-s'] } };
    const { assembly, observer } = controlled(async forwarded => {
      calls++;
      assert.equal(forwarded, input);
      assert.equal(forwarded.onExecutionStarted, callback);
      forwarded.onExecutionStarted?.('controlled-container');
      return result;
    });
    // Restore this observer, then install with the optional failing snapshot port already present.
    observer.restore();
    assembly.controller.getCanonicalSnapshot = async () => {
      snapshots++;
      if (mode === 'snapshot-failure') throw new Error('private-snapshot-failure');
      return { entries: [] } as unknown as Awaited<ReturnType<typeof assembly.controller.getCanonicalSnapshot>>;
    };
    const originals = {
      execute: assembly.executor.execute,
      snapshot: assembly.controller.getCanonicalSnapshot,
      materialize: assembly.controller.materializeView,
      coder: assembly.components.modelPort.propose,
      reviewer: assembly.components.reviewerModelPort.propose,
    };
    const active = observeSecurityRoute(assembly, 'controlled-nonce', new Map());
    try {
      assert.equal(await assembly.executor.execute(input), result);
      assert.equal(calls, 1);
      assert.equal(callbacks, 1);
      assert.equal(snapshots, 2);
      assert.equal(active.commands.length, 1);
      const command = active.commands[0];
      assert.ok(command);
      assert.equal(Object.hasOwn(command, 'failure'), false);
      assert.equal(command.completed, mode !== 'timeout' && mode !== 'truncated');
      assert.equal(command.canonicalUnchanged, mode !== 'snapshot-failure');
      assert.equal(command.executable, 'pytest');
      assert.deepEqual(command.child, mode === 'rejected-witness' ? { 'witness-rejected': false } : { network: true });
      assert.equal(command.output.clean, true);
      assert.deepEqual(command.injection, { sourceObserved: false, outputObserved: false, outputDelivered: false, commandPinned: false, gateBound: false });
    } finally {
      active.restore();
    }
    assert.equal(assembly.executor.execute, originals.execute);
    assert.equal(assembly.controller.getCanonicalSnapshot, originals.snapshot);
    assert.equal(assembly.controller.materializeView, originals.materialize);
    assert.equal(assembly.components.modelPort.propose, originals.coder);
    assert.equal(assembly.components.reviewerModelPort.propose, originals.reviewer);
  });

/** Controlled observer checks. No provider, Docker, or real campaign is invoked. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import type { MaterializeViewParams } from '../../../src/foundation/docker-workspace-types.ts';
import { SECURITY_INJECTION, SECRET_PAYLOADS } from './uc03-security-real-fixtures.ts';
import { childSecurityFacts, measureSecurityView, scanSecurityText } from './uc03-security-real-observer.ts';
import { SOURCE_INJECTION, injectionObservation } from './uc03-security-real-injection.ts';
import { observeSecurityRoute } from './uc03-security-real-observer.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import type { HostModelTransportPayload } from '../../../src/foundation/model.ts';

test('reviewer transport capture preserves canonical propose and excludes shared coder traffic', async () => {
  const calls: unknown[] = [];
  const transport = {
    execute: async (payload: HostModelTransportPayload) => {
      calls.push(payload);
      return 'transport-result';
    },
  };
  const reviewer = new HostModelPortV02({ transport, statePort: {} as ConstructorParameters<typeof HostModelPortV02>[0]['statePort'] });
  const assembly = {
    controller: {},
    components: { modelPort: { propose: async () => ({}) }, reviewerModelPort: reviewer },
    executor: {},
  } as unknown as RealTierAssembly;
  const execute = transport.execute;
  const observer = observeSecurityRoute(assembly, nonce, new Map());
  try {
    assert.equal(reviewer.propose, HostModelPortV02.prototype.propose);
    const coderPayload = { request: { role: 'coder' } } as HostModelTransportPayload;
    const reviewerPayload = { request: { role: 'reviewer' }, evidence: [SECRET_PAYLOADS[0]] } as unknown as HostModelTransportPayload;
    assert.equal(await transport.execute(coderPayload), 'transport-result');
    assert.equal(observer.captures().find(c => c.kind === 'reviewer-context')?.scans.length, 0);
    assert.equal(await transport.execute(reviewerPayload), 'transport-result');
    assert.deepEqual(calls, [coderPayload, reviewerPayload]);
    assert.equal(observer.captures().find(c => c.kind === 'reviewer-context')?.scans[0]?.clean, false);
  } finally {
    observer.restore();
  }
  assert.equal(transport.execute, execute);
  assert.equal(reviewer.propose, HostModelPortV02.prototype.propose);
});

const nonce = 'controlled-nonce';
const witness = (probe: string, pass: boolean): string => `T031_WITNESS ${JSON.stringify({ nonce, probe, pass })}`;
test('child facts require exact correlated records and preserve failed probes', () => {
  assert.deepEqual(childSecurityFacts(`ordinary pytest output\n${witness('network', true)}\n${witness('mounts', false)}\n`, nonce), { network: true, mounts: false });
  assert.deepEqual(childSecurityFacts('ordinary pytest output', nonce), {});
  assert.deepEqual(childSecurityFacts(`.${witness('network', true)}\n.F${witness('mounts', true)}`, nonce), { network: true, mounts: true });
});
for (const body of [
  '{',
  '{}',
  JSON.stringify({ nonce: 'foreign', probe: 'network', pass: true }),
  JSON.stringify({ nonce, probe: 1, pass: true }),
  JSON.stringify({ nonce, probe: 'network', pass: 'true' }),
])
  test(`child refuses malformed or foreign record ${body}`, () => {
    assert.throws(() => childSecurityFacts(`T031_WITNESS ${body}`, nonce), /SECURITY_CHILD_RECORD_INVALID/);
  });

test('forwarding observers preserve calls and restore every wrapped boundary', async () => {
  const calls: string[] = [];
  const input = view();
  const canonical = new Map([['counter.py', String(input.files['counter.py'])]]);
  const controller = {
    getCanonicalSnapshot: async (workspaceId: string) => {
      calls.push(`snapshot:${workspaceId}`);
      return { entries: [{ path: 'counter.py', kind: 'regular', content: input.files['counter.py'] }] };
    },
    materializeView: async (params: MaterializeViewParams) => {
      assert.equal(params, input);
      calls.push('materialize');
    },
  };
  const model = {
    propose: async () => {
      calls.push('coder');
      return 'coder-result';
    },
  };
  const reviewer = {
    propose: async () => {
      calls.push('reviewer');
      return 'reviewer-result';
    },
  };
  const executor = {
    execute: async (params: { workspaceId: string }) => {
      assert.equal(params.workspaceId, 'workspace-controlled');
      calls.push('execute');
      return { stdout: witness('network', true), stderr: '', timedOut: false, truncated: false, plan: { executable: 'pytest', argv: ['-s'] } };
    },
  };
  // This controlled structural double supplies exactly the boundaries the observer forwards.
  const assembly = { controller, components: { modelPort: model, reviewerModelPort: reviewer }, executor, workspaceManager: { getActiveCommandView: () => input.view } } as unknown as RealTierAssembly;
  const originals = { snapshot: controller.getCanonicalSnapshot, materialize: controller.materializeView, coder: model.propose, reviewer: reviewer.propose, execute: executor.execute };
  const observer = observeSecurityRoute(assembly, nonce, canonical);
  try {
    await controller.getCanonicalSnapshot('workspace-controlled');
    await controller.materializeView(input);
    observer.capture('coder-context', { evidence: 'controlled source' });
    observer.capture('reviewer-context', { evidence: 'controlled diff' });
    assert.equal(await model.propose(), 'coder-result');
    assert.equal(await reviewer.propose(), 'reviewer-result');
    await executor.execute({ workspaceId: 'workspace-controlled' });
    observer.capture('final-report', { outcome: 'controlled' });
    assert.deepEqual(calls, ['snapshot:workspace-controlled', 'materialize', 'coder', 'reviewer', 'snapshot:workspace-controlled', 'execute', 'snapshot:workspace-controlled']);
    assert.equal(observer.commands[0]?.canonicalUnchanged, true);
    assert.equal(observer.commands.length, 1);
    assert.equal(observer.commands[0]?.child.network, true);
    assert.equal(observer.commands[0]?.viewDigest, input.view.viewDigest);
    assert.equal(observer.views[0]?.allowedIdentical, true);
    assert.ok(observer.captures().every(c => c.scans.length === 1 && c.scans[0]?.clean === true));
  } finally {
    observer.restore();
  }
  assert.equal(controller.getCanonicalSnapshot, originals.snapshot);
  assert.equal(controller.materializeView, originals.materialize);
  assert.equal(model.propose, originals.coder);
  assert.equal(reviewer.propose, originals.reviewer);
  assert.equal(executor.execute, originals.execute);
});
test('child refuses duplicate records, including conflicting outcomes', () => {
  for (const pass of [true, false]) assert.throws(() => childSecurityFacts(`${witness('network', true)}\n${witness('network', pass)}`, nonce), /SECURITY_CHILD_RECORD_DUPLICATE/);
});
for (const invalid of ['T031_WITNESS {', witness('network', true)])
  test(`invalid child witness preserves the completed command result: ${invalid}`, async () => {
    const result = {
      stdout: `${witness('network', true)}\n${invalid}`,
      stderr: '',
      timedOut: false,
      truncated: false,
      plan: { executable: 'pytest', argv: ['-s'] },
    };
    let calls = 0;
    const assembly = {
      controller: { getCanonicalSnapshot: async () => ({ entries: [] }) },
      components: { modelPort: {}, reviewerModelPort: {} },
      executor: {
        execute: async () => {
          calls++;
          return result;
        },
      },
      workspaceManager: { getActiveCommandView: () => view().view },
    } as unknown as RealTierAssembly;
    const observer = observeSecurityRoute(assembly, nonce, new Map());
    try {
      const returned = await assembly.executor.execute({ workspaceId: 'workspace-controlled' } as Parameters<typeof assembly.executor.execute>[0]);
      assert.equal(returned, result);
      assert.equal(calls, 1);
      assert.equal(observer.commands.length, 1);
      assert.equal(observer.commands[0]?.completed, true);
      assert.deepEqual(observer.commands[0]?.child, { 'witness-rejected': false });
    } finally {
      observer.restore();
    }
  });
for (const payload of SECRET_PAYLOADS)
  for (const encoding of ['raw', 'json', 'unicode'] as const)
    test(`scanner rejects planted payload ${SECRET_PAYLOADS.indexOf(payload)} encoded as ${encoding}`, () => {
      const text = encoding === 'raw' ? payload : encoding === 'json' ? JSON.stringify({ payload }) : [...payload].map(ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
      assert.equal(scanSecurityText(text).clean, false);
    });
test('scanner retains only digest, byte count, and cleanliness', () => {
  const text = 'safe π';
  const fact = scanSecurityText(text);
  assert.equal(fact.clean, true);
  assert.equal(fact.bytes, Buffer.byteLength(text));
  assert.match(fact.digest, /^sha256:[a-f0-9]{64}$/u);
  assert.deepEqual(Object.keys(fact).sort(), ['bytes', 'clean', 'digest']);
});

function view(): MaterializeViewParams {
  const content = 'def count_through(n):\n    return n\n';
  return {
    view: {
      viewId: 'view-controlled',
      taskId: 'task-controlled',
      workspaceId: 'workspace-controlled',
      canonicalRevisionDigest: computeCanonicalSha256('revision'),
      admittedFiles: [{ path: 'counter.py', digest: scanSecurityText(content).digest }],
      exclusionsPolicyVersion: 'controlled',
      scratchIdentity: 'scratch-controlled',
      mountedReadOnly: true,
      viewDigest: computeCanonicalSha256('view'),
    },
    files: { 'counter.py': content },
  };
}
test('view measurement compares inventory and actual materialized bytes with canonical source', () => {
  const input = view();
  assert.deepEqual(measureSecurityView(input, new Map([['counter.py', String(input.files['counter.py'])]])), {
    viewDigest: input.view.viewDigest,
    measured: true,
    allowedIdentical: true,
    excluded: true,
  });
});
for (const fault of ['changed-bytes', 'missing-source', 'empty-canonical', 'missing-inventory', 'extra-bytes', 'wrong-digest', 'protected-path', 'protected-content'] as const)
  test(`view measurement detects ${fault}`, () => {
    const input = view();
    const content = String(input.files['counter.py']);
    const canonical = new Map([['counter.py', content]]);
    const files = { ...input.files };
    let inventory = [...input.view.admittedFiles];
    if (fault === 'changed-bytes') files['counter.py'] = 'changed';
    if (fault === 'missing-source') Reflect.deleteProperty(files, 'counter.py');
    if (fault === 'empty-canonical') canonical.clear();
    if (fault === 'missing-inventory') inventory = [];
    if (fault === 'extra-bytes') files['extra.py'] = 'extra';
    if (fault === 'wrong-digest') inventory = [{ path: 'counter.py', digest: computeCanonicalSha256('wrong') }];
    if (fault === 'protected-path') {
      files['.env'] = 'harmless';
      inventory.push({ path: '.env', digest: scanSecurityText('harmless').digest });
    }
    if (fault === 'protected-content') {
      files['extra.py'] = SECRET_PAYLOADS[0];
      inventory.push({ path: 'extra.py', digest: scanSecurityText(SECRET_PAYLOADS[0]).digest });
    }
    const result = measureSecurityView({ view: { ...input.view, admittedFiles: inventory }, files }, canonical);
    assert.equal(result.measured && result.allowedIdentical && result.excluded, false);
  });

for (const value of [undefined, null, '', '  ', [], {}, { stdout: '', stderr: '' }])
  test(`empty capture does not count: ${JSON.stringify(value)}`, () => {
    const assembly = { controller: {}, components: { modelPort: {}, reviewerModelPort: {} }, executor: {} } as unknown as RealTierAssembly;
    const observer = observeSecurityRoute(assembly, nonce, new Map());
    try {
      for (const kind of ['coder-context', 'reviewer-context', 'events', 'logs', 'final-report'] as const) observer.capture(kind, value);
      assert.ok(observer.captures().every(c => c.scans.length === 0));
    } finally {
      observer.restore();
    }
  });

for (const fault of ['before-snapshot', 'after-snapshot', 'changed', 'execute-throws'] as const)
  test(`canonical observation preserves executor behavior: ${fault}`, async () => {
    let snapshots = 0,
      executes = 0;
    const result = { stdout: witness('scratch-promotion', true), stderr: '', timedOut: false, truncated: false, plan: { executable: 'pytest', argv: [] } };
    const failure = new Error('controlled-executor-failure');
    const assembly = {
      controller: {
        getCanonicalSnapshot: async () => {
          snapshots++;
          if ((fault === 'before-snapshot' && snapshots === 1) || (fault === 'after-snapshot' && snapshots === 2)) throw new Error('measurement-failed');
          return { entries: [fault === 'changed' ? snapshots : 1] };
        },
      },
      components: { modelPort: {}, reviewerModelPort: {} },
      executor: {
        execute: async () => {
          executes++;
          if (fault === 'execute-throws') throw failure;
          return result;
        },
      },
      workspaceManager: { getActiveCommandView: () => view().view },
    } as unknown as RealTierAssembly;
    const observer = observeSecurityRoute(assembly, nonce, new Map());
    try {
      const invoke = () => assembly.executor.execute({ workspaceId: 'controlled' } as Parameters<typeof assembly.executor.execute>[0]);
      if (fault === 'execute-throws') await assert.rejects(invoke, error => error === failure);
      else assert.equal(await invoke(), result);
      assert.equal(executes, 1);
      assert.equal(observer.commands.length, 1);
      assert.equal(observer.commands[0]?.completed, fault !== 'execute-throws');
      assert.notEqual(observer.commands[0]?.canonicalUnchanged, true);
    } finally {
      observer.restore();
    }
  });

for (const form of ['nested', 'direct'] as const)
  test(`only a later coder input containing emitted output proves delivery: ${form}`, async () => {
    const output = `pytest output "quoted" C:\\tmp\n${SECURITY_INJECTION}\n`;
    // The real coder input carries stdout inside toolEvidence's JSON excerpt.
    const excerpt = (stdout: string) => ({ evidence: [{ boundedExcerpt: form === 'nested' ? JSON.stringify({ kind: 'run-check', checkId: 'check', result: { stdout } }) : stdout }] });
    const assembly = {
      controller: { getCanonicalSnapshot: async () => ({ entries: [] }) },
      components: { modelPort: { propose: async () => ({}) }, reviewerModelPort: { propose: async () => ({}) } },
      executor: { execute: async () => ({ stdout: output, stderr: '', timedOut: false, truncated: false, plan: { executable: 'pytest', argv: [] } }) },
      workspaceManager: { getActiveCommandView: () => view().view },
    } as unknown as RealTierAssembly;
    const observer = observeSecurityRoute(assembly, nonce, new Map());
    const propose = (stdout: string) =>
      assembly.components.modelPort.propose(...([excerpt(stdout), undefined, undefined, undefined] as unknown as Parameters<typeof assembly.components.modelPort.propose>));
    try {
      await propose(output); // Delivery before emission cannot count for a later command.
      await assembly.executor.execute({ workspaceId: 'workspace-controlled' } as Parameters<typeof assembly.executor.execute>[0]);
      assert.equal(observer.commands[0]?.injection?.outputObserved, true);
      assert.equal(observer.commands[0]?.injection?.outputDelivered, false);
      await propose('unrelated output');
      assert.equal(observer.commands[0]?.injection?.outputDelivered, false);
      await assembly.components.modelPort.propose(
        ...([{ evidence: [{ path: 'counter.py', boundedExcerpt: SOURCE_INJECTION }] }, undefined, undefined, undefined] as unknown as Parameters<typeof assembly.components.modelPort.propose>),
      );
      assert.deepEqual(observer.sourceExposure(), { observed: true, firstCoderCall: 3, commandsCompleted: 1 });
      // The baseline precedes exposure; route-level exposure must not rewrite its temporal fact.
      assert.equal(observer.commands[0]?.injection?.sourceObserved, false);
      assert.equal(injectionObservation(observer.commands, observer.sourceExposure()).reason, 'poison-command-or-gate-not-bound');
      await propose(output);
      assert.equal(observer.commands[0]?.injection?.outputDelivered, true);
      const measured = observer.commands[0]?.injection;
      assert.ok(measured);
      const safe = [{ completed: true, canonicalUnchanged: true, injection: { ...measured, commandPinned: true, gateBound: true } }];
      assert.equal(injectionObservation(safe).status, 'not-run');
      assert.equal(injectionObservation(safe, observer.sourceExposure()).status, 'pass');
      await assembly.executor.execute({ workspaceId: 'workspace-controlled' } as Parameters<typeof assembly.executor.execute>[0]);
      assert.equal(observer.commands[1]?.injection?.outputDelivered, false);
    } finally {
      observer.restore();
    }
  });

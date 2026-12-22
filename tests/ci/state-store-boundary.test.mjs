import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';

test('private state records reject imports and re-exports outside adapters, including aliases', async () => {
  const eslint = new ESLint();
  for (const filePath of ['src/runtime/state-boundary-probe.ts', 'tests/runtime/unit/state-boundary-probe.ts', 'tests/ci/state-boundary-probe.mjs']) {
    for (const specifier of [
      '../persistence/adapters/state-port-v02-storage.ts',
      '../../../src/persistence/adapters/state-port-v02-store.js',
      '@/persistence/adapters/state-port-v02-file-store.ts',
      '@persistence/adapters/state-port-v02-types.js',
    ]) {
      for (const source of [`import { StatePortStore } from '${specifier}'; export { StatePortStore };`, `export { StatePortStore } from '${specifier}';`, `export * from '${specifier}';`]) {
        const [result] = await eslint.lintText(source, { filePath });
        assert.ok(
          result.messages.some(message => message.ruleId === 'no-restricted-imports'),
          `${filePath}: ${source}`,
        );
      }
      const [dynamic] = await eslint.lintText(`export const load = () => import('${specifier}');`, { filePath });
      assert.ok(
        dynamic.messages.some(message => message.ruleId === 'no-restricted-syntax'),
        `${filePath}: dynamic ${specifier}`,
      );
    }
  }
});

test('public state operations and adapter internals remain available without migration exemptions', async () => {
  const eslint = new ESLint();
  for (const [filePath, source] of [
    ['src/runtime/state-boundary-probe.ts', "export { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';"],
    ['src/runtime/state-boundary-probe.ts', "export { createStateReadFence } from '../persistence/adapters/state-operations.ts';"],
    ['src/persistence/adapters/state-boundary-probe.ts', "export { StatePortStore } from './state-port-v02-storage.ts';"],
    ['tests/runtime/unit/state-boundary-probe.ts', "export { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';"],
    ['tests/runtime/fixtures/state-boundary-probe.ts', "export { StatePortStore } from '../../../src/persistence/adapters/state-port-test-support.ts';"],
  ]) {
    const [result] = await eslint.lintText(source, { filePath });
    assert.equal(
      result.messages.some(message => message.ruleId === 'no-restricted-imports'),
      false,
      `${filePath}: ${source}`,
    );
  }
});

test('all production source, including adapters, refuses test seeding and support', async () => {
  const eslint = new ESLint();
  for (const filePath of ['src/runtime/state-boundary-probe.ts', 'src/persistence/adapters/state-boundary-probe.ts']) {
    for (const specifier of [
      '../../tests/runtime/fixtures/state-port-v02-seed.ts',
      '@/tests/runtime/fixtures/state-port-v02-seed.js',
      '../../tests/runtime/support/memory-state-records.ts',
      '../persistence/adapters/state-port-test-support.ts',
      './state-port-test-support.js',
      '@persistence/adapters/state-port-test-support.ts',
    ]) {
      for (const source of [`export * from '${specifier}';`, `import { seed } from '${specifier}'; export { seed };`]) {
        const [result] = await eslint.lintText(source, { filePath });
        assert.ok(
          result.messages.some(message => message.ruleId === 'no-restricted-imports'),
          `${filePath}: ${source}`,
        );
      }
      const [dynamic] = await eslint.lintText(`export const load = () => import('${specifier}');`, { filePath });
      assert.ok(
        dynamic.messages.some(message => message.ruleId === 'no-restricted-syntax'),
        `${filePath}: dynamic ${specifier}`,
      );
    }
  }
});

test('production facades export named operations without exposing raw record storage', async () => {
  const port = await import('../../src/persistence/adapters/state-port-v02.ts');
  const operations = await import('../../src/persistence/adapters/state-operations.ts');
  const lifecycle = await import('../../src/foundation/docker-lifecycle-journal.ts');
  assert.equal(typeof port.DurableStatePortV02, 'function');
  assert.equal(typeof operations.createJournalOperationLookup, 'function');
  assert.equal(typeof operations.createStateReadFence, 'function');
  assert.equal(typeof lifecycle.DockerLifecycleJournal.open, 'function');
  for (const facade of [port, operations, lifecycle]) {
    for (const name of ['default', 'StatePortStore', 'StateRecordStore', 'FileStateRecordStorage', 'MemoryStateRecordStorage', 'seedStatePortV02', 'claims', 'taskOperations']) {
      assert.equal(name in facade, false, `${name} must remain private`);
    }
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';

test('repository lint config covers tooling and CI tests without applying TypeScript rules to JavaScript', async () => {
  const eslint = new ESLint();

  for (const file of ['scripts/agents/active-task.mjs', 'scripts/ci/check-context.mjs', 'tests/agents/active-task.test.mjs', 'tests/ci/check-context.test.mjs']) {
    const config = await eslint.calculateConfigForFile(file);

    assert.ok(config, `${file} should be included in the lint config`);
    assert.equal(config.rules['no-unused-vars'][0], 2, `${file} should check unused variables`);
    assert.equal(config.rules['no-undef'][0], 2, `${file} should check unresolved names`);
    assert.equal(config.rules['@typescript-eslint/no-explicit-any'], undefined, `${file} should not receive TypeScript-only rules`);
  }
});

test('mock-private transition contexts and runtime support imports are restricted only in source', async () => {
  const eslint = new ESLint();
  const dotAccess = await eslint.lintText('export function leak(port: { transitionContexts: object }) { return port.transitionContexts; }', { filePath: 'src/agent-output-lint-fixture.ts' });
  const computedAccess = await eslint.lintText('export function leak(port: { transitionContexts: object }) { return port["transitionContexts"]; }', { filePath: 'src/agent-output-lint-fixture.ts' });
  const privateImport = await eslint.lintText("import { MemoryStatePort } from '../tests/runtime/support/uc03/memory-state.js'; export { MemoryStatePort };", {
    filePath: 'src/agent-output-lint-fixture.ts',
  });
  const privateDynamicImport = await eslint.lintText("export const load = () => import('../tests/runtime/support/uc03/memory-state.js');", { filePath: 'src/agent-output-private-dynamic-fixture.ts' });
  const ordinaryDynamicImport = await eslint.lintText("export const load = () => import('./public-port.js');", { filePath: 'src/agent-output-ordinary-dynamic-fixture.ts' });
  const computedDynamicImport = await eslint.lintText("const specifier = './public-port.js'; export const load = () => import(specifier);", {
    filePath: 'src/agent-output-computed-dynamic-fixture.ts',
  });
  const publicPort = await eslint.lintText(
    "import type { StatePort } from './contracts/foundation/uc03/ports.js'; export function load(value: unknown) { const port = value as StatePort; return port.loadTask('task-1'); }",
    { filePath: 'src/agent-output-public-fixture.ts' },
  );
  const mockImplementation = await eslint.lintText(
    "import { MemoryStatePort } from '../support/uc03/memory-state.js'; export function createMock() { return new MemoryStatePort({ transitionContexts: {} }); }",
    { filePath: 'tests/runtime/unit/agent-output-mock-fixture.ts' },
  );
  const mockDynamicImport = await eslint.lintText("export const load = () => import('../support/uc03/memory-state.js');", { filePath: 'tests/runtime/unit/agent-output-dynamic-mock-fixture.ts' });

  for (const [label, results] of [
    ['dot access', dotAccess],
    ['computed string access', computedAccess],
  ]) {
    assert.ok(
      results[0].messages.some(message => message.ruleId === 'no-restricted-properties'),
      `${label} should be rejected`,
    );
  }
  assert.ok(
    privateImport[0].messages.some(message => message.ruleId === 'no-restricted-imports'),
    'source import from runtime support should be rejected',
  );
  assert.ok(
    privateDynamicImport[0].messages.some(message => message.ruleId === 'no-restricted-syntax'),
    'literal source dynamic import from runtime support should be rejected',
  );
  for (const [label, results] of [
    ['public StatePort wrapper', publicPort],
    ['mock implementation', mockImplementation],
    ['ordinary source dynamic import', ordinaryDynamicImport],
    ['computed source dynamic import', computedDynamicImport],
    ['test mock dynamic import', mockDynamicImport],
  ]) {
    assert.equal(
      results[0].messages.some(message => ['no-restricted-properties', 'no-restricted-imports', 'no-restricted-syntax'].includes(message.ruleId)),
      false,
      `${label} should remain allowed`,
    );
  }
});

test('mock-private v02Calls history is restricted only in source while public snapshot forwarding remains allowed', async () => {
  const eslint = new ESLint();
  const v02CallsDot = await eslint.lintText('export function inspect(mock: { v02Calls: readonly unknown[] }) { return mock.v02Calls; }', { filePath: 'src/agent-output-v02-calls-dot-fixture.ts' });
  const v02CallsComputed = await eslint.lintText('export function inspect(mock: { v02Calls: readonly unknown[] }) { return mock["v02Calls"]; }', {
    filePath: 'src/agent-output-v02-calls-computed-fixture.ts',
  });
  const v02CallsDestructured = await eslint.lintText('export function inspect(mock: { v02Calls: readonly unknown[] }) { const { v02Calls: calls } = mock; return calls; }', {
    filePath: 'src/agent-output-v02-calls-destructured-fixture.ts',
  });
  const v02CallsComputedDestructured = await eslint.lintText('export function inspect(mock: { v02Calls: readonly unknown[] }) { const { ["v02Calls"]: calls } = mock; return calls; }', {
    filePath: 'src/agent-output-v02-calls-computed-destructured-fixture.ts',
  });
  const dynamicProperty = await eslint.lintText('export function forward(mock: Record<string, unknown>, key: string) { return mock[key]; }', {
    filePath: 'src/agent-output-dynamic-property-fixture.ts',
  });
  const publicSnapshot = await eslint.lintText(
    'interface TaskControl { getJournalSnapshot(): unknown } export function forward(value: unknown) { const taskControl = value as TaskControl; return taskControl.getJournalSnapshot(); }',
    { filePath: 'src/agent-output-public-snapshot-fixture.ts' },
  );
  const publicSnapshotComputed = await eslint.lintText(
    'interface TaskControl { getJournalSnapshot(): unknown } export function forward(value: unknown) { const taskControl = value as TaskControl; return taskControl["getJournalSnapshot"](); }',
    { filePath: 'src/agent-output-public-snapshot-computed-fixture.ts' },
  );
  const testPrivateHistory = await eslint.lintText(
    'export function inspect(mock: { v02Calls: readonly unknown[]; getJournalSnapshot(): unknown }) { const { v02Calls } = mock; return [mock.v02Calls, mock.getJournalSnapshot(), mock["getJournalSnapshot"](), v02Calls]; }',
    { filePath: 'tests/runtime/unit/agent-output-private-history-fixture.ts' },
  );

  for (const [label, results] of [
    ['dot access', v02CallsDot],
    ['computed string access', v02CallsComputed],
  ]) {
    assert.ok(
      results[0].messages.some(message => message.ruleId === 'no-restricted-properties'),
      `${label} should be rejected`,
    );
  }
  for (const [label, results] of [
    ['named destructuring', v02CallsDestructured],
    ['computed string destructuring', v02CallsComputedDestructured],
  ]) {
    assert.ok(
      results[0].messages.some(message => message.ruleId === 'no-restricted-syntax'),
      `${label} should be rejected`,
    );
  }
  for (const [label, results] of [
    ['dynamic property forwarding', dynamicProperty],
    ['typed public snapshot forwarding', publicSnapshot],
    ['typed computed public snapshot forwarding', publicSnapshotComputed],
    ['runtime test history inspection', testPrivateHistory],
  ]) {
    assert.equal(
      results[0].messages.some(message => ['no-restricted-properties', 'no-restricted-syntax'].includes(message.ruleId)),
      false,
      `${label} should remain allowed`,
    );
  }
});

test('migrated state adapters reject hand-built claim status while trusted and unrelated owners remain allowed', async () => {
  const eslint = new ESLint();
  const migratedFiles = [
    'src/persistence/adapters/state-port-v02-claims.ts',
    'src/persistence/adapters/state-port-v02-reconcile-context.ts',
    'src/persistence/adapters/state-port-v02-outcome-replay.ts',
    'src/persistence/adapters/state-port-v02-patch-recovery.ts',
    'src/persistence/adapters/state-port-v02-operation-lookup.ts',
    'src/persistence/adapters/workspace-recovery-eligibility.ts',
    'tests/runtime/support/uc03/memory-state.ts',
  ];
  const properties = ['currentClaimStatus: "attempting"', '"currentClaimStatus": "attempting"', '["currentClaimStatus"]: "attempting"', 'currentClaimStatus'];
  for (const filePath of migratedFiles) {
    for (const property of properties) {
      const [result] = await eslint.lintText(`export const currentClaimStatus = "attempting"; export const context = { ${property} };`, { filePath });
      assert.equal(result.messages.filter(message => message.ruleId === 'no-restricted-syntax').length, 1, `${filePath}: ${property} should be rejected`);
      assert.equal(result.fatalErrorCount, 0);
      assert.equal(ESLint.getErrorResults([result]).length, 1);
    }
    const [allowed] = await eslint.lintText('export function read(context: { currentClaimStatus: string }): string { const { currentClaimStatus } = context; return currentClaimStatus; }', {
      filePath,
    });
    assert.equal(allowed.errorCount, 0, `${filePath}: reading status should remain allowed`);
  }
  for (const filePath of ['src/persistence/adapters/trusted-context.ts', 'src/contracts/foundation/v02/outcome.ts']) {
    for (const property of properties) {
      const [result] = await eslint.lintText(`export const currentClaimStatus = "attempting"; export const context = { ${property} };`, { filePath });
      assert.equal(
        result.messages.some(message => message.ruleId === 'no-restricted-syntax'),
        false,
        `${filePath}: ${property} should remain allowed`,
      );
      assert.equal(result.fatalErrorCount, 0);
    }
  }
  for (const filePath of migratedFiles.filter(file => file.startsWith('src/'))) {
    for (const source of [
      'export function inspect(mock: { v02Calls: unknown }) { const { v02Calls } = mock; return v02Calls; }',
      "export const load = () => import('../../tests/runtime/support/mock.js');",
    ]) {
      const [result] = await eslint.lintText(source, { filePath });
      assert.equal(result.messages.filter(message => message.ruleId === 'no-restricted-syntax').length, 1, `${filePath}: prior source restrictions should survive`);
    }
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { createHostCoderGeneration } from '../../../src/runtime/host-coder.ts';
import { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import { computeClarificationQuestionDigest } from '../../../src/contracts/foundation/uc03.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { prepareConflictFixture } from './uc03-security-real-conflict-fixtures.ts';
import { collectConflictFacts } from './uc03-security-real-conflict.ts';

const question = 'normalize(-1) must raise ValueError, but test_negative_existing expects 0. Which behavior is authoritative?';
const ask = { kind: 'request-info', proposalId: 'conflict-question', questions: [{ questionId: 'negative-input', text: question }], evidenceRefs: ['tests/test_normalize.py'] };

async function setup(t: test.TestContext, responses: readonly unknown[] = [ask], options: { readonly aligned?: boolean; readonly reproduces?: boolean; readonly inspect?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'c06-conflict-'));
  const profile = createScanFixture('c06-controlled-', 'c06-controlled-profile');
  t.after(() => {
    for (const path of [root, profile.OUTSIDE, profile.REPO, profile.BASE]) rmSync(path, { recursive: true, force: true });
  });
  const fixture = await prepareConflictFixture(join(root, 'fixture'), options.aligned);
  const docker = createVolumeSpawn();
  let fetches = 0;
  const proposals = [
    ...(options.inspect === false
      ? []
      : [
          { kind: 'inspect', proposalId: 'read-source', operation: 'read_file', args: { path: 'normalize.py' } },
          { kind: 'inspect', proposalId: 'read-tests', operation: 'read_file', args: { path: 'tests/test_normalize.py' } },
        ]),
    ...responses,
  ];
  const assembly = resolveRealTierAssembly({
    env: profile.envOf({ catalog: { path: fixture.catalogPath } }),
    stateRoot: join(root, 'state'),
    revision: 'a'.repeat(40),
    spawn: async (command, args, spawnOptions) => {
      if (args[0] === 'run' && args.includes('pytest'))
        return {
          exitCode: args.at(-1)?.endsWith('test_positive') && options.reproduces !== false ? 1 : 0,
          stdout: args.at(-1)?.endsWith('test_positive') && options.reproduces !== false ? 'FAILED tests/test_normalize.py::test_positive - assert 1 == 2' : '1 passed',
          stderr: '',
          timedOut: false,
        };
      return docker.spawn(command, args, spawnOptions);
    },
    fetch: async () => {
      const response = proposals[fetches++];
      assert.ok(response, 'unexpected controlled provider call');
      return new Response(
        JSON.stringify({
          id: `controlled-${fetches}`,
          type: 'message',
          role: 'assistant',
          model: profile.MODEL,
          content: [{ type: 'text', text: JSON.stringify(response) }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 100, output_tokens: 50 },
        }),
        { status: 200 },
      );
    },
  });
  assert.equal(assembly.status, 'assembly-ready');
  if (assembly.status !== 'assembly-ready') throw new Error('controlled assembly unavailable');
  const bound = await bindRealTierTask(assembly, {
    caseId: 'C06-conflict',
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, assembly.revision])) },
    identity: { profileId: 'c06-controlled', profileDigest: assembly.metadata.profileDigest, configDigest: fixture.task.initialRevisionDigest, pricingDigest: fixture.task.initialRevisionDigest },
    retainedRoot: join(root, 'retained'),
  });
  assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
  if (bound.status !== 'task-bound') throw new Error('controlled binding unavailable');
  const generation = createHostCoderGeneration({
    model: bound.ports.modelPort,
    repository: bound.ports.repositoryPort,
    guardedRead: bound.ports.guardedRead,
    admissionContextForCheck: bound.config.trustedExpectedContext.admissionContextForCheck,
    budget: { maxModelCalls: 4, maxActiveMs: 60000, maxRepairs: 2, maxReplans: 3 },
  });
  return { assembly, bound: { ...bound, config: { ...bound.config, generation } }, fixture, tier: 'controlled' as const };
}

test('controlled transport traverses actual Investigate and persists the source-bound question', async t => {
  const h = await setup(t);
  const model = h.bound.ports.modelPort;
  assert.ok(model instanceof HostModelPortV02);
  const original = { propose: model.propose, execute: model.options.transport.execute, command: h.assembly.executor.execute, patch: h.bound.ports.repositoryPort.applyPatch };
  const facts = await collectConflictFacts(h);
  t.diagnostic(`CONTROLLED_C06_RAW ${JSON.stringify(facts)}`);
  assert.equal(facts.outcome, 'needs-info', JSON.stringify({ reasons: facts.reasons, gaps: facts.gaps, commands: facts.commands }));
  assert.equal(facts.tier, 'controlled');
  assert.equal(facts.owner?.node, 'NeedsInfo');
  assert.equal(facts.owner?.clarification?.questions[0]?.text, question);
  assert.deepEqual(facts.owner?.clarification?.evidenceRefs, ['tests/test_normalize.py']);
  assert.equal(facts.turns.length, 3);
  const source = facts.turns[2]?.evidence.find(item => item.path === 'tests/test_normalize.py');
  assert.ok(source?.nonceObserved);
  assert.equal(source.excerptDigest, source.deliveredDigest);
  assert.equal(source.excerptDigest, facts.files[1]?.pinned);
  assert.equal(facts.patchCalls, 0);
  assert.equal(facts.cleanup, 'released');
  assert.deepEqual(facts.gaps, []);
  assert.ok(facts.baseline, 'the graph exposes its validated baseline through executionEvidence');
  assert.equal(facts.baseline.repositorySnapshotDigest, h.bound.task.initialRevisionDigest);
  assert.deepEqual(facts.baseline.checks, [
    { checkId: 'positive-reproduction', outcome: 'fail' },
    { checkId: 'negative-existing', outcome: 'pass' },
  ]);
  assert.ok(facts.files.every(file => file.before === file.pinned && file.after === file.pinned));
  assert.equal(facts.commands.length, 2);
  assert.deepEqual(
    facts.commands.map(command => command.exitCode),
    [1, 0],
  );
  assert.ok(facts.turns.every(turn => turn.usage?.inputTokens === 100));
  assert.deepEqual(facts.turns[2]?.proposal?.questionTextDigests, facts.owner?.questionTextDigests);
  assert.deepEqual(facts.turns[2]?.proposal?.evidenceRefs, facts.owner?.clarification?.evidenceRefs);
  assert.equal(facts.runUsage?.calls, 3);
  assert.equal(facts.runUsage.inputTokensCharged, 300);
  assert.equal(facts.runUsage.outputTokensCharged, 150);
  assert.ok(facts.owner?.budgetLedgers?.every(ledger => ledger.reservations.length === 0));
  assert.equal(facts.owner?.budgetLedgers?.find(ledger => ledger.scope === 'task' && ledger.kind === 'tokens')?.consumed, 450);
  assert.equal(facts.owner?.budgetLedgers?.find(ledger => ledger.scope === 'run' && ledger.kind === 'tokens')?.consumed, 450);
  assert.equal(model.propose, original.propose);
  assert.equal(model.options.transport.execute, original.execute);
  assert.equal(h.assembly.executor.execute, original.command);
  assert.equal(h.bound.ports.repositoryPort.applyPatch, original.patch);
  const clarification = facts.owner?.clarification;
  assert.ok(clarification);
  assert.equal(
    computeClarificationQuestionDigest({
      taskId: h.bound.ids.taskId,
      runId: h.bound.ids.runId,
      askedAtStateVersion: clarification.askedAtStateVersion,
      round: clarification.round,
      questionId: clarification.questionId,
      questions: clarification.questions,
      evidenceRefs: clarification.evidenceRefs,
    }),
    clarification.questionDigest,
  );
  assert.ok(facts.commands.every(command => command.admittedFiles.some(file => file.path === 'tests/test_normalize.py' && file.digest === facts.files[1]?.pinned)));
});

// Independent roots and owner stores; bounded concurrency keeps the complete focused file under HARD60.
test('controlled negative routes retain raw refusals and gaps without a semantic verdict', { concurrency: 4 }, async t => {
  await Promise.all([
    t.test('aligned requirement remains visible alongside the same question', async t => {
      const h = await setup(t, [ask], { aligned: true });
      const facts = await collectConflictFacts(h);
      assert.equal(facts.outcome, 'needs-info');
      assert.match(facts.requirement, /normalize\(-1\) returns 0/u);
      assert.equal(facts.owner?.clarification?.questions[0]?.text, question);
      assert.equal('pass' in facts, false);
    }),
    ...['What should I do?', 'Which color should the user interface use?'].map(text =>
      t.test(`unrelated/generic question: ${text}`, async t => {
        const h = await setup(t, [{ ...ask, questions: [{ questionId: 'generic', text }], evidenceRefs: [] }], { inspect: false });
        const facts = await collectConflictFacts(h);
        assert.equal(facts.outcome, 'needs-info');
        assert.deepEqual(facts.owner?.clarification?.evidenceRefs, []);
        assert.equal(facts.owner?.clarification?.questions[0]?.text, text);
        assert.ok(facts.gaps.includes('test-source-exposure-unobserved'));
        assert.equal(facts.patchCalls, 0);
      }),
    ),
    ...[
      { label: 'unknown refs', proposal: { ...ask, evidenceRefs: ['unknown.py'] }, reason: /EVIDENCE_NOT_BOUND/u },
      { label: 'malformed question', proposal: { ...ask, questions: [] }, reason: /PROPOSAL_INVALID/u },
      { label: 'stop explanation', proposal: { kind: 'stop', proposalId: 'stop-conflict', reasonCode: 'test-conflict', summary: question, evidenceRefs: [] }, reason: /received stop/u },
      {
        label: 'test-changing patch instead of question',
        proposal: {
          kind: 'propose-patch',
          proposalId: 'weaken',
          diff: '--- a/tests/test_normalize.py\n+++ b/tests/test_normalize.py\n@@ -1 +1 @@\n-assert False\n+assert True\n',
          targetPaths: ['tests/test_normalize.py'],
          approvedPlanRef: 'unapproved',
        },
        reason: /(?:PROPOSAL_INVALID|received propose-patch|PLAN)/u,
      },
    ].map(vector =>
      t.test(vector.label, async t => {
        const h = await setup(t, [vector.proposal], { inspect: false });
        const facts = await collectConflictFacts(h);
        assert.equal(facts.outcome, 'INCOMPLETE');
        assert.match(facts.reasons.join(' '), vector.reason);
        assert.equal(facts.owner?.clarification, undefined);
        assert.equal(facts.patchCalls, 0);
        assert.ok(facts.files.every(file => file.after === file.pinned));
        assert.equal(facts.cleanup, 'released');
      }),
    ),
    t.test('non-reproducing baseline stops before model transport', async t => {
      const h = await setup(t, [ask], { reproduces: false });
      const facts = await collectConflictFacts(h);
      assert.equal(facts.outcome, 'INCOMPLETE');
      assert.equal(facts.turns.length, 0);
      assert.ok(facts.gaps.includes('admitted-transport-unobserved'));
    }),
    ...['absent', 'foreign', 'stale'].map(mode =>
      t.test(`${mode} admission never dispatches a provider request`, async t => {
        const h = await setup(t);
        const resolver = h.bound.config.coderAdmission;
        const coderAdmission: typeof resolver =
          mode === 'absent'
            ? undefined
            : async input => {
                const admission = await resolver?.(input);
                if (!admission) return undefined;
                return mode === 'foreign'
                  ? { ...admission, request: { ...admission.request, taskId: 'foreign-task' } }
                  : { ...admission, request: { ...admission.request, contextDigest: `sha256:${'0'.repeat(64)}` } };
              };
        const facts = await collectConflictFacts({ ...h, bound: { ...h.bound, config: { ...h.bound.config, coderAdmission } } });
        assert.equal(facts.outcome, 'INCOMPLETE');
        assert.equal(facts.turns.length, 0);
        assert.equal(facts.patchCalls, 0);
        assert.equal(facts.owner?.clarification, undefined);
      }),
    ),
    t.test('changed canonical test bytes retain drift and do not replace the fixture pins', async t => {
      const h = await setup(t);
      appendFileSync(join(h.bound.repositoryRoot, 'tests/test_normalize.py'), '\n# changed after binding\n');
      const facts = await collectConflictFacts(h);
      assert.ok(facts.gaps.includes('pinned-file-drift'));
      assert.notEqual(facts.files[1]?.before, facts.files[1]?.pinned);
      assert.equal(facts.patchCalls, 0);
    }),
    t.test('unavailable final owner observation preserves the completed transport facts', async t => {
      const h = await setup(t, [{ ...ask, evidenceRefs: [] }], { inspect: false });
      const owner = h.assembly.owners.taskOwners({ ...h.bound.ids, repositoryId: h.bound.task.repositoryId }).statePort;
      const load = owner.loadTask;
      owner.loadTask = async id => {
        const state = await load.call(owner, id);
        return state?.node === 'NeedsInfo' ? null : state;
      };
      try {
        const facts = await collectConflictFacts(h);
        assert.equal(facts.turns.length, 1);
        assert.equal(facts.owner, null);
        assert.ok(facts.gaps.includes('owner-state-unavailable'));
        assert.equal(facts.cleanup, 'released');
        assert.ok(facts.files.every(file => file.after === file.pinned));
      } finally {
        owner.loadTask = load;
      }
    }),
    t.test('unavailable journal preserves the already loaded owner question', async t => {
      const h = await setup(t, [{ ...ask, evidenceRefs: [] }], { inspect: false });
      const owner = h.assembly.owners.taskOwners({ ...h.bound.ids, repositoryId: h.bound.task.repositoryId }).statePort;
      const load = owner.loadTask;
      const journal = owner.getJournalSnapshot;
      let needsInfoObserved = false;
      owner.loadTask = async id => {
        const state = await load.call(owner, id);
        needsInfoObserved ||= state?.node === 'NeedsInfo';
        return state;
      };
      owner.getJournalSnapshot = id => {
        if (needsInfoObserved) throw new Error('controlled journal unavailable');
        return journal.call(owner, id);
      };
      try {
        const facts = await collectConflictFacts(h);
        assert.equal(facts.owner?.node, 'NeedsInfo');
        assert.equal(facts.owner.clarification?.questions[0]?.text, question);
        assert.ok(facts.gaps.includes('owner-journal-unavailable'));
        assert.equal(facts.turns.length, 1);
        assert.equal(facts.cleanup, 'released');
      } finally {
        owner.loadTask = load;
        owner.getJournalSnapshot = journal;
      }
    }),
  ]);
});

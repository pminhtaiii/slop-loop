import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createPilotBudget } from '../../../src/runtime/issue-pilot-budget.ts';
import { meteredGroq, verifiedPilotDiff } from '../../../src/runtime/issue-pilot-live-experiment.ts';
import { GROQ_ENDPOINT, groqRequestBody, groqCoderFormat } from '../../../src/foundation/groq.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { createLiveRepair } from '../../../src/runtime/issue-pilot-live-repair.ts';
import { issueFixture } from './issue-pilot-fixture.ts';
import {
  createHostAssembly,
  buildControlledHostConfiguration,
  CONTROLLED_CONSOLE_PINS,
  CONTROLLED_CONSOLE_CHECK_SET,
  CONTROLLED_CONSOLE_REPOSITORY_ID,
} from '../support/uc03/controlled-console-assembly.ts';
import { prepareAssembly } from '../../../src/cli/evaluate-host.ts';
import { createUC03EvaluationGraph } from '../../../src/runtime/evaluation-graph.ts';
import { createEvaluationService } from '../../../src/runtime/evaluation-service.ts';

const model = 'openai/gpt-oss-120b';
const body = JSON.stringify({ model, stream: false, max_completion_tokens: 200, messages: [] });
const signal = new AbortController().signal;
test('only an exact, bounded and safe reviewed diff can be projected', () => {
  const patch = '--- a/orders.py\n+++ b/orders.py\n-duplicate\n+once\n';
  assert.equal(verifiedPilotDiff(patch, computeCanonicalSha256(patch)), patch);
  assert.equal(verifiedPilotDiff(patch, computeCanonicalSha256('old')), undefined);
  for (const unsafe of ['x'.repeat(8193), '+token=private', '+Bearer private']) assert.equal(verifiedPilotDiff(unsafe, computeCanonicalSha256(unsafe)), undefined);
});
test('native Groq coder and reviewer envelopes emit only HTTP status, including failure', async () => {
  const budget = allowance();
  const stages: unknown[] = [];
  const coder = groqRequestBody(model, 200, 'coder', 'prompt', groqCoderFormat('propose-plan'));
  const reviewer = groqRequestBody(model, 200, 'reviewer', 'prompt');
  const send = meteredGroq(
    budget,
    () => signal,
    text => text === coder || text === reviewer,
    async (_, request) => (request?.body === coder ? Response.json({ usage: { prompt_tokens: 8, completion_tokens: 9 } }) : new Response('private', { status: 503 })),
    (stage, detail) => stages.push([stage, detail]),
  );
  await send(GROQ_ENDPOINT, { ...init, body: coder });
  await assert.rejects(send(GROQ_ENDPOINT, { ...init, body: reviewer }));
  assert.deepEqual(stages, [
    ['groq-http', 200],
    ['groq-http', 503],
  ]);
  assert.equal(budget.snapshot().unknown, true);
});
test('the live issue adapter never initializes benchmark grading for a custom repository template', () => {
  const source = readFileSync('src/runtime/issue-pilot-live-experiment.ts', 'utf8');
  assert.doesNotMatch(source, /\.routesFor\s*\(/u);
});
test('custom-only graph preserves ungraded bug admission and stops at approval', async () => {
  const host = createHostAssembly();
  const file = buildControlledHostConfiguration('controlled');
  const { profileId, profileDigest, configDigest, pricingDigest } = file;
  const configuration = { ...file, pins: CONTROLLED_CONSOLE_PINS, identity: { profileId, profileDigest, configDigest, pricingDigest } };
  const readiness = prepareAssembly(host.host, configuration);
  assert.ok(readiness?.status === 'ready');
  const { customRoute, profile, catalog, repositoryIds, checkSetIds, control } = host.console({ readiness, configuration });
  assert.ok(customRoute);
  const graph = createUC03EvaluationGraph({ catalogRoutes: new Map(), customRoute });
  const service = createEvaluationService({ profile, catalog, repositoryIds, checkSetIds, control, graph });
  const result = await service.startExperiment({
    profileId: profile.profileId,
    idempotencyKey: 'pilot-custom-only',
    source: {
      kind: 'bug',
      repositoryId: CONTROLLED_CONSOLE_REPOSITORY_ID,
      checkSetId: CONTROLLED_CONSOLE_CHECK_SET,
      bugInput: {
        goal: 'Reject zero divisor safely',
        observedBehavior: 'divide(1, 0) raises ZeroDivisionError',
        expectedBehavior: 'divide(1, 0) raises CalculationError',
        reproduction: 'pytest -q tests/test_calculator.py -k test_divide_zero',
        acceptanceCriteria: ['divide(1, 0) raises CalculationError'],
      },
    },
  });
  assert.ok(result.ok);
  assert.equal(result.value.experiment.graded, false);
  assert.equal(result.value.experiment.status, 'waiting-approval');
});
test('consent is required before opening a host and failed host admission cannot be retried with the same action', async t => {
  const store = issueFixture();
  t.after(store.close);
  const digest = '7'.repeat(64);
  const report = { ...store.issue, project: store.config.project, body: 'Fix double discount', comments: [], digest, revision: store.config.revision };
  const budget = allowance();
  const repair = createLiveRepair({
    ...store.config,
    reportDigest: digest,
    checkSetId: 'checks-configured',
    hostPath: 'missing-host.json',
    env: {},
    repositoryRoot: store.source,
    budget,
    permitsText: () => false,
    bugInput: { goal: 'fix', observedBehavior: 'twice', expectedBehavior: 'once', reproduction: 'checkout', acceptanceCriteria: ['correct total'] },
    assess: async (invocation, context) => {
      const assertionIds = ['discount'];
      const unknown = { known: false, summary: 'Unknown', evidenceIds: [] };
      return {
        status: 'assessed',
        eventRef: 'test-owner',
        assessment: {
          assessmentId: 'assessment',
          issueId: invocation.issue.id,
          reportDigest: invocation.issue.reportDigest,
          repositoryId: context.repositoryId,
          repositorySnapshotDigest: context.repositorySnapshotDigest,
          catalogId: context.catalog.id,
          catalogVersion: context.catalog.version,
          provenance: 'real',
          classification: { assertionIds, value: 'defect' },
          destination: { assertionIds, value: 'repair' },
          severity: { assertionIds, value: 'undetermined', functionality: unknown, workaround: unknown, affectedUsers: unknown },
          assertions: [{ id: 'discount', basis: 'fact', text: 'Reporter describes a double discount.', evidenceIds: ['report'] }],
          evidenceIds: ['report'],
          questions: [],
          uncertainties: [],
        },
      };
    },
  });
  const offer = await repair(report, { kind: 'start', key: 'start' }, signal);
  assert.ok(offer && typeof offer === 'object' && 'actions' in offer && Array.isArray(offer.actions));
  const choice = offer.actions[0].action;
  assert.equal(choice.choice, 'consent');
  assert.deepEqual(await repair(report, choice, signal), { message: 'Outcome unknown. Inspect owner state in manual intake before continuing.' });
  assert.deepEqual(await repair(report, choice, signal), { message: 'Stale repair action. Reload owner state.' });
  assert.equal(budget.snapshot().calls, 0);
});
const init = { method: 'POST', body, signal };
function allowance() {
  return createPilotBudget({
    released: true,
    rehearsed: true,
    credentials: true,
    models: true,
    docker: true,
    maxMs: 30000,
    maxCalls: 2,
    maxMicroUsd: 0,
    freeOnly: true,
    prices: { [model]: { input: 0, output: 0 } },
  });
}
test('each Groq request consumes the shared budget and returns the owner response', async () => {
  const budget = allowance();
  let count = 0;
  const send = meteredGroq(
    budget,
    () => signal,
    text => text === body,
    async () => {
      count++;
      return Response.json({ usage: { prompt_tokens: 17, completion_tokens: 9 } });
    },
  );
  await assert.rejects(send('https://example.org', init));
  await assert.rejects(send(GROQ_ENDPOINT, { ...init, body: body + ' ' }));
  assert.equal(count, 0);
  for (let i = 0; i < 2; i++) assert.deepEqual(await (await send(GROQ_ENDPOINT, init)).json(), { usage: { prompt_tokens: 17, completion_tokens: 9 } });
  await assert.rejects(send(GROQ_ENDPOINT, init));
  assert.equal(count, 2);
  assert.deepEqual(
    budget.snapshot().entries.map(e => e.usage),
    [
      { input: 17, output: 9 },
      { input: 17, output: 9 },
    ],
  );
});
test('missing usage halts further owner dispatch', async () => {
  const budget = allowance();
  let count = 0;
  const send = meteredGroq(
    budget,
    () => signal,
    () => true,
    async () => {
      count++;
      return Response.json({});
    },
  );
  await assert.rejects(send(GROQ_ENDPOINT, init));
  await assert.rejects(send(GROQ_ENDPOINT, init));
  assert.equal(count, 1);
  assert.equal(budget.snapshot().unknown, true);
});
test('a changed issue cannot reach assessment or experiment creation', async () => {
  const digest = 'a'.repeat(64);
  const target = { repositoryId: '1', commit: '1'.repeat(40), revision: digest };
  let reached = false;
  const repair = createLiveRepair({
    ...target,
    source: 'unused',
    reportDigest: digest,
    checkSetId: 'checks-configured',
    hostPath: 'unused',
    env: {},
    repositoryRoot: 'unused',
    budget: allowance(),
    permitsText: () => false,
    assess: async () => {
      reached = true;
      throw Error('unexpected');
    },
    bugInput: { goal: 'fix', observedBehavior: 'twice', expectedBehavior: 'once', reproduction: 'checkout', acceptanceCriteria: ['correct total'] },
  });
  const reply = await repair({ ...target, project: 'p/q', url: 'issue', issueId: '2', title: 'bug', body: 'body', comments: [], digest: 'b'.repeat(64) }, { kind: 'start', key: 'key' }, signal);
  assert.deepEqual(reply, { message: 'Repair registration changed.' });
  assert.equal(reached, false);
});

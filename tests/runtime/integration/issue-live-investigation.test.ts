import assert from 'node:assert/strict';
import test from 'node:test';
import { createUC01RealModelAdapter, getTrustedUC01ModelDelivery } from '../../../src/uc01/real-model.ts';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Evidence, sha256Text } from '../../../src/uc01/contracts.ts';
import { repairInput, assessed, type Assess } from '../../../src/runtime/issue-pilot-admission.ts';
import { createPilotBudget } from '../../../src/runtime/issue-pilot-budget.ts';
import { createLiveInvestigation } from '../../../src/runtime/issue-pilot-live-investigation.ts';

test('live investigation binds source, validates production admission and denies undisclosed payload before IO', async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'pilot-investigation-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'store');
  mkdirSync(source);
  const names = ['discounts.py', 'orders.py', 'pricing.py', 'test_store.py'];
  for (const name of names) writeFileSync(join(source, name), 'pass');
  const revision = sha256Text('{' + names.map(n => JSON.stringify(n) + ': "pass"').join(', ') + '}');
  const registration = { source, revision, repositoryId: '123', commit: 'a'.repeat(40) };
  const model = 'gemini-3.5-flash-lite';
  const budget = createPilotBudget({
    released: true,
    rehearsed: true,
    models: true,
    docker: true,
    credentials: true,
    maxMs: 30000,
    maxCalls: 2,
    maxMicroUsd: 0,
    freeOnly: true,
    prices: { [model]: { input: 0, output: 0 } },
  });
  let seen = '';
  const { investigation, assess } = createLiveInvestigation({
    ...registration,
    budget,
    model,
    storeRoot: join(root, 'state'),
    apiKey: 'disabled-test-only',
    permitsText: text => {
      seen = text;
      return false;
    },
  });
  const report = {
    ...registration,
    title: 'Checkout',
    body: 'Checkout double discount',
    comments: [],
    digest: 'b'.repeat(64),
    issueId: '33',
    url: 'https://github.com/demo/store/issues/1',
    project: 'demo/store',
  };
  const input = repairInput(report, 'task1', 'real');
  const signal = new AbortController().signal;
  assert.equal(investigation.open(input, signal).ports.provenance, 'real');
  assert.throws(() => investigation.open(repairInput({ ...report, repositoryId: '321' }, 'task1', 'real'), signal));
  const outcome = await assess(input.invocation, input.context, signal);
  assert.equal(outcome.status, 'denied', JSON.stringify(outcome));
  assert.ok(seen.includes(report.body));
  assert.equal(budget.snapshot().unknown, false);
  assert.equal(budget.snapshot().calls, 0);
  let calls = 0;
  const adapter = createUC01RealModelAdapter({
    gemini: true,
    model,
    apiKey: 'test',
    endpoint: 'https://test.invalid/models',
    pricing: { pricingId: 'test', denominator: 1, inputRate: 1, outputRate: 1 },
    permitsText: text => text.includes(report.body),
    responseLanguage: 'en',
    async meter(parent, send) {
      if (calls > 0) return budget.dispatch(model, { input: 20, output: 10 }, parent, async stop => ({ value: undefined, usage: await send(stop) }));
      assert.deepEqual(await send(parent), { input: 15, output: 7 });
      await assert.rejects(send(parent), /duplicate/);
    },
    fetch: async (_url, init) => {
      calls++;
      assert.equal(init?.signal?.aborted, false);
      if (calls === 2) return new Response('sensitive error text', { status: 429 });
      return Response.json({
        usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 4, thoughtsTokenCount: 3, totalTokenCount: 22 },
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'invalid' }] } }],
      });
    },
  });
  assert.equal(getTrustedUC01ModelDelivery(adapter), undefined);
  const run = () =>
    adapter.proposeAssessment(
      { ...input.context, invocationId: 'task1', operationId: 'op', requestId: 'request', deadlineEpochMs: Date.now() + 10000 },
      { kind: 'admitted', admissionRef: 'test', requestId: 'request', contextDigest: 'a'.repeat(64) },
      { role: 'triage', invocation: input.invocation, evidence: [], priorQuestions: [], catalog: input.context.catalog, reservationRef: 'reserve' },
    );
  const value = await run();
  assert.equal(calls, 1);
  assert.ok(value && typeof value === 'object' && 'reasonCode' in value && value.reasonCode === 'invalid-model-output');
  assert.deepEqual(await run(), { kind: 'failure', eventRef: 'uc01-model', reasonCode: 'provider-http-429', status: 'uncertain' });
  assert.equal(budget.snapshot().unknown, true);
  await run();
  assert.equal(calls, 2);
  writeFileSync(join(source, 'pricing.py'), 'changed');
  assert.throws(() => investigation.open(input, signal));
});
test('repair revalidates only real citations admitted by UC01 alongside the original report', async () => {
  const report = {
    title: 'Checkout',
    body: 'Checkout double discount',
    comments: [],
    digest: 'b'.repeat(64),
    issueId: '33',
    url: 'https://github.com/demo/store/issues/1',
    project: 'demo/store',
    revision: 'c'.repeat(64),
    commit: 'd'.repeat(40),
    repositoryId: '123',
  };
  const citation: Evidence = {
    kind: 'repository',
    id: 'code',
    sourceRef: 'orders.py',
    contentDigest: sha256Text('code'),
    safeExcerptRef: 'excerpt',
    provenance: 'real',
    repository: { repositoryId: '123', snapshotDigest: report.revision, path: 'orders.py', startLine: 1, endLine: 1, fileDigest: sha256Text('code') },
    questionId: undefined,
  };
  const run = (entries?: Evidence[], evidenceIds = ['report', 'code']) => {
    const assess: Assess = async (invocation, context, _signal, onCitations) => {
      if (entries) onCitations?.(entries);
      const decision = { assertionIds: ['discount'] },
        unknown = { known: false, summary: 'Unknown', evidenceIds: [] };
      return {
        status: 'assessed',
        eventRef: 'owner-event',
        assessment: {
          assessmentId: 'assessment',
          issueId: invocation.issue.id,
          reportDigest: invocation.issue.reportDigest,
          repositoryId: context.repositoryId,
          repositorySnapshotDigest: context.repositorySnapshotDigest,
          catalogId: context.catalog.id,
          catalogVersion: context.catalog.version,
          provenance: 'real',
          classification: { ...decision, value: 'defect' },
          destination: { ...decision, value: 'repair' },
          severity: { ...decision, value: 'undetermined', functionality: unknown, workaround: unknown, affectedUsers: unknown },
          assertions: [{ id: 'discount', basis: 'inference', text: 'Reporter describes a double discount.', evidenceIds }],
          evidenceIds,
          questions: [],
          uncertainties: [],
        },
      };
    };
    return assessed(assess, report, 'task1', 'real', new AbortController().signal);
  };
  assert.equal(await run([citation]), true);
  assert.equal(await run(), false);
  assert.equal(await run([{ ...citation, id: 'other' }]), false);
  assert.equal(await run([{ ...citation, provenance: 'mock' }]), false);
  assert.ok(citation.repository);
  assert.equal(await run([{ ...citation, repository: { ...citation.repository, snapshotDigest: 'f'.repeat(64) } }]), false);
  assert.equal(await run([citation], ['code']), false);
});

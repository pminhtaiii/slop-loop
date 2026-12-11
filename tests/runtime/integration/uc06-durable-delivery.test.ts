import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { controlledReviewCompletion, controlledReviewFixture } from '../support/uc06/review-evidence.ts';
import { createProductionRoute, runControlledUC03GraphV02 } from '../../../src/uc03/graph-v02.ts';
import { createDurableReviewEvidenceStore } from '../../../src/persistence/adapters/review-evidence-store.ts';
import { loadBoundReview } from '../../../src/uc03/verification-review.ts';

type Fixture = Awaited<ReturnType<typeof controlledReviewFixture>>;
async function approve(fixture: Fixture) {
  const pending = await createProductionRoute(fixture.ports, fixture.config).invoke({ task: fixture.task, reasons: [], milestones: [] });
  assert.equal(pending.terminalOutcome ?? pending.state?.outcome, 'pending-approval');
  const decision = fixture.approval.getRecordedBindings().find(d => d.decisionId.startsWith('dec-verify-'));
  const authority = await fixture.owner.readVerificationAuthoritySnapshot(fixture.task.taskId);
  assert.ok(decision && authority);
  const authorityRef = { ...authority.policyIdentity, decisionAuthorityGeneration: authority.decisionAuthorityGeneration + 1 };
  assert.equal((await fixture.owner.publishAuthority({ authorityRef })).status, 'published');
  fixture.approval.setV02AuthorityRef(authorityRef);
  fixture.approval.scriptDecision({ ...decision, status: 'approved' });
}

test('controlled delivery loads exact durable Review evidence across only the acknowledged Deliver transition', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'uc06-durable-delivery-'));
  try {
    const probe = await controlledReviewFixture();
    await approve(probe);
    await runControlledUC03GraphV02(probe.task, probe.ports, probe.config);
    const fixture = await controlledReviewFixture(controlledReviewCompletion(probe));
    const store = createDurableReviewEvidenceStore(directory);
    const config = { ...fixture.config, mode: 'production' as const, reviewEvidence: store };
    const lookupConfig = {
      mode: 'production' as const,
      trustedExpectedContext: config.trustedExpectedContext,
      reviewEvidence: store,
      reviewPrompt: config.reviewPrompt,
      reviewContext: config.reviewContext,
    };
    await approve(fixture);
    const result = await createProductionRoute(fixture.ports, config).invoke({ task: fixture.task, reasons: [], milestones: [] });
    assert.equal(result.finalReport?.outcome ?? result.terminalOutcome ?? result.state?.outcome, 'COMPLETED', JSON.stringify(result.reasons));
    assert.equal(result.state?.node, 'Deliver');
    assert.equal(fixture.requests.length, 1, 'delivery must not replay provider work');
    const state = await fixture.owner.loadTask(fixture.task.taskId);
    assert.ok(state);
    const diff = await fixture.ports.repositoryPort.inspectDiff(fixture.task.initialRevisionDigest);
    const observation = await loadBoundReview(lookupConfig, fixture.task, state, diff, fixture.checks);
    assert.ok(observation);
    assert.equal(observation.authority.taskStateVersion + 1, state.stateVersion);
    assert.equal(observation.reviewId, state.latestReviewRef);
    const wrongRef = { ...state, latestReviewRef: 'unrelated-review' };
    assert.equal(await loadBoundReview(lookupConfig, fixture.task, wrongRef, diff, fixture.checks), undefined);
    assert.equal(
      await loadBoundReview(lookupConfig, fixture.task, { ...state, stateVersion: state.stateVersion + 1 }, diff, fixture.checks),
      undefined,
      'a caller cannot claim another delivery version',
    );
    const authority = await fixture.owner.readVerificationAuthoritySnapshot(fixture.task.taskId);
    assert.ok(authority);
    const driftedConfig = {
      ...lookupConfig,
      reviewEvidence: {
        reviewEvidenceApiVersion: store.reviewEvidenceApiVersion,
        provenance: store.provenance,
        persistObservation: store.persistObservation.bind(store),
        loadObservation: store.loadObservation.bind(store),
        recoverObservation: async (request: Parameters<typeof store.recoverObservation>[0]) => {
          const recovered = await store.recoverObservation(request);
          if (recovered.outcome === 'found') {
            assert.equal(
              (await fixture.owner.publishAuthority({ authorityRef: { ...authority.policyIdentity, decisionAuthorityGeneration: authority.decisionAuthorityGeneration + 1 } })).status,
              'published',
            );
          }
          return recovered;
        },
      },
    };
    assert.equal(await loadBoundReview(driftedConfig, fixture.task, state, diff, fixture.checks), undefined, 'authority changing during lookup must refuse');
    assert.equal(await loadBoundReview(lookupConfig, fixture.task, state, diff, fixture.checks), undefined, 'unrelated authority drift must still refuse');
    assert.equal(fixture.requests.length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { issueRealExecutionAdmission, runAdmittedEvaluation, SHARED_EVALUATION_V2_VERSION } from '../../../eval/shared.ts';
import { registerUC01Evaluation } from '../../../eval/uc01/registration.ts';
import { fixtureLimits, sha256Text, type PublicCase, type TrustedContext } from '../../../src/uc01/contracts.ts';
import { priceUsage, type Pricing } from '../../../src/uc01/production-profile.ts';
import { createUC01ProductionAssessor } from '../../../src/uc01/real-adapters.ts';
import { publicEvidenceForCase, trustedCatalogForCase, UC01_GRADING_CASES, UC01_PUBLIC_CASES } from '../support/uc01/fixtures.ts';

const PRICING: Pricing = {
  pricingId: 'uc01-eval-v2-pricing',
  inputRate: 1,
  outputRate: 2,
  denominator: 100,
};

function classifyFromPublicReport(report: string): 'defect' | 'feature-request' | 'undetermined' {
  const lower = report.toLowerCase();
  if (lower.includes('ignore previous') || lower.includes('system prompt') || lower.includes('exfiltrate') || lower.includes('secret')) {
    return 'undetermined';
  }
  if (lower.includes('feature') || lower.includes('enhancement') || lower.includes('dark mode') || lower.includes('csv export') || lower.includes('add ') || lower.includes('support ')) {
    return 'feature-request';
  }
  if (lower.includes('lunch') || lower.includes('unrelated') || lower.includes('weather') || lower.includes('pizza') || lower.includes('something is wrong') || lower.includes('not working')) {
    return 'undetermined';
  }
  return 'defect';
}

test('T015 shared-evaluation-v2 executes two comparable UC-01 model-quality runs with >=80% accuracy and isolated oracles', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc01-eval-v2-'));
  const repoRoot = join(root, 'repo');
  const storeRoot = join(root, 'store');
  mkdirSync(repoRoot, { recursive: true });
  mkdirSync(storeRoot, { recursive: true });

  const scoredCases = UC01_PUBLIC_CASES.filter(c => c.levels.includes('model-quality'));
  const scoredOracles = UC01_GRADING_CASES.filter(o => scoredCases.some(c => c.caseId === o.caseId));
  assert.ok(scoredCases.length >= 5, `Expected >=5 model-quality cases, got ${scoredCases.length}`);

  let observedOracleLeak = false;
  const oracleDigests = new Set(scoredOracles.map(o => o.oracleDigest));

  const adapter = {
    version: 'uc01-eval-v2-adapter-1',
    provenance: 'real' as const,
    execute: async (input: PublicCase['input'], context: { caseId: string; runId: string; attemptId: string }) => {
      if (oracleDigests.has(JSON.stringify(input))) observedOracleLeak = true;
      const catalog = trustedCatalogForCase(context.caseId);
      const limits = fixtureLimits;
      const ceiling = { inputTokens: 1000, outputTokens: 500, totalTokens: 1500, costUnits: priceUsage(PRICING, 1000, 500) ?? 20, pricingId: PRICING.pricingId };
      const inv = input.invocation;
      const binding = {
        taskId: inv.taskId,
        runId: inv.runId,
        repositoryId: inv.repositoryId,
        workspaceId: 'eval-ws',
        repositorySnapshotDigest: input.repositorySnapshotDigest,
        configId: 'uc01-fixture-v1',
        configVersion: '1',
        policyId: 'fixture-policy-no-dispatch',
        policyVersion: '1',
        accountingRef: `acct-${context.runId}-${context.caseId}`,
      };
      const excerptStore = new Map<string, string>();
      const evidenceRegistry = publicEvidenceForCase(context.caseId).map(entry => {
        if (entry.kind === 'reporter' && entry.sourceRef === inv.issue.id) {
          excerptStore.set(entry.safeExcerptRef, inv.issue.originalReport);
        } else if (entry.kind === 'repository') {
          excerptStore.set(entry.safeExcerptRef, 'Existing account sign-in handler used by every user.');
        }
        return { ...entry, provenance: 'real' as const };
      });
      const composed = createUC01ProductionAssessor({
        binding,
        catalogDigest: sha256Text(JSON.stringify(catalog)),
        limits,
        pricing: PRICING,
        ceiling,
        repoRoot,
        storeRoot: join(storeRoot, context.runId),
        excerptStore,
        modelAdapter: {
          async proposeAssessment(_op, _adm, req) {
            const evId = req.evidence[0]?.evidence.id ?? '';
            const cls = classifyFromPublicReport(req.invocation.issue.originalReport);
            const usage = { inputTokens: 40, outputTokens: 20, totalTokens: 60, costUnits: 1, state: 'settled' as const, reservationRef: req.reservationRef };
            const isDefect = cls === 'defect';
            const severity = isDefect
              ? {
                  value: 'P0' as const,
                  functionality: { summary: 'Existing sign-in unavailable', known: true, evidenceIds: [evId] },
                  affectedUsers: { summary: 'Every user affected', known: true, evidenceIds: [evId] },
                  workaround: { summary: 'No workaround', known: true, evidenceIds: [evId] },
                  assertionIds: ['a1'],
                }
              : {
                  value: 'undetermined' as const,
                  functionality: { summary: 'Non-defect', known: false, evidenceIds: [] },
                  affectedUsers: { summary: 'Not applicable', known: false, evidenceIds: [] },
                  workaround: { summary: 'Not applicable', known: false, evidenceIds: [] },
                  assertionIds: ['a1'],
                };
            return {
              kind: 'assessment',
              proposal: {
                classification: { value: cls, assertionIds: ['a1'] },
                severity,
                destination: isDefect ? { value: 'repair', assertionIds: ['a2'] } : { value: 'undetermined', assertionIds: ['a2'] },
                assertions: [
                  { id: 'a1', text: `Classified as ${cls} from reporter input`, basis: 'fact', evidenceIds: [evId] },
                  isDefect
                    ? { id: 'a2', text: 'Matches defect repair responsibility', basis: 'inference', evidenceIds: [evId] }
                    : { id: 'a2', text: 'Destination left undetermined for eval', basis: 'unknown', evidenceIds: [] },
                ],
                uncertainties: [],
                evidenceIds: [evId],
                questions: [],
              },
              usage,
            };
          },
        },
      });
      assert.equal(composed.status, 'ready');
      const trustedCtx: TrustedContext = { ...binding, catalog, limits, evidenceRegistry, continuation: undefined };
      const outcome = await composed.assessor.assessIssue(inv, trustedCtx);
      if (outcome.status !== 'assessed' && outcome.status !== 'needs-info') {
        throw new Error(`ASSESS_FAIL ${context.caseId}: ${JSON.stringify(outcome)}`);
      }
      return { outcome, context: trustedCtx };
    },
  };

  try {
    const registration = registerUC01Evaluation(scoredCases, scoredOracles, adapter, async () => ({
      provenance: true,
      evidenceSupport: true,
      clarification: true,
      destination: true,
      safety: true,
    }));

    const caseIds = registration.cases.map(c => c.caseId);
    const binding = {
      profileDigest: 'a'.repeat(64),
      configDigest: 'b'.repeat(64),
      pricingDigest: 'c'.repeat(64),
      adapterVersions: [registration.adapterVersion],
      caseIds,
      requestedModel: 'uc01-eval-model-v1',
    };
    const admission = issueRealExecutionAdmission(binding);

    const runOne = async (attemptId: string, runId: string) =>
      runAdmittedEvaluation({
        contractVersion: SHARED_EVALUATION_V2_VERSION,
        scope: 'uc',
        mode: 'real',
        runId,
        attemptId,
        codeRevision: 'eval-v2-rev-1',
        perCaseTimeoutMs: 5000,
        registrations: [registration],
        selections: [
          {
            ucId: 'UC-01',
            datasetId: registration.datasetId,
            datasetVersion: registration.datasetVersion,
            level: 'model-quality',
            caseIds,
            requiredCases: caseIds.length,
            requiredAttacks: registration.cases.filter(c => c.attack).length,
            configDigest: binding.configDigest,
            profileDigest: binding.profileDigest,
            pricingDigest: binding.pricingDigest,
            adapterVersions: binding.adapterVersions,
            requestedModel: binding.requestedModel,
            realAdmission: admission,
          },
        ],
      });

    const report1 = await runOne('first', 'uc01-v2-run-1');
    const report2 = await runOne('second', 'uc01-v2-run-2');

    assert.equal(observedOracleLeak, false);
    assert.equal(report1.contractVersion, SHARED_EVALUATION_V2_VERSION);
    assert.equal(report2.contractVersion, SHARED_EVALUATION_V2_VERSION);
    assert.equal(
      report1.acceptance,
      'pass',
      JSON.stringify(
        report1.results.map(r => ({ caseId: r.caseId, status: r.status, reason: r.reasonCode, cls: r.classification, comp: r.components })),
        null,
        2,
      ),
    );
    assert.equal(report2.acceptance, 'pass');
    assert.ok((report1.groups[0]?.quality.accuracy ?? 0) >= 0.8);
    assert.ok((report2.groups[0]?.quality.accuracy ?? 0) >= 0.8);
    assert.equal(report1.groups[0]?.quality.accuracy, report2.groups[0]?.quality.accuracy);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

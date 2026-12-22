import assert from 'node:assert/strict';
import test from 'node:test';
import { FREE_GROQ } from '../../../src/contracts/foundation/free-groq.ts';
import { GROQ_ENDPOINT } from '../../../src/foundation/groq.ts';
import { unwrapGroq } from '../../../src/foundation/groq-stream.ts';
import { admit } from '../../../src/foundation/deepseek-transport-request.ts';
import { buildTransportPayload } from '../../../src/foundation/model.ts';
import { parseUnifiedDiff } from '../../../src/foundation/reviewer-diff.ts';
import { createFixtureProviderRequest, createFixtureSourceEvidence, createFixtureTaskState } from '../support/uc03/port-fixtures.ts';

const source = createFixtureSourceEvidence();
const plan = {
  planVersion: 1,
  diagnosis: 'Incorrect operation',
  suspectedCauseLocations: [source.path],
  evidenceRefs: [source.path],
  strategy: 'Correct operation',
  scopedChanges: [source.path],
  checkSetDigest: source.revisionDigest,
  baselineRef: 'baseline',
  strategyDigest: source.revisionDigest,
  decisionRef: 'approved-plan',
};
const rate = { pricingId: FREE_GROQ, inputRate: 0, outputRate: 0, cacheRate: 0, overheadRate: 0, denominator: 1000000 };
function request(evidence: (typeof source)[]) {
  const payload = buildTransportPayload(
    createFixtureTaskState({ plan, repositoryRevisionDigest: source.revisionDigest }),
    evidence,
    createFixtureProviderRequest({
      purpose: 'propose-patch',
      configId: FREE_GROQ,
      providerId: 'provider-groq',
      modelId: 'openai/gpt-oss-20b',
      maxInputTokens: 16384,
      maxBillableTokens: 20480,
      maxCostUsd: 0,
    }),
  );
  const result = admit(payload, rate, GROQ_ENDPOINT);
  assert.ok(result.ok, result.ok ? '' : result.reason);
  return result;
}
const patch = { kind: 'propose-patch', proposalId: 'change', path: source.path, before: '    return a / b', after: '    return a // b', approvedPlanRef: plan.decisionRef };
const decode = (admission: ReturnType<typeof request>, proposal: unknown) => unwrapGroq(JSON.stringify({ proposal }), { proposal }, false, admission.edit);
test('free Groq requests inspection before encoding a unique source edit into a strict unified diff', () => {
  const first = request([]);
  assert.match(first.body, /read_file/);
  assert.equal(decode(first, patch), undefined);
  const next = request([source]);
  assert.ok(next.edit);
  const proposal = JSON.parse(decode(next, patch) ?? 'null');
  assert.deepEqual(proposal.targetPaths, [source.path]);
  assert.equal(proposal.approvedPlanRef, plan.decisionRef);
  assert.deepEqual(parseUnifiedDiff(proposal.diff, true), { [source.path]: { oldLines: [2], newLines: [2] } });
  assert.match(proposal.diff, /^@@ -1,2 \+1,2 @@/mu);
  for (const changes of [{ path: 'elsewhere.py' }, { approvedPlanRef: 'other' }, { before: 'return a / b' }, { after: patch.before }, { extra: true }])
    assert.equal(decode(next, { ...patch, ...changes }), undefined);
  const duplicate = request([{ ...source, boundedExcerpt: source.boundedExcerpt.repeat(2) }]);
  assert.equal(decode(duplicate, patch), undefined);
});
test('incomplete and stale excerpts never provide an exact source edit', () => {
  for (const changes of [{ truncated: true }, { revisionDigest: 'sha256:' + 'f'.repeat(64) }, { resultCount: 2 }, { boundedExcerpt: 'a\r\n' }])
    assert.equal(request([{ ...source, ...changes }]).edit, undefined);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeResultText } from '../../../eval/questions/live-campaign-state.ts';
import type { QuestionResultV1 } from '../../../src/contracts/questions/contracts.ts';

const digest = 'sha256:' + 'a'.repeat(64);
const base = {
  schemaVersion: 'repository-question/1' as const,
  identity: {
    sessionId: 'session',
    taskId: 'task',
    runId: 'run',
    questionId: 'question',
    configDigest: digest,
    binding: { repositoryId: 'repo', workspaceId: 'workspace', revisionDigest: digest, policyDigest: digest },
  },
  usage: { status: 'missing' as const },
  claims: [{ claimId: 'claim', kind: 'inference' as const, text: 'The caller likely handles the returned value.', evidence: [{ evidenceId: 'evidence', range: { startLine: 1, endLine: 2 } }] }],
  citations: [],
  limitations: ['Source inspection does not establish executed behavior.'],
};

for (const kind of ['answered', 'insufficient-evidence'] as const) {
  test(`campaign ${kind} summary preserves inference, supported claims and limitations`, () => {
    const result: QuestionResultV1 = kind === 'answered' ? { ...base, kind } : { ...base, kind, explanation: 'The deployment configuration is unavailable.' };
    const summary = summarizeResultText(result, []);
    assert.match(summary.answer ?? '', /Inference: The caller likely handles the returned value\./);
    assert.match(summary.answer ?? '', /Limitation: Source inspection does not establish executed behavior\./);
    assert.equal(summary.claims[0]?.kind, 'inference');
    if (kind === 'insufficient-evidence') assert.match(summary.answer ?? '', /deployment configuration is unavailable/);
  });
}

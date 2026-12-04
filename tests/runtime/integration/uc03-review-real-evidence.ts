/** Refuses missing, tampered, misbound or behaviorally unsupported reviewer evidence. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PINNED_MODEL } from './uc03-success-real-provider.ts';
import { artifactName, bindingOf, digestOf, parseReceipt, sameBinding, RECORD_SCHEMA, receiptName, SHA256, SAFE_ID } from './uc03-success-real-record.ts';
import { REVIEW_CASES, judgeReviewArtifact, type ReviewArtifact } from './uc03-review-real-record.ts';
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export function checkReviewEvidence(dir: string): { exitCode: 0 | 2; output: string } {
  try {
    const c: unknown = JSON.parse(readFileSync(join(dir, 'campaign.json'), 'utf8'));
    if (
      !record(c) ||
      c.schemaVersion !== RECORD_SCHEMA ||
      c.passed !== true ||
      !record(c.bindings) ||
      typeof c.campaignId !== 'string' ||
      !SAFE_ID.test(c.campaignId) ||
      !Array.isArray(c.records) ||
      !Array.isArray(c.caseArtifacts)
    )
      throw new Error('campaign');
    const bindings: Record<string, string> = {};
    for (const [key, value] of Object.entries(c.bindings)) {
      if (typeof value !== 'string') throw new Error('binding');
      bindings[key] = value;
    }
    const binding = bindingOf(bindings);
    if (
      !/^[a-f0-9]{40}$/u.test(binding.candidateSha) ||
      binding.candidateSha !== c.candidateSha ||
      !SHA256.test(binding.profileDigest) ||
      !SHA256.test(binding.endpointDigest) ||
      binding.model !== PINNED_MODEL
    )
      throw new Error('binding');
    for (const stage of ['preflight', 'conformance']) {
      const rows = c.records.filter(r => record(r) && r.stage === stage);
      if (rows.length !== 1 || rows[0]?.outcome !== 'pass') throw new Error('stage');
    }
    const receipt = parseReceipt(JSON.parse(readFileSync(join(dir, '..', receiptName(c.campaignId)), 'utf8')));
    if (!receipt || receipt.campaignId !== c.campaignId || receipt.outcome !== 'conformed' || !sameBinding(receipt.binding, binding)) throw new Error('receipt');
    const rows = c.records.filter(r => record(r) && r.stage === 'case');
    if (rows.length !== 3 || c.caseArtifacts.length !== 3) throw new Error('coverage');
    let source: string | undefined;
    for (const caseId of REVIEW_CASES) {
      if (rows.filter(r => r.caseId === caseId && r.outcome === 'pass').length !== 1) throw new Error('case');
      const refs = c.caseArtifacts.filter(r => record(r) && r.caseId === caseId),
        ref = refs[0];
      if (refs.length !== 1 || !record(ref) || ref.attempt !== 1 || ref.kind !== 'evidence' || ref.path !== artifactName(caseId, 1, 'evidence')) throw new Error('tuple');
      const text = readFileSync(join(dir, String(ref.path)), 'utf8');
      if (digestOf(text) !== ref.digest) throw new Error('digest');
      const artifact = JSON.parse(text) as ReviewArtifact;
      if (artifact.caseId !== caseId || artifact.campaignId !== c.campaignId || artifact.attempt !== 1 || !sameBinding(artifact.binding, binding) || !judgeReviewArtifact(artifact, source))
        throw new Error('judge');
      if (caseId === 'C14') source = text;
    }
    return { exitCode: 0, output: 'EVIDENCE_CLEAN 3 case(s)' };
  } catch {
    return { exitCode: 2, output: 'EVIDENCE_INVALID review campaign' };
  }
}

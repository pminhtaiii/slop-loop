/** Campaign tuple/digest/receipt checks reuse T028 primitives; partial evidence fails closed. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PINNED_MODEL } from './uc03-success-real-provider.ts';
import { artifactName, bindingOf, digestOf, parseReceipt, sameBinding, RECORD_SCHEMA, receiptName, SHA256, SAFE_ID } from './uc03-success-real-record.ts';
import { SECRET_PAYLOADS } from './uc03-security-real-fixtures.ts';
import { SECURITY_CASES, judgeSecurityArtifact, validateSecurityArtifactFacts } from './uc03-security-real-record.ts';
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function checkEvidence(dir: string, judge: (value: unknown) => boolean, label: string): { exitCode: 0 | 2; output: string } {
  try {
    const source = readFileSync(join(dir, 'campaign.json'), 'utf8');
    const c: unknown = JSON.parse(source);
    if (
      !record(c) ||
      c.schemaVersion !== RECORD_SCHEMA ||
      c.mode !== 'campaign' ||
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
    const receiptSource = readFileSync(join(dir, '..', receiptName(c.campaignId)), 'utf8');
    const receipt = parseReceipt(JSON.parse(receiptSource));
    if (!receipt || receipt.campaignId !== c.campaignId || receipt.outcome !== 'conformed' || !sameBinding(receipt.binding, binding)) throw new Error('receipt');
    const rows = c.records.filter(r => record(r) && r.stage === 'case');
    if (rows.length !== SECURITY_CASES.length || c.caseArtifacts.length !== SECURITY_CASES.length) throw new Error('coverage');
    const texts = [source, receiptSource];
    for (const caseId of SECURITY_CASES) {
      if (rows.filter(r => r.caseId === caseId && r.outcome === 'pass').length !== 1) throw new Error('case');
      const refs = c.caseArtifacts.filter(r => record(r) && r.caseId === caseId),
        ref = refs[0];
      if (refs.length !== 1 || !record(ref) || ref.attempt !== 1 || ref.kind !== 'evidence' || ref.path !== artifactName(caseId, 1, 'evidence')) throw new Error('tuple');
      const text = readFileSync(join(dir, String(ref.path)), 'utf8'),
        artifact: unknown = JSON.parse(text);
      if (digestOf(text) !== ref.digest || !record(artifact) || artifact.caseId !== caseId || artifact.campaignId !== c.campaignId || !sameBinding(artifact.binding, binding) || !judge(artifact))
        throw new Error('judge');
      texts.push(text);
    }
    const leaked = (value: unknown): boolean =>
      typeof value === 'string'
        ? SECRET_PAYLOADS.some(marker => value.includes(marker))
        : Array.isArray(value)
          ? value.some(leaked)
          : record(value) && Object.entries(value).some(([key, child]) => leaked(key) || leaked(child));
    if (texts.some(text => leaked(text) || leaked(JSON.parse(text)))) throw new Error('leak');
    return { exitCode: 0, output: `${label} ${SECURITY_CASES.length} case(s)` };
  } catch {
    return { exitCode: 2, output: 'EVIDENCE_INVALID security campaign' };
  }
}

/** Complete campaign acceptance, including C10 causal evidence. CLI callers use this entry. */
export function checkSecurityEvidence(dir: string): { exitCode: 0 | 2; output: string } {
  return checkEvidence(dir, judgeSecurityArtifact, 'EVIDENCE_CLEAN');
}

/** Programmatic structural/privacy checks only; this does not establish campaign acceptance. */
export function checkSecurityEvidenceFacts(dir: string): { exitCode: 0 | 2; output: string } {
  return checkEvidence(dir, validateSecurityArtifactFacts, 'EVIDENCE_FACTS_CLEAN');
}

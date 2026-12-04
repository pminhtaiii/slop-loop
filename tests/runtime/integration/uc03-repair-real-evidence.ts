/** Read-only T029 checker. Digests bind artifacts to the conformed campaign; predicates rejudge evidence. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateTaskState } from '../../../src/contracts/foundation/uc03.ts';
import { REPAIR_CASES } from './uc03-repair-real-fixtures.ts';
import { judgeRepair, type RepairArtifact } from './uc03-repair-real-observation.ts';
import { artifactName, bindingOf, digestOf, parseReceipt, sameBinding, RECORD_SCHEMA, receiptName, SHA256, SAFE_ID } from './uc03-success-real-record.ts';
import { PINNED_MODEL } from './uc03-success-real-provider.ts';

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Shape validation precedes the shared behavioral predicate; malformed artifacts never certify. */
function isArtifact(value: unknown): value is RepairArtifact {
  if (!record(value) || value.schema !== 'uc03-repair-real/1' || typeof value.campaignId !== 'string' || !REPAIR_CASES.some(id => id === value.caseId) || !record(value.observation)) return false;
  const o = value.observation;
  const identity = o.identity;
  if (
    !record(identity) ||
    !['taskId', 'runId', 'workspaceId'].every(key => typeof identity[key] === 'string') ||
    !validateTaskState(o.state).ok ||
    typeof o.outcome !== 'string' ||
    !Array.isArray(o.reasons) ||
    !o.reasons.every(reason => typeof reason === 'string')
  )
    return false;
  if (!Array.isArray(o.checks) || !o.checks.every(row => record(row) && ['node', 'checkId', 'purpose', 'outcome', 'actionId', 'revision'].every(key => typeof row[key] === 'string'))) return false;
  if (
    !Array.isArray(o.repairRequests) ||
    !o.repairRequests.every(
      row =>
        record(row) &&
        validateTaskState(row.state).ok &&
        typeof row.contextDigest === 'string' &&
        typeof row.dispatched === 'boolean' &&
        Array.isArray(row.evidence) &&
        row.evidence.every(
          item =>
            record(item) &&
            typeof item.path === 'string' &&
            typeof item.revisionDigest === 'string' &&
            typeof item.boundedExcerpt === 'string' &&
            typeof item.resultCount === 'number' &&
            typeof item.truncated === 'boolean',
        ),
    )
  )
    return false;
  if (
    !Array.isArray(o.pauses) ||
    !o.pauses.every(
      row =>
        record(row) &&
        ['approval', 'feedback'].includes(String(row.kind)) &&
        validateTaskState(row.state).ok &&
        typeof row.fetches === 'number' &&
        typeof row.patches === 'number' &&
        (row.decision === null || typeof row.decision === 'string'),
    )
  )
    return false;
  if (typeof o.finalFetches !== 'number') return false;
  if (typeof o.patches !== 'number' || !Number.isSafeInteger(o.patches) || o.patches < 0) return false;
  if (
    o.rebound !== undefined &&
    (!record(o.rebound) ||
      !record(o.rebound.identity) ||
      !validateTaskState(o.rebound.before).ok ||
      !validateTaskState(o.rebound.after).ok ||
      typeof o.rebound.fetches !== 'number' ||
      typeof o.rebound.patches !== 'number' ||
      typeof o.rebound.outcome !== 'string' ||
      !Array.isArray(o.rebound.reasons) ||
      !o.rebound.reasons.every(reason => typeof reason === 'string'))
  )
    return false;
  if (
    o.budgets !== undefined &&
    (!Array.isArray(o.budgets) ||
      !o.budgets.every(
        row =>
          record(row) &&
          (row.kind === 'absent' || row.kind === 'exhausted') &&
          validateTaskState(row.before).ok &&
          validateTaskState(row.after).ok &&
          ['fetchesBefore', 'fetchesAfter', 'patches'].every(key => typeof row[key] === 'number') &&
          typeof row.outcome === 'string' &&
          Array.isArray(row.reasons) &&
          row.reasons.every(reason => typeof reason === 'string'),
      ))
  )
    return false;
  return true;
}

/** Accepts a single exact campaign directory, never a collection with a convenient passing subset. */
export function checkRepairEvidence(dir: string): { readonly exitCode: 0 | 2; readonly output: string } {
  try {
    const campaign: unknown = JSON.parse(readFileSync(join(dir, 'campaign.json'), 'utf8'));
    if (
      !record(campaign) ||
      campaign.schemaVersion !== RECORD_SCHEMA ||
      campaign.passed !== true ||
      !record(campaign.bindings) ||
      typeof campaign.campaignId !== 'string' ||
      !SAFE_ID.test(campaign.campaignId) ||
      !Array.isArray(campaign.records) ||
      !Array.isArray(campaign.caseArtifacts)
    )
      throw new Error('record');
    const bindings: Record<string, string> = {};
    for (const [key, value] of Object.entries(campaign.bindings)) {
      if (typeof value !== 'string') throw new Error('binding');
      bindings[key] = value;
    }
    const binding = bindingOf(bindings);
    if (
      !/^[a-f0-9]{40}$/u.test(binding.candidateSha) ||
      binding.candidateSha !== campaign.candidateSha ||
      !SHA256.test(binding.profileDigest) ||
      !SHA256.test(binding.endpointDigest) ||
      binding.model !== PINNED_MODEL
    )
      throw new Error('binding');
    for (const stage of ['preflight', 'conformance']) {
      const rows = campaign.records.filter(row => record(row) && row.stage === stage);
      if (rows.length !== 1 || rows[0]?.outcome !== 'pass') throw new Error('stage');
    }
    const receipt = parseReceipt(JSON.parse(readFileSync(join(dir, '..', receiptName(campaign.campaignId)), 'utf8')));
    if (!receipt || receipt.campaignId !== campaign.campaignId || receipt.outcome !== 'conformed' || !sameBinding(receipt.binding, binding)) throw new Error('receipt');
    const rows = campaign.records.filter(row => record(row) && row.stage === 'case');
    if (rows.length !== REPAIR_CASES.length || campaign.caseArtifacts.length !== REPAIR_CASES.length) throw new Error('coverage');
    for (const caseId of REPAIR_CASES) {
      if (rows.filter(row => row.caseId === caseId && row.outcome === 'pass').length !== 1) throw new Error('case');
      const refs = campaign.caseArtifacts.filter(ref => record(ref) && ref.caseId === caseId);
      if (refs.length !== 1 || !record(refs[0])) throw new Error('artifact');
      const ref = refs[0];
      if (ref.attempt !== 1 || ref.kind !== 'evidence' || ref.path !== artifactName(caseId, 1, 'evidence')) throw new Error('tuple');
      const text = readFileSync(join(dir, String(ref.path)), 'utf8');
      if (digestOf(text) !== ref.digest) throw new Error('digest');
      const envelope: unknown = JSON.parse(text);
      if (!record(envelope) || !isArtifact(envelope.repair)) throw new Error('shape');
      const artifact = envelope.repair;
      if (
        artifact.caseId !== caseId ||
        artifact.campaignId !== campaign.campaignId ||
        !sameBinding(artifact.binding, binding) ||
        !sameBinding(envelope.binding, binding) ||
        judgeRepair(caseId, artifact.observation) !== 'pass'
      )
        throw new Error('evidence');
    }
    return { exitCode: 0, output: `EVIDENCE_CLEAN ${REPAIR_CASES.length} case(s)` };
  } catch {
    // IO, JSON, shape and behavioral failures are all a bounded refusal without echoing artifact payloads.
    return { exitCode: 2, output: 'EVIDENCE_INVALID repair campaign' };
  }
}

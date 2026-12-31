/** Supervised handoff is a single journaled effect. Confirmation never dispatches a second write. */
import type { PullIdentity } from './task-pr-github.ts';
import type { WatchRecord } from './task-pr-store.ts';
import { currentPolicy, type WatchOptions } from './task-pr-policy.ts';
import { digest } from './task-state.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { report } from './task-pr-feedback.ts';

interface Intent {
  readonly identity: PullIdentity;
  readonly id: string;
  readonly head: string;
  readonly baseTip: string;
}
/** The trusted host reads successful local verification and internal review receipts.
 * Each receipt must name the exact commit. unblocked excludes only the draft flag. */
export interface HandoffHost {
  proof(identity: PullIdentity, head: string, baseTip: string): unknown;
  promote(intent: Intent): Promise<void>;
  confirm(intent: Intent): Promise<'confirmed' | 'ambiguous'>;
}

function settled(record: WatchRecord): boolean {
  const { observation: o, operation } = record;
  const findings = o.findings;
  if (!Array.isArray(findings) || o.investigation !== 'assessed' || record.repair || record.conversations?.some(c => c.status !== 'confirmed') || (operation && operation.status !== 'confirmed'))
    return false;
  const feedback = report(record);
  if ((feedback && feedback.conversationStatus !== 'settled') || o.proposal || o.pendingProposal) return false;
  return findings.every((row: unknown) => isObj(row) && (row.settled === true || row.category === 'information' || row.category === 'resolved' || row.disposition === 'decline'));
}

function eligible(record: WatchRecord, host: HandoffHost, settings: WatchOptions): Intent | undefined {
  const { identity, observation: o } = record;
  const { head, baseTip, findings } = o;
  if (
    record.phase !== 'active' ||
    record.followUp ||
    o.draft !== true ||
    o.mergeable !== true ||
    typeof head !== 'string' ||
    typeof baseTip !== 'string' ||
    !['checks-passed', 'local-only'].includes(String(o.status)) ||
    !settled(record)
  )
    return;
  const proof = host.proof(structuredClone(identity), head, baseTip);
  if (!isObj(proof) || proof.unblocked !== true || proof.head !== head || proof.baseTip !== baseTip || proof.verification !== head || proof.spec !== head || proof.standards !== head) return;
  if (o.status === 'local-only') {
    const target = { ...identity.target, baseTip };
    const policy = currentPolicy(settings.ownerPolicy?.(identity.projectId, structuredClone(target)), target);
    if (!policy?.noCI || policy.owner !== o.source || policy.version !== o.version || policy.workflows?.length || policy.checks?.length) return;
  }
  return { identity, head, baseTip, id: digest([identity, head, baseTip, o.evidence, findings, o.source, o.version]) };
}

export async function handoff(
  record: WatchRecord,
  settings: WatchOptions,
  allowed: () => boolean,
  checkpoint: (r: WatchRecord) => Promise<void>,
  refresh: (includeReady: boolean) => Promise<void>,
): Promise<void> {
  const host = settings.handoff;
  if (record.phase !== 'active') return;
  if (record.ready?.status === 'pending' && !host) {
    record.ready.status = 'ambiguous';
    record.phase = 'ambiguous';
    return;
  }
  if (!host) return;
  if (record.followUp) {
    if (record.observation.draft === false && settled(record) && ['checks-passed', 'local-only'].includes(String(record.observation.status))) {
      record.phase = 'handoff';
      record.readOnly = true;
    }
    return;
  }
  let journal = record.ready;
  if (!journal) {
    const intent = eligible(record, host, settings);
    if (!intent) return;
    if (record.mode !== 'automatic' || settings.monitorOnly || !record.supervisedTip || record.readOnly) {
      record.observation.eligible = true;
      return;
    }
    if (!allowed()) return;
    journal = { id: intent.id, head: intent.head, baseTip: intent.baseTip, status: 'pending', localOnly: record.observation.status === 'local-only' };
    record.ready = journal;
    await checkpoint(record);
    await refresh(false);
    if (!allowed() || eligible(record, host, settings)?.id !== intent.id || !allowed()) {
      delete record.ready;
      return;
    }
    await host.promote(structuredClone(intent)).catch(() => undefined);
    await refresh(true);
  }
  if (journal.status !== 'pending') return;
  const { head, baseTip, id } = journal;
  const o = record.observation;
  const confirmed =
    record.phase === 'active' &&
    o.head === head &&
    o.baseTip === baseTip &&
    o.draft === false &&
    (await host.confirm({ identity: structuredClone(record.identity), head, baseTip, id }).catch(() => 'ambiguous')) === 'confirmed';
  journal.status = confirmed ? 'confirmed' : 'ambiguous';
  record.phase = confirmed ? 'handoff' : 'ambiguous';
  record.readOnly = true;
}

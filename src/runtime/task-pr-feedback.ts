/** Serialize one approved conversation effect per poll, with durable intent and read-back. */
import { digest } from './task-state.ts';
import type { WatchRecord } from './task-pr-store.ts';
import type { PullIdentity } from './task-pr-github.ts';
import { isObj } from './workspace-ui-repair-request.ts';

export interface ConversationAction {
  id: string;
  head: string;
  kind: 'reply' | 'resolve';
  finding: string;
  version: string;
  thread?: string;
  body?: string;
}

export interface ConversationHost {
  send(request: ConversationAction, identity: PullIdentity): Promise<void>;
  /** Require read-only evidence attributing this exact operation to the configured account. */
  confirm(request: ConversationAction, identity: PullIdentity): Promise<'confirmed' | 'ambiguous'>;
}
export interface ConversationReceipt extends ConversationAction {
  status: 'pending' | 'confirmed' | 'ambiguous';
}
function findings(record: WatchRecord) {
  const rows = record.observation.findings;
  return Array.isArray(rows) ? rows.filter(isObj) : [];
}
/** A changed conversation cannot regain a prior grant just by reverting its text or branch. */
export function withdraw(record: WatchRecord, all = false): void {
  const { successor, observation, identity } = record;
  if (!successor?.replies) return;
  const rows = findings(record);
  for (const source of successor.findings) {
    const row = rows.find(item => item.id === source.id);
    const drift =
      all ||
      observation.head !== successor.commit ||
      observation.baseTip !== identity.target.baseTip ||
      !row ||
      row.version !== source.version ||
      row.thread !== source.thread ||
      row.outdated ||
      row.category !== 'correction';
    if (
      drift ||
      (source.thread &&
        rows.some(
          item =>
            item.thread === source.thread &&
            item.id !== source.id &&
            !record.conversations?.some(
              r => r.kind === 'reply' && r.finding === source.id && r.head === successor.commit && item.author === identity.target.account && item.bodyDigest === digest(r.body),
            ),
        ))
    )
      source.withdrawn = true;
  }
}
/** Resolution changes the thread flag, but must leave every comment intact. */
function resolutionId(record: WatchRecord, thread: string, head: string, finding: string, version: string) {
  const comments = findings(record)
    .filter(row => row.thread === thread)
    .map(row => [row.id, row.openVersion]);
  return digest([record.identity, head, 'resolve', finding, version, comments]);
}
function next(record: WatchRecord): ConversationAction | undefined {
  const { successor, operation, observation, identity } = record;
  if (
    !successor?.replies ||
    !successor.findings.length ||
    operation?.kind !== 'push' ||
    operation.status !== 'confirmed' ||
    operation.head !== successor.commit ||
    observation.head !== successor.commit ||
    observation.baseTip !== identity.target.baseTip ||
    !['checks-passed', 'local-only'].includes(String(observation.status))
  )
    return;
  const rows = findings(record);
  const receipts = record.conversations ?? [];
  for (const source of successor.findings) {
    const current = rows.find(row => row.id === source.id);
    if (source.withdrawn || !current || current.version !== source.version || current.thread !== source.thread || current.resolved || current.outdated || current.category !== 'correction') continue;
    const head = successor.commit;
    const reply = receipts.find(r => r.head === head && r.finding === source.id && r.kind === 'reply' && r.status === 'confirmed');
    const thread = source.thread;
    if (
      thread &&
      rows.some(row => row.thread === thread && row.id !== source.id && !(reply?.status === 'confirmed' && row.author === identity.target.account && row.bodyDigest === digest(reply.body)))
    )
      continue;
    const kind = reply ? 'resolve' : 'reply';
    if (reply && (!visible(record, reply) || !thread || !successor.resolutions || receipts.some(r => r.head === head && r.thread === thread && r.kind === 'resolve' && r.status === 'confirmed')))
      continue;
    const id = reply && thread ? resolutionId(record, thread, head, source.id, source.version) : digest([identity, head, kind, source.id, source.version]);
    const file = source.file.replaceAll('\x60', '%60');
    const body =
      'Addressed ' +
      current.url +
      ' in https://github.com/' +
      identity.target.repository +
      '/commit/' +
      head +
      ' (\x60' +
      file +
      '\x60). ' +
      successor.passed +
      ' checks passed. Standards and Spec passed. Evidence ' +
      successor.evidence +
      '.';
    return { id, kind, head, finding: source.id, version: source.version, ...(thread ? { thread } : {}), ...(kind === 'reply' ? { body } : {}) };
  }
  return undefined;
}
function visible(record: WatchRecord, action: ConversationAction) {
  const rows = findings(record);
  const target = rows.find(row => row.id === action.finding && row.thread === action.thread);
  if (record.observation.head !== action.head || record.observation.baseTip !== record.identity.target.baseTip || !target || target.outdated) return false;
  if (action.kind === 'resolve')
    return !!action.thread && target.resolved === true && target.openVersion === action.version && action.id === resolutionId(record, action.thread, action.head, action.finding, action.version);
  return target.version === action.version && rows.filter(row => row.thread === action.thread && row.author === record.identity.target.account && row.bodyDigest === digest(action.body)).length === 1;
}

export async function settle(
  record: WatchRecord,
  host: ConversationHost | undefined,
  allowed: () => boolean,
  checkpoint: (r: WatchRecord) => Promise<void>,
  refresh: () => Promise<void>,
): Promise<void> {
  const last = record.conversations?.at(-1);
  if (!host && last?.status === 'pending') {
    last.status = 'ambiguous';
    record.phase = 'ambiguous';
  }
  if (!host || last?.status === 'ambiguous' || record.phase !== 'active') return;
  const pending = last?.status === 'pending';
  const action = pending ? last : next(record);
  if (!action) return;
  const receipt: ConversationReceipt = pending ? last : { ...action, status: 'pending' };
  if (!pending) {
    if (!allowed()) return;
    (record.conversations ??= []).push(receipt);
    await checkpoint(record);
    await refresh();
    if (!allowed() || digest(next(record) ?? null) !== digest(action)) {
      // The journaled intent never reached transport. Do not spend it after a later resume.
      record.conversations?.pop();
      withdraw(record, true);
      return;
    }
    await host.send(structuredClone(action), structuredClone(record.identity)).catch(() => undefined);
    await refresh();
  }
  const confirmed = record.phase === 'active' && visible(record, action) && (await host.confirm(structuredClone(action), structuredClone(record.identity)).catch(() => 'ambiguous')) === 'confirmed';
  receipt.status = confirmed ? 'confirmed' : 'ambiguous';
  if (!confirmed) record.phase = 'ambiguous';
}
/** Hide an already addressed source only while its version and attributable evidence still match. */
export function report(record: WatchRecord): { conversationStatus: string; conversations: Pick<ConversationReceipt, 'kind' | 'status' | 'finding'>[] } | undefined {
  const { successor, observation } = record;
  if (!successor?.findings.length) return;
  const rows = findings(record);
  const receipts = (record.conversations ?? []).filter(r => r.head === successor.commit);
  const settled = new Set<string>();
  if (observation.head === successor.commit && observation.baseTip === record.identity.target.baseTip) {
    for (const source of successor.findings) {
      const current = rows.find(row => row.id === source.id && row.thread === source.thread);
      if (!current || current.openVersion !== source.version || current.outdated) continue;
      const actions = receipts.filter(r => r.finding === source.id);
      if (actions.some(r => r.status !== 'confirmed')) continue;
      const reply = actions.find(r => r.kind === 'reply');
      const others = rows.filter(row => row.thread === source.thread && row.id !== source.id);
      const replied = reply && others.some(row => row.author === record.identity.target.account && row.bodyDigest === digest(reply.body));
      if (!source.thread) {
        if (current.disposition === 'decline' || (replied && (current.category === 'correction' || current.category === 'information'))) settled.add(source.id);
        continue;
      }
      // A person can resolve an unchanged thread even when Studio had no permission to write.
      const resolution = actions.find(r => r.kind === 'resolve');
      if (current.resolved === true && (reply ? replied && others.length === 1 : !others.length) && (!resolution || visible(record, resolution))) settled.add(source.id);
    }
  }
  for (const row of rows) if (settled.has(String(row.id))) row.settled = true;
  for (const key of ['proposal', 'pendingProposal']) {
    const proposal = observation[key];
    if (!isObj(proposal) || !Array.isArray(proposal.groups)) continue;
    const groups = proposal.groups.filter(isObj).flatMap(group => {
      if (!Array.isArray(group.sources)) return [];
      const sources = group.sources.filter(isObj).filter(source => !settled.has(String(source.id)));
      return sources.length ? [{ ...group, sources }] : [];
    });
    if (groups.length) observation[key] = { ...proposal, groups };
    else if (key === 'proposal') delete observation.proposal;
    else delete observation.pendingProposal;
  }
  const conversationStatus = receipts.some(r => r.status === 'ambiguous') ? 'ambiguous' : settled.size === successor.findings.length ? 'settled' : next(record) ? 'pending' : 'held';
  return { conversationStatus, conversations: receipts.map(({ kind, status, finding }) => ({ kind, status, finding })) };
}

import type { ConversationReceipt } from './task-pr-feedback.ts';
/** One durable journal per project, repository and PR. All transitions use the same kernel lock. */
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { writeFile, rename, unlink, readdir } from 'node:fs/promises';
import { digest, directoryId, ensure } from './task-state.ts';
import { withWriterLock } from './task-lock.ts';
import { readRegular } from './project-source.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { validBranch } from './task-publication-destination.ts';
import type { PullIdentity } from './task-pr-github.ts';
import { timing } from './task-pr-policy.ts';

export function watchName(identity: PullIdentity): string {
  return 'pr-' + digest([identity.projectId, identity.target.repositoryId, identity.url]) + '.json';
}
const limit = 1024 * 1024;
export interface WatchRecord {
  identity: PullIdentity;
  started: number;
  windowMs: number;
  observation: Record<string, unknown>;
  declines?: string[];
  accepted?: string[];
  binding: string;
  owner: string;
  phase: 'active' | 'stopped' | 'expired' | 'ended' | 'handoff' | 'approval' | 'rejected' | 'ambiguous';
  followUp: boolean;
  readOnly: boolean;
  mode: 'monitor' | 'supervised' | 'automatic';
  supervisedTip?: string;
  repair?: Record<string, unknown>;
  successor?: {
    commit: string;
    parent: string;
    tree: string;
    evidence: string;
    passed: number;
    reviews: { role: string; status: string }[];
    replies: boolean;
    resolutions: boolean;
    findings: { withdrawn?: boolean; id: string; version: string; thread?: string; file: string; reason: string }[];
  };
  conversations?: ConversationReceipt[];
  ready?: { id: string; head: string; baseTip: string; status: 'pending' | 'confirmed' | 'ambiguous'; localOnly: boolean };
  rounds: number;
  history: { event: string; at: number; head?: string }[];
  operation?: { kind: 'push' | 'reply' | 'resolve' | 'ready'; id: string; head: string; status: 'pending' | 'confirmed' | 'ambiguous' };
}

function validIdentity(value: unknown): value is PullIdentity {
  if (!isObj(value) || !isObj(value.target)) return false;
  const t = value.target;
  return (
    typeof value.projectId === 'string' &&
    typeof value.identity === 'string' &&
    typeof value.owner === 'string' &&
    typeof value.taskId === 'string' &&
    [value.taskId, value.owner].every(k => /^[a-f0-9]{64}$/u.test(k)) &&
    typeof t.repository === 'string' &&
    /^[a-z0-9-]+\/[a-z0-9_-][a-z0-9._-]*$/u.test(t.repository) &&
    typeof value.url === 'string' &&
    /^[1-9][0-9]*$/u.test(value.url.split('/').at(-1) ?? '') &&
    value.url === 'https://github.com/' + t.repository + '/pull/' + value.url.split('/').at(-1) &&
    validBranch(t.head) &&
    validBranch(t.base) &&
    typeof t.account === 'string' &&
    typeof t.remote === 'string' &&
    [t.accountId, t.repositoryId].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n > 0) &&
    [value.commit, t.baseTip].every(s => typeof s === 'string' && /^[a-f0-9]{40}$/u.test(s)) &&
    typeof t.visibility === 'string' &&
    ['private', 'public', 'internal'].includes(t.visibility)
  );
}
export function fresh(identity: PullIdentity, started: number, windowMs: number, mode: WatchRecord['mode'] = 'monitor'): WatchRecord {
  return {
    supervisedTip: digest([identity.commit, identity.target.baseTip]),
    mode,
    identity,
    started,
    windowMs,
    phase: 'active',
    binding: randomUUID(),
    owner: '',
    observation: { status: 'watching' },
    followUp: false,
    readOnly: false,
    history: [],
    rounds: 0,
  };
}
async function read(root: string, name: string): Promise<WatchRecord | undefined> {
  const bytes = await readRegular(root, name, limit);
  if (!bytes) return;
  const value: unknown = JSON.parse(bytes.toString());
  ensure(isObj(value) && validIdentity(value.identity) && watchName(value.identity) === name && typeof value.started === 'number' && Number.isSafeInteger(value.started) && isObj(value.observation));
  // The initial observer stored only these fields and had no decisions or remote actions.
  if (Object.keys(value).length === 3 && typeof value.observation.windowMs === 'number') return fresh(value.identity, value.started, timing({ windowMs: value.observation.windowMs }).windowMs);
  const { checksum, ...record } = value;
  ensure(
    checksum === digest(record) &&
      [record.declines, record.accepted].every(keys => keys === undefined || (Array.isArray(keys) && keys.every(key => typeof key === 'string' && /^[a-f0-9]{64}$/u.test(key)))) &&
      (record.supervisedTip === undefined || (typeof record.supervisedTip === 'string' && /^[a-f0-9]{64}$/u.test(record.supervisedTip))) &&
      typeof record.windowMs === 'number' &&
      typeof record.owner === 'string' &&
      typeof record.binding === 'string' &&
      typeof record.followUp === 'boolean' &&
      (record.mode === undefined || record.mode === 'monitor' || record.mode === 'supervised' || record.mode === 'automatic') &&
      typeof record.readOnly === 'boolean' &&
      Array.isArray(record.history) &&
      record.history.every((item: unknown) => isObj(item) && typeof item.event === 'string' && Number.isSafeInteger(item.at) && (item.head === undefined || typeof item.head === 'string')) &&
      typeof value.observation.status === 'string' &&
      typeof record.rounds === 'number' &&
      Number.isSafeInteger(record.rounds) &&
      record.rounds >= 0 &&
      typeof record.phase === 'string' &&
      ['active', 'stopped', 'expired', 'ended', 'handoff', 'approval', 'rejected', 'ambiguous'].includes(record.phase),
  );
  timing({ windowMs: record.windowMs });
  if (record.repair !== undefined) {
    const approval = record.repair;
    ensure(
      record.phase === 'approval' &&
        isObj(approval) &&
        typeof approval.stage === 'string' &&
        ['repair', 'commit', 'push'].includes(approval.stage) &&
        typeof approval.token === 'string' &&
        Array.isArray(approval.files) &&
        Array.isArray(approval.groups) &&
        Array.isArray(approval.checks),
    );
  }
  if (record.successor !== undefined) {
    const s = record.successor;
    ensure(
      isObj(s) &&
        [s.commit, s.parent, s.tree].every(x => typeof x === 'string' && /^[a-f0-9]{40}$/u.test(x)) &&
        typeof s.evidence === 'string' &&
        /^[a-f0-9]{64}$/u.test(s.evidence) &&
        typeof s.passed === 'number' &&
        Number.isSafeInteger(s.passed) &&
        s.passed > 0 &&
        typeof s.replies === 'boolean' &&
        typeof s.resolutions === 'boolean' &&
        (!s.resolutions || s.replies),
    );
    const reviews = s.reviews;
    ensure(Array.isArray(reviews) && reviews.length === 2 && ['standards', 'spec'].every(role => reviews.some(r => isObj(r) && r.role === role && r.status === 'pass')));
    ensure(
      Array.isArray(s.findings) &&
        s.findings.every(
          (f: unknown) =>
            isObj(f) &&
            typeof f.id === 'string' &&
            typeof f.version === 'string' &&
            typeof f.file === 'string' &&
            typeof f.reason === 'string' &&
            (f.withdrawn === undefined || typeof f.withdrawn === 'boolean') &&
            (f.thread === undefined || typeof f.thread === 'string'),
        ),
    );
  }
  if (record.conversations !== undefined) {
    ensure(
      Array.isArray(record.conversations) &&
        record.conversations.every(
          (r: unknown) =>
            isObj(r) &&
            typeof r.id === 'string' &&
            typeof r.head === 'string' &&
            typeof r.finding === 'string' &&
            typeof r.version === 'string' &&
            (r.thread === undefined || typeof r.thread === 'string') &&
            typeof r.status === 'string' &&
            ['pending', 'confirmed', 'ambiguous'].includes(r.status) &&
            (r.kind === 'reply' ? typeof r.body === 'string' : r.kind === 'resolve' && typeof r.thread === 'string'),
        ),
    );
  }
  if (record.ready !== undefined) {
    const r = record.ready;
    ensure(
      isObj(r) &&
        typeof r.id === 'string' &&
        /^[0-9a-f]{64}$/u.test(r.id) &&
        [r.head, r.baseTip].every(s => typeof s === 'string' && /^[0-9a-f]{40}$/u.test(s)) &&
        typeof r.localOnly === 'boolean' &&
        typeof r.status === 'string' &&
        ['pending', 'confirmed', 'ambiguous'].includes(r.status),
    );
  }
  if (record.operation !== undefined) {
    const op = record.operation;
    ensure(
      isObj(op) &&
        typeof op.id === 'string' &&
        typeof op.head === 'string' &&
        /^[a-f0-9]{40}$/u.test(op.head) &&
        typeof op.kind === 'string' &&
        ['push', 'reply', 'resolve', 'ready'].includes(op.kind) &&
        typeof op.status === 'string' &&
        ['pending', 'confirmed', 'ambiguous'].includes(op.status),
    );
  }
  record.mode ??= 'monitor';
  // The versioned host record and its content digest have been validated above.
  return record as unknown as WatchRecord;
}
export async function restore(directory: string, accept: (identity: PullIdentity) => Promise<boolean>, attach: (identity: PullIdentity) => void): Promise<void> {
  const root = resolve(directory);
  await directoryId(root);
  for (const file of await readdir(root)) {
    if (!/^pr-[a-f0-9]{64}\.json$/u.test(file)) continue;
    const previous = await read(root, file).catch(() => undefined);
    if (previous && (await accept(previous.identity).catch(() => false))) attach(previous.identity);
  }
}
export async function transition(
  directory: string,
  identity: PullIdentity,
  change: (record: WatchRecord | undefined, checkpoint: (record: WatchRecord) => Promise<void>) => Promise<WatchRecord | undefined>,
): Promise<WatchRecord | undefined> {
  const root = resolve(directory);
  await directoryId(root);
  const name = watchName(identity);
  const path = join(root, name);
  return withWriterLock(
    path + '.writer',
    async () => {
      const previous = await read(root, name);
      ensure(!previous || digest(previous.identity) === digest(identity));
      async function checkpoint(record: WatchRecord) {
        record.binding = randomUUID();
        const temp = path + '.' + randomUUID();
        const data = JSON.stringify({ ...record, checksum: digest(record) });
        ensure(Buffer.byteLength(data) <= limit);
        await writeFile(temp, data, { flag: 'wx', mode: 0o600 });
        try {
          await rename(temp, path);
        } finally {
          await unlink(temp).catch(() => undefined);
        }
      }
      const record = await change(previous, checkpoint);
      if (!record) return previous;
      await checkpoint(record);
      return record;
    },
    100,
  );
}

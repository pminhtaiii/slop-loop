/** Host-private, single-use checkpoints. The workspace and the browser cannot name the database. */
import { DatabaseSync } from 'node:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import { join, resolve } from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';

export interface IssueCheckpoint {
  readonly operatorDigest: string;
  readonly issueId: string;
  readonly reportDigest: string;
  readonly revision: string;
  readonly taskId: string;
  readonly runId: string;
  readonly experimentId: string;
  readonly workspaceId: string;
  readonly diffDigest: string;
  readonly workspaceDigest: string;
  readonly taskVersion: number;
  readonly controlVersion: number;
  readonly effectsDigest: string;
}

export const checkpointDigest = (data: string): string => createHash('sha256').update(data).digest('hex');
const digest = /^[a-f0-9]{64}$/u;
export const authenticatedOperator = new AsyncLocalStorage<string>();

function fingerprint(input: IssueCheckpoint): string {
  const identities = [input.taskId, input.runId, input.experimentId, input.workspaceId];
  const hashes = [input.operatorDigest, input.reportDigest, input.revision, input.diffDigest, input.workspaceDigest, input.effectsDigest];
  const versions = [input.taskVersion, input.controlVersion];
  if (
    !/^[1-9]\d{0,19}$/u.test(input.issueId) ||
    !identities.every(value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,180}$/u.test(value)) ||
    !hashes.every(value => typeof value === 'string' && digest.test(value)) ||
    !versions.every(value => Number.isSafeInteger(value) && value >= 0)
  )
    throw Error('Invalid issue repair binding');
  return checkpointDigest(JSON.stringify([1, input.issueId, ...identities, ...hashes, ...versions]));
}

/** The caller must independently derive the proof from live owner state on *every* call. */
interface Checkpoints {
  close(): void;
  pause(proof: IssueCheckpoint, facts?: string): boolean;
  claim(proof: IssueCheckpoint): boolean;
  read(report: string): { status: 'paused' | 'delivered'; proof: string; facts: string } | undefined;
  complete(proof: IssueCheckpoint, settled: IssueCheckpoint, facts: string): boolean;
  pending(proof: IssueCheckpoint): boolean;
  matches(proof: IssueCheckpoint, seal: string): boolean;
}

export function openIssueCheckpoints(storeRoot: string, mode: 'create' | 'read' | 'update' = 'create'): Checkpoints {
  const root = realpathSync.native(storeRoot);
  if (root !== resolve(storeRoot)) throw Error('Indirect repair checkpoint root');
  const file = join(root, 'issue-checkpoints.sqlite');
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('Indirect repair checkpoint file');
  if (!stat && mode !== 'create') throw Error('Missing repair checkpoint');
  // The winning host can briefly hold an exclusive lock while a peer opens the same store.
  // Wait inside SQLite so a contending claim still evaluates the original atomic predicate.
  const db = new DatabaseSync(file, { readOnly: mode === 'read', timeout: 5000 });
  try {
    if (mode === 'create')
      db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS issue_checkpoint_v1 (
        report TEXT PRIMARY KEY, proof TEXT NOT NULL, status TEXT NOT NULL,
        facts TEXT NOT NULL, checksum TEXT NOT NULL
      ) STRICT;`);
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    close: () => db.close(),
    pause(proof: IssueCheckpoint, facts = '') {
      const seal = fingerprint(proof);
      const checksum = checkpointDigest('paused' + seal + facts);
      return db.prepare("INSERT INTO issue_checkpoint_v1 VALUES (?, ?, 'paused', ?, ?) ON CONFLICT(report) DO NOTHING").run(proof.reportDigest, seal, facts, checksum).changes === 1;
    },
    claim(proof: IssueCheckpoint) {
      const seal = fingerprint(proof);
      const row = db.prepare("SELECT facts FROM issue_checkpoint_v1 WHERE report=? AND proof=? AND status='paused'").get(proof.reportDigest, seal);
      if (typeof row?.['facts'] !== 'string') return false;
      return (
        db
          .prepare("UPDATE issue_checkpoint_v1 SET status='claimed', checksum=? WHERE report=? AND proof=? AND status='paused' AND checksum=? AND facts=?")
          .run(checkpointDigest('claimed' + seal + row['facts']), proof.reportDigest, seal, checkpointDigest('paused' + seal + row['facts']), row['facts']).changes === 1
      );
    },
    read(report: string) {
      const row = db.prepare('SELECT * FROM issue_checkpoint_v1 WHERE report=?').get(report);
      if (!row) return;
      const { status, proof, facts, checksum } = row;
      if (typeof proof !== 'string' || typeof facts !== 'string' || (status !== 'paused' && status !== 'delivered') || checksum !== checkpointDigest(status + proof + facts))
        throw Error('Uncertain issue repair');
      return { status, facts, proof };
    },
    complete(proof: IssueCheckpoint, settled: IssueCheckpoint, facts: string) {
      const seal = fingerprint(settled);
      return (
        proof.reportDigest === settled.reportDigest &&
        db
          .prepare("UPDATE issue_checkpoint_v1 SET status='delivered',proof=?,facts=?,checksum=? WHERE report=? AND proof=? AND status='claimed'")
          .run(seal, facts, checkpointDigest('delivered' + seal + facts), proof.reportDigest, fingerprint(proof)).changes === 1
      );
    },
    matches(proof: IssueCheckpoint, seal: string) {
      return fingerprint(proof) === seal;
    },
    pending(proof: IssueCheckpoint) {
      const seal = fingerprint(proof);
      const row = db.prepare("SELECT facts, checksum FROM issue_checkpoint_v1 WHERE report=? AND proof=? AND status='paused'").get(proof.reportDigest, seal);
      return !!row && typeof row['facts'] === 'string' && row['checksum'] === checkpointDigest('paused' + seal + row['facts']);
    },
  };
}

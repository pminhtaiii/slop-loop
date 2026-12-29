/** Reserve on disk before every network effect. A lost response consumes its slot permanently. */
import { DatabaseSync } from 'node:sqlite';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { ProviderRequest, ProviderUsage } from '../contracts/foundation/uc03.ts';
import type { Authority } from './task-live-config.ts';
import type { ReviewRole } from './task-review-host.ts';
import type { AssignmentTurn } from './task-parallel-host.ts';
import { ensure, digest } from './task-state.ts';

export function ledger<T>(host: Authority, fn: (db: DatabaseSync) => T, readOnly = false): T {
  const path = host.config + '.sqlite';
  const marker = path + '.id';
  const anchor = lstatSync(marker, { throwIfNoEntry: false });
  const stat = lstatSync(path, { throwIfNoEntry: false });
  ensure(!anchor || (anchor.isFile() && anchor.nlink === 1 && anchor.size === 36 && stat && stat.size > 0));
  ensure(!stat || (stat.isFile() && stat.nlink === 1));
  const db = new DatabaseSync(path, { readOnly });
  try {
    db.exec('PRAGMA busy_timeout=2500');
    if (!readOnly) db.exec('PRAGMA synchronous=FULL');
    if (!anchor && !readOnly) {
      // Bootstrap under the SQLite writer lock. A lost database must not create a fresh allowance.
      db.exec('BEGIN IMMEDIATE');
      const id = randomUUID();
      db.exec(
        'CREATE TABLE ledger_identity (id TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS calls (request TEXT PRIMARY KEY, operation TEXT UNIQUE NOT NULL, task TEXT NOT NULL, role TEXT NOT NULL, approval TEXT NOT NULL, context TEXT NOT NULL, status TEXT NOT NULL, input INTEGER, output INTEGER, ceiling INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS review_turns (request TEXT PRIMARY KEY, revision TEXT NOT NULL, turn TEXT NOT NULL, seal TEXT NOT NULL)',
      );
      db.prepare('INSERT INTO ledger_identity VALUES (?)').run(id);
      writeFileSync(marker, id, { mode: 0o600, flag: 'wx', flush: true });
      db.exec('COMMIT');
    }
    ensure(db.prepare('SELECT id FROM ledger_identity').get()?.id === readFileSync(marker, 'utf8'));
    return fn(db);
  } finally {
    db.close();
  }
}
export function reserve(host: Authority, request: ProviderRequest, role: string, operation: string): boolean {
  if (!host.current()) return false;
  return ledger(host, db => {
    if (
      request.purpose !== 'propose-patch' &&
      !(role === 'investigator' && request.purpose === 'propose-plan') &&
      !db.prepare("SELECT request FROM calls WHERE task=? AND role='coder' AND approval=? AND status='observed' AND input>0 AND output>0").get(host.id.taskId, host.approval)
    )
      return false;
    const limit = host.scope.calls;
    const result = db
      .prepare("INSERT OR IGNORE INTO calls SELECT ?,?,?,?,?,?,'reserved',NULL,NULL,? WHERE (SELECT COUNT(*) FROM calls) < MIN(?,COALESCE((SELECT MIN(ceiling) FROM calls),?))")
      .run(request.providerRequestId, operation, request.taskId, role, host.approval, request.contextDigest, limit, limit, limit);
    return result.changes === 1;
  });
}
/** A crashed admission can continue only before the atomic reserved → dispatched transition. */
export function reservedReview(host: Authority, role: ReviewRole, operation: string, context: string): string | undefined {
  if (!host.current() || !lstatSync(host.config + '.sqlite', { throwIfNoEntry: false })) return;
  const row = ledger(
    host,
    db =>
      db.prepare("SELECT request FROM calls WHERE operation=? AND task=? AND role=? AND approval=? AND context=? AND status='reserved'").get(operation, host.id.taskId, role, host.approval, context),
    true,
  );
  return typeof row?.request === 'string' ? row.request : undefined;
}
export function reservedRole(host: Authority, request: ProviderRequest): string {
  ensure(host.current() && request.modelId === host.scope.model && request.taskId === host.id.taskId);
  const row = ledger(
    host,
    db =>
      db
        .prepare("SELECT role FROM calls WHERE request=? AND context=? AND task=? AND approval=? AND status='reserved'")
        .get(request.providerRequestId, request.contextDigest, host.id.taskId, host.approval),
    true,
  );
  ensure(row && typeof row.role === 'string');
  return row.role;
}
export function begin(host: Authority, request: ProviderRequest, role: string, permitted: boolean): void {
  ensure(host.current());
  const result = ledger(host, db =>
    db
      .prepare("UPDATE calls SET status=? WHERE request=? AND context=? AND task=? AND approval=? AND role=? AND status='reserved'")
      .run(permitted ? 'dispatched' : 'refused', request.providerRequestId, request.contextDigest, host.id.taskId, host.approval, role),
  );
  ensure(result.changes === 1);
}
export function settle(host: Authority, request: ProviderRequest, status: 'observed' | 'refused' | 'uncertain', usage?: ProviderUsage): void {
  const result = ledger(host, db =>
    db
      .prepare("UPDATE calls SET status=?,input=?,output=? WHERE request=? AND context=? AND task=? AND approval=? AND status='dispatched'")
      .run(status, usage?.inputTokens ?? null, usage?.outputTokens ?? null, request.providerRequestId, request.contextDigest, host.id.taskId, host.approval),
  );
  ensure(result.changes === 1);
}

/** Reopening a checkpoint grants checks only if the last effect for this task was a settled coder turn. */
export function hasSavedCoderTurn(host: Authority): boolean {
  if (!lstatSync(host.config + '.sqlite', { throwIfNoEntry: false })) return false;
  const last = ledger(host, db => db.prepare(`SELECT role,approval,status,input,output FROM calls WHERE task=? ORDER BY rowid DESC LIMIT 1`).get(host.id.taskId), true);
  return (
    last?.role === 'coder' && last.approval === host.approval && last.status === 'observed' && typeof last.input === 'number' && last.input > 0 && typeof last.output === 'number' && last.output > 0
  );
}

/** Bind observed results to the same task, grant and exact assignment turns.
 * Reserved, unresolved, additional and missing operations all prevent resume. */
export function settledAssignments(host: Authority, turns: readonly AssignmentTurn[]): boolean {
  if (!host.current() || !lstatSync(host.config + '.sqlite', { throwIfNoEntry: false })) return false;
  const task = host.id.taskId;
  const expected = new Set([digest([task, 'investigator']), ...turns.map(turn => digest([task, 'coder', turn]))]);
  return ledger(
    host,
    db => {
      const rows = db.prepare('SELECT operation,approval,status,input,output FROM calls WHERE task=?').all(task);
      return (
        rows.length === expected.size &&
        rows.every(
          row =>
            typeof row.operation === 'string' &&
            expected.delete(row.operation) &&
            row.approval === host.approval &&
            row.status === 'observed' &&
            typeof row.input === 'number' &&
            row.input > 0 &&
            typeof row.output === 'number' &&
            row.output > 0,
        )
      );
    },
    true,
  );
}

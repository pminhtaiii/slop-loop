/** Reserve on disk before every network effect. A lost response consumes its slot permanently. */
import { DatabaseSync } from 'node:sqlite';
import { lstatSync } from 'node:fs';
import type { ProviderRequest, ProviderUsage } from '../contracts/foundation/uc03.ts';
import type { Authority } from './task-live-config.ts';
import { ensure } from './task-state.ts';

function ledger<T>(host: Authority, fn: (db: DatabaseSync) => T): T {
  const path = host.config + '.sqlite';
  const stat = lstatSync(path, { throwIfNoEntry: false });
  ensure(!stat || (stat.isFile() && stat.nlink === 1));
  const db = new DatabaseSync(path);
  try {
    db.exec(
      'PRAGMA synchronous=FULL; PRAGMA busy_timeout=2500; CREATE TABLE IF NOT EXISTS calls (request TEXT PRIMARY KEY, operation TEXT UNIQUE NOT NULL, task TEXT NOT NULL, role TEXT NOT NULL, approval TEXT NOT NULL, context TEXT NOT NULL, status TEXT NOT NULL, input INTEGER, output INTEGER, ceiling INTEGER NOT NULL)',
    );
    return fn(db);
  } finally {
    db.close();
  }
}
export function reserve(host: Authority, request: ProviderRequest, role: string, operation: string): boolean {
  if (!host.current()) return false;
  return ledger(host, db => {
    const limit = host.scope.calls;
    const result = db
      .prepare("INSERT OR IGNORE INTO calls SELECT ?,?,?,?,?,?,'reserved',NULL,NULL,? WHERE (SELECT COUNT(*) FROM calls) < MIN(?,COALESCE((SELECT MIN(ceiling) FROM calls),?))")
      .run(request.providerRequestId, operation, request.taskId, role, host.approval, request.contextDigest, limit, limit, limit);
    return result.changes === 1;
  });
}
export function begin(host: Authority, request: ProviderRequest): string {
  ensure(host.current() && request.modelId === host.scope.model && request.taskId === host.id.taskId);
  const row = ledger(host, db =>
    db
      .prepare("UPDATE calls SET status='dispatched' WHERE request=? AND context=? AND task=? AND approval=? AND status='reserved' RETURNING role")
      .get(request.providerRequestId, request.contextDigest, host.id.taskId, host.approval),
  );
  ensure(row && typeof row.role === 'string');
  return row.role;
}
export function settle(host: Authority, request: ProviderRequest, status: 'observed' | 'refused' | 'uncertain', usage?: ProviderUsage): void {
  const result = ledger(host, db =>
    db
      .prepare("UPDATE calls SET status=?,input=?,output=? WHERE request=? AND context=? AND task=? AND approval=? AND status='dispatched'")
      .run(status, usage?.inputTokens ?? null, usage?.outputTokens ?? null, request.providerRequestId, request.contextDigest, host.id.taskId, host.approval),
  );
  ensure(result.changes === 1);
}

/** An optional projection, outside the execution journal. Failure hides commentary and never stalls a repair. */
import { DatabaseSync } from 'node:sqlite';
import { lstatSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TaskLocation } from './task-state.ts';

export interface Stream {
  readonly location: TaskLocation;
  readonly run: string;
}
export function journal<T>(stream: Stream, readOnly: boolean, fn: (db: DatabaseSync) => T): T | undefined {
  const file = join(stream.location.folder, 'activity.sqlite');
  try {
    const existing = lstatSync(file, { throwIfNoEntry: false });
    if (!existing) {
      if (readOnly) return;
      writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
    } else if (!existing.isFile() || existing.nlink !== 1) return;
    for (const suffix of ['-wal', '-shm']) if (lstatSync(file + suffix, { throwIfNoEntry: false })) return;
    const rollback = lstatSync(file + '-journal', { throwIfNoEntry: false });
    if (rollback && (!rollback.isFile() || rollback.nlink !== 1)) return;
    const db = new DatabaseSync(file, { readOnly: readOnly && !rollback });
    try {
      if (!readOnly) db.exec('CREATE TABLE IF NOT EXISTS activity(run TEXT PRIMARY KEY, cursor INTEGER, version INTEGER, plan TEXT, facts TEXT, wording TEXT)');
      return fn(db);
    } finally {
      db.close();
    }
  } catch {
    // A missing or unavailable projection is never a reason to retry a provider effect.
    return;
  }
}
export function record(stream: Stream, plan: string, version: number, content: string): boolean {
  // Duplicate snapshots still fence late packets. Only a new visible transition changes the wording identity.
  return (
    journal(
      stream,
      false,
      db =>
        db
          .prepare(
            `
 INSERT INTO activity(run,cursor,version,plan,facts) VALUES (?,?,?,?,?)
 ON CONFLICT(run) DO UPDATE SET cursor=excluded.cursor,plan=excluded.plan,
 version=CASE WHEN facts=excluded.facts THEN version ELSE excluded.version END,
 wording=CASE WHEN facts=excluded.facts THEN wording ELSE NULL END,
 facts=excluded.facts
 WHERE cursor<excluded.cursor AND (plan=excluded.plan OR version=1)
 RETURNING version`,
          )
          .get(stream.run, version, version, plan, content)?.version === version,
    ) === true
  );
}

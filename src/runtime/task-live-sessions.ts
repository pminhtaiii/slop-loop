/** Retain only the checked changes and already validated prior findings. The private
 * ledger ties each turn to its own settled request, role and grant across restarts. */
import { lstatSync } from 'node:fs';
import type { ProviderRequest, SourceEvidence } from '../contracts/foundation/uc03.ts';
import type { Authority } from './task-live-config.ts';
import type { TaskReviewHost } from './task-review-host.ts';
import { ledger } from './task-live-ledger.ts';
import { ensure, digest } from './task-state.ts';
import { isObj } from './workspace-ui-repair-request.ts';

type Turn = Parameters<NonNullable<TaskReviewHost['restoreSession']>>[0];
interface Previous {
  readonly revision: string;
  readonly diff: string;
  readonly findings: readonly unknown[];
}
export interface Session {
  readonly history: readonly Previous[];
  readonly fullDiff: string;
}

export function remember(host: Authority, request: ProviderRequest, role: string, evidence: readonly SourceEvidence[]): void {
  const value = (path: string) => evidence.find(e => e.path === path)?.boundedExcerpt;
  const details: unknown = JSON.parse(value('review/history.json') ?? 'null');
  const diff = value('review/diff.patch');
  ensure(isObj(details) && typeof details.revision === 'string' && details.taskId === host.id.taskId && diff);
  const revision = details.revision;
  const turn = JSON.stringify({ diff, previous: value('review/previous.json') });
  const seal = digest([host.approval, host.id.taskId, role, request.providerRequestId, request.contextDigest, revision, turn]);
  ledger(host, db => db.prepare('INSERT INTO review_turns VALUES (?,?,?,?)').run(request.providerRequestId, revision, turn, seal));
}

/** Require both independent, settled histories before spending another coder request. */
export function canCorrect(host: Authority, revision: string): boolean {
  if (!lstatSync(host.config + '.sqlite', { throwIfNoEntry: false })) return false;
  const rows = ledger(
    host,
    db =>
      db
        .prepare(
          `SELECT request,context,role FROM review_turns JOIN calls USING(request)
    WHERE task=? AND approval=? AND revision=?`,
        )
        .all(host.id.taskId, host.approval, revision),
    true,
  );
  return (['standards', 'spec'] as const).every(role => {
    const row = rows.find(row => row.role === role);
    return row && typeof row.request === 'string' && typeof row.context === 'string' && historyFor(host, { role, requestId: row.request, contextDigest: row.context, revision, findings: [] });
  });
}
export function restore(host: Authority, turn: Turn): Session | undefined {
  const history = historyFor(host, turn);
  return history ? { history, fullDiff: turn.fullDiff } : undefined;
}
function historyFor(host: Authority, turn: Pick<Turn, 'role' | 'requestId' | 'contextDigest' | 'revision' | 'findings'>): Previous[] | undefined {
  if (!lstatSync(host.config + '.sqlite', { throwIfNoEntry: false })) return;
  return ledger(
    host,
    db => {
      const query = db.prepare(`SELECT revision,turn,seal FROM review_turns JOIN calls USING(request)
      WHERE request=? AND role=? AND context=? AND task=? AND approval=? AND status='observed' AND input>0 AND output>0`);
      const history: Previous[] = [];
      let prior: unknown = turn;
      while (history.length < 3) {
        if (!isObj(prior)) return;
        const { requestId, contextDigest, revision, findings } = prior;
        if (typeof requestId !== 'string' || typeof contextDigest !== 'string' || typeof revision !== 'string' || !Array.isArray(findings)) return;
        const row = query.get(requestId, turn.role, contextDigest, host.id.taskId, host.approval);
        if (!row || row.revision !== revision || typeof row.turn !== 'string' || row.seal !== digest([host.approval, host.id.taskId, turn.role, requestId, contextDigest, revision, row.turn])) return;
        const record: unknown = JSON.parse(row.turn);
        if (!isObj(record) || typeof record.diff !== 'string') return;
        history.unshift({ revision, diff: record.diff, findings });
        if (record.previous === undefined) return history;
        if (typeof record.previous !== 'string') return;
        prior = JSON.parse(record.previous);
      }
      return;
    },
    true,
  );
}

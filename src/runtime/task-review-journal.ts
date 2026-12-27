/** Private, per-checkpoint review progress. Call under the task lock.
 * A claim survives an uncertain provider effect. Only a definite admission refusal can release it. */
import { readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { validateProviderUsage, type ProviderUsage } from '../contracts/foundation/uc03.ts';
import { readRegular } from './project-source.ts';
import { publishRecord, syncDirectory } from './task-durable.ts';
import { digest, ensure } from './task-state.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import type { Report } from './task-commit.ts';
import type { ReviewCandidate, ReviewRole, RoleReport, TaskReviewHost } from './task-review-host.ts';
import type { Checks } from './task-review.ts';

export const roles = ['standards', 'spec'] as const;
export interface ReviewStart {
  readonly candidate?: ReviewCandidate;
  readonly binding: string;
  readonly contexts: readonly string[];
  readonly details: Checks;
  readonly report: Report;
}

async function record(folder: string, name: string, value: object) {
  await publishRecord(folder, name, JSON.stringify({ value, seal: digest([name, value]) }));
}

async function read(folder: string, name: string) {
  const bytes = await readRegular(folder, name, 32 * 1024 * 1024);
  if (!bytes) return;
  const saved: unknown = JSON.parse(bytes.toString());
  ensure(isObj(saved) && isObj(saved.value) && saved.seal === digest([name, saved.value]) && JSON.stringify(saved) === bytes.toString());
  return saved.value;
}

const intent = (sequence: number) => 'review-' + sequence + '.start.json';

// Only the operation selected by the durable verification checkpoint may consume this handoff.
export async function stageReview(folder: string, operationId: string, details: Checks, report: Report): Promise<void> {
  await record(folder, 'checked-' + operationId + '.json', { details, report });
}

export async function pendingStart(folder: string, sequence: number, operationId: string): Promise<Pick<ReviewStart, 'details' | 'report'> | undefined> {
  const names = await readdir(folder);
  if (names.includes(intent(sequence))) return;
  ensure(!names.some(name => name.startsWith('review-' + sequence + '-')));
  const staged = await read(folder, 'checked-' + operationId + '.json');
  ensure(staged && isObj(staged.details) && isObj(staged.report));
  return staged as unknown as Pick<ReviewStart, 'details' | 'report'>;
}

export async function startReview(folder: string, sequence: number, start: ReviewStart): Promise<void> {
  await record(folder, intent(sequence), start);
}

export async function savedReview(folder: string, sequence: number): Promise<ReviewStart> {
  const saved = await read(folder, intent(sequence));
  ensure(saved && typeof saved.binding === 'string' && Array.isArray(saved.contexts) && saved.contexts.length === 2 && saved.contexts.every(c => typeof c === 'string'));
  const { details, report } = saved;
  ensure(
    isObj(details) &&
      Array.isArray(details.evidence) &&
      isObj(details.policy) &&
      isObj(report) &&
      typeof report.passed === 'number' &&
      typeof report.failed === 'number' &&
      Array.isArray(report.unrelated) &&
      report.unrelated.every(item => typeof item === 'string'),
  );
  // Private sealed records only. The live policy, context digests, evidence and candidate are revalidated before use.
  return saved as unknown as ReviewStart;
}

interface Completed {
  readonly report: RoleReport;
  readonly requestId: string;
  readonly usage: ProviderUsage;
}

interface Reservation {
  requestId: string;
  reservationRef: string | undefined;
}

interface RoleJournal {
  readonly operation: string;
  begin(): Promise<void>;
  declined(): Promise<void>;
  grant(requestId: string, reservationRef: string): Promise<void>;
  charge(usage: ProviderUsage): Promise<void>;
  finish(report: RoleReport): Promise<void>;
  completed(host?: TaskReviewHost): Promise<Completed | Reservation | undefined>;
}

export function reviewerProgress(folder: string, sequence: number, start: ReviewStart, role: ReviewRole): RoleJournal {
  const prefix = 'review-' + sequence + '-' + role;
  const operation = digest([start, role]);
  const claim = prefix + '.claim.json',
    granted = prefix + '.grant.json',
    observed = prefix + '.usage.json',
    done = prefix + '.result.json';
  return {
    operation,
    async begin() {
      await record(folder, claim, { operation });
    },
    async declined() {
      await unlink(join(folder, claim));
      await syncDirectory(folder);
    },
    async grant(requestId: string, reservationRef: string) {
      await record(folder, granted, { operation, requestId, reservationRef });
    },
    async charge(usage: ProviderUsage) {
      await record(folder, observed, { operation, usage });
    },
    async finish(report: RoleReport) {
      await record(folder, done, { operation, report });
    },
    async completed(host) {
      const [begun, grant, charged, result] = await Promise.all([claim, granted, observed, done].map(file => read(folder, file)));
      if (!begun && !grant && !charged && !result) return;
      if (begun?.operation === operation && !charged && !result && start.candidate && host?.reserved) {
        const contextDigest = start.contexts[roles.indexOf(role)];
        ensure(contextDigest);
        const requestId = host.reserved({ candidate: structuredClone(start.candidate), role, contextDigest, operation });
        ensure(requestId && (!grant || (grant.operation === operation && grant.requestId === requestId)));
        const ref = grant?.reservationRef;
        ensure(!grant || typeof ref === 'string');
        return { requestId, reservationRef: typeof ref === 'string' ? ref : undefined };
      }
      ensure(begun?.operation === operation && grant?.operation === operation && charged?.operation === operation && result?.operation === operation);
      const usage = validateProviderUsage(charged.usage);
      const report = result.report;
      ensure(usage.ok && typeof grant.requestId === 'string' && isObj(report) && report.role === role && (report.status === 'pass' || report.status === 'blocked') && Array.isArray(report.findings));
      // The sealed record was produced only by reportFor after UC-06 validation.
      return { report: report as unknown as RoleReport, requestId: grant.requestId, usage: usage.value };
    },
  };
}

export async function reviewProgress(
  folder: string,
  sequence: number,
  start: ReviewStart,
  host?: TaskReviewHost,
): Promise<{ results: Completed[]; requests: Set<string>; revision: string; reserved: Map<ReviewRole, Reservation> }> {
  const results: Completed[] = [];
  const reserved = new Map<ReviewRole, Reservation>();
  for (const role of roles) {
    const saved = await reviewerProgress(folder, sequence, start, role).completed(host);
    if (!saved) continue;
    if ('reservationRef' in saved) reserved.set(role, saved);
    else results.push(saved);
  }
  const requests = new Set(results.map(r => r.requestId));
  ensure(requests.size === results.length);
  const revision = reserved.size ? digest([start, results, [...reserved]]) : digest([start, results]);
  return { results, requests, revision, reserved };
}

/** Reject a stale final projection even if its own proposal hash is intact. */
export async function confirmReview(folder: string, sequence: number, binding: string, reports: readonly unknown[]): Promise<void> {
  const start = await savedReview(folder, sequence);
  ensure(start.binding === binding);
  const { results } = await reviewProgress(folder, sequence, start);
  ensure(results.length === roles.length && digest(results.map(r => r.report)) === digest(reports));
}

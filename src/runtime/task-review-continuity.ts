/** Reconstruct reviewer turn references from the same checked task's immutable receipts. */
import type { ProviderUsage, ModelPortV02 } from '../contracts/foundation/uc03.ts';
import type { History } from './task-history.ts';
import type { TaskContext } from './task-save.ts';
import type { ReviewCandidate, ReviewPolicy, ReviewRole, RoleReport, TaskReviewHost } from './task-review-host.ts';
import { verifyChecks } from './task-attempts.ts';
import { digest, ensure } from './task-state.ts';
import { reviewProgress, roles, savedReview } from './task-review-journal.ts';
import { rounds } from './task-review-rounds.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';

export class ContinuityLost extends Error {}

export interface PriorTurn {
  readonly requestId: string;
  readonly contextDigest: string;
  readonly revision: string;
  readonly findings: RoleReport['findings'];
}

export async function lineage(
  ctx: TaskContext,
  history: History,
  policy: ReviewPolicy,
): Promise<{
  previous: Map<ReviewRole, PriorTurn>;
  requests: Set<string>;
  usage: ProviderUsage[];
  reports: RoleReport[][];
}> {
  const reports: RoleReport[][] = [];
  const previous = new Map<ReviewRole, PriorTurn>();
  const requests = new Set<string>();
  const usage: ProviderUsage[] = [];
  const points = history.verifications.slice(0, -1);
  if (points.length) {
    const budget = await rounds(ctx, history);
    // During coder dispatch the current proposal is revalidated after claiming its round.
    const active = budget.previous?.sequence === history.progress.sequence;
    ensure(budget.used === points.length + Number(active) && points.every((p, i) => budget.sequences[i] === p.sequence));
  }
  for (const point of points) {
    const prior = await savedReview(ctx.location.folder, point.sequence);
    const candidate = prior.candidate;
    ensure(candidate && candidate.sequence === point.sequence && candidate.operationId === point.operationId && candidate.revision === point.commit && candidate.checkedTree === point.tree);
    ensure(candidate.taskId === ctx.location.taskId && candidate.projectId === ctx.project.id && candidate.binding === ctx.setup.intent.binding && candidate.owner === ctx.location.owner);
    ensure(digest(candidate.scope) === digest(history.scope) && digest([candidate, policy]) === prior.binding);
    await verifyChecks(ctx.location.folder, prior.details.evidence);
    const { results } = await reviewProgress(ctx.location.folder, point.sequence, prior);
    ensure(results.length === roles.length && results.some(r => r.report.status === 'blocked'));
    reports.push(results.map(item => item.report));
    for (const [index, item] of results.entries()) {
      const contextDigest = prior.contexts[index];
      ensure(contextDigest && !requests.has(item.requestId));
      requests.add(item.requestId);
      usage.push(item.usage);
      previous.set(item.report.role, { requestId: item.requestId, contextDigest, revision: candidate.revision, findings: item.report.findings });
    }
  }
  return { previous, requests, usage, reports };
}

/** Pair each resolved disposition with the sanitized blocker from that role's preceding turn. */
export function resolvedBlockers(rounds: readonly (readonly RoleReport[])[]): readonly { file: string; line: number; message: string }[] {
  const resolved = new Map<string, { file: string; line: number; message: string }>();
  for (const [index, reports] of rounds.entries()) {
    for (const report of reports) {
      const prior = rounds[index - 1]?.find(item => item.role === report.role);
      for (const disposition of report.dispositions ?? []) {
        if (disposition.resolution !== 'resolved') continue;
        const finding = prior?.findings.find(item => item.id === disposition.id && item.severity === 'error');
        ensure(finding && disposition.role === report.role);
        const { file, line, message } = finding;
        resolved.set(digest([file, line, message]), { file, line, message });
      }
    }
  }
  return [...resolved.values()];
}

type Resolution = NonNullable<RoleReport['dispositions']>[number];

function reconcile(next: RoleReport, prior: PriorTurn, revision: string, refs: ReadonlySet<string>, raw: unknown): RoleReport {
  const open = new Map(prior.findings.filter(f => f.severity === 'error').map(f => [f.id, f]));
  const dispositions: Resolution[] = [];
  ensure(Array.isArray(raw) && raw.length <= open.size);
  const seen = new Set<string>();
  for (const item of raw) {
    ensure(isObj(item) && only(item, ['role', 'id', 'resolution', 'revision', 'evidenceRef']) && item.role === next.role && item.revision === revision);
    const { id, resolution, evidenceRef } = item;
    ensure(typeof id === 'string' && open.has(id) && !seen.has(id) && typeof evidenceRef === 'string' && refs.has(evidenceRef));
    ensure(resolution === 'resolved' || resolution === 'open');
    seen.add(id);
    if (resolution === 'resolved') open.delete(id);
    dispositions.push({ role: next.role, id, resolution, revision, evidenceRef });
  }
  return { ...next, status: open.size ? 'blocked' : next.status, findings: [...open.values(), ...next.findings], dispositions };
}

/** Bind the provider to the exact saved turn before admitting a continuation. Dispositions
 * accompany the same observed proposal and cannot authorize new findings outside its delta. */
export function sessionFor(
  host: TaskReviewHost,
  candidate: ReviewCandidate,
  role: ReviewRole,
  prior: PriorTurn | undefined,
  fullDiff: string,
  refs: ReadonlySet<string>,
): {
  model: ModelPortV02;
  current(): boolean;
  finish(next: RoleReport): RoleReport;
} {
  if (!prior) return { model: host.model, current: () => true, finish: next => next };
  const resumed = host.restoreSession?.(structuredClone({ ...prior, candidate, role, fullDiff }));
  if (!resumed || resumed.role !== role || resumed.requestId !== prior.requestId || resumed.contextDigest !== prior.contextDigest || resumed.current() !== true) throw new ContinuityLost();
  let dispositions: unknown;
  return {
    current: () => resumed.current() === true,
    model: {
      provenance: resumed.model.provenance,
      async propose(...args) {
        const response = await resumed.model.propose(...args);
        const result = response.result;
        if (response.outcome === 'observed' && isObj(result) && isObj(result.proposal) && result.proposal.proposalId === args[2].providerRequestId) {
          dispositions = result.dispositions === undefined ? [] : structuredClone(result.dispositions);
        }
        return response;
      },
    },
    finish: next => reconcile(next, prior, candidate.revision, refs, dispositions),
  };
}

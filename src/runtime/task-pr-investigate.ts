/** Consolidate one revision's evidence. A report or disposition never grants repair permission. */
import { digest, ensure } from './task-state.ts';
import { eligiblePath } from './project-source.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { label, type WatchOptions } from './task-pr-policy.ts';
import type { Assessment } from './task-pr-checks.ts';
import type { Inventory, PullIdentity } from './task-pr-github.ts';
import type { Feedback } from './task-pr-reviews.ts';

const failures = ['regression', 'baseline', 'infrastructure', 'flaky', 'unknown'] as const;
const feedback = ['correction', 'information', 'disputed', 'unknown'] as const;
interface Conclusion {
  readonly id: string;
  readonly category: (typeof failures)[number] | (typeof feedback)[number];
  readonly reason: string;
  readonly file?: string;
}
export type Diagnosis = (input: {
  readonly identity: PullIdentity;
  readonly head: string;
  readonly baseTip: string;
  readonly findings: readonly Feedback[];
  readonly checks: readonly { id: string; attempt: number; name: string }[];
}) => readonly Conclusion[] | undefined;
export interface Decision {
  binding: string;
  resolution: 'accept' | 'decline';
}

function validated(items: readonly Conclusion[] | undefined, reviews: Set<string>, checks: Set<string>) {
  const result = new Map<string, Conclusion>();
  if (!items) return result;
  ensure(Array.isArray(items) && items.length <= reviews.size + checks.size);
  for (const item of items as readonly Conclusion[]) {
    const { id, category, reason, file } = item;
    const choices: readonly string[] = reviews.has(id) ? feedback : checks.has(id) ? failures : [];
    ensure(choices.includes(category) && !result.has(id));
    if (file !== undefined) ensure(eligiblePath(label(file)) && !file.toLowerCase().startsWith('.github/workflows/'));
    if (category === 'correction' || category === 'regression') ensure(file);
    result.set(id, { id, category, reason: label(reason), ...(file ? { file } : {}) });
  }
  return result;
}

interface RequestRow {
  id?: unknown;
  version?: unknown;
}

/** A refusal survives a check rerun, but never a new revision or edited request. */
function declineKey(head: unknown, baseTip: unknown, rows: readonly RequestRow[]) {
  const request = digest([head, baseTip, rows.map(row => [row.id, row.version])]);
  return (row: RequestRow) => digest([request, row.id, row.version]);
}

/** Persist only dispute decisions. Accepted bindings already include the exact assessment and diagnosis. */
export function decisionKeys(observation: Record<string, unknown>): { declines: string[]; accepted: string[] } {
  if (!Array.isArray(observation.findings)) return { declines: [], accepted: [] };
  const rows = observation.findings.filter(isObj);
  const key = declineKey(observation.head, observation.baseTip, rows);
  return {
    declines: rows.filter(row => row.disposition === 'decline').map(key),
    accepted: rows.flatMap(row => (row.disposition === 'accept' && typeof row.binding === 'string' ? [row.binding] : [])),
  };
}

export function investigate(
  data: Inventory,
  assessment: Assessment,
  identity: PullIdentity,
  settings: WatchOptions | undefined,
  previous: Record<string, unknown>,
  decision?: Decision,
  decisions = decisionKeys(previous),
): Record<string, unknown> {
  if (!data.findings) return { ...assessment, investigation: 'unavailable' };
  const { checks, head, baseTip } = assessment;
  const failed = checks.flatMap(c => (c.outcome === 'blocked' && c.id !== undefined ? [{ id: 'check:' + c.producer + ':' + c.id, attempt: c.id, name: c.name }] : []));
  const context = { identity, head, baseTip, findings: data.findings, checks: failed };
  const key = declineKey(head, baseTip, data.findings);
  const evidence = digest([context, assessment, settings?.monitorOnly === true]);
  const unchanged = previous.evidence === evidence;
  const prior = unchanged && Array.isArray(previous.conclusions) ? previous.conclusions : undefined;
  const conclusions = validated(prior ?? settings?.diagnose?.(structuredClone(context)), new Set(data.findings.map(r => r.id)), new Set(failed.map(c => c.id)));
  const groups = new Map<string, { file: string; reason: string; sources: { id: string; url: string }[] }>();
  function group(item: Conclusion, url: string) {
    if (!item.file) return;
    const { file, reason } = item;
    const key = digest([file, reason]);
    const row = groups.get(key) ?? { file, reason, sources: [] };
    row.sources.push({ id: item.id, url });
    groups.set(key, row);
  }
  const findings = data.findings.map(row => {
    const item = conclusions.get(row.id);
    const category = row.resolved ? 'resolved' : (item?.category ?? 'unknown');
    const binding = category === 'disputed' && !settings?.monitorOnly ? digest([evidence, row.id, item]) : undefined;
    const saved = binding && (decisions.declines.includes(key(row)) ? 'decline' : decisions.accepted.includes(binding) ? 'accept' : undefined);
    const disposition = saved ?? (binding && unchanged && decision?.binding === binding ? decision.resolution : undefined);
    if (item && (category === 'correction' || disposition === 'accept')) group(item, row.url);
    return {
      ...row,
      category,
      reason: item?.reason,
      ...(disposition === 'accept' && !item?.file ? { scopeRequired: true } : {}),
      ...(binding ? { binding } : {}),
      ...(disposition ? { disposition } : {}),
    };
  });
  const diagnosis = checks
    .filter(c => ['blocked', 'human', 'missing'].includes(c.outcome))
    .map(c => {
      const id = 'check:' + c.producer + ':' + c.id;
      const item = conclusions.get(id);
      const category = c.outcome === 'human' ? 'policy' : (item?.category ?? 'unknown');
      const url = identity.url + '/checks' + (c.producer?.startsWith('app:') ? '?check_run_id=' + c.id : '');
      if (item?.category === 'regression') group(item, url);
      return { name: c.name, category, url, reason: category === 'policy' ? 'Developer action required' : item?.reason, rerun: category === 'infrastructure' || category === 'flaky', attempt: c.id };
    });
  const uncertain =
    findings.some(r => r.scopeRequired || r.category === 'unknown' || (r.category === 'disputed' && !r.disposition)) ||
    diagnosis.some(r => r.category !== 'regression' && r.category !== 'baseline') ||
    assessment.status === 'unknown-ci';
  const pending = checks.some(c => c.outcome === 'running' || c.outcome === 'missing');
  const binding = digest([evidence, findings, diagnosis]);
  const proposal = groups.size ? { groups: [...groups.values()], binding, reportOnly: !!settings?.monitorOnly || uncertain } : undefined;
  return {
    ...assessment,
    findings,
    diagnosis,
    evidence,
    conclusions: [...conclusions.values()],
    monitorOnly: !!settings?.monitorOnly,
    investigation: uncertain ? 'uncertain' : 'assessed',
    ...(pending ? { pendingProposal: proposal } : { proposal }),
  };
}

export function expired(previous: Record<string, unknown>): Record<string, unknown> {
  const proposal = previous.pendingProposal ?? previous.proposal;
  return { ...previous, status: 'expired', pendingProposal: undefined, proposal: isObj(proposal) ? { ...proposal, reportOnly: true } : undefined };
}

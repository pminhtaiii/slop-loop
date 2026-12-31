import type { HandoffHost } from './task-pr-handoff.ts';
import type { ConversationHost } from './task-pr-feedback.ts';
import type { PullIdentity } from './task-pr-github.ts';
import type { WatchRecord } from './task-pr-store.ts';
import type { GitHubTarget } from './task-publication-destination.ts';
import { containsCredential } from './project-source.ts';
import { ensure } from './task-state.ts';
import type { Diagnosis } from './task-pr-investigate.ts';
import type { RepairHost } from './task-pr-repair.ts';

export interface CheckPolicy {
  readonly name: string;
  readonly producer: string;
  readonly kind: 'engineering' | 'human' | 'unrequested-review' | 'excluded';
}

/** Versioned attestation from the authenticated project owner, supplied only by the trusted host. */
export interface OwnerPolicy {
  readonly version: number;
  readonly repositoryId: number;
  readonly base: string;
  readonly baseTip: string;
  readonly owner: string;
  readonly noCI?: boolean;
  readonly workflows?: readonly number[];
  readonly checks?: readonly CheckPolicy[];
}

export interface WatchOptions {
  readonly handoff?: HandoffHost;
  readonly conversations?: ConversationHost;
  readonly repair?: RepairHost;
  readonly monitorOnly?: boolean;
  /** Resolve previously verified, read-only code and requirements evidence locally. No provider or action authority. */
  readonly diagnose?: Diagnosis;
  readonly taskHold?: (taskId: string) => 'approval' | 'rejected' | undefined;
  readonly reconcile?: (identity: PullIdentity, operation: Readonly<NonNullable<WatchRecord['operation']>>) => Promise<'confirmed' | 'ambiguous'>;
  readonly intervalMs?: number;
  readonly windowMs?: number;
  readonly now?: () => number;
  readonly schedule?: (callback: () => Promise<void>, delay: number) => () => void;
  readonly ownerPolicy?: (projectId: string, target: GitHubTarget) => OwnerPolicy | undefined;
}

export function timing(options?: WatchOptions): { intervalMs: number; windowMs: number } {
  ensure(options?.monitorOnly === undefined || typeof options.monitorOnly === 'boolean');
  const intervalMs = options?.intervalMs ?? 15000;
  const windowMs = options?.windowMs ?? 600000;
  for (const ms of [intervalMs, windowMs]) ensure(Number.isSafeInteger(ms) && ms > 0 && ms <= 2147483647);
  return { intervalMs, windowMs };
}

export function label(value: unknown): string {
  ensure(typeof value === 'string' && value.trim() && value.length <= 200 && !/[\p{Cc}\p{Cf}]/u.test(value) && !containsCredential(value));
  return value;
}

export function currentPolicy(policy: OwnerPolicy | undefined, target: GitHubTarget): OwnerPolicy | undefined {
  if (!policy || policy.repositoryId !== target.repositoryId || policy.base !== target.base || policy.baseTip !== target.baseTip) return;
  ensure(Number.isSafeInteger(policy.version) && policy.version > 0 && /^[a-zA-Z0-9_-]{1,100}$/u.test(label(policy.owner)));
  ensure(policy.noCI === undefined || typeof policy.noCI === 'boolean');
  const checks = policy.checks ?? [];
  ensure(Array.isArray(checks) && checks.length <= 500 && new Set(checks.map(check => label(check.name))).size === checks.length);
  for (const check of checks) ensure(/^(app|status):[1-9][0-9]*$/u.test(check.producer) && ['engineering', 'human', 'unrequested-review', 'excluded'].includes(check.kind));
  const workflows = policy.workflows ?? [];
  ensure(Array.isArray(workflows) && workflows.every(id => Number.isSafeInteger(id) && id > 0));
  return policy;
}

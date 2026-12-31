/** Reuse current task authority, never an earlier candidate's verdict, for a reconstructed PR. */
import { readdir } from 'node:fs/promises';
import { checkedPolicy, validateEvidence } from './task-evidence.ts';
import { digest, ensure, type TaskLocation } from './task-state.ts';
import { exhausted, paused, workflow } from './task-journal.ts';
import { readRegular } from './project-source.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';
import type { ProjectOptions } from './project-library.ts';
import type { Offer } from './task-local-delivery.ts';
import type { isolate } from './task-publication-scope.ts';
import type { TaskIdentity } from './task-instruction.ts';
import type { Phase, Recipe } from './task-verify-host.ts';
import { computeCanonicalSha256 as hash } from '../contracts/foundation/uc03.ts';
import { reviewOutgoing } from './task-publication-review.ts';
type Scope = Exclude<Awaited<ReturnType<typeof isolate>>, { reason: string }>;

async function record(folder: string, name: string) {
  const raw = await readRegular(folder, name + '.json', 64 * 1024 * 1024);
  ensure(raw);
  const item: unknown = JSON.parse(raw.toString());
  ensure(isObj(item) && JSON.stringify(item) === raw.toString());
  return item;
}

async function authority(location: TaskLocation, offer: Offer) {
  const { folder, taskId, owner } = location;
  const intent = await record(folder, 'intent');
  const { binding, tree } = intent;
  ensure(typeof binding === 'string' && tree === offer.capture && intent.taskId === taskId && intent.owner === owner);
  const identity: TaskIdentity = { taskId, owner, projectId: offer.projectId, binding, tree: offer.capture };
  const verified = await record(folder, 'verified');
  const { binding: proof, ...ordered } = offer;
  ensure(verified.commit === offer.verified && verified.tree === offer.tree && digest([owner, binding, verified.receipt, ordered]) === proof);
  const records = (await readdir(folder)).filter(name => /^[1-9]\d*\.saved\.json$/u.test(name));
  const sequence = records.length;
  const { receipt, ...journal } = await record(folder, sequence + '.saved');
  ensure(
    receipt === digest(journal) &&
      journal.sequence === sequence &&
      journal.taskId === taskId &&
      journal.binding === binding &&
      journal.event === 'verification' &&
      journal.commit === offer.reviewed &&
      journal.tree === offer.tree,
  );
  const state = workflow(journal.state);
  ensure(!paused(state) && !exhausted(state.budgets) && state.budgets.every(b => b.reserved === 0));
  const scope = journal.scope;
  ensure(Array.isArray(scope) && scope.every(p => typeof p === 'string'));
  return { identity, state, scope, sequence };
}

export interface Rechecked {
  readonly summary: { passed: number; failed: 0; unrelated: string[]; reviews: { role: string; status: string }[]; evidence: string };
  assertApplicable(): Promise<void>;
}
export async function recheck(options: ProjectOptions, location: TaskLocation, offer: Offer, change: Scope, current: () => Promise<void>, root: string, planned = false): Promise<Rechecked> {
  const saved = await authority(location, offer);
  const { identity, state, scope, sequence } = saved;
  const owner = options.taskPipeline?.restore?.(identity) ?? (options.taskPipeline ? undefined : options.taskHost);
  const host = owner?.verification,
    review = owner?.review;
  ensure(owner?.released && host?.released && review && Object.keys(change.delta).every(p => scope.includes(p)));
  const policy = checkedPolicy(host);
  ensure(digest(policy.checks) === digest(offer.checks));
  const { commit, treeId } = change.plan;
  const inputs = { taskId: offer.taskId, binding: identity.binding, tree: treeId, delta: change.delta, state };
  async function permitted() {
    await current();
    ensure(owner?.released && host?.released && digest(host.policy) === digest(policy));
  }
  const grants: { phase: Phase; id: string }[] = [];
  const run = async (phase: Phase, recipe: Recipe) => {
    const id = digest(['publication', inputs, commit, policy, phase, recipe]);
    const allowed = async () => {
      await permitted();
      ensure(host.permitted(structuredClone(inputs), phase, id));
    };
    await allowed();
    const signal = AbortSignal.timeout(policy.timeoutMs);
    const expiry = new Promise<undefined>(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true }));
    const files = structuredClone(phase === 'candidate' ? change.input.base : change.base.base);
    const raw = structuredClone(await Promise.race([host.check({ phase, files, recipe: structuredClone(recipe), identity: id, signal }), expiry]));
    await allowed();
    ensure(!signal.aborted && isObj(raw) && only(raw, ['identity', 'recipe', 'passed', 'failed', 'stable']) && raw.stable === true && digest(raw.recipe) === digest(recipe));
    grants.push({ phase, id });
    return validateEvidence(raw, phase, id);
  };
  if (planned) ensure(host.assess(structuredClone(inputs)) === 'ordinary' && host.permitted(structuredClone(inputs), 'commit', commit));
  const first = policy.checks[0];
  ensure(first);
  const baseline = await run('reproduce', first);
  // A follow-up starts on the published repair, where the original target may already pass.
  ensure(baseline.failed.some(item => item.test === policy.target) || (planned && baseline.passed.includes(policy.target)));
  const receipts: string[] = [];
  let passed = 0;
  for (const recipe of policy.checks) {
    const result = await run('candidate', recipe);
    ensure(!result.failed.length && result.passed.length && (recipe !== first || result.passed.includes(policy.target)));
    passed += result.passed.length;
    receipts.push(digest(result));
  }
  const candidate = {
    ...identity,
    baseRevisionDigest: hash(change.baseTree),
    checkedTree: treeId,
    revision: commit,
    scope,
    sequence,
    operationId: digest(['publication', commit, identity]),
    checks: policy,
    receipts,
    baseline: digest(baseline),
    modeChanges: change.modeChanges,
  };
  const { reports, policyDigest } = await reviewOutgoing(root, change.baseTree, candidate, review, change.input.base, permitted, planned ? treeId : undefined);
  // A paid review is never repeated just to check its continuing applicability.
  async function assertApplicable() {
    ensure(digest(await authority(location, offer)) === digest(saved));
    const restored = options.taskPipeline?.restore?.(structuredClone(identity)) ?? (options.taskPipeline ? undefined : options.taskHost);
    const checks = restored?.verification;
    const reviewer = restored?.review;
    ensure(restored?.released && checks?.released && reviewer && digest(checkedPolicy(checks)) === digest(policy));
    if (planned) ensure(checks.assess(structuredClone(inputs)) === 'ordinary' && checks.permitted(structuredClone(inputs), 'commit', commit));
    for (const { phase, id } of grants) ensure(checks.permitted(structuredClone(inputs), phase, id));
    const reviewPolicy = reviewer.policy(structuredClone(candidate));
    ensure(reviewPolicy && digest(reviewPolicy) === policyDigest && reviewer.permitted(structuredClone(candidate), structuredClone(reviewPolicy)));
  }
  return { assertApplicable, summary: { passed, failed: 0, unrelated: [], reviews: reports.map(({ role, status }) => ({ role, status })), evidence: digest([candidate, reports, policyDigest]) } };
}

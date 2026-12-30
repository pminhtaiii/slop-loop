/** A verified handover precedes the parent checkpoint. Restart can complete that
 * handover without re-running generation, checks, or an observed Git effect. */
import { baseline } from './task-git.ts';
import { candidate } from './task-delta.ts';
import { readdir } from 'node:fs/promises';
import { readRegular, readGit } from './project-source.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { publishRecord } from './task-durable.ts';
import { directoryId, digest, ensure } from './task-state.ts';
import { assignmentNames } from './task-assignment-worktree.ts';
import { admitRepository, worktreeIdentity } from './task-admission.ts';
import { inventory } from './task-retirement.ts';
import { directRef } from './task-refs.ts';
import type { TaskContext, Progress } from './task-save.ts';
import type { Delta } from './task-host.ts';
import type { AssignmentTurn, Schedule } from './task-parallel-host.ts';

export async function record(folder: string, file: string): Promise<Record<string, unknown>> {
  const bytes = await readRegular(folder, file, 64 * 1024 * 1024);
  ensure(bytes);
  const value: unknown = JSON.parse(bytes.toString());
  ensure(isObj(value) && JSON.stringify(value) === bytes.toString());
  return value;
}
async function seal(folder: string, name: string) {
  const names = (await readdir(folder)).filter(n => n.startsWith(name + '.') && n !== name + '.integrated.json').sort();
  const parts = [];
  for (const file of names) parts.push([file, digest(await record(folder, file))]);
  return digest(parts);
}
export async function handover(folder: string, name: string, sequence: number, merged: Delta): Promise<void> {
  const receipt = { name, sequence, merged, seal: await seal(folder, name) };
  await publishRecord(folder, 'handover-' + sequence + '.json', JSON.stringify({ ...receipt, binding: digest(receipt) }));
}
interface Pending {
  name: string;
  proof: string;
  merged?: Delta;
  tree: string;
}
export interface Continuation {
  accepted: string[];
  retained: { assignment: Schedule['assignments'][number]; tip: Pick<Progress, 'tree' | 'input'> }[];
  pending: Pending | undefined;
  deadline: number;
  revision: string;
}
export async function acknowledgeIntegration(folder: string, name: string, proof: string, next: Progress): Promise<void> {
  await publishRecord(folder, name + '.integrated.json', JSON.stringify({ proof, commit: next.commit, sequence: next.sequence }));
}

export async function reconcileSchedule(ctx: TaskContext, tip: Progress, plan: Schedule, budget: unknown, deadline: number): Promise<Continuation> {
  const { folder, taskId } = ctx.location;
  const names = await readdir(folder);
  // An interrupted replan needs its own decision and a new execution revision.
  ensure(!names.some(n => n.startsWith('reconsider-') || n.endsWith('.conflict.json') || n.startsWith('material-')));
  const leases = new Set(names.filter(n => n.startsWith('a-')).map(n => n.split('.')[0]));
  const count = leases.size;
  ensure(count === names.filter(n => n.startsWith('handover-')).length && count <= plan.assignments.length && count >= tip.sequence - 1 && count <= tip.sequence);
  const common = await admitRepository(ctx.project);
  const { intent } = ctx.setup;
  if (intent.start) ensure((await directRef(common, intent.start.branch)) === intent.input.head);
  const run = await readRegular(folder, 'run.json');
  ensure(run);
  const accepted: string[] = [];
  const retained: Continuation['retained'] = [];
  let input = intent.input;
  const ordinals = new Set<number>();
  const chain = new Map([[intent.commit, intent.tree]]);
  const seals = [];
  const turns: AssignmentTurn[] = [];
  let pending: Pending | undefined;
  let parent = intent.commit;
  for (let sequence = 2; sequence <= count + 1; sequence++) {
    const saved = await record(folder, 'handover-' + sequence + '.json');
    const { name, merged } = saved;
    ensure(typeof name === 'string' && /^a-[0-9a-f]{10}$/u.test(name) && leases.delete(name) && isObj(merged) && Object.values(merged).every(v => typeof v === 'string' || v === null));
    const binding = digest({ name, sequence, merged, seal: await seal(folder, name) });
    ensure(binding === saved.binding);
    seals.push(binding);
    const get = (suffix: string) => record(folder, name + '.' + suffix + '.json');
    const registration = await get('registered');
    const { id, base, admin } = registration;
    const assignment = plan.assignments.find(a => a.id === id);
    ensure(assignment && !accepted.includes(assignment.id) && assignment.predecessors.every(p => accepted.includes(p)) && typeof base === 'string' && chain.has(base) && typeof admin === 'string');
    const identity = { taskId, run: digest(run.toString()), capture: intent.binding, id, revision: plan.revision, base, tree: chain.get(base) };
    const key = digest(identity);
    const lease = assignmentNames(folder, taskId, key);
    ensure(lease.name === name && registration.key === key && digest(await get('intent')) === key);
    ensure(admin.startsWith(name) && /^\d*$/u.test(admin.slice(name.length)));
    const dispatch = await get('dispatch');
    const { ordinal } = dispatch;
    ensure(typeof ordinal === 'number' && Number.isInteger(ordinal) && ordinal > 0 && ordinal <= count && !ordinals.has(ordinal));
    ordinals.add(ordinal);
    ensure(dispatch.schedule === digest(budget) && digest(dispatch.turn) === digest({ id, objective: assignment.objective, revision: plan.revision, base }));
    const peers = plan.assignments.filter(item => item.id !== assignment.id).map(({ id, objective }) => ({ id, objective }));
    turns.push({ id: assignment.id, objective: assignment.objective, revision: plan.revision, base, peers });
    const submission = await get('submission');
    const complete = await get('complete');
    const { commit } = submission;
    ensure(typeof commit === 'string' && submission.key === key && (await directRef(common, lease.ref)) === commit);
    ensure((await directoryId(lease.workspace, true)) === registration.workspaceId && (await worktreeIdentity(common, lease.workspace, commit)) === registration.adminId);
    const fingerprint = digest((await inventory(lease.workspace, common, admin)).map(item => item.fingerprint).sort());
    ensure(
      complete.receipt === digest([registration, submission, fingerprint]) && (await readGit(lease.workspace, ['rev-parse', '--verify', commit + '^{tree}'])).toString().trim() === submission.tree,
    );
    const verified = await get('verified');
    const proof = digest(verified);
    const { handoff } = verified;
    ensure(isObj(handoff) && handoff.previous === parent && handoff.submission === complete.receipt && handoff.delta === digest(merged) && typeof handoff.tree === 'string');
    const tree = handoff.tree;
    const delta: Delta = Object.fromEntries(
      Object.entries(merged).map(([path, value]) => {
        ensure(typeof value === 'string' || value === null);
        return [path, value];
      }),
    );
    input = candidate(input, plan.approved.fixPlan.scopedChanges, delta);
    ensure(baseline(input, proof, parent).treeId === tree);
    retained.push({ assignment, tip: { input, tree } });
    accepted.push(assignment.id);
    const integrated = await readRegular(folder, name + '.integrated.json');
    if (sequence > tip.sequence) {
      ensure(!integrated);
      pending = {
        name,
        proof,
        tree,
        merged: delta,
      };
    } else {
      const receipt = await record(folder, sequence + '.intent.json');
      ensure(receipt.event === 'batch' && receipt.parent === parent && receipt.tree === tree && digest(receipt.delta) === handoff.delta && typeof receipt.commit === 'string');
      parent = receipt.commit;
      chain.set(parent, tree);
      if (integrated) ensure(integrated.toString() === JSON.stringify({ proof, commit: parent, sequence }));
      else {
        ensure(sequence === count + 1);
        pending = { name, proof, tree };
      }
    }
  }
  ensure(parent === tip.commit && ctx.host.assignment?.parallel?.settled?.(turns) !== false);
  return { deadline, retained, accepted, pending, revision: digest([budget, seals, tip.commit, pending]) };
}

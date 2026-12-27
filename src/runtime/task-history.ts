/** Reconstruct progress from admitted layers, never from pending workspace bytes. */
import { syncDirectory } from './task-durable.ts';
import { directRef } from './task-refs.ts';
import { join } from 'node:path';
import { readdir, writeFile } from 'node:fs/promises';
import { isObj, only } from './workspace-ui-repair-request.ts';
import { readRegular, readGit } from './project-source.ts';
import { digest, ensure } from './task-state.ts';
import { baseline } from './task-git.ts';
import { changedFiles } from './task-files.ts';
import { candidate } from './task-delta.ts';
import { admitRepository } from './task-admission.ts';
import { reconcile } from './task-workspace.ts';
import { paused, workflow, checkBudgets } from './task-journal.ts';
import type { TaskContext, Progress } from './task-save.ts';
import type { Workflow, Boundary, Delta } from './task-host.ts';

interface VerificationPoint {
  readonly sequence: number;
  readonly tree: string;
  readonly commit: string;
  readonly operationId: string;
}
export interface History {
  readonly verifications: readonly VerificationPoint[];
  readonly verification: boolean;
  readonly progress: Progress;
  readonly state: Workflow;
  readonly scope: readonly string[];
  readonly event: Boundary;
  readonly operationId: string;
}
function boundary(value: unknown): value is Boundary {
  return typeof value === 'string' && ['admitted', 'batch', 'interval', 'destructive', 'retry', 'approval', 'handoff', 'verification', 'requested'].includes(value);
}
function delta(value: unknown): value is Delta {
  return isObj(value) && Object.values(value).every(v => typeof v === 'string' || v === null);
}

async function read(folder: string, file: string) {
  const b = await readRegular(folder, file, 64 * 1024 * 1024);
  ensure(b);
  const value: unknown = JSON.parse(b.toString());
  ensure(isObj(value) && Buffer.from(JSON.stringify(value)).equals(b));
  return value;
}

/** Ordinary consumers require a complete journal. */
export async function readHistory(ctx: TaskContext): Promise<History> {
  const { history, acknowledge } = await inspectHistory(ctx);
  ensure(!acknowledge);
  return history;
}

/** Under withTaskLock, reconstruct the unique final effect without acknowledging it. */
export async function inspectHistory(ctx: TaskContext): Promise<{ history: History; acknowledge?: () => Promise<void> }> {
  const { location, setup, project } = ctx;
  const { folder, workspace, taskId } = location;
  const { intent } = setup;
  const common = await admitRepository(project);
  ensure(await readRegular(folder, 'ready.json'));
  await reconcile(location, common, setup, 0);
  const run = await read(folder, 'run.json');
  ensure(run.taskId === taskId && run.binding === intent.binding && Number.isSafeInteger(run.pid) && typeof run.verification === 'boolean' && only(run, ['taskId', 'binding', 'pid', 'verification']));
  const names = await readdir(folder);
  ensure(!names.some(name => name.startsWith('pending.')));
  const records = new Set(names.filter(n => /^\d+\.(?:intent|saved)\.json$/u.test(n)));
  const claims = new Set(names.filter(n => /^\d+\.claim$/u.test(n)));
  const total = Math.ceil(records.size / 2);
  const operations = new Set<string>();
  const verifications: VerificationPoint[] = [];
  const ref = 'refs/studio/' + taskId + '/checkpoint';
  let previous: Progress = { sequence: 0, commit: intent.commit, tree: intent.tree, input: intent.input };
  let result: History | undefined;
  let missing: string | undefined;
  const commits = new Map<string, Buffer>();
  for (let sequence = 1; sequence <= total; sequence++) {
    const file = sequence + '.intent.json';
    ensure(records.delete(file));
    const record = await read(folder, file);
    const { operationId, scope, event } = record;
    ensure(typeof operationId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(operationId) && !operations.has(operationId));
    operations.add(operationId);
    ensure(boundary(event) && (sequence === 1) === (event === 'admitted') && Array.isArray(scope) && scope.every(v => typeof v === 'string') && delta(record.delta));
    const state = workflow(record.state);
    checkBudgets(previous.budgets, state.budgets);
    const input = candidate(previous.input, scope, record.delta);
    const plan = baseline(input, operationId, previous.commit);
    const commit = plan.treeId === previous.tree ? previous.commit : plan.commit;
    if (commit !== previous.commit) {
      const bytes = plan.objects.get(commit)?.data;
      ensure(bytes);
      commits.set(commit, bytes);
    }
    const expected = sequence === 1 ? '0'.repeat(commit.length) : previous.commit;
    const exact = {
      sequence,
      operationId,
      taskId,
      binding: intent.binding,
      workspaceId: intent.workspaceId,
      event,
      state,
      scope,
      delta: record.delta,
      parent: previous.commit,
      expected,
      ref,
      tree: plan.treeId,
      commit,
    };
    ensure(JSON.stringify(record) === JSON.stringify(exact));
    ensure(claims.delete(sequence + '.claim') && (await readRegular(folder, sequence + '.claim', 64))?.toString() === digest(exact));
    const receipt = JSON.stringify({ ...exact, receipt: digest(exact) });
    const saved = sequence + '.saved.json';
    if (records.delete(saved)) {
      ensure((await readRegular(folder, saved, 64 * 1024 * 1024))?.toString() === receipt);
    } else {
      // A reused commit cannot prove that this operation ran.
      ensure(sequence === total && commit !== previous.commit);
      missing = receipt;
    }
    previous = { sequence, commit, tree: plan.treeId, input, budgets: state.budgets, paused: paused(state) };
    if (event === 'verification') verifications.push({ sequence, tree: plan.treeId, commit, operationId });
    result = { verifications, verification: run.verification, progress: previous, state, scope, event, operationId };
  }
  ensure(result && !records.size && !claims.size);
  ensure((await directRef(common, ref)) === previous.commit);
  if (commits.size) {
    const bytes = await readGit(project.root, ['cat-file', '--batch'], [...commits.keys()].join('\n') + '\n');
    const expected = Buffer.concat([...commits].flatMap(([id, b]) => [Buffer.from(id + ' commit ' + b.length + '\n'), b, Buffer.from('\n')]));
    ensure(bytes.equals(expected));
  }
  ensure((await changedFiles(workspace, previous.input)) === 0 && (await ctx.current()));
  if (!missing) return { history: result };
  const receipt = missing;
  return {
    history: result,
    async acknowledge() {
      ensure(ctx.host.released);
      await writeFile(join(folder, total + '.saved.json'), receipt, { flag: 'wx', mode: 0o600, flush: true });
      await syncDirectory(folder);
    },
  };
}

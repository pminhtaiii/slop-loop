/** Retire only the same assignment checkout, index, files and ref recorded at handoff.
 * Missing or interrupted handoffs retain both the assignment and parent task.
 */
import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { digest, ensure, directoryId, type TaskLocation } from './task-state.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { readRegular, readGit } from './project-source.ts';
import { assignmentNames } from './task-assignment-worktree.ts';
import { inventory, finishRemoval } from './task-retirement.ts';
import { worktreeIdentity } from './task-admission.ts';
import { directRef } from './task-refs.ts';
import { exists, removeRefs } from './task-cleanup.ts';
import type { Project } from './project-library.ts';
import { publishRecord } from './task-durable.ts';

async function record(folder: string, name: string) {
  const raw = await readRegular(folder, name);
  ensure(raw);
  const value: unknown = JSON.parse(raw.toString());
  ensure(isObj(value));
  return value;
}

async function inspect(location: TaskLocation, common: string, capture: string, name: string) {
  const { folder, taskId } = location;
  const intent = await record(folder, name + '.intent.json');
  const run = await readRegular(folder, 'run.json');
  ensure(run && intent.run === digest(run.toString()) && intent.capture === capture && intent.taskId === taskId);
  const key = digest(intent);
  const derived = assignmentNames(folder, taskId, key);
  ensure(name === derived.name);
  const { workspace, ref } = derived;
  const registration = await record(folder, name + '.registered.json');
  const { admin, adminId, workspaceId } = registration;
  ensure(typeof admin === 'string' && admin.startsWith(name) && /^\d*$/u.test(admin.slice(name.length)));
  ensure(digest(registration) === digest({ ...intent, key, workspaceId, admin, adminId }));
  const binding = await record(folder, name + '.submission.json');
  const { commit } = binding;
  ensure(binding.key === key && typeof commit === 'string' && (await directRef(common, ref)) === commit);
  const { receipt, fingerprint, binding: saved } = await record(folder, name + '.complete.json');
  ensure(digest(saved) === digest(binding) && receipt === digest([registration, binding, fingerprint]));
  ensure(!exists(join(common, 'logs', ref)) && (await directoryId(workspace, true)) === workspaceId);
  ensure((await worktreeIdentity(common, workspace, commit)) === adminId && (await directoryId(join(common, 'worktrees', admin))) === adminId);
  const entries = (await inventory(workspace, common, admin)).map(row => row.fingerprint).sort();
  ensure(fingerprint === digest(entries));
  return { name, ref, commit, workspace, admin, entries, receipt };
}

/** Inspect without removing. Any ambiguous or incomplete ownership blocks the entire cleanup. */
export async function assignmentRetirement(
  location: TaskLocation,
  common: string,
  capture: string,
  project: Project,
): Promise<{ binding: string; remove(allowed: () => void): Promise<void> } | undefined> {
  const { taskId, folder } = location;
  const names = [...new Set((await readdir(folder)).filter(file => file.startsWith('a-')).map(file => file.split('.')[0]))].sort();
  const refs = (await readGit(project.root, ['for-each-ref', '--format=%(refname)', 'refs/studio/' + taskId + '/assignment-*'])).toString().split('\n').filter(Boolean);
  ensure(refs.length === names.length);
  if (!names.length) return;
  const rows: Awaited<ReturnType<typeof inspect>>[] = [];
  for (const name of names) {
    ensure(name && /^a-[a-f0-9]{10}$/u.test(name));
    const row = await inspect(location, common, capture, name);
    ensure(refs.includes(row.ref));
    rows.push(row);
  }
  const binding = digest(rows.map(row => row.receipt));
  return {
    binding,
    async remove(allowed: () => void) {
      for (const row of rows) {
        const checked = await inspect(location, common, capture, row.name);
        ensure(checked.receipt === row.receipt);
        allowed();
        await finishRemoval(row.workspace, common, row.admin, row.entries);
      }
      allowed();
      await removeRefs(
        project,
        rows.map(row => 'delete ' + row.ref + ' ' + row.commit),
      );
      await publishRecord(folder, 'assignments-retired.json', JSON.stringify({ binding }));
    },
  };
}

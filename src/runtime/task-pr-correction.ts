/** Prepare an immutable Git tree on the observed parent and prove the planned revision before committing. */
import { committedSnapshot } from './project-snapshot.ts';
import { containsCredential, readGit } from './project-source.ts';
import { baseline, writeObjects } from './task-git.ts';
import { digest, ensure } from './task-state.ts';
import { patch, materialize } from './task-publication-scope.ts';
import { recheck, type Rechecked } from './task-publication-checks.ts';
import { readLocalDelivery } from './task-delivery-receipt.ts';
import type { ProjectOptions } from './project-library.ts';
import type { RepairCommand, RepairHost } from './task-pr-repair.ts';
import { isObj } from './workspace-ui-repair-request.ts';

export interface Correction {
  readonly head: string;
  readonly branch: string;
  readonly repository: string;
  readonly files: string[];
  readonly message: string;
  readonly token: string;
  readonly correction: string;
}

export async function prepareCorrection(
  host: RepairHost,
  command: RepairCommand,
  options: ProjectOptions,
  scope: Correction,
  current: () => Promise<void>,
): Promise<{ proof: Rechecked; diff: string; commit: string; tree: string; commitExact(): Promise<void> }> {
  const { project, location } = command;
  const { head, files, correction, token, message } = scope;
  const offer = await readLocalDelivery(location, project);
  ensure(offer);
  const base = await committedSnapshot(project, head);
  const baseTree = baseline(base, '').treeId;
  ensure(baseTree === (await readGit(project.root, ['rev-parse', head + '^{tree}'])).toString().trim());
  await current();
  const raw = structuredClone(await host.apply(structuredClone(scope)));
  ensure(isObj(raw));
  const { delta, ...approved } = raw;
  ensure(digest(approved) === digest(scope) && isObj(delta) && digest(delta) === correction && digest(Object.keys(delta).sort()) === digest(files));
  const replacement: Record<string, string> = Object.fromEntries(
    files.map(file => {
      const text = delta[file];
      ensure(
        Object.hasOwn(base.base, file) &&
          typeof text === 'string' &&
          text !== base.base[file] &&
          text.isWellFormed() &&
          !text.includes('\0') &&
          Buffer.byteLength(text) <= 256 * 1024 &&
          !containsCredential(text),
      );
      return [file, text];
    }),
  );
  const input = { ...base, base: { ...base.base, ...replacement } };
  const plan = baseline(input, token, head, true);
  const objects = new Map(plan.objects);
  const commit = objects.get(plan.commit);
  ensure(commit?.data.toString().split('\n\n').slice(1).join('\n\n') === message + '\n');
  objects.delete(plan.commit);
  await writeObjects(project.root, { ...plan, objects });
  const diff = await patch(project.root, head, plan.treeId, true);
  ensure(diff.trim() && !containsCredential(diff) && Buffer.byteLength(diff) <= 64000);
  const change = { plan, base, input, baseTree, delta: replacement, modeChanges: [], overlap: undefined };
  const proof = await recheck(options, location, offer, change, current, project.root, true);
  return {
    proof,
    diff,
    commit: plan.commit,
    tree: plan.treeId,
    async commitExact() {
      await proof.assertApplicable();
      await current();
      const result = await materialize(project.root, change);
      ensure(result.commit === plan.commit && result.tree === plan.treeId);
    },
  };
}

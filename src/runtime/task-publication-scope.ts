/** Rebuild from admitted Git objects only, with no working tree, index or ref updates. */
import type { Project } from './project-library.ts';
import type { Offer } from './task-local-delivery.ts';
import { committedSnapshot, savedMode, type ProjectSnapshot } from './project-snapshot.ts';
import { baseline, writeObjects, type Baseline } from './task-git.ts';
import { readGit } from './project-source.ts';
import { digest, ensure } from './task-state.ts';
import { separate } from './task-publication-merge.ts';
import { checkEntries } from './task-delivery-tree.ts';

export function patch(root: string, before: string, after: string, compact = false): Promise<string> {
  return readGit(root, [
    'diff',
    '--text',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--no-color',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    ...(compact ? ['--unified=0'] : []),
    before,
    after,
    '--',
  ]).then(b => b.toString());
}

interface Scope {
  plan: Baseline;
  input: ProjectSnapshot;
  base: ProjectSnapshot;
  baseTree: string;
  modeChanges: string[];
  delta: Record<string, string | null>;
  overlap: string | undefined;
}
export async function isolate(project: Project, offer: Offer, baseTip: string): Promise<Scope | { reason: 'uncertain'; path: string }> {
  const { root } = project;
  const { capture, tree, parent, commit } = offer;
  const headers = (await readGit(root, ['cat-file', 'commit', commit])).toString().split('\n\n')[0]?.split('\n');
  ensure(headers?.[0] === 'tree ' + tree && headers.filter(h => h.startsWith('parent ')).join() === 'parent ' + parent);
  ensure((await patch(root, capture, tree)).trimEnd() === offer.diff.trimEnd() && (await patch(root, parent, capture)).trimEnd() === offer.inherited.trimEnd());
  const initial = await committedSnapshot(project, capture),
    delivered = await committedSnapshot(project, tree),
    base = await committedSnapshot(project, baseTip);
  const baseTree = baseline(base, '').treeId;
  ensure(baseTree === (await readGit(root, ['rev-parse', baseTip + '^{tree}'])).toString().trim() && baseline(initial, '').treeId === capture && baseline(delivered, '').treeId === tree);
  const files = new Map(Object.entries(base.base));
  const modes = new Map(Object.entries(base.modes?.base ?? {}));
  const overlaps: string[] = [];
  const modeChanges: string[] = [];
  const delta = new Map<string, string | null>();
  const paths = new Set([...Object.keys(initial.base), ...Object.keys(delivered.base)]);
  for (const path of paths) {
    const oldMode = savedMode(initial, path),
      newMode = savedMode(delivered, path),
      mode = modes.get(path);
    const before = oldMode ? initial.base[path] : undefined,
      result = newMode ? delivered.base[path] : undefined,
      start = files.get(path);
    if (before === result && oldMode === newMode) continue;
    if (start === result && mode === newMode) continue;
    let text = result;
    if (before !== start) {
      if (before === undefined || start === undefined || result === undefined) return { reason: 'uncertain', path } as const;
      const change = await separate(root, path, capture, tree, baseTip, before, result, start);
      if (!change) return { reason: 'uncertain', path } as const;
      overlaps.push(...change.overlaps);
      text = change.text;
    }
    if (oldMode !== newMode && oldMode !== mode) return { reason: 'uncertain', path } as const;
    const targetMode = oldMode === newMode ? mode : newMode;
    if (mode && targetMode && mode !== targetMode) modeChanges.push(path + ' ' + mode + ' → ' + targetMode);
    if (text === undefined) {
      files.delete(path);
      modes.delete(path);
    } else {
      ensure(targetMode);
      files.set(path, text);
      modes.set(path, targetMode);
    }
    delta.set(path, text ?? null);
  }
  if (overlaps.length > 0 && (overlaps.length !== 1 || (await readGit(root, ['merge-base', parent, baseTip])).toString().trim() !== baseTip))
    return { reason: 'uncertain', path: overlaps.map(o => o.split(' · ')[0]).join(', ') } as const;
  const layer = Object.fromEntries(modes);
  const input = { ...base, base: Object.fromEntries(files), modes: { base: layer, staged: layer, working: layer, untracked: {} } };
  const plan = baseline(input, digest([offer.binding, baseTip]), baseTip, true);
  ensure(plan.treeId !== baseTree && delta.size);
  return { plan, input, base, baseTree, modeChanges, delta: Object.fromEntries(delta), overlap: overlaps[0] };
}

export async function materialize(root: string, scope: Scope): Promise<{ commit: string; tree: string; history: string; diff: string }> {
  const { plan, base } = scope;
  await writeObjects(root, plan);
  await checkEntries(root, plan.commit, plan);
  const history = (await readGit(root, ['cat-file', 'commit', plan.commit])).toString();
  ensure(plan.objects.get(plan.commit)?.data.equals(Buffer.from(history)));
  const diff = await patch(root, base.head, plan.commit);
  ensure(diff.trim());
  return { commit: plan.commit, tree: plan.treeId, history, diff };
}

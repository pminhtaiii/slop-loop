/** Keep the captured task input on the host. Only status crosses the browser boundary. */
import { projectIdentity, type CheckoutIdentity } from './studio-local-files.ts';
import { readLayers } from './studio-local-snapshot.ts';
import { isDeepStrictEqual } from 'node:util';

type Files = Readonly<Record<string, string>>;
export interface RepairInput {
  readonly projectId: string;
  readonly head: string;
  readonly staged: Readonly<Record<string, string | null>>;
  readonly unstaged: Readonly<Record<string, string | null>>;
  readonly untracked: Files;
  readonly files: Files;
}
export interface CapturePolicy {
  readonly requiredFiles?: () => readonly string[];
  readonly accept?: (input: RepairInput) => void;
}
type Project = CheckoutIdentity & { readonly id: string };
function changes(before: Files, after: Files, skip?: Files) {
  const delta: Record<string, string | null> = Object.create(null) as Record<string, string | null>;
  for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!(skip && Object.hasOwn(skip, path)) && before[path] !== after[path]) delta[path] = after[path] ?? null;
  }
  return Object.freeze(delta);
}
export async function capture(project: Project, policy: CapturePolicy | undefined, current: () => boolean): Promise<RepairInput | undefined> {
  const check = async () => {
    if (!current() || (await projectIdentity(project.root))?.revision !== project.revision) throw Error('stale');
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    await check();
    const first = await readLayers(project.root);
    const required = Array.from(policy?.requiredFiles?.() ?? []);
    const second = await readLayers(project.root);
    await check();
    if (!isDeepStrictEqual(first, second) || !isDeepStrictEqual(required, Array.from(policy?.requiredFiles?.() ?? []))) continue;
    const { head, original, index, files, untracked } = second;
    if (required.some(name => !Object.hasOwn(files, name))) return undefined;
    const input = Object.freeze({
      projectId: project.id,
      head,
      staged: changes(original, index),
      unstaged: changes(index, files, untracked),
      untracked: Object.freeze(untracked),
      files: Object.freeze(files),
    });
    policy?.accept?.(input);
    return input;
  }
  throw Error('unstable');
}
interface Receipt {
  readonly status: 'prepared' | 'held';
  readonly reason?: 'missing' | 'unavailable';
}
export function prepareRepairs(policy?: CapturePolicy): (key: string, project: Project, current: () => boolean) => Promise<Receipt> {
  const captures = new Map<string, Promise<RepairInput | undefined>>();
  return async (key, project, current) => {
    let pending = captures.get(key);
    if (!pending) {
      if (captures.size >= 8) return { status: 'held' };
      pending = capture(project, policy, current);
      captures.set(key, pending);
    }
    try {
      if (await pending) return { status: 'prepared' };
      captures.delete(key);
      return { status: 'held', reason: 'missing' };
    } catch {
      captures.delete(key);
      return { status: 'held', reason: 'unavailable' };
    }
  };
}

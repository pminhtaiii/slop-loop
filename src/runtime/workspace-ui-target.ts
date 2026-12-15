import { createHash } from 'node:crypto';
import { opendirSync, realpathSync, statSync } from 'node:fs';
import { basename, resolve, relative, isAbsolute, sep } from 'node:path';

export interface TriageTarget {
  readonly root: string;
  readonly id: string;
  readonly name: string;
}

function contains(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

export function resolveTriageTarget(harness: string, store: string, input?: string): TriageTarget {
  const host = realpathSync.native(harness);
  if (input !== undefined && !input.trim()) throw new Error('Missing --repo-root directory');
  let root: string;
  try {
    root = realpathSync.native(resolve(host, input ?? '.'));
    if (!statSync(root).isDirectory()) throw new Error('not a directory');
    opendirSync(root).closeSync();
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    throw new Error('Invalid --repo-root: ' + (code === 'ENOENT' ? 'directory does not exist' : code ? 'directory inaccessible' : 'not a directory'));
  }
  if (root === host) return { root, id: 'workspace', name: basename(host) };
  if (contains(root, host) || contains(root, store) || contains(store, root)) throw new Error('Invalid --repo-root: overlaps harness or storage');
  return { root, id: 'repo-' + createHash('sha256').update(root).digest('hex'), name: basename(root) };
}

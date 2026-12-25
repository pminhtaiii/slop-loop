/** Passive Git inventory and admitted text for a single bounded read of one checkout. */
import { readGit, readObjects, readSource, admittedPath } from './studio-local-files.ts';
import { containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
const limit = 8 * 1024 * 1024;
type Tree = Record<string, string>;
function tree(): Tree {
  return Object.create(null) as Tree;
}

async function blobs(root: string, ids: string[]) {
  const result = new Map<string, string>();
  if (!ids.length) return result;
  const headers = (await readObjects(root, ids, true)).toString().trim().split('\n');
  let total = 0;
  const sizes = new Map<string, number>();
  for (const [i, id] of ids.entries()) {
    const [actual, type, count] = (headers[i] ?? '').split(' ');
    const size = Number(count);
    if (actual !== id || type !== 'blob' || !Number.isSafeInteger(size) || size < 0) throw Error('missing blob');
    if (size > 262144) continue;
    total += size;
    if (total > limit) throw Error('too large');
    sizes.set(id, size);
  }
  if (!sizes.size) return result;
  const data = await readObjects(root, [...sizes.keys()], false);
  let pos = 0;
  for (const [id, size] of sizes) {
    const start = data.indexOf(10, pos) + 1;
    if (!start || data.toString('ascii', pos, start - 1) !== id + ' blob ' + size || data[start + size] !== 10) throw Error('invalid object');
    const bytes = data.subarray(start, start + size);
    pos = start + size + 1;
    const content = bytes.toString();
    if (!bytes.includes(0) && Buffer.from(content).equals(bytes) && !containsProtectedContent(content)) result.set(id, content);
  }
  return result;
}

function entries(raw: string) {
  const result = new Map<string, string>();
  for (const item of raw.split('\0')) {
    if (!item) continue;
    const tab = item.indexOf('\t');
    const [mode, kind, hash] = item.slice(0, tab).split(' ');
    const name = item.slice(tab + 1);
    const id = kind === 'blob' ? hash : kind;
    if (tab < 0 || !id || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(id) || !(kind === 'blob' || hash === '0')) throw Error('conflict');
    if (name.split('/').some(part => part === '..' || part === '.' || !part)) throw Error('unsafe path');
    if (!admittedPath(name) || (mode !== '100644' && mode !== '100755')) continue;
    result.set(name, id);
  }
  return result;
}
export async function readLayers(root: string): Promise<{ head: string; original: Tree; index: Tree; files: Tree; untracked: Tree; inventory: string }> {
  const head = (await readGit(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
  const [a, b, c] = await Promise.all([readGit(root, ['ls-tree', '-rz', head]), readGit(root, ['ls-files', '--stage', '-z']), readGit(root, ['ls-files', '--others', '--exclude-standard', '-z'])]);
  const original = tree(),
    index = tree(),
    files = tree(),
    untracked = tree();
  const baseline = entries(a),
    staged = entries(b);
  const added = c.split('\0').filter(admittedPath);
  if (baseline.size + staged.size + added.length > 8192) throw Error('too many files');
  const objects = await blobs(root, [...new Set([...baseline.values(), ...staged.values()])]);
  for (const [path, id] of baseline) {
    const text = objects.get(id);
    if (text !== undefined) original[path] = text;
  }
  for (const [path, id] of staged) {
    const text = objects.get(id);
    if (text !== undefined) index[path] = text;
  }
  let size = 0;
  for (const name of [...staged.keys(), ...added]) {
    const text = await readSource(root, name, true).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
      throw error;
    });
    if (text === undefined) continue;
    size += Buffer.byteLength(text);
    if (size > limit) throw Error('too large');
    files[name] = text;
    if (!staged.has(name)) untracked[name] = text;
  }
  return { head, original, index, files, untracked, inventory: JSON.stringify([a, b, c]) };
}

/** Prepare exact Git bytes before recording intent. No path-based filters, user index or commit hooks. */
import { createHash } from 'node:crypto';
import { readGit } from './project-source.ts';
import { savedMode, savedFiles, type ProjectSnapshot } from './project-snapshot.ts';

interface GitObject {
  readonly type: 'blob' | 'tree' | 'commit';
  readonly data: Buffer;
  readonly id: string;
}
interface Tree {
  readonly files: Map<string, { mode: string; id: string }>;
  readonly directories: Map<string, Tree>;
}
function tree(): Tree {
  return { files: new Map(), directories: new Map() };
}

export interface Baseline {
  readonly entries: ReadonlyMap<string, string>;
  readonly objects: ReadonlyMap<string, GitObject>;
  readonly treeId: string;
  readonly commit: string;
}

/** Compute the root baseline or a checkpoint with its exact parent and operation identity before persistence. */
export function baseline(input: ProjectSnapshot, binding: string, parent?: string, verified = false): Baseline {
  const objects = new Map<string, GitObject>();
  function object(type: GitObject['type'], data: Buffer) {
    const id = createHash(input.head.length === 64 ? 'sha256' : 'sha1')
      .update(type + ' ' + data.length + '\0')
      .update(data)
      .digest('hex');
    objects.set(id, { id, type, data });
    return id;
  }
  const root = tree();
  const entries = new Map<string, string>();
  for (const [path, text] of Object.entries(savedFiles(input))) {
    const parts = path.split('/');
    const name = parts.pop();
    const mode = savedMode(input, path);
    if (!name || (mode !== '100644' && mode !== '100755')) throw Error('UNSUPPORTED');
    let dir = root;
    for (const part of parts) {
      const sub = dir.directories.get(part) ?? tree();
      dir.directories.set(part, sub);
      dir = sub;
    }
    const id = object('blob', Buffer.from(text));
    entries.set(path, mode + ' ' + id + ' 0');
    dir.files.set(name, { mode, id });
  }
  function encode(dir: Tree): string {
    const rows = [...dir.files].map(([name, { mode, id }]) => ({ name, mode, id, key: Buffer.from(name) }));
    for (const [name, child] of dir.directories) rows.push({ name, mode: '40000', id: encode(child), key: Buffer.from(name + '/') });
    rows.sort((a, b) => a.key.compare(b.key));
    return object('tree', Buffer.concat(rows.flatMap(row => [Buffer.from(row.mode + ' ' + row.name + '\0'), Buffer.from(row.id, 'hex')])));
  }
  const treeId = encode(root);
  const author = 'Studio <studio@localhost> 1000000000 +0000';
  const commit = object(
    'commit',
    Buffer.from(
      'tree ' +
        treeId +
        (parent ? '\nparent ' + parent : '') +
        '\nauthor ' +
        author +
        '\ncommitter ' +
        author +
        '\n\nStudio ' +
        (verified ? 'verified repair ' : parent ? 'checkpoint ' : 'baseline ') +
        binding +
        '\n',
    ),
  );
  return { objects, treeId, commit, entries };
}

export async function writeObjects(root: string, plan: Baseline): Promise<void> {
  // Most saved files already exist as objects. Check the batch in one process.
  const present = await readGit(root, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], [...plan.objects.keys()].join('\n') + '\n');
  const known = new Set(present.toString().split('\n'));
  for (const { id, type, data } of plan.objects.values()) {
    if (known.has(id + ' ' + type)) continue;
    const actual = await readGit(root, ['hash-object', '--no-filters', '-t', type, '-w', '--stdin'], data);
    if (actual.toString().trim() !== id) throw Error('OBJECT_MISMATCH');
  }
}
export async function createBaseline(root: string, workspace: string, taskId: string, plan: Baseline, integration?: () => Promise<void>): Promise<void> {
  await writeObjects(root, plan);
  if (integration) await integration();
  else await readGit(root, ['update-ref', '--no-deref', 'refs/studio/' + taskId + '/baseline', plan.commit, '0'.repeat(plan.commit.length)]);
  await readGit(root, ['worktree', 'add', '--detach', '--no-checkout', workspace, plan.commit]);
}

export async function indexBaseline(workspace: string, plan: Baseline): Promise<void> {
  await readGit(workspace, ['read-tree', plan.commit]);
}

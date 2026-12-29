/** Controlled evidence for a completed multi-file correction. Only recovery runs against this fixture. */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import type { deliveryFixture } from './task-local-delivery.fixture.ts';

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
interface Receipt {
  readonly taskId: string;
  readonly branch: string;
  readonly commit: string;
  readonly parent: string;
}
export async function seedCorrection(f: Awaited<ReturnType<typeof deliveryFixture>>): Promise<Receipt> {
  await f.request('', {});
  const file = readdirSync(f.directory).find(name => name.endsWith('.json'));
  assert.ok(file);
  const profiles: unknown = JSON.parse(readFileSync(join(f.directory, file), 'utf8'));
  assert.ok(Array.isArray(profiles) && isObj(profiles[0]));
  const { id: projectId, identity } = profiles[0];
  const owner = digest([projectId, 'test']);
  const taskId = digest([owner, 'repair']);
  const branch = 'refs/heads/studio/' + taskId;
  const parent = f.git('rev-parse', 'HEAD');
  f.git('add', 'main.py');
  const capture = f.git('write-tree');
  f.save('main.py', 'fixed\n');
  f.save('other.py', 'corrected\n');
  f.git('add', 'main.py', 'other.py');
  const tree = f.git('write-tree');
  const commit = f.git('-c', 'user.name=Studio', '-c', 'user.email=studio@example.org', 'commit-tree', tree, '-p', parent, '-m', 'Verified repair');
  f.git('branch', branch.slice('refs/heads/'.length), commit);
  const offer = {
    taskId,
    projectId,
    branch,
    parent,
    tree,
    commit,
    capture,
    source: 'working',
    verified: commit,
    reviewed: commit,
    binding: digest([commit, taskId]),
    inherited: f.git('diff', parent, capture),
    diff: f.git('diff', capture, tree),
    changes: [
      { path: 'main.py', kind: 'modified' },
      { path: 'other.py', kind: 'added' },
    ],
    checks: [{ recipe: 'pytest', selection: 'unit' }],
    assessment: {
      reports: [
        { role: 'standards', status: 'pass', findings: [], dispositions: [{ resolution: 'resolved' }] },
        { role: 'spec', status: 'pass', findings: [] },
      ],
      omitted: ['optional'],
    },
    passed: 6,
    failed: 1,
    unrelated: ['baseline-case'],
    corrections: 1,
  };
  const folder = join(f.directory, 'tasks', taskId);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const write = (name: string, data: unknown) => writeFileSync(join(folder, name + '.json'), JSON.stringify(data), { mode: 0o600 });
  write('intent', { taskId, owner });
  write('retired', { taskId });
  const intent = { owner, identity, decision: 'approve', offer };
  write('delivery.intent', intent);
  write('delivery', { operation: offer.binding, taskId, projectId, parent, branch, tree, commit, approval: digest(JSON.stringify(intent)) });
  return { taskId, branch, commit, parent };
}

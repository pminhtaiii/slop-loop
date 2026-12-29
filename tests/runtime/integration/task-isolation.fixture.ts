import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { previewFixture } from './task-preview.fixture.ts';

const digest = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
type Mode = 'clean' | 'overlap' | 'unknown' | 'empty';
type IsolationFixture = Omit<Awaited<ReturnType<typeof previewFixture>>, 'control'> & { tip: string; checks: string[]; control: { fail: boolean; block: boolean } };
export async function isolated(mode: Mode = 'clean'): Promise<IsolationFixture> {
  const f = await previewFixture();
  const { git, save, taskId, branch } = f;
  const dir = join(f.directory, 'tasks', taskId);
  function load(name: string) {
    const data: unknown = JSON.parse(readFileSync(join(dir, name + '.json'), 'utf8'));
    assert.ok(isObj(data));
    return data;
  }
  function write(name: string, value: unknown) {
    writeFileSync(join(dir, name + '.json'), JSON.stringify(value), { mode: 0o600 });
  }
  const intent = load('delivery.intent');
  const offer = intent.offer;
  assert.ok(isObj(offer));
  save('main.py', (mode === 'overlap' || mode === 'unknown' ? 'prior' : mode === 'empty' ? 'fixed' : 'bug') + '\nanchor\npublic\n');
  save('remove.py', 'old\n');
  save('script.py', 'run\n');
  git('add', 'main.py', 'remove.py', 'script.py');
  git('restore', '--staged', 'other.py');
  const tree = () => git('write-tree');
  const make = (parent: string) => git('-c', 'user.name=Test', '-c', 'user.email=fixture@example.org', 'commit-tree', tree(), '-p', parent, '-m', 'fixture');
  const tip = make(f.parent);
  git('push', '-q', f.remote, tip + ':refs/heads/main');
  save('unpublished.py', 'temporary\n');
  git('add', 'unpublished.py');
  const parent = make(tip);
  save('main.py', (mode === 'unknown' ? 'bug\nextra\nanchor\n' : 'bug\nanchor\n') + 'private\n');
  git('add', 'main.py');
  const capture = tree();
  save('main.py', mode === 'unknown' ? 'fixed\nextra\nanchor\nprivate\n' : 'fixed\nanchor\nprivate\n');
  git('add', 'main.py');
  if (mode === 'clean') {
    save('new.py', 'added\n');
    git('add', 'new.py');
    git('update-index', '--chmod=+x', 'new.py', 'script.py');
    git('rm', '--cached', '-q', 'remove.py');
  }
  const commit = make(parent);
  git('update-ref', branch, commit, f.commit);
  const checks: string[] = [];
  const resolve = f.repairOwners.resolve;
  const control = { fail: false, block: false };
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    assert.ok(owner?.review);
    const review = owner.review;
    const propose = review.model.propose.bind(review.model);
    return {
      ...owner,
      review: {
        ...review,
        model: {
          ...review.model,
          async propose(...args: Parameters<typeof propose>) {
            const result = await propose(...args);
            if (!control.block) return result;
            return {
              ...result,
              outcome: 'observed' as const,
              result: {
                proposal: {
                  proposalId: args[2].providerRequestId,
                  content: JSON.stringify({
                    status: 'findings',
                    findings: [{ file: 'main.py', line: 1, side: 'new', evidenceRef: 'criteria', severity: 'error', message: 'Missing dependency. Impact: caller fails.' }],
                  }),
                },
              },
            };
          },
        },
      },
      verification: {
        ...owner.verification,
        async check({ phase, identity, recipe, files }) {
          checks.push(phase);
          const pass = phase === 'candidate' && (!control.fail || !!files['unpublished.py']);
          return { identity, recipe, passed: pass ? ['line'] : [], failed: pass ? [] : [{ test: 'line', cause: 'missing' }], stable: true };
        },
      },
    };
  };
  const binding = digest([taskId, capture]);
  const receipt = digest([commit, tree()]);
  const state = { next: 'checks', approval: null, budgets: [{ name: 'tokens', limit: 100, consumed: 1, reserved: 0 }], evidence: [] };
  write('intent', { owner: intent.owner, binding, tree: capture, taskId });
  write('verified', { receipt, commit, tree: tree() });
  const checkpoint = { taskId, binding, commit, tree: tree(), state, event: 'verification', scope: ['main.py', 'new.py', 'script.py', 'remove.py'], sequence: 1 };
  write('1.saved', { ...checkpoint, receipt: digest(checkpoint) });
  const owner = resolve({ taskId, owner: String(intent.owner), projectId: String(offer.projectId), tree: capture, binding });
  assert.ok(owner);
  const next = {
    ...offer,
    parent,
    tree: tree(),
    commit,
    capture,
    verified: commit,
    reviewed: commit,
    inherited: git('diff', parent, capture),
    diff: git('diff', capture, commit),
    checks: owner.verification.policy.checks,
  };
  Reflect.deleteProperty(next, 'binding');
  const operation = digest([intent.owner, binding, receipt, next]);
  const decision = { ...intent, offer: { ...next, binding: operation } };
  write('delivery.intent', decision);
  write('delivery', { operation, taskId, projectId: offer.projectId, parent, branch, tree: tree(), commit, approval: digest(JSON.stringify(decision)) });
  return { ...f, tip, commit, checks, control };
}

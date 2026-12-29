/** Operator-owned scope. The browser supplies neither paths nor permissions. */
import { lstatSync, realpathSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { freeGroqIdentity, FREE_GROQ } from '../contracts/foundation/free-groq.ts';
import { isExistingTestPath } from './real-tier-patch-receiver.ts';
import { containsCredential, eligiblePath } from './project-source.ts';
import { digest, ensure, localPolicy } from './task-state.ts';
import type { TaskIdentity } from './task-instruction.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';
export interface Scope {
  readonly root: string;
  readonly tree: string;
  readonly source: string;
  readonly test: string;
  readonly reads: readonly string[];
  readonly instruction: string;
  readonly model: string;
  readonly image: string;
  readonly calls: number;
  readonly approved: true;
  readonly freeOnly: true;
}
export interface Authority {
  readonly scope: Scope;
  readonly config: string;
  readonly approval: string;
  readonly integration?: boolean;
  readonly automatic?: boolean;
  readonly id: TaskIdentity;
  current(): boolean;
}
function regular(path: string, limit: number) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return !!stat?.isFile() && stat.nlink === 1 && stat.size <= limit && realpathSync.native(path) === path;
}
export function configuration(config: string): Scope {
  ensure(isAbsolute(config) && regular(config, 16384));
  const raw: unknown = JSON.parse(readFileSync(config, 'utf8'));
  ensure(isObj(raw) && only(raw, ['root', 'tree', 'source', 'test', 'reads', 'instruction', 'model', 'image', 'calls', 'approved', 'freeOnly']));
  const { root, tree, source, test, reads, instruction, model, image, calls, approved, freeOnly } = raw;
  ensure(typeof root === 'string' && isAbsolute(root) && realpathSync.native(root) === root);
  const rel = relative(root, config);
  ensure(isAbsolute(rel) || rel.startsWith('..' + sep));
  ensure(approved === true && freeOnly === true && typeof model === 'string' && freeGroqIdentity('provider-groq', model, FREE_GROQ));
  ensure(typeof tree === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(tree));
  ensure(typeof image === 'string' && /^sha256:[0-9a-f]{64}$/u.test(image));
  ensure(typeof calls === 'number' && Number.isSafeInteger(calls) && calls > 0 && calls <= 12);
  ensure(typeof instruction === 'string' && instruction.trim() && Buffer.byteLength(instruction) <= 4096 && !containsCredential(instruction));
  ensure(typeof source === 'string' && source.endsWith('.py') && !isExistingTestPath(source));
  ensure(typeof test === 'string' && test.endsWith('.py') && isExistingTestPath(test));
  ensure(Array.isArray(reads) && reads.length <= 8);
  const paths = [source, test, ...reads];
  ensure(paths.every(path => typeof path === 'string' && eligiblePath(path) && /^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/u.test(path)) && new Set(paths).size === paths.length);
  return { root, tree, source, test, reads, instruction, model, image, calls, approved, freeOnly };
}
export function authorized(directory: string, id: TaskIdentity, config: string, scope: Scope): Authority | undefined {
  if (id.tree !== scope.tree || !/^[a-f0-9]{64}$/u.test(id.taskId)) return;
  // loadSetup has validated the private journal. Bind the grant to its canonical project as well as its content.
  const path = join(directory, 'tasks', id.taskId, 'intent.json');
  if (!regular(path, 64 * 1024 * 1024)) return;
  const intent: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isObj(intent) || intent.root !== scope.root || intent.binding !== id.binding || intent.owner !== id.owner || !isObj(intent.input) || intent.input.projectId !== id.projectId) return;
  const approval = digest(scope);
  return {
    scope,
    config,
    approval,
    id,
    automatic: isObj(intent.start) && intent.start.authority === localPolicy,
    integration:
      isObj(intent.start) &&
      (intent.start.branch === 'refs/heads/studio/' + id.taskId ||
        (intent.start.source === 'delivered' &&
          typeof intent.start.previous === 'string' &&
          typeof intent.start.branch === 'string' &&
          /^refs\/heads\/studio\/[a-f0-9]{64}$/u.test(intent.start.branch))),
    current: () => regular(config, 16384) && digest(configuration(config)) === approval,
  };
}
export function admittedFiles(scope: Scope, files: Readonly<Record<string, string>>): Record<string, string> {
  let remaining = 12000;
  return Object.fromEntries(
    [scope.source, scope.test, ...scope.reads].map(path => {
      const text = files[path];
      ensure(Object.hasOwn(files, path) && typeof text === 'string' && text.trim() && !containsCredential(text) && (remaining -= Buffer.byteLength(text)) >= 0);
      return [path, text];
    }),
  );
}

import { withProfileLock } from './project-profile-lock.ts';
import { matchesCheckout, retryCheckout } from './task-init.ts';
import type { RecipeId } from './project-checks.ts';
import type { RefreshQuestions, ProjectHosts } from './project-questions.ts';
import { randomUUID, createHash, randomBytes, createHmac } from 'node:crypto';
import { mkdir, realpath, rename, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pickProject } from './project-picker.ts';
import { inspectCheckout, readRegular, type Checkout } from './project-source.ts';
import type { IncomingMessage } from 'node:http';

import type { ProjectSnapshot } from './project-snapshot.ts';
import type { BaselineHost } from './project-readiness.ts';
import type { TaskHost } from './task-host.ts';
import type { TaskPipeline } from './task-instruction.ts';
import type { RepairOwners } from './task-pipeline.ts';
import type { PublicationHost } from './task-publication-cli.ts';
import { timing, type WatchOptions } from './task-pr-policy.ts';
import { closeWatches, recoverWatches } from './task-pr-watch.ts';
import type { ActivityOptions } from './task-activity.ts';
export interface ProjectOptions {
  readonly taskActivity?: ActivityOptions;
  readonly publication?: PublicationHost;
  readonly watch?: WatchOptions;
  /** Trusted host-owned bare repository allowed as a local history source. Never supplied by the browser. */
  readonly historyMirror?: string;
  readonly repairOwners?: RepairOwners;
  readonly taskHost?: TaskHost;
  readonly taskPipeline?: TaskPipeline;
  /** Trusted host opt-out of the released Studio workspace setup permission. */
  readonly taskSetup?: boolean;
  /** Trusted host permission. A preview or model suggestion cannot authorize a local branch. */
  readonly localDelivery?: {
    /** Permit ordinary tasks to use bound host policy in place of human setup and delivery decisions. */
    readonly automatic?: boolean;
    permitted(): boolean;
    inspected?(): Promise<void>;
    checkpoint?(phase: 'before-ref' | 'after-ref' | 'before-ack' | 'cleanup'): void;
    cleanup?(taskId: string, branch: string, commit: string): boolean;
  };
  readonly baseline?: BaselineHost;
  readonly beforeCompare?: () => void;
  readonly onCapture?: (input: ProjectSnapshot) => void;
  readonly checks?: readonly RecipeId[];
  readonly directory: string;
  readonly refresh?: RefreshQuestions;
  readonly pick?: () => Promise<string | undefined>;
  readonly now?: () => number;
}
interface Profile {
  readonly id: string;
  readonly root: string;
  readonly identity: string;
  readonly language: 'python';
  readonly name: string;
}
export type Project = Profile & Checkout;

function validProfile(p: unknown): p is Profile {
  return (
    !!p &&
    typeof p === 'object' &&
    'id' in p &&
    typeof p.id === 'string' &&
    /^[a-f0-9-]{36}$/u.test(p.id) &&
    'root' in p &&
    typeof p.root === 'string' &&
    isAbsolute(p.root) &&
    'identity' in p &&
    typeof p.identity === 'string' &&
    'name' in p &&
    p.name === basename(p.root) &&
    'language' in p &&
    p.language === 'python' &&
    Object.keys(p).length === 5
  );
}

interface Row {
  readonly name: string;
  readonly group: string;
  readonly questions: boolean;
  readonly repair: boolean;
  readonly selection: string;
}
export interface ProjectLibrary {
  readonly localDelivery?: ProjectOptions['localDelivery'];
  taskReceipt(selection: string, taskId: string, binding: string): string;
  readonly checks: readonly RecipeId[];
  questions(): RefreshQuestions | undefined;
  close(): Promise<void>;
  pick(req: IncomingMessage): Promise<{ projects: Row[]; index: number; selection: string | undefined } | null>;
  list(req: IncomingMessage): Promise<Row[]>;
  resolve(req: IncomingMessage, selection: unknown): Promise<Project | undefined>;
}
export function projectLibrary(options: ProjectOptions, operator: string, live?: ProjectHosts): ProjectLibrary {
  timing(options.watch);
  const directory = resolve(options.directory);
  const file = createHash('sha256').update(operator).digest('hex') + '.json';
  const key = randomBytes(32);
  const now = options.now ?? Date.now;
  // IDs outlive individual handles in the capture and readiness caches.
  const bindings = new Map<string, Profile>();
  function outside(parent: string, child: string) {
    const rel = relative(parent, child);
    return isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep);
  }
  function separate(root: string, admin?: string) {
    // A profile may live beside a normal checkout. Its task store and nested linked worktrees remain private.
    return outside(root, directory) && outside(join(directory, 'tasks'), root) && (!admin || admin === join(root, '.git') || outside(directory, root));
  }
  function bind(profile: Profile) {
    if (!separate(profile.root)) throw Error('INVALID_STORE');
    const prior = bindings.get(profile.id);
    if (prior && (prior.root !== profile.root || prior.identity !== profile.identity)) throw Error('INVALID_STORE');
    bindings.set(profile.id, profile);
  }
  async function profiles(): Promise<Profile[]> {
    if (!existsSync(join(directory, file))) return [];
    if ((await realpath(directory)) !== directory) throw Error('INVALID_STORE');
    const data = await readRegular(directory, file);
    const value: unknown = JSON.parse(data?.toString() ?? 'null');
    if (!Array.isArray(value) || value.length > 64 || !value.every(validProfile) || new Set(value.map(p => p.id)).size !== value.length) throw Error('INVALID_STORE');
    value.forEach(bind);
    return value;
  }
  function sign(req: IncomingMessage, p: Profile, expires: number) {
    return (
      'local.' +
      expires +
      '.' +
      createHmac('sha256', key)
        .update(JSON.stringify([req.headers['x-studio-caller'], p, expires]))
        .digest('base64url')
    );
  }
  function row(req: IncomingMessage, p: Profile) {
    return {
      name: p.name,
      group: 'Local',
      questions: true,
      repair: false,
      selection: sign(req, p, now() + 900000),
      ...(options.taskPipeline ? { instructionRequired: true } : {}),
      ...(options.localDelivery && !p.identity.endsWith(':absent') ? { localDelivery: true } : {}),
    };
  }
  let picking = false;
  const library: ProjectLibrary = {
    localDelivery: options.localDelivery,
    taskReceipt(selection, taskId, binding) {
      return createHmac('sha256', key)
        .update(JSON.stringify(['repair', selection, taskId, binding]))
        .digest('hex');
    },
    checks: options.checks ?? ['pytest'],
    questions: () => options.refresh ?? live?.session(),
    async close() {
      await closeWatches(this);
      await live?.close();
    },
    async pick(req: IncomingMessage) {
      if (picking) throw Error('PICKER_BUSY');
      picking = true;
      try {
        const path = await (options.pick ?? pickProject)();
        if (!path) return null;
        const checkout = await inspectCheckout(path, true);
        const { root, identity } = checkout;
        if (!separate(root, checkout.admin) || !basename(root) || basename(root).length > 128) throw Error('INVALID_STORE');
        let ancestor = directory;
        while (!existsSync(ancestor)) {
          const parent = dirname(ancestor);
          if (parent === ancestor) throw Error('INVALID_STORE');
          ancestor = parent;
        }
        if ((await realpath(ancestor)) !== ancestor) throw Error('INVALID_STORE');
        await mkdir(directory, { recursive: true, mode: 0o700 });
        if ((await realpath(directory)) !== directory) throw Error('INVALID_STORE');
        return await withProfileLock(join(directory, file), async () => {
          const rows = await profiles();
          const known = rows.find(p => p.root === root);
          function picked(list: Profile[], p: Profile) {
            const projects = list.map(item => row(req, item));
            const index = list.indexOf(p);
            return { projects, index, selection: projects[index]?.selection };
          }
          if (known && (await matchesCheckout(directory, known, checkout))) return picked(rows, known);
          const next = rows.filter(p => p.root !== root);
          if (next.length >= 64) throw Error('LIMIT');
          const profile: Profile = { id: randomUUID(), root, identity, name: basename(root), language: 'python' };
          const tmp = join(directory, randomUUID());
          await writeFile(tmp, JSON.stringify([...next, profile]), { mode: 0o600, flag: 'wx' });
          await rename(tmp, join(directory, file));
          bind(profile);
          return picked([...next, profile], profile);
        });
      } finally {
        picking = false;
      }
    },
    async list(req: IncomingMessage) {
      return (await profiles()).map(p => row(req, p));
    },
    async resolve(req: IncomingMessage, selection: unknown): Promise<Project | undefined> {
      if (typeof selection !== 'string' || !selection.startsWith('local.')) return;
      const expires = Number(selection.split('.')[1]);
      if (!(expires > now())) return;
      const profile = (await profiles()).find(p => sign(req, p, expires) === selection);
      if (!profile) return;
      const checkout = await (req.method === 'POST' && req.url === '/api/conversations/projects/task' ? retryCheckout(directory, profile) : inspectCheckout(profile.root)).catch(() => undefined);
      if (checkout && separate(checkout.root, checkout.admin) && (await matchesCheckout(directory, profile, checkout)) && expires > now()) return { ...profile, ...checkout };
      return;
    },
  };
  recoverWatches(library, options, async identity => {
    const profile = (await profiles()).find(p => p.id === identity.projectId && p.identity === identity.identity);
    if (!profile) return false;
    const checkout = await inspectCheckout(profile.root).catch(() => undefined);
    return !!checkout && separate(checkout.root, checkout.admin) && (await matchesCheckout(directory, profile, checkout));
  });
  return library;
}

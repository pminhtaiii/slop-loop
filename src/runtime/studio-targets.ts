import type { StudioExcerpts } from './studio-question-excerpts.ts';
import { localQuestionOwner } from './studio-local-questions.ts';
import { localProjects, type LocalProjects } from './studio-local-projects.ts';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03/identity.ts';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, realpath, stat } from 'node:fs/promises';
import type { ActivityAllocationResult } from './workspace-ui-activity.ts';
import type { IncomingMessage } from 'node:http';

interface Target {
  readonly localId?: string;
  readonly name: string;
  readonly root: string;
  readonly revision: string;
  readonly language: string;
  readonly seed?: 'C01';
  readonly questionId?: string;
  readonly repair?: { readonly reproduction?: string; readonly profileId: string; readonly repositoryId: string; readonly checkSetId: string };
}

/** Operator-owned compatible bindings and transport for the controlled owner. Never accept a root from the browser. */
export interface StudioTargets {
  readonly localProjects?: LocalProjects;
  readonly current: () => readonly Target[];
  readonly fetchForRoot: (root: string) => typeof fetch;
  /** Optional read-only lookup on the exact transport that received the start. */
  readonly stopExperiment?: (owner: typeof fetch, id: string) => Promise<'stopped' | 'completed' | 'unknown'>;
  readonly findExperiment?: (owner: typeof fetch, idempotencyKey: string) => Promise<string | undefined>;
  readonly now?: () => number;
}

export type StructuredSlot = { ok: false; status: number; code: string } | { ok: true; activityId: string; replay?: boolean; release?: () => void };
function structuredHistory() {
  const starts = new Map<string, { fingerprint: string; activityId: string }>();
  return (scope: string, binding: string, request: unknown, allocate?: () => ActivityAllocationResult): StructuredSlot | undefined => {
    const key = JSON.stringify([scope, binding]);
    const fingerprint = computeCanonicalSha256(request);
    const prior = starts.get(key);
    if (prior) return prior.fingerprint === fingerprint ? { ok: true, activityId: prior.activityId, replay: true } : { ok: false, status: 409, code: 'IDEMPOTENCY_CONFLICT' };
    if (!allocate) return;
    // Never evict a key and silently turn its retry into a new experiment.
    if (starts.size >= 1024) return { ok: false, status: 503, code: 'CAPACITY_EXHAUSTED' };
    const slot = allocate();
    if (!slot.ok) return slot;
    starts.set(key, { fingerprint, activityId: slot.activityId });
    return { ...slot, release: () => starts.delete(key) };
  };
}

interface TargetRegistry {
  pickLocal: ReturnType<typeof localProjects>['pick'] | undefined;
  stopExperiment: StudioTargets['stopExperiment'];
  findExperiment: StudioTargets['findExperiment'];
  pendingRepairs: Map<string, { id?: string }>;
  structuredStart: ReturnType<typeof structuredHistory>;
  attach(req: IncomingMessage): void;
  list(req: IncomingMessage): Promise<readonly { name: string; group: string; questions: boolean; repair: boolean; selection: string }[]>;
  resolve(req: IncomingMessage, selection: unknown): Promise<{ target: Target; fetch: typeof fetch; discard: () => Promise<void>; prepareRepair: () => Promise<typeof fetch> } | undefined>;
  acceptVersion(scope: string, id: string, version: number | undefined, experiment: Record<string, unknown>): boolean;
  owner(scope: string, id: string): typeof fetch | undefined;
  remember(scope: string, id: string, owner: typeof fetch): void;
  close(): Promise<void>;
}

const requests = new WeakMap<IncomingMessage, TargetRegistry>();
export function requestTargets(req: IncomingMessage): TargetRegistry | undefined {
  return requests.get(req);
}

// Capture the exact C01 bytes being admitted. Never follow links out of the prepared tree.
async function snapshot(root: string) {
  const files = new Map<string, Buffer>();
  const hash = createHash('sha256');
  const pending = [''];
  while (pending.length) {
    const dir = pending.pop() ?? '';
    for (const entry of (await readdir(join(root, dir), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) throw new Error('INVALID_SEED');
      const name = join(dir, entry.name);
      const path = join(root, name);
      if ((await realpath(path)) !== path) throw new Error('INVALID_SEED');
      const info = await stat(path);
      if (info.isDirectory()) {
        pending.push(name);
        continue;
      }
      if (!info.isFile()) throw new Error('INVALID_SEED');
      const bytes = await readFile(path);
      files.set(name, bytes);
      hash.update(JSON.stringify([name, bytes.length])).update(bytes);
    }
  }
  if (![...files.keys()].some(name => name.endsWith('.py'))) throw new Error('INVALID_SEED');
  return { files, digest: hash.digest('hex') };
}

export function createTargetRegistry(config: StudioTargets, token: string, questions: () => string | undefined, repairs: string | undefined, excerpts?: StudioExcerpts): TargetRegistry {
  const local =
    config.localProjects &&
    localProjects(config.localProjects, token, (req, project, selection) => {
      const expires = Number(selection.split('.')[0]);
      return expires > now() && sign(req, project, expires, project.id) === selection;
    });
  const versions = new Map<string, { version: number; evidence?: string }>();
  const owners = new Map<string, typeof fetch | undefined>();
  // Only retry failed discards. A dispatched owner may outlive Studio.
  const failedDiscards = new Set<string>();
  const key = randomBytes(32);
  const now = config.now ?? Date.now;
  async function capabilities(base: string | undefined, path: string, fetchFn: typeof fetch) {
    if (!base) return;
    const origin = new URL(base).origin;
    const res = await fetchFn(origin + path, { headers: { origin, 'x-operator-token': token }, redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!res.ok) return;
    const raw: unknown = await res.json();
    if (!raw || typeof raw !== 'object' || ('ok' in raw && raw.ok === false)) return;
    const result = 'result' in raw ? raw.result : raw;
    if (result && typeof result === 'object') return result as Record<string, unknown>;
    return undefined;
  }
  const includes = (ids: unknown, id: string) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(id) && Array.isArray(ids) && ids.includes(id);
  async function repairReady(repair: NonNullable<Target['repair']>, fetchFn: typeof fetch) {
    const catalog = await capabilities(repairs, '/api/catalog', fetchFn);
    return (
      /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(repair.profileId) &&
      catalog?.['profileId'] === repair.profileId &&
      includes(catalog['repositoryIds'], repair.repositoryId) &&
      includes(catalog['checkSetIds'], repair.checkSetId)
    );
  }
  async function ready(target: Target) {
    const { root, questionId, repair } = target;
    if (target.seed !== undefined && target.seed !== 'C01') return false;
    if (target.language !== 'python' || !target.revision || !/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,63}$/u.test(target.name) || (!questionId && !repair)) return false;
    if ((await realpath(root)) !== root || !(await stat(root)).isDirectory()) return false;
    const fetchFn = config.fetchForRoot(root);
    if (questionId && !includes((await capabilities(questions(), '/api/uc02/capabilities', fetchFn))?.['repositoryIds'], questionId)) return false;
    if (repair && !(await repairReady(repair, fetchFn))) return false;
    return target.seed ? await snapshot(root) : { digest: target.revision, files: null };
  }
  function sign(req: IncomingMessage, target: Target, expires: number, digest: string) {
    return (
      expires +
      '.' +
      createHmac('sha256', key)
        .update(JSON.stringify([req.headers['x-studio-caller'], target, expires, digest]))
        .digest('base64url')
    );
  }
  const registry = {
    pickLocal: local?.pick,
    stopExperiment: config.stopExperiment,
    findExperiment: config.findExperiment,
    pendingRepairs: new Map<string, { id?: string }>(),
    structuredStart: structuredHistory(),
    acceptVersion(scope: string, id: string, version: number | undefined, experiment: Record<string, unknown>) {
      const key = scope + ':' + id;
      const latest = versions.get(key);
      if (version === undefined) return false;
      if (latest && version < latest.version) return false;
      // Identity-only direction receipts advance the floor without erasing a full read.
      if (!('status' in experiment)) {
        if (latest?.version !== version) versions.set(key, { version });
        return true;
      }
      const evidence = computeCanonicalSha256([experiment['status'], experiment['milestones'] ?? [], experiment['workflowReport'] ?? null, experiment['diff'] ?? null]);
      if (latest?.version === version && latest.evidence && latest.evidence !== evidence) return false;
      versions.set(key, { version, evidence });
      return true;
    },
    owner(scope: string, id: string) {
      return owners.get(scope + ':' + id);
    },
    remember(scope: string, id: string, owner: typeof fetch) {
      const key = scope + ':' + id;
      // Bare owner IDs are not globally unique. Never redirect an existing link.
      owners.set(key, owners.has(key) && owners.get(key) !== owner ? undefined : owner);
    },
    async close() {
      await Promise.all([...failedDiscards].map(path => rm(path, { recursive: true, force: true })));
    },
    attach(req: IncomingMessage) {
      requests.set(req, registry);
    },
    async list(req: IncomingMessage) {
      const rows = [];
      for (const project of (await local?.list()) ?? [])
        rows.push({
          name: project.name,
          group: 'Local',
          questions: true,
          repair: false,
          readiness: !!config.localProjects?.baseline,
          projectId: project.id,
          selection: sign(req, project, now() + 900000, project.id),
        });
      for (const target of structuredClone(config.current())) {
        const checked = await ready(target).catch(() => null);
        if (checked)
          rows.push({
            name: target.name,
            ...(req.headers['x-studio-thread'] === '1' ? { revision: target.revision } : {}),
            group: target.seed ? 'Demo' : 'Local',
            questions: !!target.questionId,
            repair: !!target.repair,
            selection: sign(req, target, now() + 900000, checked.digest),
          });
      }
      return rows;
    },
    async resolve(req: IncomingMessage, selection: unknown) {
      if (typeof selection !== 'string') return;
      const expires = Number(selection.split('.')[0]);
      if (!(expires > now())) return;
      if (local && config.localProjects) {
        for (const project of await local.list()) {
          if (sign(req, project, expires, project.id) !== selection) continue;
          const current = async () => expires > now() && (await local.inspect(project.root))?.id === project.id;
          return {
            target: { ...project, localId: project.id, questionId: 'workspace' },
            fetch: localQuestionOwner(project.root, project.id, current, config.localProjects.refresh),
            discard: () => Promise.resolve(),
            prepareRepair: async () => {
              throw Error('TARGET_UNAVAILABLE');
            },
          };
        }
      }
      for (const target of structuredClone(config.current())) {
        const checked = await ready(target).catch(() => null);
        if (!checked || sign(req, target, expires, checked.digest) !== selection) continue;
        const current = () => expires > now() && config.current().some(item => sign(req, item, expires, checked.digest) === selection);
        if (!current()) return;
        const { files } = checked;
        let copy: string | undefined;
        const discard = async () => {
          if (!copy) return;
          if (
            !(await rm(copy, { recursive: true, force: true }).then(
              () => true,
              () => false,
            ))
          )
            failedDiscards.add(copy);
          copy = undefined;
        };
        let bound: typeof fetch | undefined;
        const prepareRepair = async () => {
          if (bound) return bound;
          let root = target.root;
          if (files) {
            root = await mkdtemp(join(tmpdir(), 'studio-C01-'));
            copy = root;
            for (const [name, bytes] of files) {
              const path = join(root, name);
              await mkdir(dirname(path), { recursive: true });
              await writeFile(path, bytes, { flag: 'wx' });
            }
          }
          const owner = config.fetchForRoot(root);
          if (!target.repair || !(await repairReady(target.repair, owner)) || !current()) throw new Error('TARGET_UNAVAILABLE');
          bound = owner;
          return bound;
        };

        const questionOwner = config.fetchForRoot(target.root);
        const questionFetch: typeof fetch = async (url, init) => {
          if (init?.method === 'POST' && String(url).endsWith('/tasks')) {
            const caps = await capabilities(questions(), '/api/uc02/capabilities', questionOwner).catch(() => undefined);
            if (!target.questionId || !includes(caps?.['repositoryIds'], target.questionId) || !current()) return Response.json({ error: 'TARGET_UNAVAILABLE' }, { status: 409 });
          }
          return questionOwner(url, init);
        };
        if (target.questionId === 'workspace') excerpts?.bindTarget(target.root, questionOwner, questionFetch);
        return { target, fetch: questionFetch, discard, prepareRepair };
      }
      return undefined;
    },
  };
  return registry;
}

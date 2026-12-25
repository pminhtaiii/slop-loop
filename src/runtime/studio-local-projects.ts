/** Host-owned project profiles. Only signed selections leave the trusted boundary. */
import { createHmac, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { projectIdentity, type CheckoutIdentity } from './studio-local-files.ts';
import type { RefreshQuestions } from './studio-local-questions.ts';
import { inspectChecks, type CheckRecipe } from './studio-local-checks.ts';
import { prepareRepairs, type CapturePolicy } from './studio-local-capture.ts';
import { readiness, type BaselineOwner } from './studio-local-readiness.ts';
import { readActivityBody, sendActivityJson } from './workspace-ui-activity.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface LocalProjects {
  readonly baseline?: BaselineOwner;
  readonly checkCatalog?: readonly CheckRecipe[];
  readonly capture?: CapturePolicy;
  readonly refresh: RefreshQuestions;
  readonly profileDirectory: string;
  readonly pickFolder: () => Promise<string | undefined>;
}

type Project = CheckoutIdentity & { readonly id: string };
interface Registry {
  list(): Promise<Project[]>;
  inspect(root: string): Promise<Project | undefined>;
  pick(req: IncomingMessage, res: ServerResponse): Promise<void>;
}
export function localProjects(host: LocalProjects, operator: string, matches: (req: IncomingMessage, project: Project, selection: string) => boolean): Registry {
  const prepare = prepareRepairs(host.capture);
  const validate = readiness(host);
  if (!isAbsolute(host.profileDirectory)) throw Error('INVALID_PROFILE_DIRECTORY');
  const recordName = /^[a-f0-9]{64}$/u;
  const sign = (value: string) =>
    createHmac('sha256', operator)
      .update('studio-local:' + value)
      .digest('hex');
  const directory = join(host.profileDirectory, sign('profiles'));
  async function inspect(root: string) {
    const identity = await projectIdentity(root);
    if (!identity) return;
    const id = sign(JSON.stringify(identity));
    return { ...identity, id };
  }
  async function list() {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const rows = [];
    for (const entry of entries.filter(item => item.isFile() && recordName.test(item.name)).slice(0, 64)) {
      const file = join(directory, entry.name);
      const data = await lstat(file).catch(() => null);
      if (!data?.isFile() || data.size > 16384) continue;
      const record: unknown = await readFile(file, 'utf8')
        .then(raw => JSON.parse(raw) as unknown)
        .catch(() => null);
      if (!record || typeof record !== 'object' || !('root' in record) || typeof record.root !== 'string' || !('signature' in record) || record.signature !== sign(entry.name + record.root)) continue;
      const current = await inspect(record.root).catch(() => undefined);
      if (current?.id === entry.name) rows.push(current);
    }
    return rows;
  }
  let busy = false;
  async function pick(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, result: unknown) => sendActivityJson(res, status, status === 200 ? { ok: true, result } : { ok: false, error: { code: 'PROJECT_UNAVAILABLE' } });
    const body = await readActivityBody(req);
    if (!body.ok) return send(400, null);
    if (body.v['action'] === 'discover') {
      const selection = body.v['selection'];
      if (typeof selection !== 'string' || Object.keys(body.v).length !== 2) return send(400, null);
      const project = (await list()).find(item => matches(req, item, selection));
      if (!project) return send(409, null);
      const result = await inspectChecks(project.root, host.checkCatalog);
      if ((await inspect(project.root))?.id !== project.id || !matches(req, project, selection)) return send(409, null);
      return send(200, result);
    }
    if (body.v['action'] === 'prepare' || body.v['action'] === 'validate') {
      const { selection, key, choice } = body.v;
      if (choice !== undefined && (body.v['action'] !== 'validate' || (choice !== 'pytest' && choice !== 'unittest'))) return send(400, null);
      if (typeof selection !== 'string' || typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/u.test(key) || Object.keys(body.v).length !== (choice === undefined ? 3 : 4)) return send(400, null);
      const project = (await list()).find(item => matches(req, item, selection));
      if (!project) return send(409, null);
      const run = body.v['action'] === 'validate' ? validate : prepare;
      const result = await run(JSON.stringify([req.headers['x-studio-caller'], project.id, key]), project, () => matches(req, project, selection), choice);
      return send(200, result);
    }
    if (Object.keys(body.v).length) return send(400, null);
    if (busy) return send(409, null);
    busy = true;
    try {
      const selected = await host.pickFolder();
      if (!selected) return send(200, null);
      const root = await realpath(selected);
      const diff = relative(root, directory);
      if (!(isAbsolute(diff) || diff.startsWith('..' + sep))) return send(400, null);
      const profile = await inspect(root);
      if (!profile) return send(400, null);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      if (relative(await realpath(directory), directory) !== '') return send(400, null);
      if (!(await list()).some(p => p.id === profile.id)) {
        const records = (await readdir(directory)).filter(name => recordName.test(name));
        if (records.length >= 64 && !records.includes(profile.id)) return send(409, null);
        const temporary = join(directory, randomUUID() + '.tmp');
        try {
          await writeFile(temporary, JSON.stringify({ ...profile, signature: sign(profile.id + root) }), { flag: 'wx', mode: 0o600, flush: true });
          await rename(temporary, join(directory, profile.id));
        } finally {
          await rm(temporary, { force: true });
        }
      }
      return send(200, { projectId: profile.id });
    } catch {
      return send(503, null);
    } finally {
      busy = false;
    }
  }
  return { list, pick, inspect };
}
